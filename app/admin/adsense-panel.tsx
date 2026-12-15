"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { adSenseInputError, adSenseSnippet, parseAdSensePublisher } from "../../db/google-model.mjs";
import "./adsense-panel.css";

type AdSenseSettings = { googleAdSenseId: string; googleAdSenseEnabled: string };

export function AdSensePanel({ onDirtyChange }: { onDirtyChange: (dirty: boolean) => void }) {
  const [saved, setSaved] = useState<AdSenseSettings | null>(null);
  const [code, setCode] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState(false);
  const input = useRef<HTMLTextAreaElement>(null);

  function showSettings(settings: AdSenseSettings) {
    setSaved({ googleAdSenseId: settings.googleAdSenseId, googleAdSenseEnabled: settings.googleAdSenseEnabled });
    setCode(adSenseSnippet(settings.googleAdSenseId));
    setEnabled(settings.googleAdSenseEnabled === "1" && Boolean(settings.googleAdSenseId));
  }

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/settings", { cache: "no-store", signal: controller.signal });
        const data = await response.json();
        if (!response.ok) {
          setError(data.error || "AdSense ayarları okunamadı.");
          return;
        }
        showSettings(data.settings);
      } catch {
        if (!controller.signal.aborted) setError("AdSense ayarları alınamadı. Bağlantınızı kontrol edin.");
      }
    }
    void load();
    return () => controller.abort();
  }, [attempt]);

  const active = Boolean(saved?.googleAdSenseId) && saved?.googleAdSenseEnabled === "1";
  const dirty = Boolean(saved && (code !== adSenseSnippet(saved.googleAdSenseId) || enabled !== active));
  const publisher = parseAdSensePublisher(code);
  useEffect(() => {
    onDirtyChange(dirty);
    if (!dirty) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty, onDirtyChange]);

  function clearFeedback() {
    setError("");
    setSuccess(false);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!saved || !dirty || saving) return;
    clearFeedback();
    if (publisher === null || (enabled && !publisher)) {
      setError(publisher === null
        ? adSenseInputError
        : "Kodu etkinleştirmek için yayıncı kimliğini girin. Hesabı kaldırmak için önce reklam kodunu kapatın.");
      input.current?.focus();
      return;
    }
    setSaving(true);
    try {
      const response = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ googleAdSenseId: code, googleAdSenseEnabled: enabled, expectedAdSense: saved }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.fields?.googleAdSenseId || data.error || "AdSense ayarları kaydedilemedi.");
        if (data.fields?.googleAdSenseId) input.current?.focus();
        return;
      }
      showSettings(data.settings);
      setSuccess(true);
    } catch {
      setError("Kayıt doğrulanamadı. Bağlantınızı kontrol edip tekrar deneyin.");
    } finally {
      setSaving(false);
    }
  }

  if (!saved) {
    if (!error) return <p role="status">AdSense ayarları yükleniyor…</p>;
    return <div className="system-status-error" role="alert">
      <p>{error}</p>
      <button type="button" onClick={() => { clearFeedback(); setAttempt(attempt + 1); }}>Yeniden dene</button>
    </div>;
  }

  return (
    <form className="publisher-form" onSubmit={submit}>
      <header>
        <div>
          <span>Kayıtlı yayıncı kimliği</span>
          <strong>{saved.googleAdSenseId || "Hesap bağlı değil"}</strong>
        </div>
        <span className="publisher-status" data-active={active}>{active ? "Kod açık" : "Kod kapalı"}</span>
      </header>
      <div className="publisher-fields">
        <label htmlFor="publisher-code">AdSense kodu veya yayıncı kimliği</label>
        <p id="publisher-hint">Google’dan aldığınız kodun tamamını ya da <code>ca-pub-</code> ile başlayan kimliği yapıştırın.</p>
        <textarea id="publisher-code" ref={input} value={code} rows={4} spellCheck={false}
          autoCapitalize="none" autoComplete="off" readOnly={saving}
          aria-invalid={Boolean(error && (publisher === null || (enabled && !publisher)))} aria-describedby="publisher-hint publisher-feedback"
          onChange={(event) => { setCode(event.target.value); clearFeedback(); }} />
        <div aria-live="polite">
          {publisher && publisher !== saved.googleAdSenseId && <p>Yeni yayıncı <strong>{publisher}</strong></p>}
          {publisher === "" && !enabled && saved.googleAdSenseId && <p>Kaydettiğinizde yayıncı kimliği, doğrulama etiketi ve ads.txt kaydı kaldırılır.</p>}
        </div>
        <label className="publisher-toggle">
          <input type="checkbox" checked={enabled} disabled={saving}
            onChange={(event) => { setEnabled(event.target.checked); clearFeedback(); }} />
          AdSense reklam kodunu etkinleştir
        </label>
        <p>Kodu kapattığınızda doğrulama etiketi ve {saved.googleAdSenseId
          ? <a href="/ads.txt" target="_blank" rel="noopener noreferrer">ads.txt</a>
          : "ads.txt"} kaydı korunur.</p>
      </div>
      <div className="publisher-actions">
        <div id="publisher-feedback">
          {error && <p role="alert">{error}</p>}
          {success && <p role="status">AdSense ayarları kaydedildi.</p>}
        </div>
        <button type="submit" disabled={saving || !dirty}>{saving ? "Kaydediliyor…" : "AdSense ayarlarını kaydet"}</button>
      </div>
    </form>
  );
}
