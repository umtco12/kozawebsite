"use client";

import { usePathname } from 'next/navigation';
import { adSenseScriptUrl } from '../db/google-model.mjs';
import { isGoogleVisitorHost, isGoogleVisitorPath } from './google-consent.mjs';

type Props = {
  config: { publisherId: string; advertisingEnabled: boolean };
  hostname: string;
  bootstrap: string;
};

export function GoogleAdSenseHead({ config, hostname, bootstrap }: Props) {
  const pathname = usePathname() || '/';
  const enabled = config.publisherId && config.advertisingEnabled
    && isGoogleVisitorHost(hostname) && isGoogleVisitorPath(pathname);
  return <>
    {config.publisherId && <meta name="google-adsense-account" content={config.publisherId} />}
    {enabled && <>
      <script id="koza-google-bootstrap" dangerouslySetInnerHTML={{ __html: bootstrap }} />
      {/* Sunucuda izin sırası korunur; tarayıcıda React mevcut src'yi tekilleştirir. */}
      <script id="koza-adsense" async src={adSenseScriptUrl(config.publisherId)} crossOrigin="anonymous" onLoad={typeof window === 'undefined' ? () => undefined : undefined} />
    </>}
  </>;
}
