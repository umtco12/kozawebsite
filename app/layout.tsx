import type { Metadata } from "next";
import { headers } from 'next/headers';
import "./globals.css";
import { getSiteSettings } from '../db';
import { googleConfig } from '../db/google-model.mjs';
import { application, sdkUrl } from "./bildirt-subscription";
import { GoogleServices } from './google-services';
import { GoogleAdSenseHead } from './google-head';
import { googleBootstrapSource } from './google-consent.mjs';

const baseMetadata: Metadata = {
  metadataBase: new URL("https://www.kozatv.com.tr"),
  title: {
    default: "Koza TV | Konuşma Zamanı",
    template: "%s | Koza TV",
  },
  description:
    "Türkiye ve dünyadan son dakika haberleri, canlı yayın, ekonomi, spor, kültür-sanat ve güçlü köşe yazıları.",
  manifest: "/manifest.json?data=Bildirt",
  icons: {
    icon: [
      { url: "/koza-favicon-192.png", type: "image/png", sizes: "192x192" },
      { url: "/koza-favicon-48.png", type: "image/png", sizes: "48x48" },
      { url: "/favicon.ico", sizes: "any" },
    ],
    apple: [{ url: "/apple-touch-icon.png", type: "image/png", sizes: "180x180" }],
    shortcut: "/favicon.ico",
  },
  openGraph: {
    title: "Koza TV | Konuşma Zamanı",
    description:
      "Türkiye'nin gündemi, güvenilir haber ve güçlü yorumla Koza TV'de.",
    images: [{ url: "/og-v2.png", width: 1200, height: 630, alt: "Koza TV" }],
    locale: "tr_TR",
    siteName: "Koza TV",
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: "Koza TV | Konuşma Zamanı",
    description:
      "Türkiye'nin gündemi, güvenilir haber ve güçlü yorumla Koza TV'de.",
    images: ["/og-v2.png"],
  },
};
export function generateMetadata(): Metadata {
  const config = googleConfig(getSiteSettings());
  return { ...baseMetadata, verification: config.verification ? { google: config.verification } : {} };
}
export default async function RootLayout({children}:{children:React.ReactNode}) {
  const config = googleConfig(getSiteSettings());
  const requestHeaders = await headers();
  const hostname = (requestHeaders.get('x-forwarded-host') || requestHeaders.get('host') || '').split(',')[0].trim().split(':')[0];
  return <html lang="tr"><head>
    {hostname === "www.kozatv.com.tr" && <template id="bildirt-kurulum" dangerouslySetInnerHTML={{
      __html: `<script>var uygulamaid="${application}";</script><script src="${sdkUrl}"></script>`,
    }} />}
    <GoogleAdSenseHead config={config} hostname={hostname} bootstrap={googleBootstrapSource()} /></head><body>{children}<GoogleServices config={config} /></body></html>;
}
