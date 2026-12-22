"use client";

import { useEffect, useState, type FormEvent } from "react";
import { emptyRow, imprintError, limits, type Imprint, type ImprintSnapshot } from "../../db/imprint-model";
import { ImprintView } from "../imprint-view";
import "./imprint-editor.css";

function move<T>(items: T[], from: number, to: number) {
  items.splice(to, 0, ...items.splice(from, 1));
}

function OrderButtons({ name, index, count, onMove, onRemove }: {
  name: string; index: number; count: number; onMove: (index: number) => void; onRemove: () => void;
}) {
  return <div className="imprint-order">
    <button type="button" aria-label={`${name} yukarı taşı`} disabled={!index} onClick={() => onMove(index - 1)}>↑</button>
    <button type="button" aria-label={`${name} aşağı taşı`} disabled={index === count - 1} onClick={() => onMove(index + 1)}>↓</button>
    <button type="button" aria-label={`${name} sil`} className="imprint-remove" disabled={count === 1} onClick={onRemove}>Sil</button>
  </div>;
}

function focusField(id: string) {
  requestAnimationFrame(() => {
    const field = document.getElementById(id);
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ behavior: "instant", block: "center" });
  });
}

export function ImprintEditor({ canEdit, onDirtyChange }: { canEdit: boolean; onDirtyChange: (dirty: boolean) => void }) {
  const [saved, setSaved] = useState<ImprintSnapshot | null>(null);
  const [content, setContent] = useState<Imprint | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [active, setActive] = useState(0);
  const [expanded, setExpanded] = useState<number | null>(null);
  const [preview, setPreview] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const dirty = !!saved && JSON.stringify(saved.imprint) !== JSON.stringify(content);
  useEffect(() => { onDirtyChange(dirty); }, [dirty, onDirtyChange]);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/kunye", { signal: controller.signal, cache: "no-store" });
        if (!response.ok) throw new Error();
        const data: ImprintSnapshot = await response.json();
        setSaved(data);
        setContent(data.imprint);
      } catch {
        if (!controller.signal.aborted) setError("Künye yüklenemedi. Bağlantınızı kontrol edin.");
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  if (!content || !saved) return error
    ? <div role="alert">{error} <button type="button" onClick={() => { setError(""); setAttempt(attempt + 1); }}>Yeniden dene</button></div>
    : <p role="status">Künye yükleniyor…</p>;

  const draft = content;
  const version = saved.version;
  const section = draft.sections[active];
  const prefix = `section-${active}`;
  function select(index: number, row: number | null = null) {
    setActive(index);
    setExpanded(row);
  }
  function edit(change: (next: Imprint) => void) {
    const next = structuredClone(draft);
    change(next);
    setContent(next);
    setNotice("");
    setError("");
  }
  function addSection() {
    const next = draft.sections.length;
    edit(data => data.sections.push({ title: "", description: "", columns: [], rows: [emptyRow()] }));
    select(next, 0);
    focusField(`section-${next}-title`);
  }
  function addRow() {
    const next = section.rows.length;
    edit(data => data.sections[active].rows.push(emptyRow(section.columns.length)));
    setExpanded(next);
    focusField(`${prefix}-row-${next}-label`);
  }
  function transferRow(index: number, destination: number) {
    if (destination === active) return;
    const target = draft.sections[destination];
    const row = section.rows[index];
    if (row.cells.some(Boolean) && JSON.stringify(section.columns) !== JSON.stringify(target.columns)) {
      setError("Ek sütunlarda bilgi var. Taşımadan önce iki bölümün sütun başlıklarını ve sırasını eşleştirin.");
      return;
    }
    edit(data => {
      const [item] = data.sections[active].rows.splice(index, 1);
      item.cells = target.columns.map((_, i) => item.cells[i] || "");
      data.sections[destination].rows.push(item);
    });
    select(destination, target.rows.length);
    focusField(`section-${destination}-row-${target.rows.length}-label`);
  }
  function showProblem(message: string, field?: string) {
    setError(message);
    if (!field) return;
    setPreview(false);
    const match = field.match(/^section-(\d+)-(?:row-(\d+)-)?/);
    const index = match ? Number(match[1]) : -1;
    select(index, match?.[2] ? Number(match[2]) : index === active ? expanded : null);
    focusField(field);
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!canEdit || !dirty || saving) return;
    const problem = imprintError(draft);
    if (problem) return showProblem(problem.message, problem.field);
    setSaving(true);
    setNotice("");
    setError("");
    try {
      const response = await fetch("/api/kunye", {
        method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ imprint: draft, version }),
      });
      const data = await response.json();
      if (!response.ok) return showProblem(data.error || "Künye kaydedilemedi.", data.field);
      setContent(data.imprint);
      setSaved(data);
      setNotice("Künye yayımlandı.");
      try { window.localStorage.setItem("koza-imprint-version", data.version); } catch { /* Diğer sekmeler zamanlayıcıyla yenilenir. */ }
    } catch {
      setError("Kayıt doğrulanamadı. Değişiklikleriniz burada duruyor. Bağlantınızı kontrol edip yeniden deneyin.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="imprint-editor" onSubmit={submit} noValidate>
      <header className="imprint-tools">
        <div className="imprint-actions">
          <a href="/kurumsal/kunye" target="_blank" rel="noopener noreferrer">Sitede aç ↗</a>
          {canEdit && <button type="button" onClick={() => { setPreview(!preview); window.scrollTo({ top: 0 }); }} aria-pressed={preview}>
            {preview ? "Düzenlemeye dön" : "Önizle"}
          </button>}
          {canEdit && <button type="submit" className="imprint-publish" disabled={!dirty || saving}>
            {saving ? "Kaydediliyor…" : "Kaydet ve yayımla"}
          </button>}
        </div>
        {error ? <p role="alert">{error}</p> : <p role="status">{!canEdit ? "Salt okunur. Yönetici ve yayın yönetmeni düzenleyebilir."
          : notice || (dirty ? "Kaydedilmemiş değişiklikler var." : "Yayındaki sürüm")}</p>}
      </header>
      {preview || !canEdit ? (
        <div className="imprint-preview">
          <h2>{draft.title}</h2>
          <p>{draft.description}</p>
          <ImprintView imprint={draft} />
        </div>
      ) : (
        <div className="imprint-workspace">
          <div className="imprint-tree" role="group" aria-label="Künye bölümleri">
            <button type="button" aria-current={active === -1} onClick={() => select(-1)}>Sayfa başlığı ve açıklama</button>
            <h2>Bölümler</h2>
            {draft.sections.map((item, i) => (
              <button type="button" key={i} aria-current={active === i} onClick={() => select(i)}>
                <span>{String(i + 1).padStart(2, "0")}</span>
                <span>{item.title || "Yeni bölüm"}<small>{item.rows.length} alan</small></span>
              </button>
            ))}
            {canEdit && <button type="button" className="imprint-add" disabled={saving || draft.sections.length >= limits.sections} onClick={addSection}>+ Bölüm ekle</button>}
          </div>
          <fieldset disabled={saving || !canEdit} className="imprint-edit">
            {active === -1 ? <>
              <label>Sayfa başlığı<input id="title" required maxLength={limits.title} value={draft.title}
                onChange={e => edit(data => { data.title = e.target.value; })} /></label>
              <label>Sayfa açıklaması<textarea id="description" rows={3} maxLength={limits.description} value={draft.description}
                onChange={e => edit(data => { data.description = e.target.value; })} /></label>
            </> : <>
              <div className="imprint-line">
                <h2>{active + 1}. bölüm</h2>
                {canEdit && <OrderButtons name={`${active + 1}. bölümü`} index={active} count={draft.sections.length}
                  onMove={to => { edit(data => move(data.sections, active, to)); select(to, expanded); }}
                  onRemove={() => {
                    if (!window.confirm("Bu bölüm ve içindeki tüm alanlar silinsin mi?")) return;
                    edit(data => data.sections.splice(active, 1));
                    select(Math.max(0, active - 1));
                  }} />}
              </div>
              <label>Bölüm başlığı<input id={`${prefix}-title`} required maxLength={limits.title} value={section.title}
                onChange={e => edit(data => { data.sections[active].title = e.target.value; })} /></label>
              <label>Bölüm açıklaması (isteğe bağlı)<textarea id={`${prefix}-description`} rows={2} maxLength={limits.description} value={section.description}
                onChange={e => edit(data => { data.sections[active].description = e.target.value; })} /></label>
              {section.columns.map((column, i) => (
                <div className="imprint-line" key={i}>
                  <label>{i + 1}. ek sütun başlığı<input id={`${prefix}-column-${i}`} required maxLength={limits.title} value={column}
                    onChange={e => edit(data => { data.sections[active].columns[i] = e.target.value; })} /></label>
                  {canEdit && <button className="imprint-remove" type="button" onClick={() => {
                    if (!window.confirm("Bu sütun ve altındaki tüm değerler silinsin mi?")) return;
                    edit(data => {
                      data.sections[active].columns.splice(i, 1);
                      data.sections[active].rows.forEach(row => row.cells.splice(i, 1));
                    });
                  }}>Sütunu sil</button>}
                </div>
              ))}
              <div className="imprint-line">
                <h3>Alanlar</h3>
                <div className="imprint-actions">
                  <button type="button" disabled={section.columns.length >= limits.columns} onClick={() => {
                    edit(data => {
                      data.sections[active].columns.push("");
                      data.sections[active].rows.forEach(row => row.cells.push(""));
                    });
                    focusField(`${prefix}-column-${section.columns.length}`);
                  }}>+ Sütun ekle</button>
                  <button type="button" className="imprint-add" onClick={addRow} disabled={section.rows.length >= limits.rows}>+ Alan ekle</button>
                </div>
              </div>
              {section.rows.map((row, index) => {
                const id = `${prefix}-row-${index}`;
                const open = index === expanded;
                return <div key={index} className="imprint-row">
                  <button type="button" className="imprint-summary" aria-expanded={open} aria-controls={id}
                    onClick={() => setExpanded(open ? null : index)}>
                    <span>{row.label || "Yeni alan"}</span><small>{row.value || row.email || "Boş"}</small>
                    <span aria-hidden="true">{open ? "−" : "+"}</span>
                  </button>
                  <div className="imprint-fields" id={id} hidden={!open}>
                    <label>Alan adı<input id={`${id}-label`} required maxLength={limits.title} value={row.label}
                      onChange={e => edit(data => { data.sections[active].rows[index].label = e.target.value; })} /></label>
                    <label>Açıklama veya değer<textarea id={`${id}-value`} rows={2} maxLength={limits.value} value={row.value}
                      onChange={e => edit(data => { data.sections[active].rows[index].value = e.target.value; })} /></label>
                    <label className="imprint-check"><input type="checkbox" checked={row.phone}
                      onChange={e => edit(data => { data.sections[active].rows[index].phone = e.target.checked; })} />Telefon bağlantısı olarak göster</label>
                    <label>E-posta (isteğe bağlı)<input id={`${id}-email`} type="email" maxLength={limits.email} value={row.email}
                      onChange={e => edit(data => { data.sections[active].rows[index].email = e.target.value; })} /></label>
                    {section.columns.map((column, i) => (
                      <label key={i}>{column || `${i + 1}. ek sütun`}<textarea rows={2} value={row.cells[i]} maxLength={limits.value}
                        onChange={e => edit(data => { data.sections[active].rows[index].cells[i] = e.target.value; })} /></label>
                    ))}
                    {canEdit && <div className="imprint-line">
                      {draft.sections.length > 1 && <label>Bölüme taşı
                        <select value={active} disabled={section.rows.length === 1} onChange={e => transferRow(index, Number(e.target.value))}>
                          {draft.sections.map((item, i) => <option key={i} value={i} disabled={i !== active && item.rows.length >= limits.rows}>{item.title || "Yeni bölüm"}</option>)}
                        </select>
                      </label>}
                      <OrderButtons name={`${index + 1}. alanı`} index={index} count={section.rows.length}
                        onMove={to => { edit(data => move(data.sections[active].rows, index, to)); setExpanded(to); focusField(`${prefix}-row-${to}-label`); }}
                        onRemove={() => {
                          if (!window.confirm("Bu alan silinsin mi?")) return;
                          edit(data => data.sections[active].rows.splice(index, 1));
                          setExpanded(null);
                        }} />
                    </div>}
                  </div>
                </div>;
              })}
            </>}
          </fieldset>
        </div>
      )}
    </form>
  );
}
