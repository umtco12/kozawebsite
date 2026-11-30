"use client";

import { useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { newsOrigin, subscribeToNews } from "./bildirt-subscription";

const snoozeKey = "koza.haberBildirimleri.ertelemeBitisi";
const threeDays = 3 * 24 * 60 * 60 * 1000;

function permission() {
  if (window.location.origin !== newsOrigin) return "off";
  if (!window.isSecureContext) return "unsupported";
  const appleMobile = /iPhone|iPad|iPod/.test(navigator.userAgent) ||
    (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  if (appleMobile && !(navigator as Navigator & { standalone?: boolean }).standalone &&
      !window.matchMedia("(display-mode: standalone)").matches) return "install";
  if (!window.Notification?.requestPermission ||
      !navigator.serviceWorker || !window.PushManager) return "unsupported";
  return window.Notification.permission;
}

function inviteHost() {
  const host = document.getElementById("haber-bildirim-daveti");
  if (!host) return null;
  try {
    const remaining = Number(localStorage.getItem(snoozeKey)) - Date.now();
    if (remaining > 0 && remaining <= threeDays) return null;
  } catch { /* Depolama engellense de kart kapatılabilir. */ }
  return host;
}

function onChange(refresh: () => void) {
  window.addEventListener("storage", refresh);
  window.addEventListener("focus", refresh);
  document.addEventListener("visibilitychange", refresh);
  return () => {
    window.removeEventListener("storage", refresh);
    window.removeEventListener("focus", refresh);
    document.removeEventListener("visibilitychange", refresh);
  };
}

function hasRegistration() {
  try { return Boolean(localStorage.getItem("Bildirt_token_id")); } catch { return false; }
}

export function NewsNotifications() {
  const current = useSyncExternalStore(onChange, permission, () => "off" as const);
  const host = useSyncExternalStore(onChange, inviteHost, () => null);
  const registered = useSyncExternalStore(onChange, hasRegistration, () => false);
  const [confirmed, setConfirmed] = useState(false);
  const [closed, setClosed] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const pending = useRef(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const subscribed = current === "granted" && (confirmed || registered);
  const showInvite = host && !closed && (answered || (!message &&
    (current === "install" || current === "default" || (current === "granted" && !subscribed))));
  if (current === "off") return null;

  function close() {
    if (host?.contains(document.activeElement)) host.focus({ preventScroll: true });
    setClosed(true);
    try { localStorage.setItem(snoozeKey, String(Date.now() + threeDays)); } catch { /* Bu sayfada kapalı kalır. */ }
  }

  async function activate() {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      let state = permission();
      if (state === "install") {
        setMessage("Safari’de Paylaş menüsünden “Ana Ekrana Ekle”yi seçin. Ana Ekran’daki Koza TV simgesine dokunun. Bir haberi açıp “Bildirimleri aç”a dokunun. iOS veya iPadOS 16.4 ve üzeri gerekir.");
        return;
      }
      if (state === "unsupported" || state === "off") {
        setMessage("Bu tarayıcıda haber bildirimleri kullanılamıyor.");
        return;
      }
      if (state === "default") {
        setMessage("Devam etmek için tarayıcınızın bildirim isteğinde “İzin ver”i seçin.");
        state = await window.Notification.requestPermission();
      }
      if (state === "denied") {
        setMessage("Bildirim izni kapalı. Bu sitenin tarayıcı ayarlarından açabilirsiniz.");
      } else if (state === "granted") {
        setMessage("Haber bildirimi aboneliğiniz doğrulanıyor…");
        await subscribeToNews();
        setConfirmed(true);
        setMessage("Haber bildirimleriniz açık. Dilediğiniz zaman tarayıcınızın site ayarlarından kapatabilirsiniz.");
      } else {
        setMessage("İzin verilmedi. Dilediğiniz zaman yeniden deneyebilirsiniz.");
      }
    } catch {
      setMessage("Aboneliğiniz doğrulanamadı. Lütfen tekrar deneyin.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return <>
    {showInvite && createPortal(
      <aside className="article-notification-invite" aria-labelledby="notification-invite-title">
        <span className="invite-logo" aria-hidden="true" />
        <div className="invite-content">
          <h2 id="notification-invite-title">{answered ? "Haber bildirimleri" : "Koza TV’den son dakika bildirimleri almak ister misiniz?"}</h2>
          {answered && <p role="status">{message}</p>}
          <div className="invite-actions">
            <button type="button" ref={closeButton} onClick={close}>{answered ? "Kapat" : "Şimdi değil"}</button>
            {(!answered || (!busy && !subscribed && current !== "denied" && current !== "install")) &&
              <button type="button" className="invite-primary" onClick={() => {
                closeButton.current?.focus({ preventScroll: true });
                setAnswered(true);
                void activate();
              }}>{answered ? "Tekrar dene" : current === "install" ? "Nasıl açılır?" : "Bildirimleri aç"}</button>}
          </div>
        </div>
      </aside>, host)}
    <div className="footer-notifications" id="haber-bildirimleri">
      <button type="button" onClick={activate} aria-disabled={busy}>
        {busy ? "İşlem sürüyor…" : subscribed ? "Haber bildirimleri açık" : "Haber bildirimlerini aç"}
      </button>
      <p role={showInvite && answered ? undefined : "status"}>{message}</p>
    </div>
  </>;
}
