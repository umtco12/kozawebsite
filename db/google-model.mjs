/* Herkese açık yayın/ölçüm kimlikleri; parola veya API anahtarı değildir. */
export const googleDefaults = {
  googleTagManagerId: 'GTM-5D3KDTPX',
  googleAnalyticsId: 'G-Q5S8DTCR9N',
  googleSearchConsoleToken: 'SZkV7s3VUP_26-a4os2Jn5i9bXNoDGnjmDI_i40iAJ8',
  googleAdSenseId: 'ca-pub-8257810988134211',
  googleAdSenseEnabled: '1',
};
export const googlePatterns = {
  googleTagManagerId: /^GTM-[A-Z0-9]{4,20}$/,
  googleAnalyticsId: /^G-[A-Z0-9]{4,20}$/,
  googleSearchConsoleToken: /^[A-Za-z0-9_-]{20,200}$/,
  googleAdSenseId: /^ca-pub-\d{16}$/,
};

const adSenseSource = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=';
export const adSenseKeys = ['googleAdSenseId', 'googleAdSenseEnabled'];
export const adSenseInputError = 'Google AdSense kodunun tamamını veya ca-pub- ile başlayan 16 haneli yayıncı kimliğini girin.';

export function adSenseScriptUrl(publisherId) {
  return adSenseSource + publisherId;
}

export function adSenseSnippet(publisherId) {
  if (!googlePatterns.googleAdSenseId.test(publisherId)) return '';
  return '<script async src="' + adSenseScriptUrl(publisherId) + '"\n    crossorigin="anonymous"></script>';
}

// Boş metin hesabı kaldırır. Geçersiz girişte null döner, hiçbir HTML saklanmaz.
export function parseAdSensePublisher(input) {
  if (typeof input !== 'string' || input.length > 1024) return null;
  const value = input.trim();
  if (!value || googlePatterns.googleAdSenseId.test(value)) return value;

  // Mesajdan kopyalanan kodda Markdown kaçışları ve kodlanmış boşluk bulunabilir.
  const markup = value.replace(/\\(?=<|:|\r?\n)/g, '').replace(/&#(?:x20|32);/gi, ' ');
  const tag = markup.match(/^<script(\s+[^<>]*)>\s*<\/script>$/i);
  if (!tag) return null;

  const attributes = new Map();
  let remaining = tag[1].trimEnd();
  while (remaining) {
    const match = remaining.match(/^\s+(async|src|crossorigin|id)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/i);
    if (!match) return null;
    const name = match[1].toLowerCase();
    if (attributes.has(name)) return null;
    attributes.set(name, match[2] ?? match[3] ?? '');
    remaining = remaining.slice(match[0].length);
  }
  if (attributes.has('id') && attributes.get('id') !== 'koza-adsense') return null;
  if (!['', 'async'].includes(attributes.get('async')) || attributes.get('crossorigin') !== 'anonymous') return null;
  const source = attributes.get('src');
  if (!source?.startsWith(adSenseSource)) return null;
  const publisherId = source.slice(adSenseSource.length);
  return googlePatterns.googleAdSenseId.test(publisherId) ? publisherId : null;
}

export function googleConfig(settings) {
  const valid = key => googlePatterns[key].test(String(settings?.[key] ?? '')) ? settings[key] : '';
  return { gtmId: valid('googleTagManagerId'), analyticsId: valid('googleAnalyticsId'), verification: valid('googleSearchConsoleToken'), publisherId: valid('googleAdSenseId'), advertisingEnabled: settings?.googleAdSenseEnabled === '1' };
}
