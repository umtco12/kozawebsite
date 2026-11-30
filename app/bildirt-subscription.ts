// Bu değerler Bildirt panelinin ziyaretçilere verdiği herkese açık kurulum bilgileridir.
export const newsOrigin = "https://www.kozatv.com.tr";
export const application = "6c971dad-7294-4993-bc89-ddde1022ad67-7";
const cdn = "https://cdn2.bildirt.com";
export const sdkUrl = cdn + "/BildirtSDKfiles.js";

type Messaging = { getToken(): Promise<string> };
type BildirtWindow = Window & {
  uygulamaid?: string;
  firebase?: { apps: unknown[]; messaging(): Messaging };
  saveToken?: (token: string) => void;
};

let loading: Promise<void> | undefined;
let enrolling: Promise<void> | undefined;

function loadSdk(client: BildirtWindow) {
  if (loading) return loading;
  client.uygulamaid = application;
  loading = new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = sdkUrl;
    script.async = true;
    const timeout = window.setTimeout(fail, 12000);
    script.onload = () => { window.clearTimeout(timeout); resolve(); };
    script.onerror = fail;
    function fail() {
      window.clearTimeout(timeout);
      script.remove();
      loading = undefined;
      reject(new Error("Bildirt yüklenemedi."));
    }
    document.head.appendChild(script);
  });
  return loading;
}

const pause = (ms: number) => new Promise<void>(resolve => window.setTimeout(resolve, ms));

async function registered(token: string) {
  const lookup = new URL("/get_token.js", cdn);
  lookup.searchParams.set("ver", "21");
  lookup.searchParams.set("token", token);
  const response = await fetch(lookup, { cache: "no-store", credentials: "omit", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new Error("Abonelik kontrol edilemedi.");
  const body = (await response.text()).trim();
  // Bildirt kayıtlı olmayan bir anahtar için gövdesiz HTTP 200 döndürür.
  const id = body && JSON.parse(body)?.t_id;
  if (!id) return false;
  try { localStorage.setItem("Bildirt_token_id", String(id)); } catch { /* Bu oturumda yine kayıtlıdır. */ }
  return true;
}

function localRegistration() {
  try { return localStorage.getItem("Bildirt_token_id"); } catch { return null; }
}

async function enroll(client: BildirtWindow) {
  await loadSdk(client);
  // SDK, uygulamanın Firebase ayarlarını kendi CDN'inden asenkron olarak alır.
  for (let attempt = 0; !client.firebase?.apps.length && attempt < 60; attempt++) await pause(150);
  if (!client.firebase?.apps.length || !client.saveToken || Notification.permission !== "granted") {
    throw new Error("Bildirt hazır değil.");
  }
  let timeout = 0;
  const token = await Promise.race([
    client.firebase.messaging().getToken(),
    new Promise<never>((_, reject) => {
      timeout = window.setTimeout(() => reject(new Error("Tarayıcı bildirim servisine ulaşılamadı.")), 20000);
    }),
  ]).finally(() => window.clearTimeout(timeout));
  if (!token) throw new Error("Bildirim anahtarı alınamadı.");
  if (await registered(token)) return;
  // İzin, SDK yüklenmeden önce alındığı için yeni anahtarı SDK'nın kayıt yoluna ilet.
  const previous = localRegistration();
  client.saveToken(token);
  for (const delay of [400, 800, 1600, 2400, 3500]) {
    await pause(delay);
    const saved = localRegistration();
    if ((saved && saved !== previous) || await registered(token)) return;
  }
  throw new Error("Bildirt aboneliği doğrulanamadı.");
}

export function subscribeToNews() {
  if (window.location.origin !== newsOrigin || Notification.permission !== "granted") {
    return Promise.reject(new Error("Abonelik için canlı sitede bildirim izni gerekir."));
  }
  if (!enrolling) {
    enrolling = enroll(window).finally(() => { enrolling = undefined; });
  }
  return enrolling;
}
