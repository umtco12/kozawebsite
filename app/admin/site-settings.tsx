"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import "./schedule-photo-upload.css";

type Field = { key: string; group: string; type: string; label: string; hint?: string; placeholder?: string; minLength?: number; maxLength?: number; required?: boolean };
type ScheduleRow = { time: string; end: string; title: string; host: string; image: string; days: string };
type ScheduleDraft = ScheduleRow & { rowId: number; uploading?: boolean; photoError?: string; photoNotice?: string };
const acceptedPhotos = ["image/jpeg", "image/png", "image/webp", "image/gif"];
type MediaAsset = { id: number; publicUrl: string; originalName: string; altText: string };

const emptyRow: ScheduleRow = { time: "", end: "", title: "", host: "", image: "", days: "hafta-ici" };
const dayScopes = [
  { value: "hafta-ici", label: "Hafta içi" },
  { value: "hafta-sonu", label: "Hafta sonu" },
  { value: "her-gun", label: "Her gün" },
];

export function SiteSettingsPanel({ canEdit, groupId = "akis", onDirtyChange }: {
  canEdit: boolean;
  groupId?: string;
  onDirtyChange?: (dirty: boolean) => void;
}) {
  const isSchedule = groupId === "akis";
  const [loaded, setLoaded] = useState(false);
  const [fields, setFields] = useState<Field[]>([]);
  const [values, setValues] = useState<Record<string, string>>({});
  const [schedule, setSchedule] = useState<ScheduleDraft[]>([]);
  const nextRowId = useRef(0);
  const uploading = schedule.some((row) => row.uploading);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const [library, setLibrary] = useState<MediaAsset[]>([]);
  const [pickerRow, setPickerRow] = useState<number | null>(null);

  const load = useCallback(async () => {
    setMessage("");
    try {
      const response = await fetch("/api/settings", { cache: "no-store" });
      if (!response.ok) throw new Error();
      const data = await response.json();
      setFields(isSchedule ? [] : data.fields.filter((field: Field) => field.group === groupId));
      setValues(data.settings);
      if (isSchedule) {
        const rows = JSON.parse(data.settings.broadcastSchedule);
        setSchedule(Array.isArray(rows) ? rows.map((row: Partial<ScheduleRow>) => ({ ...emptyRow, ...row, days: row.days ?? "her-gun", rowId: nextRowId.current++ })) : []);
      }
      setLoaded(true);
    } catch { setMessage("Ayarlar okunamadı. Bağlantınızı kontrol edin."); }
  }, [groupId, isSchedule]);

  useEffect(() => { const timer = window.setTimeout(() => { void load(); }, 0); return () => window.clearTimeout(timer); }, [load]);

  /* Sunucu fotoğrafı seçimi kalıcı medya kütüphanesinden yapılır; dışarıdan adres girilmez. */
  useEffect(() => {
    if (pickerRow === null || library.length) return;
    const controller = new AbortController();
    void (async () => {
      try {
        const response = await fetch("/api/media?type=image&limit=60", { signal: controller.signal });
        if (!response.ok) return;
        const data = await response.json();
        setLibrary(Array.isArray(data.media) ? data.media : []);
      } catch { /* Panel açıkken iptal edilen istek sessizce geçilir. */ }
    })();
    return () => controller.abort();
  }, [pickerRow, library.length]);

  function markEdited() {
    onDirtyChange?.(true);
    setMessage("");
    setErrors({});
  }

  function update(key: string, value: string) { markEdited(); setValues((current) => ({ ...current, [key]: value })); }

  function updateRow(rowId: number, patch: Partial<ScheduleDraft>) {
    markEdited();
    setSchedule((current) => current.map((row) => (row.rowId === rowId ? { ...row, ...patch } : row)));
  }

  async function uploadPhoto(row: ScheduleDraft, file?: File) {
    if (!file || !canEdit || saving || row.uploading) return;
    const supportedPhoto = file.type ? acceptedPhotos.includes(file.type) : /\.(?:jpe?g|png|webp|gif)$/i.test(file.name);
    if (!supportedPhoto || !file.size || file.size > 12 * 1024 * 1024) {
      updateRow(row.rowId, { photoError: "JPG, PNG, WebP veya GIF seçin. Dosya boş olmamalı ve en fazla 12 MB olmalı.", photoNotice: "" });
      return;
    }
    updateRow(row.rowId, { uploading: true, photoError: "", photoNotice: "" });
    setPickerRow((current) => current === row.rowId ? null : current);
    const form = new FormData();
    form.set("file", file);
    form.set("altText", row.host.trim() || row.title.trim() || file.name);
    try {
      const response = await fetch("/api/media", { method: "POST", body: form });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        updateRow(row.rowId, { photoError: data?.error || "Fotoğraf yüklenemedi. Tekrar deneyin." });
        return;
      }
      const media = data?.media;
      if (!acceptedPhotos.includes(media?.mimeType) || typeof media.publicUrl !== "string" || !media.publicUrl.startsWith("/media/")) {
        updateRow(row.rowId, { photoError: "Yüklenen dosya geçerli bir fotoğraf değil." });
        return;
      }
      updateRow(row.rowId, { image: media.publicUrl, photoNotice: "Fotoğraf hazır. Yayına almak için ayarları kaydedin." });
      setLibrary([]);
    } catch {
      updateRow(row.rowId, { photoError: "Sunucuya ulaşılamadı. Fotoğrafı tekrar yükleyin." });
    } finally {
      updateRow(row.rowId, { uploading: false });
    }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canEdit || uploading || saving) return;
    setSaving(true); setErrors({}); setMessage("Ayarlar kaydediliyor…");
    const payload: Record<string, unknown> = {};
    for (const field of fields) payload[field.key] = field.type === "bool" ? values[field.key] === "1" : values[field.key] ?? "";
    if (isSchedule) payload.broadcastSchedule = schedule.map(({ time, end, title, host, days, image }) => ({ time, end, title, host, days, image }));
    try {
      const response = await fetch("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
      const data = await response.json();
      if (!response.ok) { setErrors(data.fields ?? {}); setMessage(data.error ?? "Ayarlar kaydedilemedi."); return; }
      setValues(data.settings); onDirtyChange?.(false); setMessage("Ayarlar kaydedildi ve sitede yayına alındı.");
      setSchedule((rows) => rows.map((row) => ({ ...row, photoNotice: "" })));
    } catch {
      setMessage("Ayarlar kaydedilemedi. Bağlantınızı kontrol edip tekrar deneyin.");
    } finally {
      setSaving(false);
    }
  }

  if (!loaded) return message
    ? <div role="alert">{message} <button type="button" onClick={load}>Yeniden dene</button></div>
    : <p role="status">Ayarlar yükleniyor…</p>;

  return (
    <div className="settings-layout">
      <form className="settings-form" onSubmit={submit}>
        <fieldset disabled={saving} aria-label="Seçili site ayarları">
          {!isSchedule ? (
            <section className="editor-section" key={groupId}>
              <div className="form-grid">
                {fields.map((field) => (
                  field.type === "bool" ? (
                    <label className="settings-toggle wide" key={field.key}>
                      <input type="checkbox" checked={values[field.key] === "1"} disabled={!canEdit} onChange={(event) => update(field.key, event.target.checked ? "1" : "0")} />
                      <span><strong>{field.label}</strong>{field.hint && <small>{field.hint}</small>}</span>
                    </label>
                  ) : field.type === "textarea" ? (
                    <label className="wide" key={field.key}>{field.label}
                      <textarea rows={2} value={values[field.key] ?? ""} minLength={field.minLength} maxLength={field.maxLength} required={field.required} disabled={!canEdit} placeholder={field.placeholder} onChange={(event) => update(field.key, event.target.value)} />
                      {field.hint && <small>{field.hint}</small>}{errors[field.key] && <em>{errors[field.key]}</em>}
                    </label>
                  ) : (
                    <label className={field.type === "url" ? "wide" : ""} key={field.key}>{field.label}
                      <input type={field.type === "email" ? "email" : field.type === "url" ? "url" : "text"} value={values[field.key] ?? ""} minLength={field.minLength} maxLength={field.maxLength} required={field.required} disabled={!canEdit} placeholder={field.placeholder} onChange={(event) => update(field.key, event.target.value)} />
                      {field.hint && <small>{field.hint}</small>}{errors[field.key] && <em>{errors[field.key]}</em>}
                    </label>
                  )
                ))}
              </div>
              {groupId === "google" && (
                <p className="settings-readonly">
                  AdSense yayıncı kimliği <strong>{values.googleAdSenseId || "tanımlanmamış"}</strong>.
                  {" "}Yönetici, menüdeki <strong>Google AdSense</strong> bölümünden kodu değiştirebilir.
                </p>
              )}
            </section>
          ) : (
            <section className="editor-section">
              <div className="editor-section-head"><div><h2>Yayın akışı</h2><p>Site başlığındaki şerit ve canlı yayın sayfası bu akışı kullanır. Saatler Türkiye saatidir. Bitiş boş bırakılırsa program bir sonraki başlangıca kadar sürer. Sunucu fotoğrafını cihazınızdan yükleyebilir veya kütüphaneden seçebilirsiniz.</p></div></div>
              <div className="schedule-editor">
                {schedule.map((row, index) => (
                  <div className="schedule-row" key={row.rowId}>
                    <div className="schedule-photo">
                      {row.image ? <img src={row.image} alt="" /> : <span aria-hidden="true">FOTO</span>}
                      {canEdit && <label className="schedule-upload">
                        {row.uploading ? "Yükleniyor…" : "Bilgisayardan yükle"}
                        <input type="file" aria-label={`Bilgisayardan yükle · ${index + 1}. satırın sunucu fotoğrafı`} accept="image/jpeg,image/png,image/webp,image/gif,.jpg,.jpeg,.png,.webp,.gif" disabled={row.uploading || saving}
                          onChange={(event) => {
                            const file = event.currentTarget.files?.[0];
                            event.currentTarget.value = "";
                            void uploadPhoto(row, file);
                          }} />
                      </label>}
                      {canEdit && <button type="button" disabled={row.uploading || saving} onClick={() => setPickerRow(pickerRow === row.rowId ? null : row.rowId)} aria-expanded={pickerRow === row.rowId}>{row.image ? "Değiştir" : "Fotoğraf seç"}</button>}
                      {canEdit && row.image && <button type="button" className="quiet" disabled={row.uploading || saving} onClick={() => updateRow(row.rowId, { image: "", photoNotice: "", photoError: "" })}>Kaldır</button>}
                    </div>
                    <div className="schedule-fields">
                      <label>Başlangıç<input aria-label={`${index + 1}. satır başlangıç saati`} value={row.time} placeholder="08:00" disabled={!canEdit} onChange={(event) => updateRow(row.rowId, { time: event.target.value })} /></label>
                      <label>Bitiş<input aria-label={`${index + 1}. satır bitiş saati`} value={row.end} placeholder="10:00" disabled={!canEdit} onChange={(event) => updateRow(row.rowId, { end: event.target.value })} /></label>
                      <label className="wide">Program<input aria-label={`${index + 1}. satır programı`} value={row.title} placeholder="Sabah Mesaisi" disabled={!canEdit} onChange={(event) => updateRow(row.rowId, { title: event.target.value })} /></label>
                      <label className="wide">Sunucu<input aria-label={`${index + 1}. satır sunucusu`} value={row.host} placeholder="Sinem Gündem" disabled={!canEdit} onChange={(event) => updateRow(row.rowId, { host: event.target.value })} /></label>
                      <label>Yayın günü
                        <select aria-label={`${index + 1}. satır yayın günü`} value={row.days} disabled={!canEdit} onChange={(event) => updateRow(row.rowId, { days: event.target.value })}>
                          {dayScopes.map((scope) => <option value={scope.value} key={scope.value}>{scope.label}</option>)}
                        </select>
                      </label>
                    </div>
                    {canEdit && <button type="button" className="schedule-remove" aria-label={`${index + 1}. satırı kaldır`} onClick={() => { markEdited(); setPickerRow(null); setSchedule((rows) => rows.filter((item) => item.rowId !== row.rowId)); }}>×</button>}
                    {row.uploading && <small className="schedule-photo-feedback" role="status">Fotoğraf yükleniyor…</small>}
                    {row.photoError && <small className="schedule-photo-feedback" role="alert">{row.photoError}</small>}
                    {row.photoNotice && <small className="schedule-photo-feedback" role="status">{row.photoNotice}</small>}
                    {canEdit && pickerRow === row.rowId && (
                      <div className="schedule-picker" aria-label={`${index + 1}. satır için fotoğraf kütüphanesi`}>
                        {library.length ? library.map((item) => (
                          <button type="button" className={row.image === item.publicUrl ? "selected" : ""} key={item.id} onClick={() => { updateRow(row.rowId, { image: item.publicUrl, photoError: "", photoNotice: "" }); setPickerRow(null); }}>
                            <img src={item.publicUrl} alt={item.altText} />
                            <span>{item.originalName}</span>
                          </button>
                        )) : <p>Medya kütüphanesinde fotoğraf bulunamadı. <b>Bilgisayardan yükle</b> ile cihazınızdan bir görsel ekleyebilirsiniz.</p>}
                      </div>
                    )}
                  </div>
                ))}
                {errors.broadcastSchedule && <em>{errors.broadcastSchedule}</em>}
                {canEdit && <button type="button" className="schedule-add" onClick={() => { markEdited(); const row = { ...emptyRow, rowId: nextRowId.current++ }; setSchedule((rows) => [...rows, row]); }}>+ Yayın satırı ekle</button>}
              </div>
            </section>
          )}
        </fieldset>

        {message && <div role="status" className={message.includes("edilemedi") || message.includes("okunamadı") ? "newsroom-message error" : "newsroom-message"}>{message}</div>}
        {canEdit && <button className="settings-save" type="submit" disabled={saving || uploading}>{saving ? "Kaydediliyor…" : "Ayarları kaydet"}</button>}
        {!canEdit && <p className="settings-readonly">Bu ekranı yalnızca yönetici ve yayın yönetmeni değiştirebilir.</p>}
      </form>

      <aside className="settings-aside">
        <strong>Bu ayarlar nereye yansır?</strong>
        <ul>
          {groupId === "yayin" && <>
            <li><b>Site mottosu</b> → tüm ziyaretçi sayfalarının üst bölümünde, Koza TV logosunun yanında gösterilir.</li>
            <li><b>Canlı yayın adresi</b> → <code>/canli</code> oynatıcısı. Boşsa kesinti ekranı gösterilir.</li>
            <li><b>Yedek yayın adresi</b> → ana kaynak açılmazsa devreye girer.</li>
            <li><b>Piyasa göstergesi</b> → BIST 100, gram altın, Dolar ve Euro değişimleri otomatik okunur; ana akış kesilirse TCMB döviz verisi güvenli yedektir.</li>
          </>}
          {groupId === "sosyal" && <li><b>Sosyal hesaplar</b> → üst bant ve alt bölüm simgeleri. Boş hesap bağlantı olarak gösterilmez.</li>}
          {groupId === "iletisim" && <li><b>İletişim</b> → <code>/kurumsal/iletisim</code> ve kurumsal metinler.</li>}
          {groupId === "google" && <li><b>Google ve ölçüm</b> → Search Console sahiplik etiketi ve GTM/Analytics bağlantısı.</li>}
          {isSchedule && <li><b>Yayın akışı</b> → Site başlığındaki sunucu fotoğraflı şerit ve <code>/canli</code> sayfasındaki program listesi. Şeritte o an yayında olan program işaretlenir; hafta içi seçilen programlar hafta sonu gösterilmez.</li>}
        </ul>
      </aside>
    </div>
  );
}
