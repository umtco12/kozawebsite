"use client";

import { useEffect, useState, type ReactNode } from "react";
import type { Imprint, ImprintSnapshot } from "../../db/imprint-model";
import { ImprintView } from "../imprint-view";

export function LiveImprint({ initial, children }: { initial: Imprint; children: ReactNode }) {
  const [imprint, setImprint] = useState(initial);
  useEffect(() => {
    let version = "";
    let pending: AbortController | undefined;
    async function refresh() {
      if (document.hidden || pending) return;
      pending = new AbortController();
      try {
        const response = await fetch(`/api/kunye?version=${version}`, { cache: "no-store", signal: pending.signal });
        if (response.status !== 200) return;
        const data: ImprintSnapshot = await response.json();
        if (pending.signal.aborted || !data.version || !data.imprint) return;
        version = data.version;
        setImprint(data.imprint);
      } catch { /* Bağlantı kesilirse son başarılı içerik ekranda kalır. */ }
      finally { pending = undefined; }
    }
    const onStorage = (event: StorageEvent) => {
      if (event.key === "koza-imprint-version") void refresh();
    };
    const interval = window.setInterval(refresh, 5000);
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    window.addEventListener("storage", onStorage);
    return () => {
      window.clearInterval(interval);
      pending?.abort();
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return <>
    <section className="category-hero imprint-hero">
      <div className="wrap">
        <span>KURUMSAL</span>
        <h1>{imprint.title}</h1>
        {imprint.description && <p>{imprint.description}</p>}
      </div>
    </section>
    <div className="wrap static-layout">
      <ImprintView imprint={imprint} />
      {children}
    </div>
  </>;
}
