import { JSDOM } from "jsdom";
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, readFile, readdir, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import test, { after, before } from "node:test";
import Database from "better-sqlite3";
import { unzipSync } from "fflate";
import sharp from "sharp";
import {
  defaultContent,
  isValidContentUpdate,
  mergeContentRows,
} from "../app/api/content/content-model.mjs";
import { markHeadingSelection, plainBodyToBlocks, promoteBlockSelectionToHeading, slugify, validateArticleInput } from "../db/article-model.mjs";
import { hashPassword, validatePassword, verifyPassword } from "../db/auth-model.mjs";
import { DEMO_ARTICLE_SLUGS, shouldSeedDemoContent } from "../db/demo-content-model.mjs";
import { defaultSettings, normalizePath, officialSocialAccounts, parseLiveSource, parseRedirectInventory, normalizeSchedule, validateRedirect, validateSettings } from "../db/settings-model.mjs";
import { extractBodyBlocks, isAllowedSource, legacyPath, mapLegacyArticle, parseHomepageEntries, parseSitemapEntries, parseSitemapLocations, slugFromLegacyUrl } from "../db/import-model.mjs";
import { selectHomepageLeads } from "../db/homepage-model.mjs";
import { HOMEPAGE_ORDER_REPAIR_KEY, homepagePlacementLimits, normalizeHomepagePlacementLimits, promoteHomepageArticle, repairUnrankedSliderArticles, syncLegacyHomepagePlacements, validateHomepageLayout } from "../db/homepage-order.mjs";
import { ensureHomepageLatestSchema, homepageLatestOrderSql, moveHomepageArticlesToLatest, recordHomepageLatestEntries } from "../db/homepage-latest.mjs";
import { displaySpot, displayTitle } from "../db/title-model.mjs";
import { hasCompleteMarketRates, parseMynetMarketPayload, preferCompleteMarketSnapshot } from "../app/api/piyasa/market-model.mjs";
import { agencyUpdateDecision, applyCategoryMap, buildAgencyHeaders, normalizeAgencyPayload, renderAgencyDisclaimer, validateAgencySource } from "../db/agency-model.mjs";
import { canAccessArticle, canEditArticle, canManageAgencyMetadata, canPublish, canWriteStatus } from "../db/editorial-permissions.mjs";
import { adPlacements, advertisementState, validateAdvertisement } from "../db/ad-model.mjs";
import { ensureAdvertisementSchema } from "../db/ad-schema.mjs";
import { formSignature, istanbulInputTimestamp, istanbulInputValue, toggleConfirmation } from "../app/admin/ad-form-model.mjs";
import { homepageLayoutSignature, moveHomepageLayoutCard } from "../app/admin/homepage-layout-model.mjs";
import { extractGalleryImages, selectHomepagePhotoGalleries, selectPhotoGalleries } from "../db/photo-gallery-model.mjs";
import { createBreakingRefresh, BREAKING_REFRESH_MS, BREAKING_ROTATION_MS } from "../app/breaking-news-refresh.mjs";
import { nextBreakingId, reconcileBreakingId } from "../app/breaking-ticker-model.mjs";
import { BREAKING_LABEL_TTL_MS, isActiveBreaking, isBreakingItems, toBreakingItems } from "../db/breaking-feed-model.mjs";
import { createYouTubeFeedLoader, KOZA_YOUTUBE_FEED_URL, parseYouTubeFeed, YOUTUBE_REFRESH_MS, YOUTUBE_STALE_MS } from "../db/youtube-feed.mjs";
import { evaluateSystemStatus } from "../db/system-status.mjs";
import { responsiveImageAttributes } from "../app/responsive-image-model.mjs";

const projectRoot = new URL("../", import.meta.url);
const execFileAsync = promisify(execFile);
process.env.KOZA_DB_PATH = join(
  tmpdir(),
  `koza-content-test-${process.pid}-${Date.now()}.sqlite`,
);
process.env.KOZA_MEDIA_PATH = join(
  tmpdir(),
  `koza-media-test-${process.pid}-${Date.now()}`,
);
process.env.KOZA_MARKET_CACHE_PATH = join(
  tmpdir(),
  `koza-market-test-${process.pid}-${Date.now()}.json`,
);
process.env.KOZA_MEDIA_QUOTA_BYTES = String(10 * 1024 * 1024);
process.env.KOZA_BOOTSTRAP_ADMIN_EMAIL = "admin@koza.test";
process.env.KOZA_BOOTSTRAP_ADMIN_PASSWORD = "Koza!Test2026Secure";
process.env.KOZA_BOOTSTRAP_ADMIN_NAME = "Koza Test Yöneticisi";
process.env.KOZA_BOOTSTRAP_ADMIN_FORCE_CHANGE = "0";
process.env.KOZA_ENABLE_DEMO_CONTENT = "1";
process.env.KOZA_AGENCY_TEST_TOKEN = "test-gizli-ajans-anahtari";
const port = 32000 + (process.pid % 10000);
const baseUrl = `http://127.0.0.1:${port}`;
let productionServer;
let adminCookie = "";
let testAgencySourceId = 0;
let testAgencyArticleId = 0;
let testAgencyArticleSlug = "";

before(async () => {
  // Mevcut kurulumda panelden saklanmış eski kimlik de yeni sürümle taşınmalı.
  const previousSettings = new Database(process.env.KOZA_DB_PATH);
  previousSettings.exec("CREATE TABLE site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '')");
  previousSettings.prepare("INSERT INTO site_settings(key,value,updated_at,updated_by) VALUES('googleAdSenseId',?,1,'Yönetici')").run('ca-pub-7808964787779354');
  previousSettings.close();
  productionServer = spawn(
    process.execPath,
    ["--import", new URL("./fixtures/youtube-fetch.mjs", import.meta.url).href, new URL("../dist/standalone/server.js", import.meta.url).pathname],
    {
      cwd: new URL("../dist/standalone/", import.meta.url),
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let lastError;
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      const response = await fetch(`${baseUrl}/`);
      if (response.ok) {
        const login = await fetch(`${baseUrl}/api/auth/login`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: process.env.KOZA_BOOTSTRAP_ADMIN_EMAIL, password: process.env.KOZA_BOOTSTRAP_ADMIN_PASSWORD }) });
        assert.equal(login.status, 200);
        adminCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
        assert.ok(adminCookie.startsWith("koza_admin_session="));
        return;
      }
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  throw new Error(`Üretim sunucusu başlamadı: ${lastError}`);
});

after(() => {
  productionServer?.kill("SIGTERM");
});

function request(path, init = {}) {
  const headers = new Headers(init.headers);
  if (adminCookie && !headers.has("cookie")) headers.set("cookie", adminCookie);
  return fetch(`${baseUrl}${path}`, { ...init, headers });
}

function anonymousRequest(path, init = {}) { return fetch(`${baseUrl}${path}`, init); }

test('Google sahiplik meta etiketleri, gerçek ads.txt ve güvenli yönetim ayarları', async (t) => {
  const original = (await (await request('/api/settings')).json()).settings;
  const keys = ['googleTagManagerId', 'googleAnalyticsId', 'googleSearchConsoleToken', 'googleAdSenseId', 'googleAdSenseEnabled'];
  t.after(async () => { await request('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(keys.map(key => [key, original[key]]))) }); });
  const html = await (await anonymousRequest('/')).text();
  assert.match(html, /<meta name="google-site-verification" content="SZkV7s3VUP_26-a4os2Jn5i9bXNoDGnjmDI_i40iAJ8"/);
  assert.match(html, /<meta name="google-adsense-account" content="ca-pub-8257810988134211"/);
  assert.doesNotMatch(html, /ca-pub-7808964787779354/);
  assert.doesNotMatch(html, /<script[^>]+src="https:\/\/(www\.googletagmanager\.com|pagead2\.googlesyndication\.com)/, 'Google scriptleri SSR sırasında rıza dışında indirilmemeli');
  assert.doesNotMatch(html, /<iframe[^>]+googletagmanager/, 'Noscript iframe rıza sınırını aşmamalı');
  const ads = await anonymousRequest('/ads.txt');
  assert.equal(ads.status, 200);
  assert.match(ads.headers.get('content-type'), /text\/plain/);
  assert.equal(await ads.text(), 'google.com, pub-8257810988134211, DIRECT, f08c47fec0942fa0\n');
  const patch = { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ googleTagManagerId: '<script>bad</script>', googleAdSenseId: 'ca-pub-1' }) };
  assert.equal((await anonymousRequest('/api/settings', patch)).status, 401);
  const invalid = await request('/api/settings', patch);
  assert.equal(invalid.status, 400);
  assert.ok((await invalid.json()).fields.googleAdSenseId);
  const viewer = await createRoleSession('viewer', 'GoogleReadOnly');
  assert.equal((await anonymousRequest('/api/settings', { ...patch, headers: { ...patch.headers, cookie: viewer.cookie } })).status, 403);
  const changed = await request('/api/settings', { ...patch, body: JSON.stringify({ googleSearchConsoleToken: 'test_verified_123456789012345', googleAdSenseId: '', googleTagManagerId: '' }) });
  assert.equal(changed.status, 200);
  assert.match(await (await anonymousRequest('/')).text(), /name="google-site-verification" content="test_verified_123456789012345"/);
  assert.equal((await anonymousRequest('/ads.txt')).status, 404);
});

test('AdSense doğrulama kodu Google tarayıcısına ilk HTML head içinde tek kez sunulur', async (t) => {
  const original = (await (await request('/api/settings')).json()).settings;
  t.after(async () => { await request('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ googleAdSenseEnabled: original.googleAdSenseEnabled }) }); });
  for (const agent of ['Mozilla/5.0', 'Mediapartners-Google', 'Google-Display-Ads-Bot']) {
    const response = await anonymousRequest('/', { headers: { 'x-forwarded-host': 'www.kozatv.com.tr', 'user-agent': agent } });
    assert.equal(response.status, 200);
    const html = await response.text();
    const head = html.match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
    assert.match(head, /<meta name="google-adsense-account" content="ca-pub-8257810988134211"/);
    const scripts = head.match(/<script\b[^>]*src="https:\/\/pagead2\.googlesyndication\.com\/pagead\/js\/adsbygoogle\.js\?client=ca-pub-8257810988134211"[^>]*><\/script>/g) ?? [];
    assert.equal(scripts.length, 1, agent);
    assert.match(scripts[0], /\basync(?:="")?/);
    assert.match(scripts[0], /crossorigin="anonymous"/i);
    assert.ok(head.indexOf('id="koza-google-bootstrap"') < head.indexOf('src="https://pagead2.googlesyndication.com/'), 'İzin başlangıcı reklam scriptinden önce olmalı');
    const bootstrap = head.match(/<script id="koza-google-bootstrap">([\s\S]*?)<\/script>/)?.[1];
    assert.ok(bootstrap);
    const { runInNewContext } = await import('node:vm');
    const window = { localStorage: { getItem: () => null } }, document = { cookie: '' };
    runInNewContext(bootstrap, { window, document });
    assert.equal(window.dataLayer[0][2].ad_storage, 'denied');
    assert.equal(window.adsbygoogle.requestNonPersonalizedAds, 1);
  }
  for (const path of ['/admin/giris', '/']) {
    const html = await (await anonymousRequest(path, { headers: { 'x-forwarded-host': path.startsWith('/admin') ? 'www.kozatv.com.tr' : '127.0.0.1' } })).text();
    assert.doesNotMatch(html, /<script[^>]+src="https:\/\/pagead2\.googlesyndication\.com/);
  }
  await request('/api/settings', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ googleAdSenseEnabled: '0' }) });
  const disabled = await (await anonymousRequest('/', { headers: { 'x-forwarded-host': 'www.kozatv.com.tr' } })).text();
  assert.doesNotMatch(disabled, /<script[^>]+src="https:\/\/pagead2\.googlesyndication\.com/);
});

test('AdSense paneli yalnız yöneticiye açıktır ve tek kayıtla script, meta ve ads.txt güncellenir', async (t) => {
  const load = async () => (await (await request('/api/settings')).json()).settings;
  const { settings: original, fields } = await (await request('/api/settings')).json();
  assert.ok(!fields.some(field => field.key.startsWith('googleAdSense')), 'Genel form AdSense ayarlarını yeniden göndermemeli');
  const patch = (values, cookie = adminCookie) => anonymousRequest('/api/settings', {
    method: 'PATCH', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(values),
  });
  t.after(async () => {
    await patch({ googleAdSenseId: original.googleAdSenseId, googleAdSenseEnabled: original.googleAdSenseEnabled });
  });
  const publisher = 'ca-pub-1234567890123456';
  const source = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' + publisher;
  const code = '<script async src="' + source + '" crossorigin="anonymous"></script>';
  const expectedAdSense = { googleAdSenseId: original.googleAdSenseId, googleAdSenseEnabled: original.googleAdSenseEnabled };
  const change = { googleAdSenseId: code, googleAdSenseEnabled: true, expectedAdSense };
  const head = async () => {
    const page = await anonymousRequest('/', { headers: { 'x-forwarded-host': 'www.kozatv.com.tr' } });
    return (await page.text()).match(/<head\b[^>]*>([\s\S]*?)<\/head>/i)?.[1] ?? '';
  };
  assert.match(await (await request('/admin')).text(), /Google AdSense/);
  assert.equal((await patch(change, '')).status, 401);
  for (const role of ['publisher', 'editor', 'reporter', 'viewer']) {
    const { cookie } = await createRoleSession(role, 'AdSense' + role);
    const panel = await anonymousRequest('/admin', { headers: { cookie } });
    assert.doesNotMatch(await panel.text(), /Google AdSense/);
    assert.equal((await patch(change, cookie)).status, 403, role);
    assert.equal((await patch({ googleAdSenseId: publisher }, cookie)).status, 403, role);
    assert.equal((await patch({ googleAdSenseEnabled: false }, cookie)).status, 403, role);
    if (role === 'publisher') assert.equal((await patch({ siteMotto: original.siteMotto }, cookie)).status, 200);
  }
  assert.equal((await patch({ googleAdSenseId: code + '<script></script>', googleAdSenseEnabled: false })).status, 400);
  assert.deepEqual(await load(), original);
  const saved = await patch(change);
  assert.equal(saved.status, 200);
  assert.deepEqual(await load(), { ...original, googleAdSenseId: publisher, googleAdSenseEnabled: '1' });
  const enabled = await head();
  assert.equal(enabled.split('src="' + source + '"').length - 1, 1);
  assert.ok(enabled.includes('name="google-adsense-account" content="' + publisher + '"'));
  assert.ok(!enabled.includes(original.googleAdSenseId));
  const ads = 'google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0\n';
  const published = await anonymousRequest('/ads.txt');
  assert.equal(await published.text(), ads);
  assert.match(published.headers.get('cache-control') ?? '', /\bno-(?:cache|store)\b/, 'Tarayıcı eski yayıncıyı yeniden göstermemeli');
  assert.equal((await patch({ googleAdSenseEnabled: false })).status, 200);
  const stale = await patch({
    googleAdSenseId: original.googleAdSenseId, googleAdSenseEnabled: true,
    expectedAdSense: { googleAdSenseId: publisher, googleAdSenseEnabled: '1' },
  });
  assert.equal(stale.status, 409, 'Eski ekran kodu yeniden etkinleştirmemeli veya yayıncıyı değiştirmemeli');
  const disabled = await head();
  assert.ok(!disabled.includes(source));
  assert.ok(disabled.includes('name="google-adsense-account" content="' + publisher + '"'));
  assert.equal(await (await anonymousRequest('/ads.txt')).text(), ads);
  assert.equal((await patch({ googleAdSenseId: '', googleAdSenseEnabled: false })).status, 200);
  assert.doesNotMatch(await head(), /google-adsense-account/);
  const removed = await anonymousRequest('/ads.txt');
  assert.equal(removed.status, 404);
  assert.match(removed.headers.get('cache-control') ?? '', /\bno-(?:cache|store)\b/, 'Hesap yeniden eklendiğinde eski 404 yanıtı kullanılmamalı');
  assert.equal((await patch({ googleAdSenseEnabled: true })).status, 400);
});

async function createRoleSession(role, label) {
  const email = `${label}-${process.pid}@koza.test`;
  const temporaryPassword = `Koza!${label}2026Temp`;
  const nextPassword = `Koza!${label}2026Kalici`;
  const created = await request("/api/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fullName: `${label} Test Kullanıcısı`, email, role, password: temporaryPassword }) });
  assert.equal(created.status, 201);
  const user = (await created.json()).user;
  const login = await anonymousRequest("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: temporaryPassword }) });
  const temporaryCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const changed = await anonymousRequest("/api/auth/password", { method: "POST", headers: { "content-type": "application/json", cookie: temporaryCookie }, body: JSON.stringify({ currentPassword: temporaryPassword, nextPassword }) });
  assert.equal(changed.status, 200);
  const relogin = await anonymousRequest("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: nextPassword }) });
  assert.equal(relogin.status, 200);
  return { user, cookie: relogin.headers.get("set-cookie")?.split(";")[0] ?? "" };
}

async function notFoundHtml(path) {
  const response = await request(path, { headers: { accept: "text/html" } });
  assert.equal(response.status, 404, `${path} 404 dönmeli`);
  return response.text();
}

async function html(path) {
  const response = await request(path, {
    headers: { accept: "text/html" },
  });
  assert.equal(response.status, 200, `${path} 200 dönmeli`);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^text\/html\b/i,
    `${path} HTML dönmeli`,
  );
  return response.text();
}

function primaryArticleHtml(page) {
  return page.split('<section class="continuous-reading"')[0];
}

test("Bildirt kurulumu canlı alanında pasif şablonda durur, worker ve tek manifest kökten sunulur", async () => {
  const path = "/haber/turkiyenin-gundemi-koza-tv-haber-merkezinde";
  const article = await (await anonymousRequest(path, { headers: { "x-forwarded-host": "www.kozatv.com.tr" } })).text();
  const doc = new JSDOM(article).window.document;
  const setup = doc.querySelector("head template#bildirt-kurulum");
  assert.ok(setup);
  assert.equal(setup.content.querySelector("script[src]").src, "https://cdn2.bildirt.com/BildirtSDKfiles.js");
  assert.equal(doc.querySelectorAll('script[src*="cdn2.bildirt.com"]').length, 0);
  assert.equal(doc.querySelectorAll('link[rel="manifest"]').length, 1);
  assert.equal(doc.querySelector('link[rel="manifest"]').getAttribute("href"), "/manifest.json?data=Bildirt");
  assert.equal(doc.querySelectorAll("#haber-bildirim-daveti").length, 1);
  const home = new JSDOM(await html("/")).window.document;
  assert.equal(home.querySelectorAll("#haber-bildirim-daveti").length, 1, "Ana sayfada tek bildirim daveti olmalı");
  assert.doesNotMatch(await html("/kategori/gundem"), /id="haber-bildirim-daveti"/);
  const manifest = await anonymousRequest("/manifest.json?data=Bildirt");
  assert.equal(manifest.status, 200);
  assert.equal((await manifest.json()).gcm_sender_id, "103953800507");
  const worker = await anonymousRequest("/BildirtSDK-sw.js");
  assert.equal(worker.status, 200);
  assert.match(await worker.text(), /importScripts\('https:\/\/cdn2\.bildirt\.com\/BildirtSDK-sw\.js'\)/);
});

test("ana sayfa Koza TV haber deneyimini sunar", async () => {
  const body = await html("/");

  assert.match(body, /<html lang="tr">/i);
  assert.match(body, /<title>Koza TV \| Son Dakika Haberleri ve Canlı Yayın<\/title>/i);
  assert.match(body, /SON DAKİKA/);
  assert.match(body, /Öne Çıkanlar/);
  assert.match(body, /Gündem/);
  assert.doesNotMatch(body, /class="home-flow-lower"/, "Günün Akışı şimdilik ana sayfada gösterilmemeli");
  assert.doesNotMatch(body, /class="writers-showcase"/, "Köşe Yazarları vitrini şimdilik ana sayfada gösterilmemeli");
  assert.match(body, /href="\/haber\/turkiyenin-gundemi-koza-tv-haber-merkezinde"/);
  assert.match(body, /href="\/canli"/);
  assert.match(body, /href="\/kategori\/ekonomi"/);
  assert.match(body, /href="\/son-dakika"/, "Son Dakika menüsü gerçek sayfaya gitmeli");
  const mainNav = body.match(/<nav class="nav"[\s\S]*?<\/nav>/)?.[0] ?? "";
  const upperBar = body.match(/<div class="topbar">[\s\S]*?<\/div>\s*<\/div>/)?.[0] ?? "";
  assert.doesNotMatch(mainNav, /href="\/(?:foto-galeri|videolar)"/, "Foto Galeri ve Video Merkezi ana menüde gösterilmemeli");
  const mobileSource = await readFile(new URL("../app/site-client.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(mobileSource.match(/const mobileLinks = .*;/)?.[0] ?? "", /foto-galeri|videolar/, "Mobil menüde de bu bağlantılar gösterilmemeli");
  assert.doesNotMatch(mainNav, />Video<\/a>|>Videolar<\/a>|>Yazarlar<\/a>/, "Üst menüde eski Video, Videolar ve Yazarlar bağlantıları kalmamalı");
  assert.doesNotMatch(upperBar, /href="\/yazarlar"/, "İnce üst bantta Yazarlar bağlantısı kalmamalı");
  assert.match(body, /href="\/kurumsal\/iletisim"/, "İletişim alt bölümde bağlantı olmalı");
  assert.match(body, /href="\/kurumsal\/kvkk"/);
  assert.match(body, /aria-label="Haberlerde ara"/, "Menüde çalışan arama alanı olmalı");
  assert.doesNotMatch(body, /href="#gundem"/, "Ana sayfada boş çapa bağlantısı kalmamalı");
  assert.doesNotMatch(body, /Your site is taking shape|Building your site/i);
});

test("ana sayfanın SEO ve sosyal paylaşım etiketleri doğrudur", async () => {
  const body = await html("/");

  const description = body.match(/<meta name="description" content="([^"]+)"/i)?.[1] ?? "";
  assert.ok(description.length >= 120 && description.length <= 160, `Ana sayfa açıklaması 120–160 karakter olmalı; bulunan: ${description.length}`);
  assert.match(description, /son dakika haberleri/i);
  assert.match(body, /<link rel="canonical" href="https:\/\/www\.kozatv\.com\.tr\/"/i);
  assert.equal((body.match(/<link rel="canonical"/gi) ?? []).length, 1, "Ana sayfada tek kanonik adres bulunmalı");
  assert.match(body, /property="og:url" content="https:\/\/www\.kozatv\.com\.tr\/?"/i);
  assert.equal((body.match(/property="og:url"/gi) ?? []).length, 1, "Ana sayfada tek Open Graph URL bulunmalı");
  assert.match(body, /property="og:site_name" content="Koza TV"/i);
  assert.match(body, /property="og:locale" content="tr_TR"/i);
  assert.match(body, /<img src="\/koza-logo-temiz\.svg" alt="Koza TV — Konuşma Zamanı" width="411" height="164"/i, "Üst logo sayfa yerleşimini koruyacak doğal ölçüleri taşımalı");
  assert.match(body, /<img src="\/koza-logo-temiz\.svg" alt="Koza TV" width="411" height="164"/i, "Footer logosu sayfa yerleşimini koruyacak doğal ölçüleri taşımalı");
  assert.match(
    body,
    /property="og:image" content="https:\/\/www\.kozatv\.com\.tr\/og-v2\.png"/i,
  );
  assert.match(body, /name="twitter:card" content="summary_large_image"/i);
  assert.match(
    body,
    /name="twitter:image" content="https:\/\/www\.kozatv\.com\.tr\/og-v2\.png"/i,
  );
});

test("canlı yayın sayfası yayın bilgileri ve erişilebilir oynatma kontrolü içerir", async () => {
  const body = await html("/canli");

  assert.match(body, /Koza TV Canlı Yayın/);
  assert.match(body, /Yayın Akışı/);
  assert.match(body, /Ana Haber/, "Kurulum akışındaki program canlı yayın sayfasında listelenmeli");
  assert.match(body, /Seda Selek/, "Program listesinde sunucu adı da görünmeli");
  assert.match(body, /YAYIN KAYNAĞI TANIMLI DEĞİL/, "Kaynak tanımsızken sahte yayın gösterilmemeli");
  assert.match(body, /Türksat 3A/);
  assert.match(body, /Digitürk 614/);
  assert.match(body, /href="\/"/);
  assert.match(body, /href="\/son-dakika"/);
});

test("yazarlar sayfası yazar listesini ve ana sayfa dönüşünü sunar", async () => {
  const body = await html("/yazarlar");

  assert.match(body, /Yazarlar ve Servisler/);
  assert.match(body, /Koza TV Haber Merkezi/, "Yazar listesi veritabanı imzalarından üretilmeli");
  assert.match(body, /href="\/yazar\/koza-tv-ekonomi-servisi"/, "Her imza kendi arşiv sayfasına bağlanmalı");
  assert.match(body, /aktif imza/);
});

test("admin içerik merkezinin temel yayın araçları görünür", async () => {
  const body = await html("/admin");

  assert.match(body, /İÇERİK MERKEZİ/);
  assert.match(body, /Haber Masası/);
  assert.match(body, /Tüm Haberler/);
  assert.match(body, /Yeni Haber/);
  assert.match(body, /Kaynak Merkezi/);
  assert.match(body, /Kategoriler/);
  assert.match(body, /Medya Kütüphanesi/);
  assert.match(body, /AI HABER MASASI/);
  assert.match(body, /Koza Test Yöneticisi/);
  assert.match(body, /Kullanıcılar/);
  assert.match(body, /Yayın Stüdyosu/);
  assert.match(body, /Reklam Merkezi/);
  assert.match(body, /Ana Sayfa Düzeni/);
  const [adminPanel, workflowStudio, homepageLayout, globalStyles] = await Promise.all([
    readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/admin/workflow-studio.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/admin/homepage-layout.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
  ]);
  assert.match(adminPanel, /Kütüphanede ara/);
  assert.match(adminPanel, /Arşivde fotoğraf ara/);
  assert.match(adminPanel, /api\/media\?type=\$\{activeKind\}&q=/);
  assert.match(adminPanel, /Dosya adı, açıklama veya ajans/);
  assert.match(adminPanel, /Bilgisayardan video yükle/);
  assert.match(adminPanel, /Kütüphanede video ara/);
  assert.match(adminPanel, /openMediaPicker\("video"\)/);
  assert.match(adminPanel, /Video, haberde kapak fotoğrafının altında ve haber metninden önce gösterilir/);
  assert.match(adminPanel, /form\.spot\.length\}\/500/,
    "Yeni Haber editörü spotu 500 karaktere kadar saymalı");
  /* Spot düz metin kutusunda yazılıyor: tarayıcı 500 karakterde durduruyor, sunucu da sınırı uyguluyor. */
  assert.match(adminPanel, /\{form\.spot\.length\}\/500/, "Spot alanı karakter sayacını göstermeli");
  assert.match(adminPanel, /<textarea value=\{form\.spot\} maxLength=\{500\}/, "Spot alanı 500 karakterde durmalı");
  const uzunSpot = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    slug: "", title: "Cok uzun spotlu test haberi", spot: "x".repeat(501), body: "Spot sınırının sunucu tarafında da uygulandığını doğrulayan yeterince uzun haber metni.",
    category: "Teknoloji", status: "draft", heroImage: "/news/studio.jpg", imageAlt: "Test", videoUrl: "", author: "Test", sourceName: "Koza TV", sourceUrl: "", seoTitle: "", seoDescription: "", isBreaking: 0, isFeatured: 0, isHomepageGallery: 0, homepagePlacement: "latest", headlinePosition: "left-bottom",
  }) });
  assert.equal(uzunSpot.status, 400, "500 karakteri aşan spot sunucuda reddedilmeli");
  assert.match(adminPanel, /Hazır Son Dakika görselini kullan/);
  assert.match(adminPanel, /\/news\/son-dakika-1280x720\.png/);
  /* Ara başlık, video ve görsel artık zengin metin editörünün araç çubuğundan ekleniyor. */
  for (const kaynak of [adminPanel, workflowStudio]) assert.match(kaynak, /<RichEditor/, "İki haber ekranı da zengin metin editörünü kullanmalı");
  const richEditor = await readFile(new URL("../app/admin/rich-editor.tsx", import.meta.url), "utf8");
  assert.match(richEditor, /toggleHeading/, "Ara başlık zengin editörden yapılabilmeli");
  assert.match(richEditor, /setYoutubeVideo|openMedia\("video"\)/, "Video metnin istenen yerine eklenebilmeli");
  assert.match(richEditor, /insertMedia\("image"/, "Görsel metnin istenen yerine eklenebilmeli");
  assert.match(workflowStudio, /selected\.spot\.length\}\/500/, "Yayın Stüdyosu spot sınırını göstermeli");
  assert.doesNotMatch(workflowStudio, /Otomatik kaydedildi|setTimeout\(\(\) => void persist/, "Yayın Stüdyosu değişiklikleri kendiliğinden kaydetmemeli");
  assert.match(workflowStudio, /beforeunload/, "Kaydedilmemiş değişiklikler sayfadan çıkarken korunmalı");
  /* Yetkisi olmayan kullanıcı gövdeyi değiştiremez: editör iki ekranda da kilitli açılır. */
  for (const kaynak of [adminPanel, workflowStudio]) assert.match(kaynak, /<RichEditor value=\{[^}]*\} disabled=\{!canEdit\}/, "Zengin editör yetkisiz kullanıcıya kilitli açılmalı");
  assert.match(richEditor, /editable: !disabled/, "Kilitli editörde yazı yazılamamalı");
  assert.match(globalStyles, /\.article-body h2,\.continuous-body h2\{[^}]*margin:42px 0 18px[^}]*color:#0b1117[^}]*font-weight:900/, "Ara başlıklar yayında üst-alt boşluklu, siyah ve kalın olmalı");
  assert.match(globalStyles, /\.article-primary-video\{[^}]*width:min\(100%,720px\)[^}]*margin:28px auto/, "Ana haber videosu masaüstünde gereksiz büyümemeli");
  assert.match(globalStyles, /\.article-body>\.article-video-player,\.continuous-body>\.article-video-player\{[^}]*width:min\(100%,640px\)/, "Metin arasındaki video daha kompakt olmalı");
  assert.match(adminPanel, /<span>İşlem<\/span>/, "Haber arşivinde işlem sütunu açıkça adlandırılmalı");
  assert.match(
    adminPanel,
    /article\.status === "published" && <a className="published-article-link" href=\{`\/haber\/\$\{article\.slug\}`\} target="_blank" rel="noreferrer"/,
    "Yalnız yayındaki kayıtlar doğrudan ziyaretçi haberine bağlanmalı",
  );
  assert.match(adminPanel, /Habere git <span aria-hidden="true">↗<\/span>/);
  assert.match(adminPanel, /Düzenle <span aria-hidden="true">→<\/span>/);
  assert.match(homepageLayout, /Manşet · Slider/);
  assert.match(homepageLayout, /Manşet yanı/);
  assert.match(homepageLayout, /Manşet altı/);
  assert.match(homepageLayout, /Son Haberler/);
  assert.match(homepageLayout, /onPointerMove=\{pointerMove\}/, "Dokunarak taşıma desteği bulunmalı");
  assert.match(homepageLayout, /setPointerCapture/, "Fare ve parmak taşıması tutamaçtan başlamalı");
  assert.doesNotMatch(homepageLayout, /\sdraggable(?:\s|=)/, "Yerleşik HTML sürüklemesi Pointer Events ile çakışmamalı");
  assert.match(homepageLayout, /Düzeni kaydet/);
  assert.match(homepageLayout, /1\. Haberi tut/);
  assert.match(homepageLayout, /2\. Yerini seç/);
  assert.match(homepageLayout, /3\. Düzeni kaydet/);
  assert.match(homepageLayout, /Değişiklikleri geri al/, "Yanlış taşıma tek işlemle geri alınabilmeli");
  assert.match(homepageLayout, /placement !== "latest"/, "Son Haberler havuzunda gereksiz sıra düğmeleri gösterilmemeli");
  assert.match(homepageLayout, /Son Haberler'de başka yayın bulunmuyor\./, "Boş havuz yanlışlıkla arama hatası gibi anlatılmamalı");
  assert.match(homepageLayout, /beforeunload/, "Kaydedilmemiş ana sayfa düzeni çıkışta korunmalı");
  assert.doesNotMatch(homepageLayout, /setTimeout\([^)]*save|Otomatik kaydedildi/, "Ana sayfa düzeni kendiliğinden kaydedilmemeli");
  assert.match(globalStyles, /\.homepage-layout-zones\{[^}]*grid-template-columns:/, "Yerleşim alanları masaüstünde yan yana görünmeli");
  assert.match(globalStyles, /@media\(max-width:760px\)\{\.homepage-layout-manager/, "Yerleşim ekranının mobil düzeni olmalı");
  assert.match(globalStyles, /\.homepage-layout-status\{display:none\}/, "Mobilde kaydetme çubuğu içeriği gereksiz yere kapatmamalı");
  assert.match(
    await readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
    /media-search input,.media-library-search input\{height:44px;font-size:16px\}/,
    "Mobil fotoğraf araması okunur olmalı ve alan odağında yakınlaştırma tetiklememeli",
  );
  assert.doesNotMatch(
    adminPanel,
    /imageAlt: current\.imageAlt \|\| item\.altText/,
    "Yeni fotoğraf seçildiğinde önceki fotoğrafın açıklaması korunmamalı",
  );
  assert.match(await readFile(new URL("../app/admin/agency-sources.tsx", import.meta.url), "utf8"), /Ajans Akış Merkezi/);
  const advertisingCenter = await readFile(new URL("../app/admin/advertising-center.tsx", import.meta.url), "utf8");
  assert.match(advertisingCenter, /“REKLAM” etiketi otomatik eklenir ve kaldırılamaz/);
  assert.match(advertisingCenter, /pop-up, otomatik ses ve içeriği kapatan reklam/);
  assert.match(advertisingCenter, /Bilgisayardan yükle/);
  assert.match(advertisingCenter, /Kütüphaneden seç/);
  assert.match(advertisingCenter, /Türkiye saati/);
  assert.match(advertisingCenter, /aria-live="polite"/);
  assert.match(advertisingCenter, /aria-invalid=/);
  assert.match(advertisingCenter, /querySelector<HTMLElement>\("\[aria-invalid='true'\]"\)/);
  assert.match(advertisingCenter, /beforeunload/);
  assert.match(advertisingCenter, /Kaydedilmemiş değişiklikleriniz var/);
  assert.match(advertisingCenter, /Reklam ağı · henüz bağlı değil/);
  assert.match(advertisingCenter, /finally/);
});

test("reklam modeli sabit envanteri, güvenli bağlantıları ve tarih durumlarını doğrular", () => {
  assert.deepEqual(adPlacements.map((item) => item.key), ["site_top", "site_left_rail", "site_right_rail", "home_billboard", "section_inline", "article_sidebar"]);
  assert.deepEqual(
    adPlacements.filter((item) => ["home_billboard", "section_inline"].includes(item.key)).map(({ key, label, scope }) => ({ key, label, scope })),
    [
      { key: "home_billboard", label: "Ana sayfa manşet altında", scope: "Ana sayfa manşet altında" },
      { key: "section_inline", label: "Detay Haber Altı Reklam", scope: "Kategori, Son Dakika ve kesintisiz haber akışı" },
    ],
    "Reklam Merkezi kullanıcıya verilen yeni konum adlarını göstermeli",
  );
  const now = Date.now();
  const valid = validateAdvertisement({
    placement: "home_billboard", advertiser: "Koza TV", campaignName: "Kurumsal tanıtım",
    title: "Haberin merkezinde", description: "Koza TV kurum içi tanıtımı.", imageUrl: "/koza-logo.png",
    targetUrl: "/canli", ctaLabel: "Canlı izle", theme: "red", kind: "house", priority: 250,
    startsAt: now + 60_000, endsAt: now + 120_000, active: true,
  });
  assert.equal(valid.valid, true);
  assert.equal(valid.value.priority, 250);
  assert.equal(advertisementState(valid.value, now), "scheduled");
  assert.equal(advertisementState({ ...valid.value, startsAt: null, endsAt: now }, now), "expired", "Bitiş anında reklam yayından kalkmalı");
  assert.equal(advertisementState({ ...valid.value, active: 0 }, now), "paused");
  assert.equal(advertisementState({ ...valid.value, startsAt: null, endsAt: null }, now), "live");

  const unsafe = validateAdvertisement({ placement: "bilinmeyen", advertiser: "K", title: "X", imageUrl: "http://cdn.example.com/a.png", targetUrl: "javascript:alert(1)", startsAt: now + 10_000, endsAt: now });
  assert.equal(unsafe.valid, false);
  for (const field of ["placement", "advertiser", "title", "imageUrl", "targetUrl", "endsAt"]) assert.ok(unsafe.errors[field], `${field} reddedilmeli`);

  const escape = validateAdvertisement({ placement: "site_top", advertiser: "Koza TV", title: "Güvenli reklam", targetUrl: "/\\evil.example/path" });
  assert.equal(escape.valid, false, "Ters eğik çizgi ile origin kaçışı reddedilmeli");
  assert.ok(escape.errors.targetUrl);
  const credential = validateAdvertisement({ placement: "site_top", advertiser: "Koza TV", title: "Güvenli reklam", targetUrl: "https://user:pass@example.com/path" });
  assert.equal(credential.valid, false, "Kimlik bilgili dış adres reddedilmeli");
  for (const targetUrl of ["https://example.com/pa\\th", "https://example.com/satir\nyeni", "https://example.com/sekme\tyeni"]) {
    const unsafeExternal = validateAdvertisement({ placement: "site_top", advertiser: "Koza TV", title: "Güvenli reklam", targetUrl });
    assert.equal(unsafeExternal.valid, false, `Dış adresteki kaçış veya kontrol karakteri reddedilmeli: ${JSON.stringify(targetUrl)}`);
    assert.ok(unsafeExternal.errors.targetUrl);
  }

  for (const payload of [
    { priority: 1.5 }, { priority: "abc" }, { priority: 1000 }, { active: "false" },
    { theme: "purple" }, { kind: "unknown" }, { kind: "programmatic" }, { id: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    const result = validateAdvertisement({ placement: "site_top", advertiser: "Koza TV", title: "Doğrulama reklamı", ...payload });
    assert.equal(result.valid, false, `Hatalı alan sessizce düzeltilmemeli: ${JSON.stringify(payload)}`);
  }
  const missingTarget = validateAdvertisement({ placement: "site_top", advertiser: "Koza TV", title: "Hedefsiz buton", ctaLabel: "Detaylı bilgi" });
  assert.equal(missingTarget.valid, false);
  assert.ok(missingTarget.errors.targetUrl, "Buton metni hedef bağlantı gerektirmeli");
  const timezoneLess = validateAdvertisement({ placement: "site_top", advertiser: "Koza TV", title: "Saat testi", startsAt: "2026-08-31T12:00" });
  assert.equal(timezoneLess.valid, false, "Saat dilimsiz API tarihi sunucuda ayrıştırılmamalı");
  assert.ok(timezoneLess.errors.startsAt);
  const tooLong = validateAdvertisement({ placement: "site_top", advertiser: "A".repeat(101), title: "B".repeat(111), description: "C".repeat(261), ctaLabel: "D".repeat(31) });
  for (const field of ["advertiser", "title", "description", "ctaLabel"]) assert.ok(tooLong.errors[field], `${field} uzunluk sınırı uygulanmalı`);
});

test("eski dört alanlı reklam tablosu yan reklamları destekleyecek biçimde veri kaybı olmadan genişler", () => {
  const legacyDb = new Database(":memory:");
  legacyDb.exec(`
    CREATE TABLE advertisements (
      id INTEGER PRIMARY KEY AUTOINCREMENT, placement TEXT NOT NULL CHECK (placement IN ('site_top','home_billboard','section_inline','article_sidebar')), advertiser TEXT NOT NULL, campaign_name TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', image_url TEXT NOT NULL DEFAULT '', target_url TEXT NOT NULL DEFAULT '', cta_label TEXT NOT NULL DEFAULT '',
      theme TEXT NOT NULL DEFAULT 'dark' CHECK (theme IN ('red','dark','light')), kind TEXT NOT NULL DEFAULT 'direct' CHECK (kind IN ('house','direct','programmatic')),
      priority INTEGER NOT NULL DEFAULT 100 CHECK (typeof(priority)='integer' AND priority BETWEEN 1 AND 999), active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)), starts_at INTEGER, ends_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, CHECK (starts_at IS NULL OR ends_at IS NULL OR starts_at < ends_at)
    );
    CREATE INDEX idx_advertisements_delivery ON advertisements(placement,active,priority DESC,starts_at,ends_at);
    CREATE TRIGGER trg_advertisements_validate_insert BEFORE INSERT ON advertisements
    WHEN NEW.placement NOT IN ('site_top','home_billboard','section_inline','article_sidebar')
    BEGIN SELECT RAISE(ABORT,'Geçersiz reklam kaydı'); END;
    CREATE TRIGGER trg_advertisements_validate_update BEFORE UPDATE ON advertisements
    WHEN NEW.placement NOT IN ('site_top','home_billboard','section_inline','article_sidebar')
    BEGIN SELECT RAISE(ABORT,'Geçersiz reklam kaydı'); END;
    INSERT INTO advertisements (id,placement,advertiser,campaign_name,title,description,image_url,target_url,cta_label,theme,kind,priority,active,starts_at,ends_at,created_at,updated_at)
    VALUES (42,'site_top','Korunan Marka','Eski kampanya','Korunan reklam','','','','','dark','direct',125,1,NULL,NULL,1000,2000);
  `);

  ensureAdvertisementSchema(legacyDb);
  const preserved = legacyDb.prepare("SELECT * FROM advertisements WHERE id=42").get();
  assert.equal(preserved.title, "Korunan reklam");
  assert.equal(preserved.priority, 125);
  legacyDb.prepare("INSERT INTO advertisements (placement,advertiser,title,created_at,updated_at) VALUES (?,?,?,?,?)").run("site_left_rail", "Koza TV", "Sol duvar", 3000, 3000);
  legacyDb.prepare("INSERT INTO advertisements (placement,advertiser,title,created_at,updated_at) VALUES (?,?,?,?,?)").run("site_right_rail", "Koza TV", "Sağ duvar", 3000, 3000);
  assert.throws(() => legacyDb.prepare("INSERT INTO advertisements (placement,advertiser,title,created_at,updated_at) VALUES (?,?,?,?,?)").run("bilinmeyen", "Test", "Geçersiz", 3000, 3000));

  ensureAdvertisementSchema(legacyDb);
  assert.equal(legacyDb.prepare("SELECT COUNT(*) AS total FROM advertisements").get().total, 3, "İkinci çalıştırma kayıtları çoğaltmamalı");
  legacyDb.close();
});

test("reklam tarih formu her sunucuda Türkiye saatini aynı epoch değerine çevirir", () => {
  const epoch = Date.parse("2026-08-31T12:00:00+03:00");
  assert.equal(istanbulInputTimestamp("2026-08-31T12:00"), epoch);
  assert.equal(istanbulInputValue(epoch), "2026-08-31T12:00");
  assert.equal(istanbulInputTimestamp("2026-08-31T12:00:00Z"), Number.NaN);
  assert.equal(istanbulInputTimestamp(null), null);
  assert.equal(formSignature({ title: "A" }), formSignature({ title: "A" }));
  assert.notEqual(formSignature({ title: "A" }), formSignature({ title: "B" }));
  assert.match(toggleConfirmation({ currentId: 10, dirty: false, itemId: 10, active: 1, label: "Yayındaki reklam" }), /durdurmak/);
  assert.match(toggleConfirmation({ currentId: 10, dirty: true, itemId: 10, active: 0, label: "Taslak reklam" }), /kaydedilmemiş değişiklikler/);
  assert.equal(toggleConfirmation({ currentId: 10, dirty: true, itemId: 11, active: 0, label: "Başka reklam" }), "", "Başka kartın işlemi açık taslağı silmediği için gereksiz uyarı göstermemeli");
});

test("reklam kreatifi görselsiz, bozuk görselli ve mobil durumda güvenli düzeni korur", async () => {
  const slot = await readFile(new URL("../app/ad-slot.tsx", import.meta.url), "utf8");
  const image = await readFile(new URL("../app/ad-image.tsx", import.meta.url), "utf8");
  const categoryPage = await readFile(new URL("../app/kategori/[slug]/page.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const chrome = await readFile(new URL("../app/site-chrome.tsx", import.meta.url), "utf8");
  const railCreative = await readFile(new URL("../public/ads/koza-tv-reklam-dikey.svg", import.meta.url), "utf8");
  assert.match(slot, /ad-has-image/);
  assert.match(slot, /ad-no-image/);
  assert.match(slot, /data-nosnippet/);
  assert.match(slot, /advertisement\.ctaLabel && advertisement\.targetUrl/);
  assert.match(image, /onError=\{\(\) => setFailedSrc\(src\)\}/);
  assert.match(image, /Görsel yüklenemedi/);
  assert.match(styles, /\.ad-leaderboard\.ad-no-image \.ad-creative/);
  assert.match(styles, /\.ad-billboard\.ad-no-image \.ad-creative/);
  assert.match(styles, /@media\(max-width:600px\)[\s\S]*?\.ad-site-top \.ad-creative-copy>p\{display:none\}/);
  assert.match(styles, /\.ad-creative-copy>strong\{[^}]*-webkit-line-clamp:2/);
  assert.match(styles, /\.desktop-ad-rails\{display:none\}/, "Yan reklamlar varsayılan olarak görünmemeli");
  assert.match(styles, /@media\(min-width:1360px\) and \(min-height:700px\)[\s\S]*?\.desktop-ad-rails\{[^}]*display:block/, "Yan reklamlar masaüstünde açılmalı");
  assert.match(styles, /@media\(min-width:1360px\) and \(min-height:700px\)[\s\S]*?\.ad-desktop-rail\{[^}]*width:120px/, "Orta masaüstünde ince yan reklam kullanılmalı");
  assert.match(styles, /@media\(min-width:1360px\) and \(max-width:1799px\) and \(min-height:700px\)[\s\S]*?\.ad-rail \.ad-creative>img\{display:none\}/, "İnce yan reklamda kırpılan görsel gizlenmeli");
  assert.match(styles, /@media\(min-width:1360px\) and \(max-width:1799px\) and \(min-height:700px\)[\s\S]*?font-size:17px/, "İnce yan reklamda KOZA TV REKLAM metni okunur kalmalı");
  assert.match(styles, /@media\(min-width:1800px\) and \(min-height:700px\)[\s\S]*?\.ad-desktop-rail\{width:300px/, "Geniş masaüstünde tam yan reklam kullanılmalı");
  assert.match(styles, /@media\(max-width:1100px\)\{[\s\S]*?\.topbar \.top-links\{display:none\}/, "Tablet üst bandı sayfayı yatay taşırmamalı");
  assert.match(styles, /@media\(max-width:1100px\)\{[\s\S]*?\.nav-inner\{[^}]*overflow-x:auto/, "Tablet ana menüsü sayfayı taşırmak yerine kendi içinde kaymalı");
  assert.match(styles, /\.ad-desktop-rail-left\{left:max\(10px,calc\(50% - 705px\)\)\}/);
  assert.match(styles, /\.ad-desktop-rail-right\{right:max\(10px,calc\(50% - 705px\)\)\}/);
  assert.match(chrome, /placement="site_left_rail"/);
  assert.match(chrome, /placement="site_right_rail"/);
  assert.match(railCreative, /KOZA TV/);
  assert.match(railCreative, />REKLAM</);
  assert.match(railCreative, /MARKANIZ BURADA/);
  assert.ok(categoryPage.indexOf("gridArticles.slice(0, 6)") < categoryPage.indexOf('<AdSlot placement="section_inline"'), "Bölüm reklamı ilk altı haberden sonra görünmeli");
  assert.ok(categoryPage.indexOf('<AdSlot placement="section_inline"') < categoryPage.indexOf("gridArticles.slice(6)"));
});

test("reklam envanteri panelden yönetilir, rol sınırlarını ve ziyaretçi yerleşimlerini korur", async () => {
  const inventory = await request("/api/ads");
  assert.equal(inventory.status, 200);
  const initial = await inventory.json();
  assert.equal(initial.placements.length, 6, "Altı sabit reklam konumu bulunmalı");
  assert.equal(initial.advertisements.filter((item) => item.kind === "house").length, 6, "İlk kurulum Koza TV dummy kreatiflerini içermeli");
  assert.ok(initial.advertisements.every((item) => item.state === "live"));
  assert.equal(initial.advertisements.filter((item) => item.serving).length, 6, "Her konumda yalnız gerçekten gösterilen reklam işaretlenmeli");
  for (const placement of initial.placements) assert.equal(initial.advertisements.filter((item) => item.placement === placement.key && item.serving).length, 1);

  const home = await html("/");
  assert.match(home, /data-ad-placement="site_top"/);
  assert.match(home, /data-ad-placement="site_left_rail"/);
  assert.match(home, /data-ad-placement="site_right_rail"/);
  assert.match(home, /data-ad-placement="home_billboard"/);
  assert.match(home, /data-nosnippet=""/);
  assert.match(home, />REKLAM</);
  assert.match(home, /KOZA TV TANITIMI/);
  assert.match(home, /KOZA TV REKLAM/);
  assert.match(home, /\/ads\/koza-tv-reklam-dikey\.svg/);
  assert.doesNotMatch(home, /data-ad-placement="site_top"[\s\S]{0,1200}?rel="sponsored nofollow"/, "Kurum içi Koza TV tanıtımı gereksiz sponsored rel almamalı");
  assert.doesNotMatch(home, /Site üstü lider alan · 970×90/, "Teknik envanter adı ziyaretçiye gösterilmemeli");
  const category = await html("/kategori/gundem");
  assert.match(category, /data-ad-placement="site_top"/);
  assert.match(category, /data-ad-placement="section_inline"/);
  const article = await html("/haber/turkiyenin-gundemi-koza-tv-haber-merkezinde");
  assert.match(article, /data-ad-placement="article_sidebar"/);
  assert.doesNotMatch(article, /<strong>300 × 250<\/strong>/, "Eski boş reklam kutusu kalmamalı");

  const unsafe = await request("/api/ads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ placement: "site_top", advertiser: "Test", title: "Güvensiz hedef", targetUrl: "/\\evil.example/path" }) });
  assert.equal(unsafe.status, 400);
  assert.ok((await unsafe.json()).fields.targetUrl);
  const targetlessCta = await request("/api/ads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ placement: "site_top", advertiser: "Test", title: "Hedefsiz buton", ctaLabel: "Detay" }) });
  assert.equal(targetlessCta.status, 400);
  assert.ok((await targetlessCta.json()).fields.targetUrl);

  const future = await request("/api/ads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ placement: "site_top", advertiser: "Koza TV", campaignName: "Planlı test", title: "Yarın başlayacak tanıtım", targetUrl: "/canli", kind: "house", theme: "dark", priority: 999, startsAt: Date.now() + 86_400_000, active: 1 }) });
  assert.equal(future.status, 201);
  assert.equal((await future.json()).advertisement.state, "scheduled");
  const afterSchedule = await html("/");
  assert.doesNotMatch(afterSchedule, /Yarın başlayacak tanıtım/, "Planlı reklam başlangıçtan önce gösterilmemeli");

  const direct = await request("/api/ads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ placement: "site_top", advertiser: "Koza TV", campaignName: "Öncelik testi", title: "Yeni Koza TV tanıtımı", description: "Önceliği daha yüksek kurum içi kampanya.", targetUrl: "/kurumsal/hakkimizda", ctaLabel: "Keşfet", kind: "house", theme: "red", priority: 998, active: 1 }) });
  assert.equal(direct.status, 201);
  const directAd = (await direct.json()).advertisement;
  assert.equal(directAd.serving, true);
  assert.match(await html("/"), /Yeni Koza TV tanıtımı/, "En yüksek aktif öncelik ziyaretçi yüzeyine yansımalı");
  const paused = await request("/api/ads", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...directAd, active: 0 }) });
  assert.equal(paused.status, 200);
  assert.equal((await paused.json()).advertisement.state, "paused");
  assert.doesNotMatch(await html("/"), /Yeni Koza TV tanıtımı/, "Durdurulan reklam yayından kalkmalı");

  const auditDb = new Database(process.env.KOZA_DB_PATH, { readonly: true });
  const auditsBeforeConflict = auditDb.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE entity_type='advertisement' AND entity_id=?").get(directAd.id).total;
  auditDb.close();
  const stale = await request("/api/ads", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...directAd, title: "Sessizce ezilmemeli" }) });
  assert.equal(stale.status, 409, "Eski sürümle güncelleme sessizce ezilmemeli");
  assert.equal((await stale.json()).code, "EDIT_CONFLICT");
  const auditAfterDb = new Database(process.env.KOZA_DB_PATH, { readonly: true });
  const auditsAfterConflict = auditAfterDb.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE entity_type='advertisement' AND entity_id=?").get(directAd.id).total;
  const latestAudit = auditAfterDb.prepare("SELECT detail FROM audit_logs WHERE entity_type='advertisement' AND entity_id=? ORDER BY id DESC LIMIT 1").get(directAd.id);
  auditAfterDb.close();
  assert.equal(auditsAfterConflict, auditsBeforeConflict, "Çakışan işlem denetim kaydı üretmemeli");
  const auditDetail = JSON.parse(latestAudit.detail);
  assert.equal(auditDetail.actor.role, "admin");
  assert.equal(auditDetail.before.active, 1);
  assert.equal(auditDetail.after.active, 0);

  const postWithId = await request("/api/ads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(directAd) });
  assert.equal(postWithId.status, 400, "POST var olan kaydı güncellememeli");
  const { id: omittedId, ...withoutId } = directAd;
  assert.ok(omittedId);
  const patchWithoutId = await request("/api/ads", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(withoutId) });
  assert.equal(patchWithoutId.status, 400, "PATCH id olmadan kayıt oluşturmamalı");
  const missing = await request("/api/ads", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...directAd, id: 999_999_999 }) });
  assert.equal(missing.status, 404);
  const malformed = await request("/api/ads", { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).error, /JSON/);

  const noImage = await request("/api/ads", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ placement: "section_inline", advertiser: "Örnek Marka", campaignName: "Görselsiz test", title: "Görselsiz reklam düzeni", description: "Görsel bulunmasa da başlık ve bağlantı bütün genişliği kullanır.", targetUrl: "https://example.com/kampanya", ctaLabel: "İncele", kind: "direct", theme: "light", priority: 999, active: 1 }) });
  assert.equal(noImage.status, 201);
  const categoryWithNoImage = await html("/kategori/gundem");
  assert.match(categoryWithNoImage, /ad-inline ad-theme-light ad-no-image/);
  assert.match(categoryWithNoImage, /Görselsiz reklam düzeni/);
  assert.match(categoryWithNoImage, /rel="sponsored nofollow"/);

  const publisher = await createRoleSession("publisher", "ReklamYayinYoneticisi");
  assert.equal((await anonymousRequest("/api/ads", { headers: { cookie: publisher.cookie } })).status, 200);
  const publisherCreate = await anonymousRequest("/api/ads", { method: "POST", headers: { "content-type": "application/json", cookie: publisher.cookie }, body: JSON.stringify({ placement: "article_sidebar", advertiser: "Yayın Yönetmeni Test", title: "Yetkili kampanya kaydı", active: 0 }) });
  assert.equal(publisherCreate.status, 201);
  const publisherAd = (await publisherCreate.json()).advertisement;
  const publisherPatch = await anonymousRequest("/api/ads", { method: "PATCH", headers: { "content-type": "application/json", cookie: publisher.cookie }, body: JSON.stringify({ ...publisherAd, title: "Yetkili kampanya güncellendi" }) });
  assert.equal(publisherPatch.status, 200);

  const anonymousGet = await anonymousRequest("/api/ads");
  const anonymousWrite = await anonymousRequest("/api/ads", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  const crossOrigin = await request("/api/ads", { headers: { origin: "https://evil.example" } });
  assert.equal(anonymousGet.status, 401);
  assert.equal(anonymousWrite.status, 401);
  assert.equal(crossOrigin.status, 403, "Başka origin üzerinden reklam yönetimi reddedilmeli");
  for (const [role, label] of [["editor", "ReklamEditorYetki"], ["reporter", "ReklamMuhabirYetki"], ["viewer", "ReklamIzleyiciYetki"]]) {
    const session = await createRoleSession(role, label);
    assert.equal((await anonymousRequest("/api/ads", { headers: { cookie: session.cookie } })).status, 403, `${role} reklam envanterini görememeli`);
    assert.equal((await anonymousRequest("/api/ads", { method: "POST", headers: { "content-type": "application/json", cookie: session.cookie }, body: JSON.stringify({ placement: "site_top", advertiser: "Yetkisiz", title: "Yetkisiz reklam" }) })).status, 403, `${role} reklam yazamamalı`);
  }
});

test("ajans modeli güvenli bağlantıyı ve eksiksiz RSS/JSON alanlarını doğrular", () => {
  const invalid = validateAgencySource({ name: "AA", url: "http://127.0.0.1/feed", authType: "bearer", secretEnv: "gercek-parola" });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.url);
  assert.ok(invalid.errors.secretEnv);
  const source = validateAgencySource({ name: "Test Ajansı", url: "https://feed.example.com/news", provider: "other", feedFormat: "json", authType: "bearer", secretEnv: "KOZA_AGENCY_TEST_TOKEN", publishMode: "review", pollIntervalMinutes: 15, defaultCategory: "Gündem" });
  assert.equal(source.valid, true);
  const headers = buildAgencyHeaders(source.value, process.env);
  assert.equal(headers.authorization, `Bearer ${process.env.KOZA_AGENCY_TEST_TOKEN}`);
  assert.doesNotMatch(JSON.stringify(source.value), /test-gizli-ajans-anahtari/, "Gerçek erişim anahtarı kaynak kaydına girmemeli");

  const jsonItems = normalizeAgencyPayload(JSON.stringify({ items: [{ id: "AJ-42", headline: "Ajans bağlantısı için yeterince uzun örnek haber", summary: "Ajans haberinin ayrıntılı özeti ve öne çıkan bilgileri.", articleBody: "Ajansın sağladığı tam haber metni burada yer alıyor. İkinci cümle, içerik doğrulama sınırını güvenli biçimde tamamlıyor.", articleSection: "POLITIKA", byline: "Ajans Haber Merkezi", datePublished: "2026-08-29T09:30:00+03:00", dateModified: "2026-08-29T09:35:00+03:00", status: "updated", keywords: ["Meclis", "Ankara"], location: "Ankara", rights: "Abonelik kapsamında", images: [{ url: "https://cdn.example.com/photo.jpg", caption: "Haber fotoğrafı", credit: "Test Ajansı" }], videos: [{ url: "https://cdn.example.com/video.m3u8", caption: "Haber videosu" }] }] }), source.value);
  assert.equal(jsonItems.length, 1);
  assert.equal(jsonItems[0].externalId, "AJ-42");
  assert.equal(jsonItems[0].status, "updated");
  assert.equal(jsonItems[0].media.length, 2);
  assert.deepEqual(jsonItems[0].tags, ["Meclis", "Ankara"]);
  assert.equal(applyCategoryMap("POLITIKA", '{"POLITIKA":"Siyaset"}', "Gündem"), "Siyaset");

  const rssItems = normalizeAgencyPayload(`<?xml version="1.0"?><rss><channel><item><guid>AA-99</guid><title><![CDATA[RSS üzerinden gelen yeterince uzun ajans haberi]]></title><link>https://agency.example.com/haber/99</link><description><![CDATA[Habere ilişkin ayrıntılı ve açıklayıcı spot metni burada bulunuyor.]]></description><content:encoded><![CDATA[<p>Ajansın gönderdiği tam haber metninin ilk paragrafı.</p><p>İkinci paragraf da eksiksiz biçimde korunur ve aktarılır.</p>]]></content:encoded><category>Gündem</category><pubDate>Sat, 29 Aug 2026 08:00:00 GMT</pubDate><media:content url="https://cdn.example.com/aa99.jpg" type="image/jpeg" /></item></channel></rss>`, { ...source.value, feedFormat: "rss" });
  assert.equal(rssItems.length, 1);
  assert.equal(rssItems[0].externalId, "AA-99");
  assert.match(rssItems[0].body, /İkinci paragraf/);
  assert.equal(rssItems[0].media[0].kind, "image");
  const newsmlItems = normalizeAgencyPayload(`<newsItem guid="urn:newsml:aa.test:2026:100"><itemMeta><pubStatus qcode="stat:usable"/><versionCreated>2026-08-29T10:05:00Z</versionCreated></itemMeta><contentMeta><contentCreated>2026-08-29T10:00:00Z</contentCreated><headline>NewsML ile gelen yeterince uzun ajans haberi</headline><description>NewsML haberinin yeterince açıklayıcı örnek spot metni.</description><by>Ajans Haber Merkezi</by><subject><name>Ekonomi</name></subject></contentMeta><contentSet><inlineXML><html><body><p>NewsML tam metninin ilk ve yeterince uzun paragrafı burada.</p><p>İkinci paragraf da veri kaybı olmadan aktarılır.</p></body></html></inlineXML><remoteContent href="https://cdn.example.com/newsml.jpg" contenttype="image/jpeg"/></contentSet></newsItem>`, { ...source.value, feedFormat: "newsml" });
  assert.equal(newsmlItems.length, 1);
  assert.equal(newsmlItems[0].externalId, "urn:newsml:aa.test:2026:100");
  assert.equal(newsmlItems[0].category, "Ekonomi");
  assert.match(newsmlItems[0].body, /İkinci paragraf/);
  assert.match(renderAgencyDisclaimer("{agency} otomatik akışı.", "Anadolu Ajansı"), /Anadolu Ajansı/);
  assert.equal(renderAgencyDisclaimer("", "Anadolu Ajansı"), "", "Boş ajans bilgilendirmesi zorla varsayılan metne çevrilmemeli");
  assert.equal(validateAgencySource({ ...source.value, disclaimer: "" }).valid, true, "Ajans bilgilendirmesi isteğe bağlı olmalı");
});

test("ajans güncellemeleri editör korumasını ve rol sınırlarını gözetir", () => {
  assert.equal(agencyUpdateDecision({ payloadHash: "eski", pendingHash: "" }, "yeni", true), "queue");
  assert.equal(agencyUpdateDecision({ payloadHash: "eski", pendingHash: "yeni" }, "yeni", true), "pending");
  assert.equal(agencyUpdateDecision({ payloadHash: "eski", pendingHash: "" }, "yeni", false), "apply");
  assert.equal(agencyUpdateDecision({ payloadHash: "aynı", pendingHash: "" }, "aynı", true), "unchanged");
  const assigned = { assignedTo: 42, status: "review", workflowState: "editor_review" };
  assert.equal(canAccessArticle("reporter", 42, assigned), true);
  assert.equal(canAccessArticle("reporter", 7, assigned), false);
  assert.equal(canEditArticle("reporter", 42, assigned), true);
  assert.equal(canEditArticle("editor", 7, { ...assigned, status: "published", workflowState: "published" }), false);
  assert.equal(canWriteStatus("editor", "scheduled"), false);
  assert.equal(canWriteStatus("publisher", "scheduled"), false);
  assert.equal(canPublish("publisher"), false);
  assert.equal(canPublish("admin"), true);
  assert.equal(canManageAgencyMetadata("editor"), true);
  assert.equal(canManageAgencyMetadata("reporter"), false);
});

test("admin girişi güvenli oturum çerezi üretir ve yetkisiz sayfayı yönlendirir", async () => {
  const blocked = await anonymousRequest("/admin", { redirect: "manual" });
  assert.ok([302, 303, 307, 308].includes(blocked.status));
  assert.equal(blocked.headers.get("location"), "/admin/giris");
  const loginPage = await anonymousRequest("/admin/giris");
  assert.equal(loginPage.status, 200);
  assert.match(await loginPage.text(), /Güvenli giriş yap/);
  const invalid = await anonymousRequest("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "admin@koza.test", password: "yanlis" }) });
  assert.equal(invalid.status, 401);
  const valid = await anonymousRequest("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: process.env.KOZA_BOOTSTRAP_ADMIN_EMAIL, password: process.env.KOZA_BOOTSTRAP_ADMIN_PASSWORD }) });
  assert.equal(valid.status, 200);
  const cookie = valid.headers.get("set-cookie") ?? "";
  assert.match(cookie, /HttpOnly/i);
  assert.match(cookie, /SameSite=Lax/i);
  const me = await request("/api/auth/me");
  assert.equal(me.status, 200);
  assert.equal((await me.json()).user.role, "admin");
});

test("parolalar scrypt ile özetlenir ve güçlü parola kuralı uygulanır", () => {
  assert.match(validatePassword("kisa") ?? "", /12 karakter/);
  assert.match(validatePassword("yalnizcauzunmetin") ?? "", /büyük harf/);
  assert.equal(validatePassword("Koza!Guvenli2026"), null);
  const encoded = hashPassword("Koza!Guvenli2026");
  assert.match(encoded, /^scrypt\$/);
  assert.equal(verifyPassword("Koza!Guvenli2026", encoded), true);
  assert.equal(verifyPassword("Koza!Yanlis2026", encoded), false);
});

test("rol sistemi ilk parola değişimini zorunlu tutar ve viewer yazma işlemini reddeder", async () => {
  const temporaryPassword = "Koza!Viewer2026Temp";
  const nextPassword = "Koza!Viewer2026Kalici";
  const created = await request("/api/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fullName: "Test Görüntüleyici", email: "viewer@koza.test", role: "viewer", password: temporaryPassword }) });
  assert.equal(created.status, 201);
  const login = await anonymousRequest("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "viewer@koza.test", password: temporaryPassword }) });
  assert.equal(login.status, 200);
  const viewerCookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
  const forced = await anonymousRequest("/api/categories", { method: "POST", headers: { "content-type": "application/json", cookie: viewerCookie }, body: JSON.stringify({ name: "Yetkisiz" }) });
  assert.equal(forced.status, 403);
  assert.equal((await forced.json()).code, "PASSWORD_CHANGE_REQUIRED");
  const changed = await anonymousRequest("/api/auth/password", { method: "POST", headers: { "content-type": "application/json", cookie: viewerCookie }, body: JSON.stringify({ currentPassword: temporaryPassword, nextPassword }) });
  assert.equal(changed.status, 200);
  const relogin = await anonymousRequest("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: "viewer@koza.test", password: nextPassword }) });
  const permanentCookie = relogin.headers.get("set-cookie")?.split(";")[0] ?? "";
  const forbidden = await anonymousRequest("/api/categories", { method: "POST", headers: { "content-type": "application/json", cookie: permanentCookie }, body: JSON.stringify({ name: "Yetkisiz" }) });
  assert.equal(forbidden.status, 403);
});

test("sistem durumu disk, PostgreSQL, medya, yedek ve geri yükleme sınırlarını güvenli biçimde sınıflandırır", () => {
  const now = Date.UTC(2026, 8, 26, 12, 0, 0);
  const healthyInput = {
    now,
    disk: { available: true, totalBytes: 500_000_000_000, usedBytes: 45_000_000_000, freeBytes: 455_000_000_000, usedPercent: 9 },
    database: { available: true, engine: "postgresql", sizeBytes: 78_000_000, latencyMs: 8, articleCount: 8107, mediaRecordCount: 7758, mediaBytes: 730_000_000 },
    healthSnapshot: { version: 1, status: "healthy", checkedAt: now - 2 * 60_000, diskUsedPercent: 9, articleCount: 8107, mediaRecordCount: 7758, mediaFileCount: 7758, latestBackupAt: now - 4 * 60 * 60_000, services: { postgresql: true, application: true, proxy: true } },
    restoreSnapshot: { version: 1, status: "healthy", checkedAt: now - 5 * 24 * 60 * 60_000, articleCount: 8107, mediaRecordCount: 7758, mediaFileCount: 7758 },
  };
  const healthy = evaluateSystemStatus(healthyInput);
  assert.equal(healthy.overall, "healthy");
  assert.equal(healthy.disk.status, "healthy");
  assert.equal(healthy.database.status, "healthy");
  assert.equal(healthy.media.status, "healthy");
  assert.equal(healthy.backup.status, "healthy");
  assert.equal(healthy.restore.status, "healthy");

  const warning = evaluateSystemStatus({ ...healthyInput, disk: { ...healthyInput.disk, usedPercent: 75 } });
  assert.equal(warning.disk.status, "warning", "Disk %75 olduğunda erken uyarı başlamalı");

  const critical = evaluateSystemStatus({
    ...healthyInput,
    disk: { ...healthyInput.disk, usedPercent: 85 },
    healthSnapshot: { ...healthyInput.healthSnapshot, checkedAt: now - 20 * 60_000, mediaFileCount: 7757 },
  });
  assert.equal(critical.overall, "critical");
  assert.equal(critical.disk.status, "critical", "Sunucu sağlık betiğiyle aynı %85 alarm sınırı korunmalı");
  assert.equal(critical.monitor.status, "critical", "Beş dakikalık kontrol uzun süre yenilenmezse kritik olmalı");
  assert.equal(critical.media.status, "critical", "Fiziksel medya sayısı veritabanı kaydından az olamaz");
});

test("Sistem Durumu yalnız yöneticiye açıktır ve hassas sunucu bilgisi döndürmez", async () => {
  assert.equal((await anonymousRequest("/api/system-status")).status, 401);
  const publisher = await createRoleSession("publisher", "SistemDurumuYetkisi");
  assert.equal((await anonymousRequest("/api/system-status", { headers: { cookie: publisher.cookie } })).status, 403);

  const response = await request("/api/system-status");
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const payload = await response.json();
  assert.ok(["healthy", "warning", "critical"].includes(payload.overall));
  assert.equal(payload.database.status, "healthy");
  assert.ok(payload.database.articleCount > 0);
  assert.ok(Number.isFinite(payload.disk.usedPercent));
  const serialized = JSON.stringify(payload);
  assert.doesNotMatch(serialized, /postgresql:\/\/|KOZA_DATABASE_URL|\/srv\/kozatv|46\.45\.185\.67/);

  const panel = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  const systemPanel = await readFile(new URL("../app/admin/system-status.tsx", import.meta.url), "utf8");
  assert.match(panel, /currentUser\.role === "admin"[\s\S]*Sistem Durumu/);
  assert.match(panel, /tab === "system"[\s\S]*<SystemStatusPanel/);
  assert.match(systemPanel, /window\.setInterval\([^,]+, 60_000\)/);
  assert.match(systemPanel, /Şimdi yenile/);
  assert.match(systemPanel, /Disk alanı|Veritabanı|Günlük yedek|Geri yükleme testi/);
});

test("teknik ve SEO araçları günlük yayın menüsünden ayrılır", async () => {
  const adminBody = await html("/admin");
  assert.match(adminBody, /Teknik ve SEO/);
  assert.match(adminBody, /Yönlendirme ve altyapı/);
  assert.match(adminBody, /Sistem Durumu/);
  assert.match(adminBody, /Adres Yönetimi/);

  const publisher = await createRoleSession("publisher", "TeknikMenuYayinYonetmeni");
  const publisherResponse = await anonymousRequest("/admin", { headers: { cookie: publisher.cookie, accept: "text/html" } });
  assert.equal(publisherResponse.status, 200);
  const publisherBody = await publisherResponse.text();
  assert.match(publisherBody, /Teknik ve SEO/);
  assert.match(publisherBody, /Adres Yönetimi/);
  assert.doesNotMatch(publisherBody, /Sistem Durumu/, "Yayın yönetmeni sunucu sağlığına erişmemeli");

  const editor = await createRoleSession("editor", "TeknikMenuEditor");
  const editorResponse = await anonymousRequest("/admin", { headers: { cookie: editor.cookie, accept: "text/html" } });
  assert.equal(editorResponse.status, 200);
  const editorBody = await editorResponse.text();
  assert.doesNotMatch(editorBody, /Teknik ve SEO|Sistem Durumu|Adres Yönetimi/, "Editörün günlük yayın menüsü teknik araçlarla kalabalıklaşmamalı");

  const [panel, styles, legacyRedirect] = await Promise.all([
    readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/globals.css", import.meta.url), "utf8"),
    readFile(new URL("../app/legacy-redirect.ts", import.meta.url), "utf8"),
  ]);
  assert.match(panel, /className="newsroom-nav-section"/);
  assert.match(panel, /role="group" aria-labelledby="technical-tools-label"/);
  assert.match(styles, /\.newsroom-nav-section\{/);
  assert.match(styles, /\.newsroom-nav-submenu/);
  assert.match(legacyRedirect, /findRedirect/, "Menü düzenlenirken çalışan yönlendirme altyapısı korunmalı");
});

test("İçerik Aktarımı yönetim panelinden gizlenir ancak aktarım altyapısı korunur", async () => {
  const panel = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  const importer = await readFile(new URL("../app/admin/content-import.tsx", import.meta.url), "utf8");
  const importRoute = await readFile(new URL("../app/api/import/route.ts", import.meta.url), "utf8");

  assert.doesNotMatch(panel, /ContentImport|id: "import"|tab === "import"|İçerik Aktarımı/);
  assert.match(importer, /export function ContentImport/);
  assert.match(importRoute, /export async function (GET|POST)/);
});

test("haber modeli Türkçe başlıkları slug'a çevirir ve yayın alanlarını doğrular", () => {
  assert.equal(slugify("İstanbul'da Önemli Gelişme!"), "istanbul-da-onemli-gelisme");
  const validPayload = { title: "Test için yeterince uzun haber başlığı", spot: "Bu test için yeterince açıklayıcı bir haber spotudur.", body: "Bu haber metni doğrulama sınırını geçmek için yeterince uzun hazırlanmıştır. İkinci cümle içerik alanını tamamlar.", category: "Gündem", status: "draft", heroImage: "/news/studio.jpg", sourceUrl: "https://example.com/haber", videoUrl: "/media/2026/09/0123456789abcdef0123456789abcdef.mp4", homepagePlacement: "side", headlinePosition: "right-top", isHomepageGallery: 1 };
  const valid = validateArticleInput(validPayload);
  assert.equal(valid.valid, true);
  assert.equal(validateArticleInput({ ...validPayload, body: "A" }).valid, true, "Tek karakterlik haber metni kabul edilmeli");
  assert.match(validateArticleInput({ ...validPayload, body: "" }).errors.body, /en az 1 karakter/, "Boş haber metni reddedilmeli");
  const invalid = validateArticleInput({ title: "Kısa", spot: "Kısa", body: "Kısa", category: "", status: "published", sourceUrl: "javascript:alert(1)", videoUrl: "javascript:alert(1)", homepagePlacement: "rastgele", headlinePosition: "middle" });
  assert.equal(invalid.valid, false);
  assert.ok(invalid.errors.title);
  assert.equal(invalid.errors.body, undefined, "Bir karakterden uzun haber metni artık reddedilmemeli");
  assert.ok(invalid.errors.videoUrl);
  assert.ok(invalid.errors.homepagePlacement);
  assert.ok(invalid.errors.headlinePosition);
  assert.match(validateArticleInput({ ...validPayload, heroImage: "" }).errors.heroImage, /Kapak fotoğrafı/);
  assert.match(validateArticleInput({ ...validPayload, spot: "x".repeat(501) }).errors.spot, /500 karakter/);
  assert.match(validateArticleInput({ ...validPayload, isHomepageGallery: "evet" }).errors.isHomepageGallery, /Foto Galeri/);
});

test("editör seçili metni güvenli biçimde kalın ve boşluklu ara başlığa dönüştürür", () => {
  const source = "İlk paragraf burada biter. ARA BAŞLIK BURADA Son paragraf burada devam eder.";
  const start = source.indexOf("ARA BAŞLIK BURADA");
  const end = start + "ARA BAŞLIK BURADA".length;
  const marked = markHeadingSelection(source, start, end);
  assert.equal(marked.valid, true);
  assert.equal(marked.value, "İlk paragraf burada biter.\n\n## ARA BAŞLIK BURADA\n\nSon paragraf burada devam eder.");
  assert.deepEqual(plainBodyToBlocks(marked.value).map(({ type, content }) => ({ type, content })), [
    { type: "paragraph", content: "İlk paragraf burada biter." },
    { type: "heading", content: "ARA BAŞLIK BURADA" },
    { type: "paragraph", content: "Son paragraf burada devam eder." },
  ]);

  const blocks = [{ id: "paragraph-1", type: "paragraph", content: source }];
  const promoted = promoteBlockSelectionToHeading(blocks, "paragraph-1", start, end, (index) => `heading-part-${index}`);
  assert.equal(promoted.valid, true);
  assert.deepEqual(promoted.blocks.map(({ type, content }) => ({ type, content })), [
    { type: "paragraph", content: "İlk paragraf burada biter." },
    { type: "heading", content: "ARA BAŞLIK BURADA" },
    { type: "paragraph", content: "Son paragraf burada devam eder." },
  ]);

  assert.equal(markHeadingSelection(source, 0, 0).valid, false, "Boş seçim reddedilmeli");
  assert.equal(markHeadingSelection(source, start, source.length + 1).valid, false, "Metin sınırını aşan seçim reddedilmeli");
  assert.equal(markHeadingSelection("A\nB", 0, 3).valid, false, "Birden fazla satır ara başlık yapılamamalı");
  assert.equal(promoteBlockSelectionToHeading([{ id: "heading-1", type: "heading", content: "Başlık" }], "heading-1", 0, 6).valid, false, "Ara başlık yeniden bölünmemeli");
});

test("önceki sürümde sıra 100'de kalan manşetler bir kez görünür sıraya alınır", () => {
  const sliderDb = new Database(":memory:");
  sliderDb.exec(`
    CREATE TABLE site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL DEFAULT '');
    CREATE TABLE articles (id INTEGER PRIMARY KEY, title TEXT NOT NULL, status TEXT NOT NULL, homepage_placement TEXT NOT NULL, homepage_order INTEGER NOT NULL, updated_at INTEGER NOT NULL);
  `);
  const insert = sliderDb.prepare("INSERT INTO articles (id,title,status,homepage_placement,homepage_order,updated_at) VALUES (?,?,?,?,?,?)");
  insert.run(1, "Eski manşet 1", "published", "slider", 1, 10);
  insert.run(2, "Eski manşet 2", "published", "slider", 2, 20);
  insert.run(3, "Pisa'da Basamak Atladık", "published", "slider", 100, 100);
  insert.run(4, "CHP 103 Yaşında", "published", "slider", 100, 200);
  insert.run(5, "İstanbul'da Üç Plaja Kapatma Geldi", "published", "slider", 100, 300);
  insert.run(6, "Yayında olmayan taslak", "draft", "slider", 100, 400);

  assert.equal(repairUnrankedSliderArticles(sliderDb), 3);
  const ordered = sliderDb.prepare("SELECT title,homepage_order AS homepageOrder FROM articles WHERE status='published' ORDER BY homepage_order,id").all();
  assert.deepEqual(ordered.map((article) => article.title), ["İstanbul'da Üç Plaja Kapatma Geldi", "CHP 103 Yaşında", "Pisa'da Basamak Atladık", "Eski manşet 1", "Eski manşet 2"]);
  assert.deepEqual(ordered.map((article) => article.homepageOrder), [1, 2, 3, 4, 5]);
  assert.equal(sliderDb.prepare("SELECT value FROM site_settings WHERE key=?").get(HOMEPAGE_ORDER_REPAIR_KEY).value, "3");
  assert.equal(repairUnrankedSliderArticles(sliderDb), 0, "Onarım ikinci çalışmada editör sırasını yeniden değiştirmemeli");

  insert.run(7, "Yeni seçilen manşet", "published", "slider", 100, 500);
  assert.equal(promoteHomepageArticle(sliderDb, 7, "slider"), true);
  assert.equal(sliderDb.prepare("SELECT homepage_order AS homepageOrder FROM articles WHERE id=7").get().homepageOrder, 1);
  sliderDb.close();
});

test("ana sayfa kart taşıma modeli dolu alanı güvenle yönetir ve gereksiz değişiklik üretmez", () => {
  const article = (id, title = `Haber ${id}`) => ({ id, title, slug: `haber-${id}`, category: "Gündem", heroImage: "/news/gundem.jpg", publishedAt: id });
  const board = {
    slider: [1, 2, 3, 4, 5].map((id) => article(id)),
    side: [6, 7].map((id) => article(id)),
    below: [8, 9].map((id) => article(id)),
    latest: [10, 11, 12].map((id) => article(id)),
  };
  const limits = { slider: 5, side: 2, below: 4, latest: 60 };

  const promoted = moveHomepageLayoutCard(board, 10, "slider", 0, limits);
  assert.deepEqual(promoted.slider.map((item) => item.id), [10, 1, 2, 3, 4], "Dolu slidera alınan haber seçilen sıraya gelmeli");
  assert.deepEqual(promoted.latest.map((item) => item.id), [5, 11, 12], "Sliderın son haberi kaybolmadan Son Haberler'e inmeli");
  assert.equal(new Set(Object.values(promoted).flat().map((item) => item.id)).size, 12, "Taşıma haber çoğaltmamalı veya kaybetmemeli");

  const reordered = moveHomepageLayoutCard(board, 2, "slider", 0, limits);
  assert.deepEqual(reordered.slider.map((item) => item.id), [2, 1, 3, 4, 5], "Aynı alandaki sıra değiştirilebilmeli");
  assert.deepEqual(reordered.latest.map((item) => item.id), [10, 11, 12], "Sadece sıra değişirken Son Haberler etkilenmemeli");

  const latestReorder = moveHomepageLayoutCard(board, 11, "latest", 0, limits);
  assert.equal(latestReorder, board, "Son Haberler havuzu elle sıralanmadığı için kendi içinde taşıma değişiklik oluşturmamalı");
  assert.equal(homepageLayoutSignature(board), homepageLayoutSignature({ ...board, latest: [...board.latest].reverse() }), "Son Haberler'in tarih sırası kaydetme imzasına girmemeli");
  assert.notEqual(homepageLayoutSignature(board), homepageLayoutSignature(reordered), "Yönetilen alan sırası değişince ekran kaydedilmemiş sayılmalı");
  const manualDrop = moveHomepageLayoutCard(board, 7, "latest", 2, limits);
  assert.equal(manualDrop.latest[0].id, 7, "Son Haberler'e elle alınan haber de en başa gelmeli");
  const selectedPlacement = moveHomepageLayoutCard(board, 10, "slider", undefined, limits);
  assert.equal(selectedPlacement.slider[0].id, 10, "Konum açılır listesinden seçilen haber dolu alanın başına girmeli");
  assert.equal(selectedPlacement.latest[0].id, 5);
  const droppedAtEnd = moveHomepageLayoutCard(board, 10, "slider", 5, limits);
  assert.deepEqual(droppedAtEnd.slider.map((article) => article.id), [1, 2, 3, 4, 10], "Dolu alanın sonuna bırakılan haber kendisini dışarı atmamalı");
  assert.equal(droppedAtEnd.latest[0].id, 5);
});

test("ana sayfa kapasitesi aşılınca haber kaybolmadan Son Haberler'e iner", () => {
  const layoutDb = new Database(":memory:");
  layoutDb.exec(`
    CREATE TABLE articles (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      status TEXT NOT NULL,
      homepage_placement TEXT NOT NULL,
      homepage_order INTEGER NOT NULL,
      is_featured INTEGER NOT NULL DEFAULT 0,
      edit_version INTEGER NOT NULL DEFAULT 1,
      published_at INTEGER,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE audit_logs (entity_type TEXT,entity_id INTEGER,action TEXT,actor TEXT,detail TEXT,created_at INTEGER);
  `);
  ensureHomepageLatestSchema(layoutDb);
  const insert = layoutDb.prepare("INSERT INTO articles (id,title,status,homepage_placement,homepage_order,is_featured,published_at,updated_at) VALUES (?,?,?,?,1,1,?,?)");
  for (let index = 1; index <= 7; index += 1) insert.run(index, `Slider haberi ${index}`, "published", "slider", 800 - index, 800 - index);

  const result = normalizeHomepagePlacementLimits(layoutDb, 1_000);
  const slider = layoutDb.prepare("SELECT id,homepage_order AS homepageOrder FROM articles WHERE homepage_placement='slider' ORDER BY homepage_order").all();
  const latest = layoutDb.prepare("SELECT id,is_featured AS isFeatured FROM articles WHERE homepage_placement='latest' ORDER BY id").all();

  assert.equal(homepagePlacementLimits.slider, 5);
  assert.deepEqual(slider.map((article) => article.id), [1, 2, 3, 4, 5]);
  assert.deepEqual(slider.map((article) => article.homepageOrder), [1, 2, 3, 4, 5]);
  assert.deepEqual(latest.map((article) => article.id), [6, 7], "Altıncı ve yedinci haber ana sayfadan kaybolmamalı");
  assert.ok(latest.every((article) => article.isFeatured === 0), "Son Haberler'e inen kayıt manşet işaretini taşımamalı");
  assert.deepEqual(result.movedToLatest, [6, 7]);

  const valid = validateHomepageLayout({ slider: [5, 4, 3], side: [2], below: [1] });
  assert.equal(valid.valid, true);
  assert.equal(validateHomepageLayout({ slider: [1, 2, 3, 4, 5, 6], side: [], below: [] }).valid, false, "Slider beş haberi aşmamalı");
  assert.equal(validateHomepageLayout({ slider: [1], side: [1], below: [] }).valid, false, "Bir haber iki konumda bulunmamalı");
  assert.equal(validateHomepageLayout({ slider: [0], side: [], below: [] }).valid, false, "Geçersiz haber kimliği reddedilmeli");
  layoutDb.close();
});

test("Son Haberler geçiş sırası eşzamanlı düşmelerde ve tekrar açılışta korunur", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE articles (id INTEGER PRIMARY KEY,status TEXT,homepage_placement TEXT,homepage_order INTEGER,is_featured INTEGER,edit_version INTEGER DEFAULT 1,published_at INTEGER,updated_at INTEGER);
    CREATE TABLE audit_logs (entity_type TEXT,entity_id INTEGER,action TEXT,actor TEXT,detail TEXT,created_at INTEGER);
    INSERT INTO articles (id,status,homepage_placement,homepage_order,is_featured,published_at,updated_at) VALUES
      (1,'published','latest',1,0,900,900),(2,'published','latest',500,0,950,950),
      (3,'published','slider',6,1,10,10),(4,'published','slider',7,1,20,20),
      (5,'published','side',3,0,30,30),(6,'draft','below',5,0,NULL,40);`);
  ensureHomepageLatestSchema(db);
  const latest = () => db.prepare(`SELECT id FROM articles WHERE status='published' AND homepage_placement='latest' ORDER BY ${homepageLatestOrderSql}`).all().map((row) => row.id);
  assert.deepEqual(latest(), [2, 1], "Eski sıra 1/500 değerleri Son Haberler'de yayın tarihini ezmemeli");
  assert.deepEqual(moveHomepageArticlesToLatest(db, [3, 4], 1000), [3, 4]);
  assert.deepEqual(latest(), [3, 4, 2, 1], "Tek partide düşenlerin kendi görünür sırası korunmalı");
  assert.deepEqual(moveHomepageArticlesToLatest(db, [5, 6], 1000), [5]);
  assert.deepEqual(latest(), [5, 3, 4, 2, 1], "Aynı milisaniyede ikinci düşme ilk sıraya gelmeli; taslak yayınlanmamalı");
  const snapshot = db.prepare("SELECT * FROM articles ORDER BY id").all();
  ensureHomepageLatestSchema(db);
  assert.deepEqual(moveHomepageArticlesToLatest(db, [5, 3, 4], 2000), [], "Tekrar çalışma düşen haberleri yeniden öne taşımamalı");
  assert.deepEqual(db.prepare("SELECT * FROM articles ORDER BY id").all(), snapshot);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs").get().count, 3);
  assert.equal(snapshot.find((row) => row.id === 3).published_at, 10);
  assert.equal(snapshot.find((row) => row.id === 3).edit_version, 2, "Eski editör formu düşen haberin konumunu geri yazamamalı");
  db.prepare("UPDATE articles SET homepage_placement='below' WHERE id=3").run();
  moveHomepageArticlesToLatest(db, [3], 999);
  assert.deepEqual(latest(), [3, 5, 4, 2, 1], "Saat gerilese de tekrar manşetten düşen haber ilk sıraya dönmeli");
  const beforeRollback = db.prepare("SELECT * FROM articles ORDER BY id").all();
  assert.throws(() => db.transaction(() => { recordHomepageLatestEntries(db, [2], 3000); throw new Error("rollback"); })(), /rollback/);
  assert.deepEqual(db.prepare("SELECT * FROM articles ORDER BY id").all(), beforeRollback, "Hatalı işlem giriş sırasını değiştirmemeli");
  for (const latestIds of [[1, 1], [0], [1], Array.from({ length: 61 }, (_, index) => index + 10)]) {
    assert.equal(validateHomepageLayout({ slider: [1], side: [], below: [], latest: latestIds }).valid, false);
  }
  db.close();
});

test("eski vitrin eşitlemesi düşen haberin giriş sırasını ve normalleştirme sınırlarını korur", () => {
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE articles (id INTEGER PRIMARY KEY,status TEXT,homepage_placement TEXT,homepage_order INTEGER,is_featured INTEGER,is_breaking INTEGER DEFAULT 0,edit_version INTEGER DEFAULT 1,published_at INTEGER,updated_at INTEGER,source_name TEXT,source_url TEXT);
    CREATE TABLE audit_logs (entity_type TEXT,entity_id INTEGER,action TEXT,actor TEXT,detail TEXT,created_at INTEGER);`);
  ensureHomepageLatestSchema(db);
  const insert = db.prepare("INSERT INTO articles(id,status,homepage_placement,homepage_order,is_featured,published_at,updated_at,source_name,source_url) VALUES (?,'published',?,?,?,10,10,'kozatv.com.tr',?)");
  const urls = Array.from({ length: 7 }, (_, index) => `https://www.kozatv.com.tr/haber-${index + 1}.html`);
  urls.forEach((url, index) => insert.run(index + 1, index < 5 ? "slider" : "latest", index + 1, index < 5 ? 1 : 0, url));
  assert.equal(syncLegacyHomepagePlacements(db, [urls[5], ...urls.slice(0, 5)], 1000), 6);
  let latest = db.prepare(`SELECT id,homepage_latest_at FROM articles WHERE homepage_placement='latest' ORDER BY ${homepageLatestOrderSql}`).all();
  assert.equal(latest[0].id, 5, "Eski vitrinden düşen beşinci haber Son Haberler'in başına gitmeli");
  const clock = latest[0].homepage_latest_at;
  syncLegacyHomepagePlacements(db, [urls[5], ...urls.slice(0, 5)], 2000);
  latest = db.prepare(`SELECT id,homepage_latest_at FROM articles WHERE homepage_placement='latest' ORDER BY ${homepageLatestOrderSql}`).all();
  assert.equal(latest[0].homepage_latest_at, clock, "Aynı vitrini tekrar eşitlemek giriş tarihini değiştirmemeli");
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM articles WHERE homepage_placement='slider'").get().count, 5);
  db.prepare("UPDATE articles SET homepage_placement='slider',homepage_order=6,is_featured=1 WHERE id=7").run();
  normalizeHomepagePlacementLimits(db, 3000);
  assert.equal(db.prepare(`SELECT id FROM articles WHERE homepage_placement='latest' ORDER BY ${homepageLatestOrderSql} LIMIT 1`).get().id, 7, "Başlangıçta fazla kalan manşet de ilk sıraya inmeli");
  const before = db.prepare("SELECT * FROM articles ORDER BY id").all();
  normalizeHomepagePlacementLimits(db, 4000);
  assert.deepEqual(db.prepare("SELECT * FROM articles ORDER BY id").all(), before);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM articles").get().count, 7);
  db.close();
});

test("haber API taslak, inceleme ve yayın akışını SQLite üzerinde kalıcı tutar", async () => {
  const article = {
    slug: "", title: "Koza TV otomatik yayın akışı test haberi", spot: "Editör kontrolündeki yayın akışını doğrulayan ayrıntılı test spotu.",
    body: "Bu içerik önce taslak olarak kaydedilir. Ardından editör tarafından kontrol edilerek yayına alınır.\n\n## HABERİN AYRINTILARI\n\nBöylece ziyaretçi sayfası yalnızca onaylanan haberi gösterir.",
    category: "Teknoloji", status: "draft", heroImage: "/news/studio.jpg", imageAlt: "Koza TV test haber masası", videoUrl: "", author: "Test Editörü", sourceName: "Koza TV", sourceUrl: "", seoTitle: "", seoDescription: "", isBreaking: 0, isFeatured: 0, isHomepageGallery: 1, homepagePlacement: "side", headlinePosition: "right-top",
  };
  const created = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(article) });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.article.status, "draft");
  assert.equal(createdBody.article.slug, "koza-tv-otomatik-yayin-akisi-test-haberi");
  assert.equal(createdBody.article.homepagePlacement, "side", "Ana sayfa konumu SQLite üzerinde korunmalı");
  assert.equal(createdBody.article.isFeatured, 0, "Yalnız slider konumu eski manşet işaretini taşımalı");
  assert.equal(createdBody.article.isHomepageGallery, 1, "Ana sayfa Foto Galeri seçimi SQLite üzerinde korunmalı");
  assert.equal(createdBody.article.headlinePosition, "right-top", "Manşet yazısı konumu SQLite üzerinde korunmalı");

  const hidden = await notFoundHtml(`/haber/${createdBody.article.slug}`);
  assert.match(hidden, /bulunamadı/, "Yayınlanmamış haber ziyaretçiye gösterilmemeli");

  for (const action of ["submit_review", "approve", "publish"]) {
    const transition = await request("/api/editorial", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "workflow", articleId: createdBody.article.id, action }) });
    assert.equal(transition.status, 200, `${action} geçişi tamamlanmalı`);
  }
  const published = await request(`/api/articles?limit=100`);
  const publishedBody = { article: (await published.json()).articles.find((item) => item.id === createdBody.article.id) };
  assert.equal(publishedBody.article.status, "published");
  assert.ok(publishedBody.article.publishedAt);
  assert.equal(publishedBody.article.homepageOrder, 1, "İş akışından yayınlanan ana sayfa haberi görünür ilk sıraya alınmalı");

  const publicPage = await html(`/haber/${publishedBody.article.slug}`);
  assert.match(publicPage, /Koza TV otomatik yayın akışı test haberi/);
  assert.match(publicPage, /<h2>HABERİN AYRINTILARI<\/h2>/, "Yeni Haber editöründeki işaretli ara başlık gerçek başlık olarak yayınlanmalı");
  assert.match(publicPage, /"@type":"NewsArticle"/);
  const selectedHome = await html("/");
  const selectedGallery = selectedHome.match(/<aside class="[^"]*home-photo-gallery[\s\S]*?<\/aside>/)?.[0] ?? "";
  assert.equal(selectedGallery, "", "Galeri seçimi korunsa da ana sayfada kaldırılan galeri vitrini dönmemeli");
  assert.match(await html(`/foto-galeri/${publishedBody.article.slug}`), /Koza TV otomatik yayın akışı test haberi/, "Haber bağımsız Foto Galeri ayrıntısında da açılabilmeli");
  assert.match(publicPage, /Test Editörü/);

  const unselected = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...publishedBody.article, isHomepageGallery: 0 }) });
  assert.equal(unselected.status, 200);
  assert.equal((await unselected.json()).article.isHomepageGallery, 0, "Ana sayfa Foto Galeri işareti sonradan kaldırılabilmeli");
  const unselectedHome = await html("/");
  const unselectedGallery = unselectedHome.match(/<aside class="[^"]*home-photo-gallery[\s\S]*?<\/aside>/)?.[0] ?? "";
  assert.doesNotMatch(unselectedGallery, /Koza TV otomatik yayın akışı test haberi/, "İşareti kaldırılan haber ana sayfa Foto Galeri vitrininden çıkmalı");
  assert.match(await html(`/foto-galeri/${publishedBody.article.slug}`), /Koza TV otomatik yayın akışı test haberi/, "Ana sayfa seçimini kaldırmak Foto Galeri sayfasını veya ayrıntısını etkilememeli");
});

test("Manşet seçilen yeni haberler görünür ilk beş slayda otomatik girer", async () => {
  const beforeResponse = await request("/api/homepage-layout");
  assert.equal(beforeResponse.status, 200);
  const beforeLayout = (await beforeResponse.json()).layout;
  const titles = [
    "Manşet görünürlük test haberi bir",
    "Manşet görünürlük test haberi iki",
    "Manşet görünürlük test haberi üç",
  ];
  const createdIds = [];
  for (const title of titles) {
    const response = await request("/api/articles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        slug: "", title,
        spot: `${title} için manşet sırası hatasını yakalayan yeterince açıklayıcı test spotu.`,
        body: `${title} için hazırlanan haber metni manşet görünürlük davranışını doğrular. Haber manşet olarak seçildiğinde eski ilk beş kaydın arkasında kalmamalı ve ana sayfada hemen görünmelidir.`,
        category: "Gündem", status: "published", heroImage: "/news/studio.jpg", imageAlt: `${title} görseli`, videoUrl: "", author: "Koza TV Haber Merkezi", sourceName: "Koza TV", sourceUrl: "", seoTitle: "", seoDescription: "", isBreaking: 0, isFeatured: 1, homepagePlacement: "slider", homepageOrder: 100, headlinePosition: "left-bottom",
      }),
    });
    assert.equal(response.status, 201);
    const article = (await response.json()).article;
    assert.equal(article.homepageOrder, 1, "Yeni manşet varsayılan sıra 100'de bırakılmamalı");
    createdIds.push(article.id);
  }

  const records = await request("/api/articles?limit=100");
  const articles = (await records.json()).articles.filter((article) => createdIds.includes(article.id));
  const positions = new Map(articles.map((article) => [article.title, article.homepageOrder]));
  assert.deepEqual(titles.map((title) => positions.get(title)), [3, 2, 1], "Son seçilen manşet en öne, önceki seçimler sırayla arkasına gelmeli");

  const home = await html("/");
  for (const title of titles) assert.match(home, new RegExp(title), `${title} görünür ilk beş manşette yer almalı`);
  const afterLayout = (await (await request("/api/homepage-layout")).json()).layout;
  assert.equal(afterLayout.slider.length, 5, "Canlı slider hiçbir zaman beş haberi aşmamalı");
  const displaced = beforeLayout.slider.filter((article) => !afterLayout.slider.some((current) => current.id === article.id));
  assert.ok(displaced.length >= 1, "Yeni manşetler eski manşetlerden en az birini dışarı çıkarmalı");
  for (const article of displaced) assert.ok(afterLayout.latest.some((current) => current.id === article.id), `${article.title} kaybolmadan Son Haberler'e inmeli`);
});

test("Ana Sayfa Düzeni yalnız yönetici tarafından ve açık kaydetmeyle sıralanır", async () => {
  const anonymous = await anonymousRequest("/api/homepage-layout");
  assert.equal(anonymous.status, 401);
  const publisher = await createRoleSession("publisher", "AnaSayfaDuzeniYetkisi");
  const forbidden = await anonymousRequest("/api/homepage-layout", { headers: { cookie: publisher.cookie } });
  assert.equal(forbidden.status, 403);

  const response = await request("/api/homepage-layout");
  assert.equal(response.status, 200);
  const initial = await response.json();
  assert.equal(initial.layout.slider.length, 5);
  assert.ok(initial.layout.latest.length > 0);
  assert.equal(typeof initial.revision, "string");

  const allIds = [...initial.layout.slider, ...initial.layout.side, ...initial.layout.below, ...initial.layout.latest].map((article) => article.id);
  const tooMany = await request("/api/homepage-layout", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: initial.revision, layout: { slider: allIds.slice(0, 6), side: [], below: [] } }) });
  assert.equal(tooMany.status, 400, "Slider için altıncı haber reddedilmeli");
  const duplicate = await request("/api/homepage-layout", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: initial.revision, layout: { slider: [allIds[0]], side: [allIds[0]], below: [] } }) });
  assert.equal(duplicate.status, 400, "Aynı haber iki ana sayfa alanında bulunmamalı");
  const stale = await request("/api/homepage-layout", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: "eski-surum", layout: { slider: initial.layout.slider.map((article) => article.id), side: initial.layout.side.map((article) => article.id), below: initial.layout.below.map((article) => article.id) } }) });
  assert.equal(stale.status, 409, "Eski ekran yeni düzenin üzerine yazmamalı");

  const removed = initial.layout.slider.at(-1);
  const nextLayout = {
    slider: initial.layout.slider.slice(0, -1).reverse().map((article) => article.id),
    side: initial.layout.side.map((article) => article.id),
    below: initial.layout.below.map((article) => article.id),
  };
  const savedResponse = await request("/api/homepage-layout", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: initial.revision, layout: nextLayout }) });
  assert.equal(savedResponse.status, 200);
  const saved = await savedResponse.json();
  assert.deepEqual(saved.layout.slider.map((article) => article.id), nextLayout.slider);
  assert.ok(saved.layout.latest.some((article) => article.id === removed.id), "Manşetten çıkarılan haber Son Haberler'e gitmeli");
  assert.ok(saved.movedToLatest.includes(removed.id));

  const restored = await request("/api/homepage-layout", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: saved.revision, layout: { slider: initial.layout.slider.map((article) => article.id), side: initial.layout.side.map((article) => article.id), below: initial.layout.below.map((article) => article.id) } }) });
  assert.equal(restored.status, 200, "Test sonunda ilk ana sayfa düzeni geri yüklenmeli");
});

test("üç manşet alanından düşen eski haberler Son Haberler'in başında düşme sırasıyla görünür", async (t) => {
  const fixtureDb = new Database(process.env.KOZA_DB_PATH);
  const original = fixtureDb.prepare("SELECT * FROM articles").all();
  const createdIds = [];
  const createdRedirectPaths = [];
  t.after(() => {
    fixtureDb.pragma("foreign_keys = ON");
    fixtureDb.transaction(() => {
      for (const path of createdRedirectPaths) fixtureDb.prepare("DELETE FROM redirects WHERE from_path=?").run(path);
      for (const id of createdIds) fixtureDb.prepare("DELETE FROM articles WHERE id=?").run(id);
      const columns = ["homepage_placement", "homepage_order", "is_featured", "edit_version", "updated_at"];
      if (Object.hasOwn(original[0], "homepage_latest_at")) columns.push("homepage_latest_at");
      const restore = fixtureDb.prepare(`UPDATE articles SET ${columns.map((column) => `${column}=?`).join(",")} WHERE id=?`);
      for (const article of original) restore.run(...columns.map((column) => article[column]), article.id);
    })();
    fixtureDb.close();
  });
  const create = async (placement, publishedAt, status = "published") => {
    const title = `Otomatik düşme testi ${createdIds.length + 1} ${placement}`;
    const response = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      title, spot: `${title} için yeterince açıklayıcı regresyon testi spotu.`,
      body: "Bu test, manşetten çıkan eski tarihli haberlerin arşivde kaybolmadan Son Haberler alanında ilk sırada görünmesini ve sıralarını kalıcı olarak korumasını doğrular.",
      category: "Gündem", status, heroImage: "/news/studio.jpg", imageAlt: title, homepagePlacement: placement, publishedAt,
      scheduledAt: status === "scheduled" ? Date.now() + 3600_000 : null,
    }) });
    assert.equal(response.status, 201, await response.clone().text());
    const article = (await response.json()).article;
    createdIds.push(article.id);
    return article;
  };
  const layout = async () => (await (await request("/api/homepage-layout")).json());
  const visibleLatest = async () => {
    const home = await html("/");
    const section = home.split('class="main-columns latest-news-section"')[1]?.split("</section>")[0] || "";
    return [...section.matchAll(/href="\/haber\/([^"]+)" class="news-card/g)].map((match) => match[1]);
  };
  const oldDate = Date.UTC(2020, 0, 1);
  for (const [placement, capacity] of Object.entries(homepagePlacementLimits)) {
    for (let index = 0; index < capacity; index++) await create(placement, oldDate + index);
  }
  // Both public (13) and admin (60) limits used to hide these old displaced records.
  for (let index = 0; index < 65; index++) await create("latest", Date.now() - 60_000 + index);
  const fallen = [];
  for (const placement of ["slider", "below", "side", "slider"]) {
    const before = await layout();
    const last = before.layout[placement].at(-1);
    await create(placement, Date.now());
    fallen.unshift(last);
    const after = await layout();
    assert.equal(after.layout[placement].length, homepagePlacementLimits[placement]);
    assert.deepEqual(after.layout.latest.slice(0, fallen.length).map((article) => article.id), fallen.map((article) => article.id), `${placement}: eski tarihli düşen haberler ilk sıralarda olmalı`);
    assert.deepEqual((await visibleLatest()).slice(0, fallen.length), fallen.map((article) => article.slug), "Ziyaretçi ve yönetici aynı Son Haberler sırasını görmeli");
    const row = fixtureDb.prepare("SELECT published_at,is_featured FROM articles WHERE id=?").get(last.id);
    assert.equal(row.published_at, last.publishedAt, "Gerçek yayın tarihi değiştirilmemeli");
    assert.equal(row.is_featured, 0);
  }
  const unchanged = (await layout()).layout.latest.map((article) => article.id);
  const edit = (await layout()).layout.latest[2];
  createdRedirectPaths.push(`/haber/${edit.slug}`);
  const saved = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...edit, title: `${edit.title} düzeltildi` }) });
  assert.equal(saved.status, 200);
  assert.deepEqual((await layout()).layout.latest.map((article) => article.id), unchanged, "Sadece metin düzeltmek haberin giriş sırasını değiştirmemeli");

  // A draft or future scheduled article cannot evict a live headline.
  const beforeSchedule = await layout();
  const scheduled = await create("side", null, "scheduled");
  await create("slider", null, "draft");
  assert.deepEqual((await layout()).layout.side.map((article) => article.id), beforeSchedule.layout.side.map((article) => article.id));
  fixtureDb.prepare("UPDATE articles SET scheduled_at=? WHERE id=?").run(Date.now() - 1, scheduled.id);
  const due = await layout();
  assert.equal(due.layout.side[0].id, scheduled.id);
  assert.equal(due.layout.latest[0].id, beforeSchedule.layout.side.at(-1).id, "Planlı yayın da düşen haberi Son Haberler'in başına almalı");
  assert.equal((await visibleLatest())[0], beforeSchedule.layout.side.at(-1).slug);

  const draft = await create("below", null, "draft");
  const beforeWorkflow = await layout();
  for (const action of ["submit_review", "approve", "publish"]) {
    const response = await request("/api/editorial", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "workflow", articleId: draft.id, action }) });
    assert.equal(response.status, 200);
  }
  assert.equal((await layout()).layout.latest[0].id, beforeWorkflow.layout.below.at(-1).id, "Editoryal yayın aynı otomatik sırayı kullanmalı");

  // Multiple moves in one explicit save retain the preview's arrival order.
  const beforeMoves = await layout();
  let preview = beforeMoves.layout;
  const limits = { ...homepagePlacementLimits, latest: 60 };
  const incoming = preview.latest.slice(0, 3);
  const displaced = [];
  for (const [index, placement] of ["slider", "side", "below"].entries()) {
    displaced.unshift(preview[placement].at(-1));
    preview = moveHomepageLayoutCard(preview, incoming[index].id, placement, 0, limits);
  }
  const payload = { revision: beforeMoves.revision, layout: Object.fromEntries(Object.entries(preview).map(([placement, articles]) => [placement, articles.map((article) => article.id)])) };
  assert.equal((await layout()).revision, beforeMoves.revision, "Önizleme kaydedilmeden sıra değişmemeli");
  const savedLayout = await request("/api/homepage-layout", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  assert.equal(savedLayout.status, 200);
  assert.deepEqual((await savedLayout.json()).layout.latest.slice(0, 3).map((article) => article.id), displaced.map((article) => article.id));
  assert.deepEqual((await visibleLatest()).slice(0, 3), displaced.map((article) => article.slug));
  const current = await layout();
  const staleSave = await request("/api/homepage-layout", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  assert.equal(staleSave.status, 409);
  const staleArticle = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(displaced[0]) });
  assert.equal(staleArticle.status, 409, "Açık eski haber formu düşen kaydı yeniden manşete taşıyamamalı");
  const denied = await anonymousRequest("/api/homepage-layout", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...payload, revision: current.revision }) });
  assert.equal(denied.status, 401);
  const invalid = await request("/api/homepage-layout", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ revision: current.revision, layout: { slider: [999999999], side: [], below: [] } }) });
  assert.equal(invalid.status, 400);
  assert.deepEqual((await layout()).layout.latest.map((article) => article.id), current.layout.latest.map((article) => article.id), "Reddedilen işlemler kuyruğa dokunmamalı");
  const fresh = await create("latest", Date.now());
  assert.equal((await visibleLatest())[0], fresh.slug, "Doğrudan Son Haberler'e yayınlanan yeni haber de aynı sıranın başına girmeli");
});

test("yalnız yönetici Şimdi yayınla ile haberi doğrudan yayına alabilir", async () => {
  const article = {
    slug: "", title: "Yönetici doğrudan yayınlama regresyon haberi", spot: "Yönetici düğmesinin ek onay adımı olmadan çalıştığını doğrulayan ayrıntılı test spotu.",
    body: "Bu test haberi, yönetici rolündeki kullanıcının Şimdi yayınla düğmesine bastığında haberin doğrudan yayınlanmasını doğrular. Diğer roller aynı işlemi yapamaz.",
    category: "Gündem", status: "review", heroImage: "/news/studio.jpg", imageAlt: "Koza TV yönetici yayın testi", videoUrl: "", author: "Koza TV Haber Merkezi", sourceName: "Koza TV", sourceUrl: "", seoTitle: "", seoDescription: "", isBreaking: 0, isFeatured: 0,
  };
  const created = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(article) });
  assert.equal(created.status, 201);
  const draft = (await created.json()).article;
  assert.equal(draft.workflowState, "editor_review");
  const published = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...draft, status: "published" }) });
  assert.equal(published.status, 200);
  const publishedArticle = (await published.json()).article;
  assert.equal(publishedArticle.status, "published");
  assert.equal(publishedArticle.workflowState, "published");
  assert.equal(publishedArticle.homepagePlacement, "latest", "Konum seçilmeyen haber Son Haberler varsayılanına gitmeli");
  assert.match(await html(`/haber/${publishedArticle.slug}`), /Yönetici doğrudan yayınlama regresyon haberi/);

  const publisher = await createRoleSession("publisher", "DogrudanYayinYetkisi");
  const forbidden = await anonymousRequest("/api/articles", { method: "POST", headers: { "content-type": "application/json", cookie: publisher.cookie }, body: JSON.stringify({ ...article, title: "Yayın yönetmeni doğrudan yayınlayamaz", slug: "", status: "published" }) });
  assert.equal(forbidden.status, 403);
  assert.match((await forbidden.json()).error, /yalnızca yönetici/i);

  const publisherDraftResponse = await anonymousRequest("/api/articles", { method: "POST", headers: { "content-type": "application/json", cookie: publisher.cookie }, body: JSON.stringify({ ...article, title: "Yayın stüdyosu yönetici yetki testi", slug: "", status: "draft" }) });
  assert.equal(publisherDraftResponse.status, 201);
  const publisherDraft = (await publisherDraftResponse.json()).article;
  for (const action of ["submit_review", "approve"]) {
    const transition = await request("/api/editorial", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "workflow", articleId: publisherDraft.id, action }) });
    assert.equal(transition.status, 200);
  }
  const forbiddenWorkflowPublish = await anonymousRequest("/api/editorial", { method: "POST", headers: { "content-type": "application/json", cookie: publisher.cookie }, body: JSON.stringify({ type: "workflow", articleId: publisherDraft.id, action: "publish" }) });
  assert.equal(forbiddenWorkflowPublish.status, 403);

  const [panelSource, studioSource] = await Promise.all([
    readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/admin/workflow-studio.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(panelSource, /const canPublish = currentUser\.role === "admin";/);
  assert.match(studioSource, /const canPublish = role === "admin";/);
});

test("haber her kaydedildiğinde URL başlıktan yenilenir ve eski yayın adresi kalıcı yönlendirmeyle korunur", async () => {
  const temporaryTitle = `Geçici deneme başlığı ${process.pid}`;
  const finalTitle = `Okullarda güvenlik tedbirleri artırıldı ${process.pid}`;
  const correctedTitle = `Okullarda yeni güvenlik tedbirleri artırıldı ${process.pid}`;
  const draftRevisionTitle = `Okullarda güvenlik tedbirleri yeniden değerlendirildi ${process.pid}`;
  const republishedTitle = `Okullarda güvenlik tedbirleri güncellendi ${process.pid}`;
  const payload = {
    slug: "",
    title: temporaryTitle,
    spot: "Taslak başlığı değiştikten sonra haber adresinin doğru ve güvenli biçimde güncellendiğini doğrulayan ayrıntılı test spotu.",
    body: "Bu regresyon haberi, geçici bir başlıkla oluşturulan taslağın son başlığı yazıldığında URL adresinin güncellenmesini doğrular. Yayındaki adres değişirse eski bağlantı ziyaretçileri ve arama motorlarını kaybetmeden yeni adrese yönlendirir.",
    category: "Gündem",
    status: "draft",
    heroImage: "/news/studio.jpg",
    imageAlt: "Koza TV URL güvenliği testi",
    videoUrl: "",
    author: "Koza TV Haber Merkezi",
    sourceName: "Koza TV",
    sourceUrl: "",
    seoTitle: "",
    seoDescription: "",
    isBreaking: 0,
    isFeatured: 0,
  };

  const created = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  assert.equal(created.status, 201);
  const temporaryDraft = (await created.json()).article;
  assert.equal(temporaryDraft.slug, slugify(temporaryTitle));

  const renamed = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...temporaryDraft, title: finalTitle, status: "draft" }) });
  assert.equal(renamed.status, 200);
  const finalDraft = (await renamed.json()).article;
  assert.equal(finalDraft.slug, slugify(finalTitle), "Taslak URL'si formdan gelen eski slug yerine güncel başlıktan üretilmeli");

  const duplicate = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...payload, title: finalTitle }) });
  assert.equal(duplicate.status, 201, "Aynı başlıktaki ikinci taslak güvenli bir URL son eki almalı");
  assert.equal((await duplicate.json()).article.slug, `${slugify(finalTitle)}-2`);

  const published = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...finalDraft, status: "published" }) });
  assert.equal(published.status, 200);
  const publishedArticle = (await published.json()).article;
  assert.equal(publishedArticle.slug, slugify(finalTitle), "İlk yayın adresi son taslak başlığıyla eşleşmeli");

  const titleOnly = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...publishedArticle, title: correctedTitle, status: "published" }) });
  assert.equal(titleOnly.status, 200);
  const refreshedArticle = (await titleOnly.json()).article;
  assert.equal(refreshedArticle.slug, slugify(correctedTitle));

  const withdrawnDraft = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...refreshedArticle, title: draftRevisionTitle, status: "draft" }) });
  assert.equal(withdrawnDraft.status, 200);
  const firstDraftRevision = (await withdrawnDraft.json()).article;
  assert.equal(firstDraftRevision.slug, slugify(draftRevisionTitle));

  const renamedAgain = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...firstDraftRevision, title: republishedTitle, status: "draft" }) });
  assert.equal(renamedAgain.status, 200);
  const finalDraftRevision = (await renamedAgain.json()).article;
  assert.equal(finalDraftRevision.slug, slugify(republishedTitle), "Taslağa çekilen eski yayın her kayıtta güncel başlığa geçmeli");

  const republished = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...finalDraftRevision, status: "published" }) });
  assert.equal(republished.status, 200);
  const finalArticle = (await republished.json()).article;

  const oldAddress = await anonymousRequest(`/haber/${publishedArticle.slug}`, { redirect: "manual" });
  assert.equal(oldAddress.status, 308, "Eski yayın adresi kalıcı yönlendirme vermeli");
  assert.equal(oldAddress.headers.get("location"), `/haber/${finalArticle.slug}`);
  const correctedAddress = await anonymousRequest(`/haber/${refreshedArticle.slug}`, { redirect: "manual" });
  assert.equal(correctedAddress.status, 308);
  assert.equal(correctedAddress.headers.get("location"), `/haber/${finalArticle.slug}`, "Önceki yayın adresleri ara taslak adresinde kalmamalı");
  assert.match(await html(`/haber/${finalArticle.slug}`), new RegExp(republishedTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));

  const redirects = (await (await request("/api/redirects")).json()).redirects;
  assert.ok(redirects.some((item) => item.fromPath === `/haber/${publishedArticle.slug}` && item.toPath === `/haber/${finalArticle.slug}` && item.kind === "permanent" && item.active === 1));
  assert.ok(!redirects.some((item) => item.fromPath === item.toPath), "URL yenileme kendi kendine yönlendirme üretmemeli");

  const panelSource = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(panelSource, /regenerateSlug|regenerate-article-slug|URL.yi güncel başlıktan yeniden oluştur/, "Editörün teknik URL seçeneğiyle uğraşmaması gerekir");
});

test("profesyonel editoryal akış revizyon, yorum ve işlem geçmişi tutar", async () => {
  const articles = await request("/api/articles?limit=100");
  const article = (await articles.json()).articles[0];
  const comment = await request("/api/editorial", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "comment", articleId: article.id, note: "Kapak görselinin kaynağı doğrulandı." }) });
  assert.equal(comment.status, 201);
  const timeline = await request(`/api/editorial?articleId=${article.id}`);
  assert.equal(timeline.status, 200);
  const data = await timeline.json();
  assert.ok(data.revisions.length >= 1);
  assert.ok(data.comments.some((item) => item.body.includes("kaynağı doğrulandı")));
  assert.ok(Array.isArray(data.events));
  assert.ok(Array.isArray(data.report));
  const blocked = await anonymousRequest("/api/editorial?articleId=1");
  assert.equal(blocked.status, 401);
});

test("haber API geçersiz içerik ve kaynak adreslerini reddeder", async () => {
  const invalidArticle = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ title: "Kısa", status: "draft" }) });
  assert.equal(invalidArticle.status, 400);
  const invalidArticleBody = await invalidArticle.json();
  assert.ok(invalidArticleBody.fields.title);
  assert.ok(invalidArticleBody.fields.heroImage, "Fotoğrafsız haber taslak olarak bile kaydedilmemeli");

  const invalidSource = await request("/api/sources", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Güvensiz", url: "javascript:alert(1)" }) });
  assert.equal(invalidSource.status, 400);
  const source = await request("/api/sources", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Koza Test Ajansı", url: "https://example.com/koza-feed", provider: "other", feedFormat: "json", authType: "bearer", secretEnv: "KOZA_AGENCY_TEST_TOKEN", publishMode: "review", pollIntervalMinutes: 15, defaultCategory: "Gündem" }) });
  assert.equal(source.status, 201);
  const sourceBody = await source.json();
  testAgencySourceId = sourceBody.source.id;
  assert.equal(sourceBody.source.credentialReady, true);
  assert.equal(sourceBody.source.publishMode, "review");
  assert.doesNotMatch(JSON.stringify(sourceBody), /test-gizli-ajans-anahtari/, "API gerçek ajans anahtarını döndürmemeli");
  const updated = await request("/api/sources", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...sourceBody.source, publishMode: "auto", active: 0 }) });
  assert.equal(updated.status, 200);
  assert.equal((await updated.json()).source.publishMode, "auto");
  const blockedPull = await anonymousRequest("/api/agency", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "pull", sourceId: sourceBody.source.id }) });
  assert.equal(blockedPull.status, 401);
});

test("ajans haberi yalnız kendi kaynağına ait bilgilendirme ve kayıt kimliğini gösterir", async () => {
  assert.ok(testAgencySourceId > 0);
  const article = { slug: "", title: "Ajans bilgilendirmesi görünürlük test haberi", spot: "Ajans kaynağına özel açıklamanın ziyaretçi sayfasında görünmesini doğrulayan ayrıntılı spot.", body: "Bu haber metni ajans kaynağına bağlı yasal bilgilendirme alanını doğrulamak için hazırlanmıştır. Kaynak kimliği ve sisteme alınma zamanı yalnız ilgili ajans haberinde gösterilir.", category: "Gündem", status: "draft", heroImage: "/news/gorsel-yok.svg", imageAlt: "Ajans haberi için tarafsız görsel", videoUrl: "", author: "Test Ajansı", sourceName: "Koza Test Ajansı", sourceUrl: "https://example.com/original", seoTitle: "", seoDescription: "", isBreaking: 0, isFeatured: 0 };
  const created = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(article) });
  assert.equal(created.status, 201);
  const record = (await created.json()).article;
  testAgencyArticleId = record.id;
  testAgencyArticleSlug = record.slug;
  for (const action of ["submit_review", "approve", "publish"]) {
    const transition = await request("/api/editorial", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "workflow", articleId: record.id, action }) });
    assert.equal(transition.status, 200);
  }
  await execFileAsync("sqlite3", [process.env.KOZA_DB_PATH, `UPDATE articles SET agency_source_id=${testAgencySourceId},agency_external_id='AJANS-TEST-42',agency_credit='Koza Test Ajansı',agency_received_at=${Date.now()} WHERE id=${record.id};`]);
  const body = primaryArticleHtml(await html(`/haber/${record.slug}`));
  assert.match(body, /AJANS HABERİ/);
  assert.match(body, /Ajans kayıt no:[\s\S]{0,80}AJANS-TEST-42/);
  assert.match(body, /Koza Test Ajansı tarafından servis edilmiş/);
  const normal = primaryArticleHtml(await html("/haber/turkiyenin-gundemi-koza-tv-haber-merkezinde"));
  assert.doesNotMatch(normal, /Ajans kayıt no:/, "Koza TV'nin kendi haberinde blanket ajans metni gösterilmemeli");
});

test("kapak fotoğrafının kaynağı haber ve ajans kaynaklarından bağımsız yayımlanır", async (t) => {
  const { JSDOM } = await import("jsdom");
  const db = new Database(process.env.KOZA_DB_PATH);
  const ids = [];
  t.after(() => {
    for (const id of ids) db.prepare("DELETE FROM articles WHERE id=?").run(id);
    db.close();
  });
  const input = {
    title: "Kütüphane sergisinin ilk gününden kareler", category: "Fotoğraf kaynağı testi",
    spot: "Kütüphanedeki serginin açılışına okurlar yoğun ilgi gösterdi.", body: "Sergi bir hafta açık kalacak.",
    status: "published", heroImage: "/news/studio.jpg", imageAlt: "Serginin açılışı", sourceName: "HABER MERKEZİ",
    agencyCredit: "Ajans telif kaydı", publishedAt: Date.now() - 60000,
  };
  const send = data => ({ method: data.id ? "PATCH" : "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  async function save(data) {
    const response = await request("/api/articles", send(data));
    assert.equal(response.status, data.id ? 200 : 201);
    const { article } = await response.json();
    if (!data.id) ids.push(article.id);
    return article;
  }
  const page = async article => new JSDOM(await html("/haber/" + article.slug)).window.document;
  const first = await save(input);
  assert.equal((await page(first)).querySelector(".article-figure figcaption"), null);
  const saved = await save({ ...first, photoSource: "  Anadolu Ajansı (AA)  " });
  assert.equal(saved.photoSource, "Anadolu Ajansı (AA)");
  assert.equal(db.prepare("SELECT photo_source FROM articles WHERE id=?").get(saved.id).photo_source, saved.photoSource);
  const detail = await page(saved);
  assert.equal(detail.querySelector(".article-figure > div + figcaption").textContent, "Fotoğraf: Anadolu Ajansı (AA)");
  assert.equal(detail.querySelector(".article-figure img").alt, input.imageAlt);
  assert.equal(detail.querySelector(".source-box strong").textContent, input.sourceName);
  assert.equal(saved.agencyCredit, input.agencyCredit);
  const next = await save({ ...input, title: "Kitap sergisinden yeni fotoğraflar", publishedAt: Date.now(), photoSource: "Ayşe & Ali", sourceName: "" });
  const feed = await page(next);
  assert.equal(feed.querySelector(".article-figure figcaption").textContent, "Fotoğraf: Ayşe & Ali");
  assert.equal(feed.querySelector(".article-body .source-box"), null);
  assert.equal(feed.querySelector(".continuous-article > figure figcaption").textContent, "Fotoğraf: Anadolu Ajansı (AA)");
  const { photoSource, ...legacy } = saved;
  const kept = await save(legacy);
  assert.equal(kept.photoSource, photoSource);
  const cleared = await save({ ...kept, photoSource: "   " });
  assert.equal(cleared.photoSource, "");
  assert.equal((await page(cleared)).querySelector(".article-figure figcaption"), null);
  assert.equal(cleared.sourceName, input.sourceName);
  const { photoSource: previous, ...withoutSource } = next;
  assert.equal(previous, "Ayşe & Ali");
  assert.equal((await save({ ...withoutSource, heroImage: "/news/gundem.jpg" })).photoSource, "");
});

test("fotoğraf kaynağında metin sınırı, geçersiz giriş ve yazma yetkisi korunur", async () => {
  const input = {
    title: "Fotoğraf kaynağında doğrulama kontrolü", category: "Gündem", body: "Test içeriği",
    spot: "Fotoğraf kaynağı alanının sınır ve yetki kontrolleri.", heroImage: "/news/studio.jpg", status: "draft",
    photoSource: "Ş".repeat(160),
  };
  assert.ok(validateArticleInput(input).valid);
  const send = data => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  for (const photoSource of ["a".repeat(161), ["AA"], "<script>1</script>", "AA\nDHA"]) {
    const response = await request("/api/articles", send({ ...input, photoSource }));
    assert.equal(response.status, 400);
    assert.ok((await response.json()).fields.photoSource);
  }
  assert.equal((await anonymousRequest("/api/articles", send(input))).status, 401);
  const { cookie } = await createRoleSession("viewer", "FotoKaynak");
  assert.equal((await anonymousRequest("/api/articles", { ...send(input), headers: { ...send(input).headers, cookie } })).status, 403);
});

test("fotoğraf kaynağı iki editörde kapak alanında düzenlenir ve okunaklı önizlenir", async () => {
  const read = file => readFile(new URL(file, projectRoot), "utf8");
  for (const path of ["app/admin/panel.tsx", "app/admin/workflow-studio.tsx"]) {
    const source = await read(path);
    assert.match(source, /<PhotoSourceField value=\{(?:form|selected)\.photoSource\}/);
    assert.match(source, /<PhotoCredit source=\{(?:form|selected)\.photoSource\}/);
    assert.ok(source.indexOf("<PhotoSourceField ") < source.search(/value=\{(?:form|selected)\.sourceName\}/));
  }
  const css = await read("app/globals.css");
  assert.doesNotMatch(css, /\.article-container>figure figcaption\{[^}]*font-size:8px/);
  assert.match(css, /\.photo-credit\{[^}]*font:400 8px\/1\.45[^}]*overflow-wrap:anywhere/);
  assert.match(await read("db/postgres-schema.sql"), /photo_source TEXT NOT NULL DEFAULT ''/);
});

test("ajans kimliği, kredi ve kaynak bağlantısı haber bazında isteğe bağlı düzenlenir", async () => {
  assert.ok(testAgencyArticleId > 0 && testAgencyArticleSlug);
  const articles = await request("/api/articles?limit=100");
  const current = (await articles.json()).articles.find((item) => item.id === testAgencyArticleId);
  assert.equal(current.agencySourceId, testAgencySourceId);
  const detached = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...current, sourceName: "", sourceUrl: "", agencySourceId: null, agencyExternalId: "", agencyCredit: "", agencyEditorialLock: 0, status: "published" }) });
  assert.equal(detached.status, 200);
  const detachedArticle = (await detached.json()).article;
  assert.equal(detachedArticle.agencySourceId, null);
  assert.equal(detachedArticle.agencyExternalId, "");
  assert.equal(detachedArticle.sourceName, "");
  const detachedPage = primaryArticleHtml(await html(`/haber/${testAgencyArticleSlug}`));
  assert.doesNotMatch(detachedPage, /AJANS HABERİ|Ajans kayıt no:|class="source-box"/, "Ajans bağlantısı kaldırılan haberde zorunlu kaynak kutusu kalmamalı");

  const sourceResponse = await request("/api/sources");
  const source = (await sourceResponse.json()).sources.find((item) => item.id === testAgencySourceId);
  const optionalDisclaimer = await request("/api/sources", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...source, disclaimer: "" }) });
  assert.equal(optionalDisclaimer.status, 200);
  const attached = await request("/api/articles", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...detachedArticle, sourceName: "Koza Test Ajansı", agencySourceId: testAgencySourceId, agencyExternalId: "", agencyCredit: "", agencyEditorialLock: 1, status: "published" }) });
  assert.equal(attached.status, 200);
  const attachedPage = primaryArticleHtml(await html(`/haber/${testAgencyArticleSlug}`));
  assert.match(attachedPage, /AJANS HABERİ/);
  assert.doesNotMatch(attachedPage, /Ajans kayıt no:|otomatik olarak alınmıştır/, "Boş kayıt numarası ve açıklama ziyaretçiye zorla eklenmemeli");
});

test("muhabir yalnız atanmış taslağını düzenler; editör ajans akışını çalıştıramaz ve planlama yapamaz", async () => {
  const reporter = await createRoleSession("reporter", "MuhabirYetki");
  const editor = await createRoleSession("editor", "EditorYetki");
  const baseArticle = { slug: "", title: "Muhabir rol sınırı için yeterince uzun test haberi", spot: "Muhabirin yalnız kendisine atanmış içeriği düzenlediğini doğrulayan ayrıntılı test spotu.", body: "Bu test haberi rol sınırlarını doğrulamak amacıyla hazırlanmıştır. Muhabir kendi taslağını düzenleyebilir ancak başka kullanıcıların haberlerini değiştiremez veya yayını planlayamaz.", category: "Gündem", status: "draft", heroImage: "/news/gorsel-yok.svg", imageAlt: "Rol sınırı test görseli", videoUrl: "", author: "Test Muhabiri", sourceName: "", sourceUrl: "", seoTitle: "", seoDescription: "", isBreaking: 0, isFeatured: 0, agencySourceId: null, agencyExternalId: "", agencyCredit: "", agencyEditorialLock: 0 };
  const reporterCreated = await anonymousRequest("/api/articles", { method: "POST", headers: { "content-type": "application/json", cookie: reporter.cookie }, body: JSON.stringify(baseArticle) });
  assert.equal(reporterCreated.status, 201);
  const own = (await reporterCreated.json()).article;
  assert.equal(own.assignedTo, reporter.user.id, "Muhabirin oluşturduğu taslak kendisine atanmalı");
  const ownEdit = await anonymousRequest("/api/articles", { method: "PATCH", headers: { "content-type": "application/json", cookie: reporter.cookie }, body: JSON.stringify({ ...own, title: `${own.title} güncellendi`, status: "draft" }) });
  assert.equal(ownEdit.status, 200);
  const forbiddenAgency = await anonymousRequest("/api/articles", { method: "PATCH", headers: { "content-type": "application/json", cookie: reporter.cookie }, body: JSON.stringify({ ...(await ownEdit.json()).article, agencySourceId: testAgencySourceId, agencyExternalId: "YETKISIZ", status: "draft" }) });
  assert.equal(forbiddenAgency.status, 403);
  const forbiddenSchedule = await anonymousRequest("/api/articles", { method: "PATCH", headers: { "content-type": "application/json", cookie: reporter.cookie }, body: JSON.stringify({ ...(await (await anonymousRequest("/api/articles?limit=100", { headers: { cookie: reporter.cookie } })).json()).articles[0], status: "scheduled", scheduledAt: Date.now() + 60_000 }) });
  assert.equal(forbiddenSchedule.status, 403);
  const unassigned = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...baseArticle, title: "Başka kullanıcıya ait düzenlenemeyen test haberi" }) });
  const other = (await unassigned.json()).article;
  const forbiddenOther = await anonymousRequest("/api/articles", { method: "PATCH", headers: { "content-type": "application/json", cookie: reporter.cookie }, body: JSON.stringify({ ...other, title: `${other.title} müdahale`, status: "draft" }) });
  assert.equal(forbiddenOther.status, 403);
  const editorPull = await anonymousRequest("/api/agency", { method: "POST", headers: { "content-type": "application/json", cookie: editor.cookie }, body: JSON.stringify({ action: "pull", sourceId: testAgencySourceId }) });
  assert.equal(editorPull.status, 403);
  const editorSchedule = await anonymousRequest("/api/articles", { method: "PATCH", headers: { "content-type": "application/json", cookie: editor.cookie }, body: JSON.stringify({ ...other, status: "scheduled", scheduledAt: Date.now() + 60_000 }) });
  assert.equal(editorSchedule.status, 403);
});

test("oturumsuz haber ve kaynak yazma istekleri kapalıdır", async () => {
  const externalHeaders = { "content-type": "application/json", host: "46.225.169.52", "x-forwarded-host": "46.225.169.52" };
  const blockedArticle = await anonymousRequest("/api/articles", { method: "POST", headers: externalHeaders, body: "{}" });
  const blockedSource = await anonymousRequest("/api/sources", { method: "POST", headers: externalHeaders, body: "{}" });
  assert.equal(blockedArticle.status, 401);
  assert.equal(blockedSource.status, 401);
});

test("kategoriler admin API üzerinden oluşturulur, sıralanır ve menüden gizlenir", async () => {
  const initial = await request("/api/categories");
  assert.equal(initial.status, 200);
  const initialBody = await initial.json();
  assert.ok(initialBody.categories.length >= 9);
  assert.equal(initialBody.categories[0].name, "Gündem");

  const created = await request("/api/categories", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Sağlık", description: "Sağlık dünyasından doğrulanmış gelişmeler.", color: "#227755", navOrder: 15, isVisible: 1 }) });
  assert.equal(created.status, 201);
  const createdBody = await created.json();
  assert.equal(createdBody.category.slug, "saglik");

  const visibleHome = await html("/");
  assert.match(visibleHome, /href="\/kategori\/saglik"/);

  const hidden = await request("/api/categories", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...createdBody.category, isVisible: 0 }) });
  assert.equal(hidden.status, 200);
  const hiddenHome = await html("/");
  assert.doesNotMatch(hiddenHome, /href="\/kategori\/saglik"/);
  assert.match(await notFoundHtml("/kategori/saglik"), /bulunamadı/, "Menüden gizlenen kategori 404 dönmeli");

  const duplicate = await request("/api/categories", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Gündem" }) });
  assert.equal(duplicate.status, 409);
  const external = await anonymousRequest("/api/categories", { method: "POST", headers: { "content-type": "application/json", host: "46.225.169.52", "x-forwarded-host": "46.225.169.52" }, body: "{}" });
  assert.equal(external.status, 401);
});

test("fotoğraf ve videolar kalıcı medya alanına doğrulanarak yüklenir, aranır ve yeniden sunulur", async () => {
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl2nksAAAAASUVORK5CYII=", "base64");
  const form = new FormData();
  form.set("file", new Blob([png], { type: "image/png" }), "koza-test.png");
  form.set("altText", "Koza TV test görseli");
  form.set("credit", "Koza TV");
  const uploaded = await request("/api/media", { method: "POST", body: form });
  assert.equal(uploaded.status, 201);
  const uploadedBody = await uploaded.json();
  assert.match(uploadedBody.media.publicUrl, /^\/media\/\d{4}\/\d{2}\/[a-f0-9]{32}\.png$/);
  assert.equal(uploadedBody.media.altText, "Koza TV test görseli");
  const served = await request(uploadedBody.media.publicUrl);
  assert.equal(served.status, 200);
  assert.equal(served.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await served.arrayBuffer()), png);

  /* Gerçek boyutlu yeni bir haber fotoğrafı yüklenince dört WebP türevi yükleme
     sırasında hazırlanır; ana sayfa orijinal JPEG'i istemez. */
  const responsiveJpeg = await sharp(randomBytes(1600 * 900 * 3), { raw: { width: 1600, height: 900, channels: 3 } })
    .jpeg({ quality: 95 })
    .toBuffer();
  const responsiveForm = new FormData();
  responsiveForm.set("file", new Blob([responsiveJpeg], { type: "image/jpeg" }), "koza-responsive-test.jpg");
  responsiveForm.set("altText", "Duyarlı görsel test fotoğrafı");
  responsiveForm.set("credit", "Performans Laboratuvarı");
  const responsiveUpload = await request("/api/media", { method: "POST", body: responsiveForm });
  assert.equal(responsiveUpload.status, 201);
  const responsiveMedia = (await responsiveUpload.json()).media;
  const responsiveMatch = /^\/media\/(\d{4})\/(\d{2})\/([a-f0-9]{32})\.jpg$/.exec(responsiveMedia.publicUrl);
  assert.ok(responsiveMatch, "Yeni fotoğraf orijinal ve sabit içerik imzalı adresini korumalı");
  const [, responsiveYear, responsiveMonth, responsiveHash] = responsiveMatch;
  for (const width of [480, 768, 1024, 1440]) {
    const variantPath = join(process.env.KOZA_MEDIA_PATH, "_variants", responsiveYear, responsiveMonth, `${responsiveHash}-${width}.webp`);
    assert.ok((await stat(variantPath)).isFile(), `${width}px WebP yükleme sırasında hazırlanmalı`);
    const variant = await request(`/media/_variants/${responsiveYear}/${responsiveMonth}/${responsiveHash}-${width}.webp`);
    assert.equal(variant.status, 200);
    assert.equal(variant.headers.get("content-type"), "image/webp");
    assert.match(variant.headers.get("cache-control") ?? "", /immutable/);
    const variantBytes = Buffer.from(await variant.arrayBuffer());
    const metadata = await sharp(variantBytes).metadata();
    assert.equal(metadata.width, width);
    assert.ok(variantBytes.length < responsiveJpeg.length, `${width}px türev orijinalden küçük olmalı`);
  }
  assert.deepEqual(responsiveImageAttributes("https://example.com/dis-gorsel.jpg", { sizes: "50vw" }), { src: "https://example.com/dis-gorsel.jpg" }, "Harici görseller güvenli türev rotasına sokulmamalı");
  assert.deepEqual(responsiveImageAttributes("/news/gorsel-yok.svg", { sizes: "50vw" }), { src: "/news/gorsel-yok.svg" }, "Statik yer tutucu olduğu gibi kalmalı");
  assert.equal((await request(`/media/_variants/${responsiveYear}/${responsiveMonth}/${responsiveHash}-999.webp`)).status, 404, "İzin verilmeyen türev boyutu üretilmemeli");

  const brokenHash = "f".repeat(32);
  const brokenOriginal = Buffer.from([0xff, 0xd8, 0xff, 0x00, 0x01, 0x02]);
  await mkdir(join(process.env.KOZA_MEDIA_PATH, responsiveYear, responsiveMonth), { recursive: true });
  await writeFile(join(process.env.KOZA_MEDIA_PATH, responsiveYear, responsiveMonth, `${brokenHash}.jpg`), brokenOriginal);
  const safeFallback = await request(`/media/_variants/${responsiveYear}/${responsiveMonth}/${brokenHash}-480.webp`);
  assert.equal(safeFallback.status, 200, "Türev üretilemezse haber görseli tamamen kaybolmamalı");
  assert.equal(safeFallback.headers.get("content-type"), "image/jpeg");
  assert.equal(safeFallback.headers.get("cache-control"), "no-store", "Bozuk türev yanıtı kalıcı önbelleğe alınmamalı");
  assert.deepEqual(Buffer.from(await safeFallback.arrayBuffer()), brokenOriginal);

  const fixtureDb = new Database(process.env.KOZA_DB_PATH);
  const lead = fixtureDb.prepare("SELECT id,hero_image,image_alt FROM articles WHERE status='published' AND homepage_placement='slider' ORDER BY homepage_order,id LIMIT 1").get();
  assert.ok(lead, "Ana sayfa responsive görsel testi için manşet haberi bulunmalı");
  fixtureDb.prepare("UPDATE articles SET hero_image=?,image_alt=? WHERE id=?").run(responsiveMedia.publicUrl, "Duyarlı ana sayfa görseli", lead.id);
  fixtureDb.close();
  let responsiveHome;
  try {
    responsiveHome = await html("/");
  } finally {
    const restoreDb = new Database(process.env.KOZA_DB_PATH);
    restoreDb.prepare("UPDATE articles SET hero_image=?,image_alt=? WHERE id=?").run(lead.hero_image, lead.image_alt, lead.id);
    restoreDb.close();
  }
  for (const width of [480, 768, 1024, 1440]) assert.match(responsiveHome, new RegExp(`${responsiveHash}-${width}\\.webp ${width}w`), `Ana sayfa ${width}px adayını srcset içinde sunmalı`);
  const leadImageTag = responsiveHome.match(new RegExp(`<img[^>]*${responsiveHash}-1024\\.webp[^>]*>`))?.[0] ?? "";
  assert.match(leadImageTag, /fetchPriority="high"/i, "Yalnız ilk manşet yüksek önceliğini korumalı");
  assert.doesNotMatch(leadImageTag, new RegExp(responsiveMedia.publicUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), "Ana sayfa manşeti orijinal JPEG'i istememeli");
  const homeSource = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.ok((homeSource.match(/<ResponsiveImage/g) ?? []).length >= 4, "Ana sayfadaki bütün haber görsel bölgeleri responsive bileşeni kullanmalı");
  assert.doesNotMatch(homeSource, /<img src=\{(?:article|grid\[0\])\.heroImage\}/, "Ana sayfa haber kartları orijinal görseli doğrudan istememeli");

  const invalidForm = new FormData();
  invalidForm.set("file", new Blob(["zararlı içerik"], { type: "image/png" }), "sahte.png");
  const invalid = await request("/api/media", { method: "POST", body: invalidForm });
  assert.equal(invalid.status, 400);

  const mp4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02, 0x00, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31]);
  const videoForm = new FormData();
  videoForm.set("file", new Blob([mp4], { type: "video/mp4" }), "ozgur-ozel-meclis.mp4");
  videoForm.set("altText", "Özgür Özel Meclis konuşması");
  videoForm.set("credit", "Koza TV Arşiv");
  const videoUpload = await request("/api/media", { method: "POST", body: videoForm });
  assert.equal(videoUpload.status, 201);
  const videoBody = await videoUpload.json();
  assert.match(videoBody.media.publicUrl, /^\/media\/\d{4}\/\d{2}\/[a-f0-9]{32}\.mp4$/);
  assert.equal(videoBody.media.mimeType, "video/mp4");
  const videoRange = await request(videoBody.media.publicUrl, { headers: { range: "bytes=4-11" } });
  assert.equal(videoRange.status, 206, "Video ileri-geri sarma için byte range desteklemeli");
  assert.equal(videoRange.headers.get("content-type"), "video/mp4");
  assert.equal(videoRange.headers.get("accept-ranges"), "bytes");
  assert.equal(videoRange.headers.get("content-range"), `bytes 4-11/${mp4.length}`);
  assert.deepEqual(Buffer.from(await videoRange.arrayBuffer()), mp4.subarray(4, 12));
  const invalidVideoRange = await request(videoBody.media.publicUrl, { headers: { range: "bytes=-0" } });
  assert.equal(invalidVideoRange.status, 416, "Geçersiz video byte aralığı reddedilmeli");

  const invalidVideoForm = new FormData();
  invalidVideoForm.set("file", new Blob(["sahte video"], { type: "video/mp4" }), "sahte.mp4");
  const invalidVideo = await request("/api/media", { method: "POST", body: invalidVideoForm });
  assert.equal(invalidVideo.status, 400);
  const library = await request("/api/media");
  const libraryBody = await library.json();
  assert.equal(libraryBody.stats.total, 3);
  assert.equal(libraryBody.stats.imageCount, 2);
  assert.equal(libraryBody.stats.videoCount, 1);
  assert.equal(libraryBody.stats.totalBytes, png.length + responsiveJpeg.length + mp4.length);
  assert.equal(libraryBody.stats.quotaBytes, 10 * 1024 * 1024);
  const searchedByDescription = await request("/api/media?q=Koza%20TV%20test%20g%C3%B6rseli");
  assert.equal(searchedByDescription.status, 200);
  assert.equal((await searchedByDescription.json()).media[0].originalName, "koza-test.png");
  const searchedByCredit = await request("/api/media?type=image&q=Koza%20TV");
  assert.equal((await searchedByCredit.json()).media.length, 1);
  const searchedVideo = await request("/api/media?type=video&q=Meclis");
  const searchedVideoBody = await searchedVideo.json();
  assert.equal(searchedVideoBody.media.length, 1);
  assert.equal(searchedVideoBody.media[0].originalName, "ozgur-ozel-meclis.mp4");
  const noMediaMatches = await request("/api/media?q=bulunmayan-fotograf");
  assert.equal((await noMediaMatches.json()).media.length, 0, "Arama bütün arşivde yalnız eşleşen fotoğrafları döndürmeli");
  const quotaForm = new FormData();
  const oversizedForQuota = Buffer.alloc(10 * 1024 * 1024);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(oversizedForQuota);
  quotaForm.set("file", new Blob([oversizedForQuota], { type: "image/png" }), "kota-disinda.png");
  const quotaExceeded = await request("/api/media", { method: "POST", body: quotaForm });
  assert.equal(quotaExceeded.status, 507);
  const external = await anonymousRequest("/api/media", { method: "POST", headers: { host: "46.225.169.52", "x-forwarded-host": "46.225.169.52" } });
  assert.equal(external.status, 401);
});

test("responsive görseller kaliteyi, şeffaflığı, yönü ve eşzamanlı önbelleği korur", async () => {
  const variantWidths = [480, 768, 1024, 1440];

  /* Şeffaf PNG yeni yükleme hattından geçmeli ve alfa kanalı WebP'de korunmalı. */
  const transparentPng = await sharp({
    create: { width: 900, height: 600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
  }).composite([{
    input: Buffer.from('<svg width="900" height="600"><rect x="80" y="60" width="740" height="480" rx="80" fill="#e30613"/><circle cx="450" cy="300" r="150" fill="#ffffff" fill-opacity="0.72"/></svg>'),
  }]).png().toBuffer();
  const transparentForm = new FormData();
  transparentForm.set("file", new Blob([transparentPng], { type: "image/png" }), "koza-seffaf.png");
  transparentForm.set("altText", "Şeffaf Koza TV görseli");
  const transparentUpload = await request("/api/media", { method: "POST", body: transparentForm });
  assert.equal(transparentUpload.status, 201);
  const transparentMedia = (await transparentUpload.json()).media;
  const transparentMatch = /^\/media\/(\d{4})\/(\d{2})\/([a-f0-9]{32})\.png$/.exec(transparentMedia.publicUrl);
  assert.ok(transparentMatch);
  const [, transparentYear, transparentMonth, transparentHash] = transparentMatch;
  for (const width of variantWidths) {
    assert.ok((await stat(join(process.env.KOZA_MEDIA_PATH, "_variants", transparentYear, transparentMonth, `${transparentHash}-${width}.webp`))).isFile());
  }
  const transparentVariant = Buffer.from(await (await request(`/media/_variants/${transparentYear}/${transparentMonth}/${transparentHash}-480.webp`)).arrayBuffer());
  const transparentMetadata = await sharp(transparentVariant).metadata();
  const transparentStats = await sharp(transparentVariant).stats();
  assert.equal(transparentMetadata.hasAlpha, true, "PNG şeffaflığı WebP türevinde korunmalı");
  assert.equal(transparentStats.channels[3].min, 0, "Tam şeffaf pikseller kaybolmamalı");
  assert.equal(transparentStats.channels[3].max, 255, "Tam opak pikseller kaybolmamalı");

  /* WebP kaynaklar da aynı yükleme anı türevlerini üretmeli. */
  const sourceWebp = await sharp(Buffer.from('<svg width="1200" height="800"><defs><linearGradient id="g"><stop stop-color="#071526"/><stop offset="1" stop-color="#e30613"/></linearGradient></defs><rect width="1200" height="800" fill="url(#g)"/><circle cx="820" cy="360" r="220" fill="#ffffff" fill-opacity=".8"/></svg>')).webp({ quality: 92 }).toBuffer();
  const webpForm = new FormData();
  webpForm.set("file", new Blob([sourceWebp], { type: "image/webp" }), "koza-kaynak.webp");
  webpForm.set("altText", "WebP kaynak test görseli");
  const webpUpload = await request("/api/media", { method: "POST", body: webpForm });
  assert.equal(webpUpload.status, 201);
  const webpMedia = (await webpUpload.json()).media;
  const webpMatch = /^\/media\/(\d{4})\/(\d{2})\/([a-f0-9]{32})\.webp$/.exec(webpMedia.publicUrl);
  assert.ok(webpMatch);
  for (const width of variantWidths) {
    assert.ok((await stat(join(process.env.KOZA_MEDIA_PATH, "_variants", webpMatch[1], webpMatch[2], `${webpMatch[3]}-${width}.webp`))).isFile());
  }

  /* GIF olduğu gibi saklanmalı; animasyonu bozacak responsive dönüşüme sokulmamalı. */
  const gif = Buffer.from("R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==", "base64");
  const gifForm = new FormData();
  gifForm.set("file", new Blob([gif], { type: "image/gif" }), "koza-hareketli.gif");
  gifForm.set("altText", "GIF koruma testi");
  const gifUpload = await request("/api/media", { method: "POST", body: gifForm });
  assert.equal(gifUpload.status, 201);
  const gifMedia = (await gifUpload.json()).media;
  assert.deepEqual(responsiveImageAttributes(gifMedia.publicUrl, { sizes: "100vw" }), { src: gifMedia.publicUrl }, "GIF responsive dönüştürme dışında kalmalı");
  assert.equal((await request(gifMedia.publicUrl)).headers.get("content-type"), "image/gif");

  const legacyDirectory = join(process.env.KOZA_MEDIA_PATH, "2099", "12");
  await mkdir(legacyDirectory, { recursive: true });

  /* EXIF orientation=6 kaynak, fiziksel piksel yönüne çevrilip yatay 480×320 olmalı. */
  const orientedHash = `1${"0".repeat(31)}`;
  const orientedJpeg = await sharp({ create: { width: 600, height: 900, channels: 3, background: "#164b78" } })
    .withMetadata({ orientation: 6 })
    .jpeg({ quality: 90 })
    .toBuffer();
  await writeFile(join(legacyDirectory, `${orientedHash}.jpg`), orientedJpeg);
  const orientedResponse = await request(`/media/_variants/2099/12/${orientedHash}-480.webp`);
  assert.equal(orientedResponse.status, 200);
  const orientedMetadata = await sharp(Buffer.from(await orientedResponse.arrayBuffer())).metadata();
  assert.deepEqual([orientedMetadata.width, orientedMetadata.height], [480, 320], "EXIF yönü türeve fiziksel olarak uygulanmalı");
  assert.equal(orientedMetadata.orientation, undefined, "Türev yeniden yön bilgisine bağımlı kalmamalı");

  /* Küçük arşiv görseli yapay biçimde büyütülmemeli. */
  const smallHash = `2${"0".repeat(31)}`;
  const smallJpeg = await sharp({ create: { width: 240, height: 160, channels: 3, background: "#d8d0c4" } }).jpeg({ quality: 90 }).toBuffer();
  await writeFile(join(legacyDirectory, `${smallHash}.jpg`), smallJpeg);
  const smallVariant = await request(`/media/_variants/2099/12/${smallHash}-480.webp`);
  const smallMetadata = await sharp(Buffer.from(await smallVariant.arrayBuffer())).metadata();
  assert.deepEqual([smallMetadata.width, smallMetadata.height], [240, 160], "Kaynak çözünürlüğü yetersizse görsel büyütülmemeli");

  /* Aynı eski görsele gelen ilk 24 istek tek ve eksiksiz önbellek dosyasına ulaşmalı. */
  const concurrentHash = `3${"0".repeat(31)}`;
  const newsroomSvg = Buffer.from('<svg width="1800" height="1200"><defs><linearGradient id="sky" x2="1" y2="1"><stop stop-color="#041b45"/><stop offset=".55" stop-color="#174fb5"/><stop offset="1" stop-color="#ef2532"/></linearGradient></defs><rect width="1800" height="1200" fill="url(#sky)"/><rect x="110" y="760" width="1580" height="260" rx="30" fill="#071526" fill-opacity=".82"/><circle cx="1350" cy="410" r="260" fill="#f4d4b4"/><path d="M1050 1120 C1100 650 1600 650 1650 1120" fill="#111827"/><rect x="160" y="820" width="760" height="42" fill="#ffffff"/><rect x="160" y="900" width="1120" height="28" fill="#dce5f3"/></svg>');
  const newsroomJpeg = await sharp(newsroomSvg).jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer();
  await writeFile(join(legacyDirectory, `${concurrentHash}.jpg`), newsroomJpeg);
  const concurrentUrl = `/media/_variants/2099/12/${concurrentHash}-1024.webp`;
  const concurrentResponses = await Promise.all(Array.from({ length: 24 }, () => request(concurrentUrl)));
  assert.ok(concurrentResponses.every((response) => response.status === 200), "Eşzamanlı isteklerin tamamı başarılı olmalı");
  const concurrentBodies = await Promise.all(concurrentResponses.map(async (response) => Buffer.from(await response.arrayBuffer())));
  for (const body of concurrentBodies.slice(1)) assert.deepEqual(body, concurrentBodies[0], "Bütün worker yanıtları aynı eksiksiz türevi vermeli");
  const concurrentVariantPath = join(process.env.KOZA_MEDIA_PATH, "_variants", "2099", "12", `${concurrentHash}-1024.webp`);
  const firstStat = await stat(concurrentVariantPath);
  const variantFiles = await readdir(dirname(concurrentVariantPath));
  assert.deepEqual(variantFiles.filter((name) => name.startsWith(`${concurrentHash}-1024`)), [`${concurrentHash}-1024.webp`], "Yarım veya geçici türev dosyası kalmamalı");
  const cachedResponse = await request(concurrentUrl);
  assert.equal(cachedResponse.status, 200);
  const cachedStat = await stat(concurrentVariantPath);
  assert.equal(cachedStat.mtimeMs, firstStat.mtimeMs, "Önbellekteki türev ikinci istekte yeniden yazılmamalı");
  const rangeResponse = await request(concurrentUrl, { headers: { range: "bytes=0-99" } });
  assert.equal(rangeResponse.status, 206, "Responsive WebP byte-range isteklerini desteklemeli");
  assert.equal(rangeResponse.headers.get("content-range"), `bytes 0-99/${concurrentBodies[0].length}`);
  assert.equal((await rangeResponse.arrayBuffer()).byteLength, 100);

  /* Kalite 80 WebP'nin aynı boyuta indirilmiş referansa göre nesnel PSNR eşiği. */
  const reference = await sharp(newsroomJpeg).rotate().resize({ width: 1024, fit: "inside", withoutEnlargement: true }).removeAlpha().raw().toBuffer();
  const decodedVariant = await sharp(concurrentBodies[0]).removeAlpha().raw().toBuffer();
  assert.equal(decodedVariant.length, reference.length);
  let squaredError = 0;
  for (let index = 0; index < reference.length; index += 1) {
    const difference = reference[index] - decodedVariant[index];
    squaredError += difference * difference;
  }
  const meanSquaredError = squaredError / reference.length;
  const psnr = 10 * Math.log10((255 * 255) / meanSquaredError);
  assert.ok(psnr >= 30, `WebP kalite eşiği en az 30 dB olmalı; ölçülen ${psnr.toFixed(2)} dB`);
});

test("haber detay, kategori, sitemap, robots ve RSS keşfedilebilirlik yüzeyleri çalışır", async () => {
  const article = await html("/haber/turkiyenin-gundemi-koza-tv-haber-merkezinde");
  assert.match(article, /property="og:type" content="article"/i);
  assert.match(article, /rel="canonical" href="https:\/\/www\.kozatv\.com\.tr\/haber\/turkiyenin-gundemi-koza-tv-haber-merkezinde"/i);
  assert.match(article, /"@type":"NewsArticle"/);
  assert.match(article, /Koza TV Haber Merkezi/);

  const category = await html("/kategori/gundem");
  assert.match(category, /<h1>Gündem<\/h1>/);
  assert.match(category, /Türkiye'nin gündemi/);

  const sitemap = await request("/sitemap.xml");
  assert.equal(sitemap.status, 200);
  assert.match(await sitemap.text(), /\/haber\/turkiyenin-gundemi-koza-tv-haber-merkezinde/);
  const robots = await request("/robots.txt");
  assert.match(await robots.text(), /Disallow: \/admin/);
  const rss = await request("/rss.xml");
  assert.match(await rss.text(), /<rss version="2.0">/);
});

test("sitemap yayımdaki tüm haberleri içerir, taslakları dışarıda bırakır", async () => {
  const prefix = `seo-sitemap-${process.pid}-`;
  const db = new Database(process.env.KOZA_DB_PATH);
  const insert = db.prepare("INSERT INTO articles (slug,title,spot,body,category,status,published_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)");
  const now = Date.now();
  try {
    db.transaction(() => {
      for (let index = 0; index < 105; index += 1) {
        insert.run(`${prefix}${index}`, `Sitemap test haberi ${index}`, "Test spotu", "Test gövdesi", "Gündem", "published", now - index * 1000, now, now);
      }
      insert.run(`${prefix}taslak`, "Sitemap taslak", "Test spotu", "Test gövdesi", "Gündem", "draft", null, now, now);
    })();
    const response = await request("/sitemap.xml");
    assert.equal(response.status, 200);
    const sitemap = await response.text();
    assert.match(sitemap, new RegExp(`/haber/${prefix}0<`));
    assert.match(sitemap, new RegExp(`/haber/${prefix}104<`), "100 haber sınırının gerisindeki yayın da bulunmalı");
    assert.doesNotMatch(sitemap, new RegExp(`/haber/${prefix}taslak<`));
  } finally {
    db.prepare("DELETE FROM articles WHERE slug LIKE ?").run(`${prefix}%`);
    db.close();
  }
});

test("Google News haritası yalnız son 48 saatin yayındaki haberlerini içerir ve yayın durumunu izler", async () => {
  const prefix = `news-sitemap-${process.pid}-`;
  const db = new Database(process.env.KOZA_DB_PATH);
  const insert = db.prepare("INSERT INTO articles (slug,title,spot,body,category,status,published_at,scheduled_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)");
  const now = Date.now();
  try {
    const fixtures = [
      ["yeni", "published", now - 60_000],
      ["eski", "published", now - 49 * 60 * 60_000],
      ["gelecek", "published", now + 60 * 60_000],
      ["taslak", "draft", now - 60_000],
      ["inceleme", "review", now - 60_000],
      ["planli", "scheduled", now + 60 * 60_000],
      ["tarihsiz", "published", null],
    ];
    db.transaction(() => {
      for (const [suffix, status, publishedAt] of fixtures) {
        insert.run(`${prefix}${suffix}`, suffix === "yeni" ? 'Koza & haber <test> "özel"' : `News ${suffix}`, "Gizli spot", "Gizli gövde", "Gündem", status, publishedAt, status === "scheduled" ? publishedAt : null, now, now);
      }
    })();
    const response = await anonymousRequest("/googlenews.xml");
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /application\/xml/);
    assert.match(response.headers.get("cache-control"), /no-store/);
    const xml = await response.text();
    assert.match(xml, /xmlns:news="http:\/\/www\.google\.com\/schemas\/sitemap-news\/0\.9"/);
    assert.match(xml, /<news:name>Koza TV<\/news:name><news:language>tr<\/news:language>/);
    assert.ok(xml.includes(`/haber/${prefix}yeni</loc>`));
    assert.ok(xml.includes(`<news:publication_date>${new Date(now - 60_000).toISOString()}</news:publication_date>`));
    assert.match(xml, /Koza &amp; haber &lt;test&gt; &quot;özel&quot;/);
    for (const suffix of fixtures.slice(1).map(([suffix]) => suffix)) assert.ok(!xml.includes(`/haber/${prefix}${suffix}</loc>`), suffix);
    assert.doesNotMatch(xml, /Gizli spot|Gizli gövde/);
    insert.run(`${prefix}sonradan`, "Yeni yayın", "Spot", "Gövde", "Gündem", "published", now, null, now, now);
    assert.ok((await (await anonymousRequest("/googlenews.xml")).text()).includes(`/haber/${prefix}sonradan</loc>`));
    db.prepare("UPDATE articles SET status='draft' WHERE slug=?").run(`${prefix}yeni`);
    assert.ok(!(await (await anonymousRequest("/googlenews.xml")).text()).includes(`/haber/${prefix}yeni</loc>`));
    assert.equal((await anonymousRequest("/googlenews.xml", { method: "POST" })).status, 405);
    const robots = await (await anonymousRequest("/robots.txt")).text();
    assert.match(robots, /Sitemap: https:\/\/www\.kozatv\.com\.tr\/sitemap\.xml/);
    assert.match(robots, /Sitemap: https:\/\/www\.kozatv\.com\.tr\/googlenews\.xml/);
  } finally {
    db.prepare("DELETE FROM articles WHERE slug LIKE ?").run(`${prefix}%`);
    db.close();
  }
});

test("Google News haritası 1000 haber sınırında bölünür ve hiçbir güncel haber kaybolmaz", async () => {
  const prefix = `news-volume-${process.pid}-`;
  const db = new Database(process.env.KOZA_DB_PATH);
  const insert = db.prepare("INSERT INTO articles (slug,title,spot,body,category,status,published_at,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)");
  const now = Date.now();
  try {
    db.transaction(() => {
      for (let index = 0; index < 1001; index += 1) insert.run(`${prefix}${index}`, `News hacim ${index}`, "Spot", "Gövde", "Gündem", "published", now - index * 1000, now, now);
    })();
    const root = await (await anonymousRequest("/googlenews.xml")).text();
    assert.match(root, /<sitemapindex /);
    const links = [...root.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => new URL(match[1]).pathname);
    assert.equal(links.length, 2);
    const seen = [];
    for (const link of links) {
      const response = await anonymousRequest(link);
      assert.equal(response.status, 200);
      const xml = await response.text();
      assert.ok([...xml.matchAll(/<news:news>/g)].length <= 1000);
      seen.push(...[...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]));
    }
    const own = seen.filter((url) => url.includes(`/haber/${prefix}`));
    assert.equal(own.length, 1001);
    assert.equal(new Set(own).size, 1001);
    for (const invalid of ["0.xml", "3.xml", "01.xml", "invalid.xml"]) assert.equal((await anonymousRequest(`/googlenews/${invalid}`)).status, 404);
  } finally {
    db.prepare("DELETE FROM articles WHERE slug LIKE ?").run(`${prefix}%`);
    db.close();
  }
});

test("site adı WebSite şeması ana sayfada Koza TV kanonik kimliğini tanımlar", async () => {
  const home = await html("/");
  const schemas = [...home.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)].map((match) => JSON.parse(match[1]));
  const websites = schemas.filter((schema) => schema["@type"] === "WebSite");
  const organizations = schemas.filter((schema) => schema["@type"] === "NewsMediaOrganization");
  assert.equal(websites.length, 1);
  assert.equal(organizations.length, 1);
  assert.equal(websites[0]["@context"], "https://schema.org");
  assert.equal(websites[0].name, "Koza TV");
  assert.equal(websites[0].url, "https://www.kozatv.com.tr/");
  assert.equal(websites[0].inLanguage, "tr-TR");
  assert.equal(websites[0].publisher["@id"], "https://www.kozatv.com.tr/#organization");
  assert.match(websites[0].potentialAction.target.urlTemplate, /arama\?q=\{search_term_string\}$/);
  assert.equal(organizations[0]["@id"], "https://www.kozatv.com.tr/#organization");
  assert.equal(organizations[0].logo.url, "https://www.kozatv.com.tr/koza-favicon-512.png");
  assert.equal(organizations[0].publishingPrinciples, "https://www.kozatv.com.tr/kurumsal/yayin-ilkeleri");
  assert.ok(organizations[0].sameAs.includes("https://www.youtube.com/@KozaTv"));
});

test("haber bitince aynı kategorideki önceki beş haber kesintisiz okunur ve aralarda ince reklam görünür", async () => {
  const category = "Kesintisiz Okuma";
  const baseTime = Date.UTC(2030, 0, 10, 12, 0, 0);
  const articleInput = (title, publishedAt, overrides = {}) => ({
    slug: "",
    title,
    spot: `${title} için hazırlanan yeterince açıklayıcı ve ayrıntılı haber spotu.`,
    body: `${title} için hazırlanan haber metninin ilk paragrafı burada yer alıyor. Okurun kesintisiz haber akışını takip edebilmesi için ikinci cümle de yeterli uzunlukta sunuluyor.`,
    category,
    status: "published",
    heroImage: "/news/gundem.jpg",
    imageAlt: `${title} görsel açıklaması`,
    videoUrl: "",
    author: "Koza TV Haber Merkezi",
    sourceName: "Koza TV",
    sourceUrl: "",
    seoTitle: "",
    seoDescription: "",
    isBreaking: 0,
    isFeatured: 0,
    homepagePlacement: "latest",
    publishedAt,
    ...overrides,
  });

  for (let index = 6; index >= 1; index -= 1) {
    const response = await request("/api/articles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(articleInput(`Kesintisiz önceki haber ${index}`, baseTime - index * 60_000)),
    });
    assert.equal(response.status, 201);
  }

  const otherCategory = await request("/api/articles", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(articleInput("Başka kategorideki haber görünmemeli", baseTime - 30_000, { category: "Başka Kategori" })),
  });
  assert.equal(otherCategory.status, 201);

  const draft = await request("/api/articles", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(articleInput("Taslak haber akışta görünmemeli", baseTime - 20_000, { status: "draft" })),
  });
  assert.equal(draft.status, 201);

  const current = await request("/api/articles", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(articleInput("Kesintisiz okuma ana test haberi", baseTime, {
      blocks: [
        { id: "continuous-paragraph", type: "paragraph", content: "Ana haber metni, arka arkaya gelen haberlerden önce eksiksiz biçimde okunur. Bu paragraf test için yeterli uzunlukta hazırlanmıştır." },
        { id: "continuous-image-one", type: "image", content: "/news/studio.jpg", caption: "Birinci ek haber görseli" },
        { id: "continuous-image-two", type: "image", content: "/news/ekonomi.jpg", caption: "İkinci ek haber görseli" },
      ],
    })),
  });
  assert.equal(current.status, 201);
  const currentArticle = (await current.json()).article;
  const page = await html(`/haber/${currentArticle.slug}`);

  assert.equal((page.match(/class="continuous-article"/g) ?? []).length, 5, "Tam beş önceki haber tam metin akışına eklenmeli");
  assert.equal((page.match(/data-article-path="\/haber\//g) ?? []).length, 6, "Ana haber ve beş ek haber kendi adresini taşımalı");
  assert.match(page, new RegExp(`data-article-path="/haber/${currentArticle.slug}"`));
  assert.match(page, /id="kesintisiz-okuma"/, "Kesintisiz akış doğrudan paylaşılabilir bir sayfa bölümüne sahip olmalı");
  const intro = new JSDOM(page).window.document.querySelector("#kesintisiz-okuma .continuous-intro");
  assert.equal(intro?.textContent.trim(), "KESİNTİSİZ OKUMA");
  assert.doesNotMatch(page, /Bu haberden önce yayınlanan[^<]*haberi sayfadan ayrılmadan okumaya devam edin\./, "Kesintisiz okuma açıklaması ziyaretçiye gösterilmemeli");
  assert.equal((page.match(/data-ad-placement="section_inline"/g) ?? []).length, 6, "Ana haber ve takip eden her haber bittikten sonra ince reklam görünmeli");
  const positions = [1, 2, 3, 4, 5].map((index) => page.indexOf(`Kesintisiz önceki haber ${index}`));
  assert.ok(positions.every((position) => position > -1));
  assert.deepEqual([...positions].sort((left, right) => left - right), positions, "Önceki haberler en yeniden eskiye sıralanmalı");
  assert.doesNotMatch(page, /Kesintisiz önceki haber 6/, "Beş haberlik sınır aşılmamalı");
  assert.doesNotMatch(page, /Başka kategorideki haber görünmemeli|Taslak haber akışta görünmemeli/);
  assert.doesNotMatch(page, /Fotoğraf:/, "Kapak görsellerinin altında otomatik dosya adı ve kaynak kredisi gösterilmemeli");
  assert.match(page, /Birinci ek haber görseli/);
  assert.match(page, /İkinci ek haber görseli/, "Tek habere birden fazla içerik görseli eklenebilmeli");

  const [pageSource, studioSource] = await Promise.all([
    readFile(new URL("../app/haber/[slug]/page.tsx", import.meta.url), "utf8"),
    readFile(new URL("../app/admin/workflow-studio.tsx", import.meta.url), "utf8"),
  ]);
  assert.match(pageSource, /listPreviousCategoryArticles\(article, 5\)/);
  assert.match(pageSource, /<ArticleUrlSync \/>/, "Haber sayfası görünür habere göre URL eşitlemesini başlatmalı");
  assert.match(studioSource, /<RichEditor/, "Yayın Stüdyosu haber gövdesini zengin editörle düzenlemeli");
});

test("içerik modeli manşet ve yazar varsayılanlarını sağlar", () => {
  assert.equal(defaultContent.leads.length, 3);
  assert.equal(defaultContent.writers.length, 4);
  assert.deepEqual(
    defaultContent.leads.map((lead) => lead.category),
    ["Gündem", "Siyaset", "Dünya"],
  );
  assert.ok(
    defaultContent.leads.every((lead) => lead.image.startsWith("/news/")),
  );
});

test("içerik modeli geçerli ve geçersiz güncelleme yüklerini ayırır", () => {
  assert.equal(isValidContentUpdate({ key: "leads", value: [] }), true);
  assert.equal(isValidContentUpdate({ key: "writers", value: [] }), true);
  assert.equal(isValidContentUpdate({ key: "unknown", value: [] }), false);
  assert.equal(isValidContentUpdate({ key: "leads", value: {} }), false);
  assert.equal(isValidContentUpdate(null), false);
});

test("veritabanı içerikleri yalnızca izin verilen alanlara birleşir", () => {
  const merged = mergeContentRows([
    {
      key: "leads",
      value: JSON.stringify([
        {
          category: "Özel Haber",
          title: "Test manşeti",
          summary: "Test özeti",
          image: "/news/gundem.jpg",
        },
      ]),
    },
    { key: "unauthorized", value: JSON.stringify(["değişmemeli"]) },
  ]);

  assert.equal(merged.leads.length, 1);
  assert.equal(merged.leads[0].title, "Test manşeti");
  assert.deepEqual(merged.writers, defaultContent.writers);
  assert.equal("unauthorized" in merged, false);
});

test("içerik API kalıcı SQLite verisini yazar ve yeniden okur", async () => {
  const update = await request("/api/content", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      key: "writers",
      value: [
        {
          name: "Koza Test Yazarı",
          role: "Yazar",
          title: "Kalıcı içerik testi",
          image: "/news/studio.jpg",
        },
      ],
    }),
  });

  assert.equal(update.status, 200);
  assert.deepEqual(await update.json(), { ok: true });

  const saved = await request("/api/content");
  assert.equal(saved.status, 200);
  const body = await saved.json();
  assert.equal(body.writers.length, 1);
  assert.equal(body.writers[0].name, "Koza Test Yazarı");
});

test("ana sayfa tarih, mobil ve hareket azaltma kurallarını kaynakta korur", async () => {
  const [page, ticker, css, chrome] = await Promise.all([
    readFile(new URL("app/page.tsx", projectRoot), "utf8"),
    readFile(new URL("app/breaking-ticker.tsx", projectRoot), "utf8"),
    readFile(new URL("app/globals.css", projectRoot), "utf8"),
    readFile(new URL("app/site-chrome.tsx", projectRoot), "utf8"),
  ]);

  assert.match(page + ticker, /Intl\.DateTimeFormat\("tr-TR"/);
  assert.match(page + ticker, /timeZone:\s*"Europe\/Istanbul"/);
  assert.doesNotMatch(page, /20 Ağustos 2026, Perşembe/);
  assert.match(css, /@media\(max-width:900px\)/);
  assert.match(css, /@media\(max-width:600px\)/);
  assert.match(css, /:focus-visible/);
  assert.match(css, /prefers-reduced-motion:reduce/);
  assert.match(css, /\.nav-links>a:active/, "Ana menü tıklama anında görsel geri bildirim vermeli");
  assert.match(css, /\.section-card:active/, "Haber kartları tıklama anında görsel geri bildirim vermeli");
  assert.match(css, /@media\(hover:hover\)/, "Hover efektleri yalnız destekleyen cihazlarda uygulanmalı");
  assert.match(chrome, /socialLinks\(settings\)\.filter\(\(item\) => item\.href\)/, "Tanımsız sosyal hesap simgeleri basılmamalı");
});

test("ortak footer sosyal hesapları yatay ve erişilebilir bir yayın kapanışında sunar", async () => {
  const [home, chrome, css] = await Promise.all([
    html("/"),
    readFile(new URL("app/site-chrome.tsx", projectRoot), "utf8"),
    readFile(new URL("app/globals.css", projectRoot), "utf8"),
  ]);

  const footer = home.match(/<footer\b[^>]*class="site-footer"[^>]*>[\s\S]*?<\/footer>/)?.[0] ?? "";
  assert.ok(footer, "Ana sayfada ortak site footerı bulunmalı");
  assert.equal((home.match(/<footer\b/g) ?? []).length, 1, "Sayfada tek footer landmarkı olmalı");
  assert.match(footer, /id="site-footer"/, "Footer doğrudan bağlantı ve görsel kontrol için sabit bir kimlik taşımalı");
  assert.match(footer, /id="footer-intro-title"/, "Footer güçlü bir editoryal giriş başlığı taşımalı");
  assert.match(footer, /aria-labelledby="footer-categories-title"/, "Kategori bağlantıları adlandırılmış nav içinde olmalı");
  assert.match(footer, /aria-labelledby="footer-corporate-title"/, "Kurumsal bağlantılar adlandırılmış nav içinde olmalı");
  assert.match(footer, /aria-label="Yasal bağlantılar"/, "Yasal bağlantılar ayrı bir nav içinde olmalı");
  assert.match(footer, /href="\/canli"/, "Canlı yayın bağlantısı footerda bulunmalı");
  assert.match(footer, /href="\/rss\.xml"/, "RSS bağlantısı footerda bulunmalı");
  assert.match(footer, /class="social-link footer-social-link"/, "Footer sosyal hesapları kendine özel yatay düğmeler kullanmalı");
  assert.match(footer, /hesabını yeni sekmede aç/, "Footer sosyal bağlantıları yeni sekme davranışını erişilebilir adında açıklamalı");
  assert.match(footer, /rel="noopener noreferrer"/, "Dış sosyal bağlantılar güvenli yeni sekme ilişkisi kullanmalı");
  assert.match(chrome, /<SocialCluster labeled \/>/, "Footer etiketli sosyal hesap kümesini kullanmalı");
  assert.match(chrome, /timeZone: "Europe\/Istanbul"/, "Telif yılı İstanbul saatine göre üretilmeli");
  assert.match(css, /\.site-footer \.footer-social\{[^}]*display:flex/, "Sosyal hesaplar masaüstünde yatay flex olmalı");
  assert.match(css, /@media\(max-width:680px\)\{[\s\S]*?\.site-footer \.footer-grid\{[^}]*grid-template-columns:1fr/, "Footer mobilde bütün grupları tek sütunda korumalı");
  assert.match(chrome, /<nav className="footer-nav" aria-labelledby="footer-categories-title">/, "Kategori grubu gerçek footer-nav sınıfını kullanmalı");
  assert.match(css, /\.site-footer \.footer-grid>\.footer-nav,\.site-footer \.footer-grid>\.footer-broadcast\{display:block\}/, "Eski mobil kural kategori ve kurumsal grupları gizleyememeli");
  assert.match(css, /\.site-footer \.footer-social-link\{[^}]*height:42px/, "Sosyal düğmeler masaüstünde belirgin hedef alanı sunmalı");
  assert.match(css, /@media\(max-width:680px\)\{[\s\S]*?\.site-footer \.footer-social-link\{[^}]*min-height:44px/, "Sosyal düğmeler mobilde en az 44 piksel olmalı");
  assert.match(css, /@media\(max-width:680px\)\{[\s\S]*?\.site-footer \.footer-link-list>a\{[^}]*min-height:38px[^}]*line-height:1\.18/, "Mobil footer bağlantıları geniş boşluk üretmeden kompakt kalmalı");
  assert.match(css, /\.site-footer a:focus-visible\{outline:3px solid/, "Footer bağlantılarında görünür klavye odağı olmalı");
});

test("kritik marka ve haber görselleri projede bulunur ve boş değildir", async () => {
  const assets = [
    "public/koza-logo.png",
    "public/og-v2.png",
    "public/news/gundem.jpg",
    "public/news/politika.jpg",
    "public/news/dunya.jpg",
    "public/news/ekonomi.jpg",
    "public/news/studio.jpg",
    "public/news/son-dakika-1280x720.png",
  ];

  for (const asset of assets) {
    const info = await stat(new URL(asset, projectRoot));
    assert.ok(info.isFile(), `${asset} bir dosya olmalı`);
    assert.ok(info.size > 0, `${asset} boş olmamalı`);
  }

  const breakingImage = await readFile(new URL("public/news/son-dakika-1280x720.png", projectRoot));
  assert.equal(breakingImage.readUInt32BE(16), 1280, "Son Dakika görseli 1280 px genişliğinde olmalı");
  assert.equal(breakingImage.readUInt32BE(20), 720, "Son Dakika görseli 720 px yüksekliğinde olmalı");
});

test("ortak çalışma dokümanı geliştiricilerin makinelerinden bağımsızdır", async () => {
  const agents = await readFile(new URL("AGENTS.md", projectRoot), "utf8");

  assert.match(agents, /https:\/\/github\.com\/umtco12\/kozawebsite/);
  assert.match(agents, /repository kökü/i);
  assert.doesNotMatch(agents, /\/Users\//);
  assert.doesNotMatch(agents, /KOZA_BACKUP/i);
});

test("canlı haber platformu yol haritası kritik ürün alanlarını kapsar", async () => {
  const roadmap = await readFile(
    new URL("YAPILACAKLAR.md", projectRoot),
    "utf8",
  );

  const requiredSections = [
    "Veritabanı ve veri sahipliği",
    "Yönetim paneli ve editoryal süreç",
    "Yapay zekâ destekli haber masası",
    "Medya, video ve canlı yayın",
    "SEO, keşfedilebilirlik ve büyüme",
    "Güvenlik, gizlilik ve operasyon",
    "Test ve kalite kapıları",
    "Aşamalı teslim planı",
  ];

  for (const section of requiredSections) {
    assert.match(roadmap, new RegExp(section, "i"));
  }

  assert.match(roadmap, /editör onayı olmadan/i);
  assert.match(roadmap, /WAL modlu SQLite/);
  assert.match(roadmap, /S3 uyumlu nesne depolama/);
  assert.match(roadmap, /geri yükleme testi/i);
});

test("Hetzner miras dağıtım dosyaları servis izolasyonu ve uygulama katmanı güvenliği sağlar", async () => {
  const [service, caddy, deploymentNotes, deployScript, deploySudoers, agencyService, agencyTimer] = await Promise.all([
    readFile(
      new URL("deployment/hetzner/kozatv.service", projectRoot),
      "utf8",
    ),
    readFile(
      new URL("deployment/hetzner/Caddyfile.domain", projectRoot),
      "utf8",
    ),
    readFile(
      new URL("deployment/hetzner/README.md", projectRoot),
      "utf8",
    ),
    readFile(
      new URL("deployment/hetzner/deploy.sh", projectRoot),
      "utf8",
    ),
    readFile(
      new URL("deployment/hetzner/kozatv-deploy.sudoers", projectRoot),
      "utf8",
    ),
    readFile(new URL("deployment/hetzner/kozatv-agency-pull.service", projectRoot), "utf8"),
    readFile(new URL("deployment/hetzner/kozatv-agency-pull.timer", projectRoot), "utf8"),
  ]);

  assert.match(service, /User=kozatv/);
  assert.match(service, /HOST=127\.0\.0\.1/);
  assert.match(service, /KOZA_DB_PATH=\/srv\/kozatv\/data\/koza\.sqlite/);
  assert.match(service, /KOZA_MEDIA_PATH=\/srv\/kozatv\/data\/media/);
  assert.match(service, /KOZA_MEDIA_QUOTA_BYTES=10737418240/);
  assert.match(service, /NoNewPrivileges=true/);
  assert.match(service, /EnvironmentFile=-\/etc\/kozatv\/agency\.env/);
  assert.match(caddy, /kozatv\.com\.tr, www\.kozatv\.com\.tr/);
  assert.match(caddy, /reverse_proxy 127\.0\.0\.1:8201/);
  assert.doesNotMatch(caddy, /respond @admin 404/);
  assert.doesNotMatch(caddy, /respond @content_write 403/);
  assert.doesNotMatch(deploymentNotes, /WUg%|Elma258020/);
  assert.match(deployScript, /\^\[0-9a-f\]\{40\}\$/);
  assert.match(deployScript, /trap rollback ERR/);
  assert.match(deployScript, /systemctl restart kozatv\.service/);
  assert.match(deployScript, /api\/auth\/me/);
  assert.match(deployScript, /KOZA_RELEASE_KEEP_COUNT=4/);
  assert.match(deployScript, /\/usr\/local\/sbin\/kozatv-prune-releases/);
  assert.match(
    deploySudoers,
    /^koza-deploy ALL=\(root\) NOPASSWD: \/usr\/local\/sbin\/kozatv-deploy \*$/m,
  );
  assert.doesNotMatch(deploySudoers, /ALL=\(ALL(?::ALL)?\) NOPASSWD: ALL/);
  assert.match(deploymentNotes, /yalnız `kozatv` grubuna üyedir/);
  assert.match(agencyService, /x-koza-agency-token.*process\.env\.KOZA_AGENCY_CRON_TOKEN/);
  assert.match(agencyService, /http:\/\/127\.0\.0\.1:8201\/api\/agency/);
  assert.match(agencyTimer, /OnUnitActiveSec=5m/);
  assert.match(deploymentNotes, /herkese açık haber sayfalarını kazıyan/i);
});

test("SQLite ve medya yedeği üretilir, checksum ve geri yükleme ön kontrolünden geçer", async () => {
  const root = await mkdtemp(join(tmpdir(), "koza-backup-test-"));
  const data = join(root, "data"); const backups = join(root, "backups");
  await mkdir(join(data, "media", "_variants"), { recursive: true });
  const expired = join(backups, "daily", "eski-yedek");
  await mkdir(expired, { recursive: true });
  await writeFile(join(expired, "yarim-kalan.tar.gz"), "gecersiz");
  const expiredAt = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
  await utimes(expired, expiredAt, expiredAt);
  await writeFile(join(data, "media", "sample.txt"), "Koza medya yedek testi");
  await writeFile(join(data, "media", "_variants", "rebuildable.webp"), "yeniden üretilebilir");
  await execFileAsync("sqlite3", [join(data, "koza.sqlite"), "CREATE TABLE news(id INTEGER PRIMARY KEY,title TEXT); INSERT INTO news(title) VALUES('Koza test');"]);
  const backupScript = new URL("deployment/hetzner/kozatv-backup.sh", projectRoot).pathname;
  await execFileAsync("bash", [backupScript], { env: { ...process.env, KOZA_DATA_DIR: data, KOZA_BACKUP_DIR: backups } });
  const daily = await readdir(join(backups, "daily"));
  assert.equal(daily.includes("eski-yedek"), false, "Süresi dolan yedek yeni arşivden önce temizlenmeli");
  const [stamp] = daily; const snapshot = join(backups, "daily", stamp);
  assert.equal((await stat(join(snapshot, "koza.sqlite"))).isFile(), true);
  assert.equal((await stat(join(snapshot, "media.tar.gz"))).isFile(), true);
  const archive = await execFileAsync("tar", ["--list", "--gzip", "--file", join(snapshot, "media.tar.gz")]);
  assert.match(archive.stdout, /media\/sample\.txt/, "Orijinal medya yedekte korunmalı");
  assert.doesNotMatch(archive.stdout, /_variants/, "Yeniden üretilebilir varyantlar yedeği şişirmemeli");
  const verified = await execFileAsync("bash", [new URL("deployment/hetzner/kozatv-restore.sh", projectRoot).pathname, snapshot], { env: { ...process.env, KOZA_RESTORE_VERIFY_ONLY: "1" } });
  assert.match(verified.stdout, /geri yüklemeye hazır/);
  const source = await readFile(backupScript, "utf8");
  assert.ok(source.indexOf('find "$backup_root/daily"') < source.indexOf('mkdir "$daily_dir"'), "Yedek temizliği yeni arşivden önce çalışmalı");
  assert.match(source, /trap 'rm -rf -- "\$daily_dir"' ERR/, "Yarım kalan günlük yedek hata halinde kaldırılmalı");
  assert.match(source, /--exclude='media\/_variants'/, "Responsive görsel önbelleği yedek dışında kalmalı");
  const productionBackup = await readFile(new URL("../deployment/radore/kozatv-postgres-backup", import.meta.url), "utf8");
  assert.match(productionBackup, /--exclude='media\/_variants'/, "Üretim yedeği de yalnız orijinalleri saklamalı");
});

test("başarılı dağıtım aktif sürümle birlikte yalnız son dört sürümü korur", async () => {
  const root = await mkdtemp(join(tmpdir(), "koza-release-retention-"));
  const releases = join(root, "releases");
  const current = join(root, "current");
  await mkdir(releases, { recursive: true });

  const names = ["1", "2", "3", "4", "5", "6"].map((digit) => digit.repeat(40));
  for (const [index, name] of names.entries()) {
    const directory = join(releases, name);
    await mkdir(directory);
    const timestamp = new Date(Date.UTC(2026, 7, index + 1));
    await utimes(directory, timestamp, timestamp);
  }
  await symlink(join(releases, names[0]), current);

  const script = new URL("deployment/hetzner/prune-releases.sh", projectRoot).pathname;
  await assert.rejects(
    execFileAsync("bash", [script], { env: { ...process.env, KOZA_RELEASES_DIR: releases, KOZA_CURRENT_LINK: current, KOZA_RELEASE_KEEP_COUNT: "1" } }),
    /2 ile 20/,
  );
  assert.equal((await readdir(releases)).length, 6, "Geçersiz sınır hiçbir sürümü silmemeli");

  const pruned = await execFileAsync("bash", [script], { env: { ...process.env, KOZA_RELEASES_DIR: releases, KOZA_CURRENT_LINK: current, KOZA_RELEASE_KEEP_COUNT: "4" } });
  assert.match(pruned.stdout, /2 eski sürüm kaldırıldı/);
  assert.deepEqual((await readdir(releases)).sort(), [names[0], names[3], names[4], names[5]].sort());
  assert.equal((await stat(join(releases, names[0]))).isDirectory(), true, "Aktif sürüm eski olsa bile korunmalı");
});

test("ziyaretçi sitesinde tıklanabilir tüm iç bağlantılar gerçek sayfaya gider", async () => {
  const pages = ["/", "/son-dakika", "/foto-galeri", "/videolar", "/yazarlar", "/canli", "/kategori/ekonomi", "/kurumsal/hakkimizda", "/haber/turkiyenin-gundemi-koza-tv-haber-merkezinde"];
  const checked = new Map();
  const broken = [];
  for (const page of pages) {
    const body = await html(page);
    const hrefs = [...new Set([...body.matchAll(/href="(\/[^"#]*)"/g)].map((match) => match[1]))]
      .filter((href) => !href.startsWith("/_") && !/\.(woff2|css|js|png|svg|jpg|ico)$/.test(href));
    assert.ok(hrefs.length >= 15, `${page} yeterli sayıda gerçek bağlantı içermeli`);
    for (const href of hrefs) {
      if (!checked.has(href)) checked.set(href, (await request(href, { redirect: "manual" })).status);
      if (checked.get(href) >= 400) broken.push(`${page} → ${href} (${checked.get(href)})`);
    }
  }
  assert.deepEqual(broken, [], "Kırık iç bağlantı bulunmamalı");
  assert.ok(checked.size >= 25, "Kontrol edilen ayrı adres sayısı yeterli olmalı");
});

test("son dakika sayfası doğrulanmış akışı ve son dakika işaretini gösterir", async () => {
  const body = await html("/son-dakika");

  assert.match(body, /<title>Son Dakika Haberleri \| Koza TV<\/title>/i);
  assert.match(body, /KOZA TV CANLI AKIŞ/);
  assert.match(body, /section-lead|feed-row/, "Akış manşeti veya dakika dakika listesi görünmeli");
  assert.match(body, /SON DAKİKA/);
  assert.match(body, /href="\/haber\/turkiyenin-gundemi-koza-tv-haber-merkezinde"/);
  assert.match(body, /rel="canonical" href="https:\/\/www\.kozatv\.com\.tr\/son-dakika"/i);
});

test("haber arama sonucu, boş sonucu ve kısa terimi ayrı ayrı karşılar", async () => {
  const found = await html("/arama?q=piyasalar");
  assert.match(found, /sonuç bulundu/);
  assert.match(found, /href="\/haber\/piyasalar-yeni-karara-odaklandi"/);

  const empty = await html("/arama?q=zzzqqxyz");
  assert.match(empty, /Bu arama için haber bulunamadı/);
  assert.doesNotMatch(empty, /category-card/);

  const short = await html("/arama?q=a");
  assert.match(short, /En az 2 karakter/);

  const blank = await html("/arama");
  assert.match(blank, /Aramaya başlayın/);

  const injection = await html("/arama?q=%3Cscript%3Ealert(1)%3C%2Fscript%3E");
  assert.doesNotMatch(injection, /<script>alert\(1\)<\/script>/, "Arama terimi HTML olarak yorumlanmamalı");
});

test("video merkezi ve kurumsal sayfalar yayına hazır biçimde açılır", async () => {
  const videos = await html("/videolar");
  assert.match(videos, /Video Merkezi/);
  assert.match(videos, /video içerik/);

  for (const [slug, expected] of [["hakkimizda", /Koza TV Yayın Bilgileri/], ["kunye", /Koza TV Künye Bilgileri/], ["yayin-ilkeleri", /Düzeltme ve yanıt hakkı/], ["iletisim", /İletişim kanalları/], ["kvkk", /Kişisel verilerinize yönelik haklarınıza ilişkin/], ["gizlilik", /Kullanım Şartları/], ["cerez-politikasi", /Çerezler \(Cookie\)/]]) {
    const body = await html(`/kurumsal/${slug}`);
    assert.match(body, expected, `/kurumsal/${slug} içeriği eksik`);
    assert.match(body, /href="\/kurumsal\/kvkk"/);
    assert.match(body, new RegExp(`rel="canonical" href="https://www\\.kozatv\\.com\\.tr/kurumsal/${slug}"`, "i"));
  }

  const missing = await notFoundHtml("/kurumsal/olmayan-sayfa");
  assert.match(missing, /bulunamadı/);
  assert.match(missing, /name="robots" content="noindex"/i, "Bulunamayan sayfa indekslenmemeli");
});

test("Hakkımızda yeni kurumsal metni ve yayın bilgilerini gösterir", async () => {
  const about = await html("/kurumsal/hakkimizda");
  const article = about.match(/<article class="static-body">([\s\S]*?)<\/article>/)?.[1].replaceAll("&#x27;", "'") ?? "";
  assert.match(article, /<p>2010 yılında Adana'da yayın hayatına başlayan Koza TV[^<]+ulusal ölçekte[^<]+dijital medya markasıdır\.<\/p>/);
  assert.match(article, /<p>Yerelden ulusala[^<]+İstanbul'dan yayın yaparak[^<]+toplumsal gelişmeleri takip eden[^<]+aktarır\.<\/p>/);
  assert.match(article, /<p>Yayın akışında spora[^<]+kültürel ve sanatsal etkinlikleri, festivalleri ve yerel değerleri[^<]+buluşturur\.<\/p>/);
  assert.match(article, /<h2>Koza TV Yayın Bilgileri<\/h2>/);
  assert.match(article, /Türksat 6A[^<]+12111[^<]+dikey \(V\)[^<]+27500[^<]+FEC: 3\/4/);
  assert.match(article, /Digitürk 614 • D-Smart 108 • S Sport\+ 65 • Filbox 27/);
  assert.match(article, /resmî YouTube kanalı ve dijital yayın kanalları/);
  assert.doesNotMatch(article, /Akdeniz'in bir numarası|Güncel ve Renkli Programlar|12685 V/);
});

test("gizlilik belgesindeki kurumsal içerikler doğru sayfalara taşınır ve şablon artıkları yayımlanmaz", async () => {
  const about = await html("/kurumsal/hakkimizda");
  assert.doesNotMatch(about, /class="static-live"/, "Kurumsal yan menüde canlı yayın çağrısı kalmamalı");
  const corporateAside = about.match(/<aside class="static-aside">([\s\S]*?)<\/aside>/)?.[1] ?? "";
  const corporateLinks = [...corporateAside.matchAll(/href="([^"]+)"/g)].map((match) => match[1]);
  assert.equal(corporateLinks.at(-1), "/kurumsal/kunye", "Künye kurumsal yan menünün son bağlantısı olmalı");

  const principles = await html("/kurumsal/yayin-ilkeleri");
  assert.match(principles, /Bizim de kabul ettiğimiz temel ilkeler/);
  assert.match(principles, /Suçlu olduğu yargı kararıyla belirlenmedikçe/);
  assert.match(principles, /<ul class="static-list">/, "Yayın ilkeleri okunabilir bir liste olarak sunulmalı");

  const kvkk = await html("/kurumsal/kvkk");
  assert.match(kvkk, /Kişisel verilerinize ilişkin/);
  assert.match(kvkk, /Kişisel veri işlenip işlenmediğini öğrenme/);
  assert.match(kvkk, /Kişisel verilere ilişkin iletişim izni/);

  const privacy = await html("/kurumsal/gizlilik");
  assert.match(privacy, /Kullanım Şartları/);
  assert.match(privacy, /Fikri ve sınai mülkiyet/);

  const cookies = await html("/kurumsal/cerez-politikasi");
  assert.match(cookies, /Çerezler \(Cookie\)/);
  assert.match(cookies, /Tercihlerinizi yönetme/);

  for (const body of [about, principles, kvkk, privacy, cookies]) {
    assert.doesNotMatch(body, /XXXXX|gazi\.io|http:\/\/x\.com|Figen Taşkın|Nevşehir Mahkemeleri/, "Belgedeki yabancı şablon artıkları ziyaretçiye çıkmamalı");
  }
});

test("foto galeri güvenli görselleri toplar, listeler ve ayrıntı sayfasında açar", async () => {
  const images = extractGalleryImages({
    heroImage: "/media/2026/09/kapak.webp",
    imageAlt: "Ana fotoğraf",
    blocks: [
      { type: "image", content: "/media/2026/09/ikinci.jpg", caption: "İkinci kare" },
      { type: "image", content: "/media/2026/09/kapak.webp", caption: "Tekrar" },
      { type: "image", content: "/news/gorsel-yok.svg", caption: "Yer tutucu" },
      { type: "paragraph", content: "Fotoğraf değil" },
    ],
  });
  assert.deepEqual(images, [
    { src: "/media/2026/09/kapak.webp", caption: "Ana fotoğraf" },
    { src: "/media/2026/09/ikinci.jpg", caption: "İkinci kare" },
  ], "Galeri gerçek görselleri sırayla ve tekrarsız toplamalı");
  assert.equal(selectPhotoGalleries([{ id: 1, heroImage: "/news/gorsel-yok.svg", blocks: [] }], 10).length, 0, "Eksik görsel yer tutucusu galeri olmamalı");
  assert.deepEqual(selectPhotoGalleries([{ id: 2, isHomepageGallery: 0, heroImage: "/news/studio.jpg", blocks: [] }], 10).map((article) => article.id), [2], "Ana sayfa işareti bağımsız Foto Galeri sayfasını etkilememeli");
  assert.equal(selectHomepagePhotoGalleries([{ id: 2, isHomepageGallery: 0, heroImage: "/news/studio.jpg", blocks: [] }], 10).length, 0, "İşaretlenmemiş haber ana sayfa Foto Galeri vitrinine girmemeli");
  assert.deepEqual(selectHomepagePhotoGalleries([{ id: 3, isHomepageGallery: 1, heroImage: "/news/studio.jpg", blocks: [] }], 10).map((article) => article.id), [3], "Yalnız işaretlenen ve gerçek görselli haber ana sayfa vitrininde olmalı");

  const adminSource = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  assert.match(adminSource, /isHomepageGallery: 0/, "Yeni Haber formunda ana sayfa Foto Galeri seçimi varsayılan kapalı olmalı");
  assert.match(adminSource, /Ana sayfada Foto Galeri.de göster/, "Yeni Haber formunda anlaşılır Foto Galeri seçeneği bulunmalı");
  assert.match(adminSource, /checked=\{Boolean\(form\.isHomepageGallery\)\}/, "Ana sayfa Foto Galeri seçeneği kayıt değerine bağlı olmalı");
  assert.match(adminSource, /Foto Galeri sayfasını etkilemez/, "Seçeneğin yalnız ana sayfa vitrini için olduğu editöre açıklanmalı");

  const index = await html("/foto-galeri");
  assert.match(index, /<title>Foto Galeri \| Koza TV<\/title>/i);
  assert.match(index, /KOZA TV GÖRSEL HABER/);
  assert.match(index, /class="photo-gallery-(?:lead|card)"/, "Galeri en az bir görsel haber göstermeli");
  assert.doesNotMatch(index, />\d+ FOTOĞRAF</, "Foto galeri kartlarında kırmızı fotoğraf sayacı gösterilmemeli");
  const galleryHref = index.match(/href="(\/foto-galeri\/[^"]+)"/)?.[1];
  assert.ok(galleryHref, "Galeri kartı ayrıntı sayfasına bağlanmalı");
  const detail = await html(galleryHref);
  assert.match(detail, /class="photo-gallery-frames"/);
  assert.doesNotMatch(detail, />\d+ FOTOĞRAF</, "Galeri başlığında kırmızı fotoğraf sayacı gösterilmemeli");
  assert.match(detail, /Haberin tamamını oku/);
  const missing = await notFoundHtml("/foto-galeri/bulunmayan-foto-galeri");
  assert.match(missing, /bulunamadı/);
});

test("yazar arşivi imzaya ait haberleri listeler ve bilinmeyen imzayı reddeder", async () => {
  const body = await html("/yazar/koza-tv-ekonomi-servisi");
  assert.match(body, /Koza TV Ekonomi Servisi/);
  assert.match(body, /href="\/haber\/piyasalar-yeni-karara-odaklandi"/);
  assert.match(body, /"@type":"Person"/);
  assert.match(body, /href="\/yazarlar"/);

  const unknown = await notFoundHtml("/yazar/olmayan-yazar");
  assert.match(unknown, /bulunamadı/);
});

test("özel 404 ekranı ve arama motoru kuralları korunur", async () => {
  const response = await request("/kesinlikle-olmayan-adres", { headers: { accept: "text/html" } });
  assert.equal(response.status, 404);
  const body = await response.text();
  assert.match(body, /HATA 404/);
  assert.match(body, /href="\/son-dakika"/);
  assert.match(body, /href="\/arama"/);

  const robots = await (await request("/robots.txt")).text();
  assert.match(robots, /Disallow: \/admin/);
  assert.match(robots, /Disallow: \/arama/);

  const sitemap = await (await request("/sitemap.xml")).text();
  for (const path of ["/son-dakika", "/foto-galeri", "/videolar", "/yazarlar", "/kurumsal/hakkimizda", "/yazar/koza-tv-haber-merkezi"]) {
    assert.ok(sitemap.includes(`https://www.kozatv.com.tr${path}`), `${path} sitemap'te olmalı`);
  }
});

test("yeni yayınlanan haber arama, yazar ve son dakika yüzeylerinde anında görünür", async () => {
  const unique = `Kayseri hattında yeni köprü kontrolü ${process.pid}`;
  const created = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ slug: "", title: unique, spot: "Yeni köprü kontrolünün ayrıntıları ve trafik düzenlemesi Koza TV muhabirinden.", body: "Köprüdeki kontrol çalışması sabah saatlerinde başladı ve akşam tamamlanacak. Trafik alternatif güzergâha yönlendirildi. Koza TV ekibi gelişmeleri sahadan aktarıyor.", category: "Gündem", status: "draft", heroImage: "/news/gundem.jpg", imageAlt: "Köprüde kontrol çalışması", videoUrl: "https://video.example.com/koza/kopru.m3u8", author: "Koza TV Saha Ekibi", sourceName: "Koza TV", sourceUrl: "", seoTitle: "", seoDescription: "", isBreaking: 1, isFeatured: 0 }) });
  assert.equal(created.status, 201);
  const article = (await created.json()).article;
  for (const action of ["submit_review", "approve", "publish"]) {
    const transition = await request("/api/editorial", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ type: "workflow", articleId: article.id, action }) });
    assert.equal(transition.status, 200, `${action} geçişi tamamlanmalı`);
  }

  const search = await html(`/arama?q=${encodeURIComponent("yeni köprü kontrolü")}`);
  assert.match(search, new RegExp(`href="/haber/${article.slug}"`));

  const breaking = await html("/son-dakika");
  assert.match(breaking, new RegExp(`href="/haber/${article.slug}"`));

  const author = await html("/yazar/koza-tv-saha-ekibi");
  assert.match(author, new RegExp(`href="/haber/${article.slug}"`));

  const videos = await html("/videolar");
  assert.match(videos, new RegExp(`href="/haber/${article.slug}"`), "Video URL'si olan haber video merkezinde listelenmeli");

  const detail = await html(`/haber/${article.slug}`);
  assert.match(detail, /class="article-primary-video"/);
  assert.match(detail, /<video[^>]+class="article-video-player"[^>]+src="https:\/\/video\.example\.com\/koza\/kopru\.m3u8"/);
  assert.ok(detail.indexOf("article-figure") < detail.indexOf("article-primary-video"), "Ana video kapak fotoğrafından sonra gelmeli");
  assert.ok(detail.indexOf("article-layout") < detail.indexOf("article-primary-video"), "Ana video haber metninin sonunda gelmeli");
  assert.ok(detail.indexOf("Koza TV ekibi gelişmeleri sahadan aktarıyor") < detail.indexOf("article-primary-video"), "Haber metni ana videodan önce tamamlanmalı");
  assert.match(detail, /"@type":"BreadcrumbList"/);
  assert.match(detail, /href="\/yazar\/koza-tv-saha-ekibi"/);
});

test("yönetici kullanıcı rolünü değiştirir, pasife alır ve kritik korumalar çalışır", async () => {
  const email = `rol-testi-${process.pid}@koza.test`;
  const created = await request("/api/users", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fullName: "Rol Testi Kullanıcısı", email, role: "reporter", password: "KozaRolTest!2026" }) });
  assert.equal(created.status, 201);
  const user = (await created.json()).user;

  const promoted = await request("/api/users", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: user.id, role: "editor" }) });
  assert.equal(promoted.status, 200);
  assert.equal((await promoted.json()).user.role, "editor");

  const disabled = await request("/api/users", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: user.id, active: false }) });
  assert.equal(disabled.status, 200);
  assert.equal((await disabled.json()).user.active, 0);

  const disabledLogin = await anonymousRequest("/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email, password: "KozaRolTest!2026" }) });
  assert.equal(disabledLogin.status, 401, "Pasife alınan kullanıcı giriş yapamamalı");

  const invalidRole = await request("/api/users", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: user.id, role: "superuser" }) });
  assert.equal(invalidRole.status, 400);

  const noField = await request("/api/users", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: user.id }) });
  assert.equal(noField.status, 400);

  const me = await (await request("/api/auth/me")).json();
  const selfLock = await request("/api/users", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: me.user.id, active: false }) });
  assert.equal(selfLock.status, 400, "Yönetici kendi hesabını kapatamamalı");

  const anonymous = await anonymousRequest("/api/users", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: user.id, role: "admin" }) });
  assert.equal(anonymous.status, 401, "Oturumsuz yetki değişikliği kapalı olmalı");
});

test("gezinme bağlantıları çerçeveye bağlı olmayan gerçek bağlantılardır", async () => {
  /* vinext beta istemci yönlendiricisi `next/link` tıklamalarını yakalayıp gezinmeyi
     tamamlayamadığı için menü ve kart bağlantıları tıklanamıyordu. Ziyaretçi sitesi ve
     yönetim paneli bu yüzden tarayıcının kendi gezinmesini kullanan sade <a> etiketleri
     kullanır. Bu test o davranışın geri gelmesini engeller. */
  const appDir = new URL("../app/", import.meta.url);
  const offenders = [];
  async function walk(dir) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const child = new URL(`${entry.name}${entry.isDirectory() ? "/" : ""}`, dir);
      if (entry.isDirectory()) await walk(child);
      else if (entry.name.endsWith(".tsx")) {
        const source = await readFile(child, "utf8");
        if (source.includes("next/link") || source.includes("<Link")) offenders.push(entry.name);
      }
    }
  }
  await walk(appDir);
  assert.deepEqual(offenders, [], "next/link kullanımı tıklanamayan bağlantıya yol açıyor");

  const body = await html("/");
  const navLinks = [...body.matchAll(/<a[^>]+href="(\/[^"]*)"/g)].map((match) => match[1]);
  for (const path of ["/son-dakika", "/kategori/gundem", "/kategori/ekonomi", "/canli"]) {
    assert.ok(navLinks.includes(path), `${path} ana sayfada <a href> olarak yer almalı`);
  }
});

test("yayın akışı gün kapsamını, yayındaki programı ve gece yarısını İstanbul saatiyle çözer", async () => {
  const { selectDailySchedule } = await import("../db/broadcast-schedule.mjs");
  const weekday = [
    { time: "08:00", end: "10:00", title: "Sabah Mesaisi", host: "Sinem Gündem", image: "/yayin-akisi/sinem-gundem.webp", days: "hafta-ici" },
    { time: "12:00", end: "15:00", title: "Günün Ortasında", host: "Buket Güler", image: "", days: "hafta-ici" },
    { time: "18:00", end: "20:00", title: "Ana Haber", host: "Seda Selek", image: "", days: "hafta-ici" },
  ];
  /* 11 Eylül 2026 Cuma, 12 Eylül Cumartesi, 13 Eylül Pazar, 14 Eylül Pazartesi. */
  const at = (iso) => selectDailySchedule(weekday, Date.parse(iso));

  const live = at("2026-09-11T13:00:00+03:00");
  assert.equal(live.dayLabel, "BUGÜN");
  assert.equal(live.dayOffset, 0);
  assert.deepEqual(live.items.map((item) => item.state), ["past", "live", "next"]);
  assert.equal(Math.round(live.items[1].progress * 100), 33, "Yayındaki programın ilerlemesi geçen süreye eşit olmalı");
  assert.equal(live.items[1].end, "15:00");
  assert.equal(live.items[0].image, "/yayin-akisi/sinem-gundem.webp", "Sunucu fotoğrafı akışla birlikte taşınmalı");

  assert.deepEqual(at("2026-09-11T08:00:00+03:00").items.map((item) => item.state), ["live", "next", "upcoming"]);
  assert.equal(at("2026-09-11T08:00:00+03:00").items[0].progress, 0);
  assert.deepEqual(at("2026-09-11T11:00:00+03:00").items.map((item) => item.state), ["past", "next", "upcoming"], "Programlar arasındaki boşlukta hiçbir program yayında görünmemeli");
  assert.deepEqual(at("2026-09-11T23:30:00+03:00").items.map((item) => item.state), ["past", "past", "past"], "Akış bittikten sonra program yayında kalmamalı");
  assert.deepEqual(at("2026-09-11T07:59:00+03:00").items.map((item) => item.state), ["next", "upcoming", "upcoming"]);

  /* Hafta içi akışı hafta sonu gösterilmez; program bulunan ilk güne geçilir. */
  const saturday = at("2026-09-12T13:00:00+03:00");
  assert.equal(saturday.dayLabel, "PAZARTESİ");
  assert.equal(saturday.dayOffset, 2);
  assert.deepEqual(saturday.items.map((item) => item.state), ["next", "upcoming", "upcoming"]);
  assert.equal(saturday.items.every((item) => item.progress === 0), true, "Başka günün akışında yayındaki program işaretlenmemeli");
  assert.equal(at("2026-09-13T09:00:00+03:00").dayLabel, "YARIN", "Bir sonraki gün gün adı yerine YARIN olmalı");

  const mixed = [
    { time: "09:00", title: "Hafta Sonu Kahvaltısı", host: "Ekip", image: "", days: "hafta-sonu" },
    { time: "14:00", title: "Her Gün Bülten", host: "Merkez", image: "", days: "her-gun" },
    { time: "20:00", title: "Hafta İçi Ana Haber", host: "Merkez", image: "", days: "hafta-ici" },
  ];
  assert.deepEqual(selectDailySchedule(mixed, Date.parse("2026-09-12T10:00:00+03:00")).items.map((item) => item.title), ["Hafta Sonu Kahvaltısı", "Her Gün Bülten"], "Cumartesi yalnız hafta sonu ve her gün programları görünmeli");
  assert.deepEqual(selectDailySchedule(mixed, Date.parse("2026-09-11T10:00:00+03:00")).items.map((item) => item.title), ["Her Gün Bülten", "Hafta İçi Ana Haber"], "Cuma yalnız hafta içi ve her gün programları görünmeli");

  /* Bitiş verilmezse program sonraki başlangıca kadar sürer; son program gece yarısını aşabilir. */
  const openEnded = [
    { time: "07:00", title: "Günaydın", host: "Sabah", image: "", days: "her-gun" },
    { time: "22:00", end: "01:00", title: "Gece Hattı", host: "Stüdyo", image: "", days: "her-gun" },
  ];
  const openNoon = selectDailySchedule(openEnded, Date.parse("2026-09-11T12:00:00+03:00"));
  assert.equal(openNoon.items[0].end, "22:00", "Bitişi yazılmayan program sonraki başlangıca kadar sürmeli");
  assert.equal(openNoon.items[0].state, "live");
  assert.equal(selectDailySchedule(openEnded, Date.parse("2026-09-11T23:30:00+03:00")).items[1].state, "live", "Gece yarısını aşan program hâlâ yayında sayılmalı");
  const afterMidnight = selectDailySchedule(openEnded, Date.parse("2026-09-12T00:30:00+03:00"));
  assert.equal(afterMidnight.items[1].state, "live", "Gece yarısından sonra da aynı program yayında görünmeli");
  assert.equal(Math.round(afterMidnight.items[1].progress * 100), 83, "Gece yarısını aşan programın ilerlemesi geriye sarmamalı");
  assert.equal(selectDailySchedule(openEnded, Date.parse("2026-09-12T01:30:00+03:00")).items[1].state, "upcoming", "Gece hattı bittiğinde aynı günün yeni yayını sıradaki olmalı");

  const duplicate = selectDailySchedule([weekday[0], { ...weekday[0], title: "Aynı saat" }], Date.parse("2026-09-11T09:00:00+03:00"));
  assert.equal(duplicate.items.length, 1, "Aynı saate iki program yazılırsa tek kayıt gösterilmeli");

  assert.deepEqual(selectDailySchedule([], Date.now()).items, []);
  assert.deepEqual(selectDailySchedule([{ time: "29:00", title: "Geçersiz" }], Date.now()).items, []);
  assert.deepEqual(selectDailySchedule(weekday, NaN).items, []);
});

test("yayın akışı satırı sunucu fotoğrafını, bitişi ve gün kapsamını doğrular", () => {
  const [row] = normalizeSchedule([{ time: "08:00", end: "10:00", title: "Sabah Mesaisi", host: "Sinem Gündem", image: "/yayin-akisi/sinem-gundem.webp", days: "hafta-ici" }]);
  assert.deepEqual(row, { time: "08:00", end: "10:00", title: "Sabah Mesaisi", host: "Sinem Gündem", image: "/yayin-akisi/sinem-gundem.webp", days: "hafta-ici" });

  assert.equal(normalizeSchedule([{ time: "08:00", title: "Program" }])[0].days, "her-gun", "Gün seçilmezse program her gün yayınlanır");
  assert.equal(normalizeSchedule([{ time: "08:00", title: "Program", days: "pazartesi" }])[0].days, "her-gun", "Tanınmayan gün kapsamı varsayılana düşmeli");
  assert.equal(normalizeSchedule([{ time: "08:00", end: "08:00", title: "Program" }])[0].end, "", "Bitiş başlangıçla aynı olamaz");
  assert.equal(normalizeSchedule([{ time: "08:00", end: "24:30", title: "Program" }])[0].end, "", "Geçersiz bitiş saati yok sayılmalı");

  /* Fotoğraf yalnız bu sitenin kendi yolundan gelir. */
  for (const image of ["https://baska-site.example/foto.jpg", "//baska-site.example/foto.jpg", "/media/../../etc/passwd", "javascript:alert(1)", "/media/foto .jpg", `/media/"onerror=alert(1)`, "medya/foto.jpg"]) {
    assert.equal(normalizeSchedule([{ time: "08:00", title: "Program", image }])[0].image, "", `Güvensiz fotoğraf adresi kabul edilmemeli: ${image}`);
  }
  assert.equal(normalizeSchedule([{ time: "08:00", title: "Program", image: "/media/2026/09/sunucu.webp" }])[0].image, "/media/2026/09/sunucu.webp");
  assert.equal(normalizeSchedule([{ time: "08:00", title: "Program", image: `/media/${"a".repeat(320)}.webp` }])[0].image, "", "Aşırı uzun adres kabul edilmemeli");
});

test("Gün İzi fotoğrafı diğer sunucularla aynı saydam zemin üzerinde sunulur", async () => {
  const image = "/yayin-akisi/gun-izi-saydam.webp";
  assert.equal(normalizeSchedule([{ time: "15:00", title: "Gün İzi", host: "Evren Özalkuş-Sorel Dağıstanlı", image }])[0].image, image);
  const response = await anonymousRequest(image);
  assert.equal(response.status, 200, "Yeni portre ziyaretçilere açılmalı");
  assert.match(response.headers.get("content-type") ?? "", /image\/webp/);
  const { data, info } = await sharp(Buffer.from(await response.arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.ok(info.width >= 600 && info.height >= 550, "İki sunuculu fotoğraf net kalmalı");
  for (const x of [5, info.width - 6]) {
    const alpha = data[(5 * info.width + x) * info.channels + 3];
    assert.ok(alpha <= 5, "Üst arka plan opak renk yerine saydam olmalı");
  }
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.flow-card-frame\{[^}]*background:linear-gradient\(168deg,#22303f,#121a24 72%\)/, "Saydam portreler aynı kart zeminini kullanmalı");
});

test("Gün İzi canlı yayın akışındaki eski fotoğraf yalnız bir kez ve denetim kaydıyla değiştirilir", async () => {
  const { migrateGunIziPhoto, GUN_IZI_NEW_IMAGE, GUN_IZI_OLD_IMAGE } = await import("../db/broadcast-photo-migration.mjs");
  const createDb = () => {
    const db = new Database(":memory:");
    db.exec("CREATE TABLE site_settings (key TEXT PRIMARY KEY,value TEXT NOT NULL,updated_at INTEGER NOT NULL,updated_by TEXT NOT NULL); CREATE TABLE audit_logs (id INTEGER PRIMARY KEY,entity_type TEXT NOT NULL,entity_id INTEGER NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,detail TEXT NOT NULL,created_at INTEGER NOT NULL)");
    return db;
  };
  const db = createDb();
  const schedule = [
    { time: "14:40", title: "Spor Vakti", host: "Derya Oruçoğlu", image: "/yayin-akisi/derya.webp", days: "hafta-ici" },
    { time: "15:00", end: "17:00", title: "Gün İzi", host: "Evren Özalkuş-Sorel Dağıstanlı", image: GUN_IZI_OLD_IMAGE, days: "hafta-ici" },
    { time: "17:00", title: "Dünyanın İşi", host: "Enver Kaptanoğlu", image: "/yayin-akisi/enver.webp", days: "hafta-ici" },
  ];
  db.prepare("INSERT INTO site_settings(key,value,updated_at,updated_by) VALUES('broadcastSchedule',?,0,'Yönetici')").run(JSON.stringify(schedule));
  assert.equal(migrateGunIziPhoto(db), true);
  const saved = JSON.parse(db.prepare("SELECT value FROM site_settings WHERE key='broadcastSchedule'").get().value);
  assert.deepEqual(saved, [schedule[0], { ...schedule[1], image: GUN_IZI_NEW_IMAGE }, schedule[2]], "Diğer programlar ve alanlar değişmemeli");
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs WHERE entity_type='site_settings'").get().total, 1);
  assert.equal(migrateGunIziPhoto(db), false, "Tekrar çalıştığında veri ve denetim kaydı çoğalmamalı");
  assert.equal(db.prepare("SELECT COUNT(*) AS total FROM audit_logs").get().total, 1);
  db.close();

  const custom = createDb();
  custom.prepare("INSERT INTO site_settings(key,value,updated_at,updated_by) VALUES('broadcastSchedule',?,0,'Yönetici')").run(JSON.stringify([{ ...schedule[1], image: "/media/editor-secimi.webp" }]));
  assert.equal(migrateGunIziPhoto(custom), false, "Yönetici görseli ezilmemeli");
  const current = JSON.parse(custom.prepare("SELECT value FROM site_settings WHERE key='broadcastSchedule'").get().value);
  assert.equal(current[0].image, "/media/editor-secimi.webp");
  custom.close();
});

test("site başlığındaki yayın akışı panel verisini gösterir ve yetkisiz değiştirilemez", async (t) => {
  const original = (await (await request("/api/settings")).json()).settings.broadcastSchedule;
  t.after(async () => {
    await request("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ broadcastSchedule: JSON.parse(original) }) });
  });
  /* Bitişsiz ve boşluksuz akış: testin çalıştığı saat ne olursa olsun tam bir program yayında olur. */
  const broadcastSchedule = [
    { time: "08:00", title: "Koza Sabah Akışı", host: "Sabah Ekibi", image: "/yayin-akisi/sinem-gundem.webp", days: "her-gun" },
    { time: "12:00", title: "Kent, kültür ve gündem üzerine çok uzun Türkçe program başlığı", host: "Evren Özalkuş-Sorel Dağıstanlı", image: "", days: "her-gun" },
    { time: "18:00", title: "Ana Haber <script>test</script>", host: "Akşam <b>Ekibi</b>", image: "", days: "her-gun" },
    { time: "20:00", title: "Gece", host: "Ayşe Yılmaz-Demir", image: "", days: "her-gun" },
  ];
  const payload = { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ broadcastSchedule }) };
  assert.equal((await request("/api/settings", payload)).status, 200);

  const home = await html("/");
  const rail = home.match(/<section class="flow-rail"[\s\S]*?<\/section>/)?.[0];
  assert.ok(rail, "Site başlığında yayın akışı şeridi bulunmalı");
  assert.match(rail, /Koza Sabah Akışı/);
  assert.match(rail, /çok uzun Türkçe program başlığı/);
  assert.match(rail, /<small class="flow-card-host-pair"><span>Evren Özalkuş<\/span><span>Sorel Dağıstanlı<\/span><\/small>/, "İki sunucu kartta ayrı satırlarda tam görünmeli");
  assert.match(rail, /<small>Ayşe Yılmaz-Demir<\/small>/, "Bir sunucunun çift soyadı iki kişi gibi bölünmemeli");
  assert.match(rail, /\/yayin-akisi\/sinem-gundem\.webp/, "Sunucu fotoğrafı şeritte gösterilmeli");
  assert.doesNotMatch(rail, /loading="lazy"/, "Sayfanın en üstündeki şerit fotoğrafları tembel yüklenmemeli");
  const flowSource = await readFile(new URL("../app/broadcast-flow.tsx", import.meta.url), "utf8");
  assert.match(flowSource, /<ResponsiveImage className="flow-card-photo"/, "Yayın akışı fotoğrafları duyarlı görsel hattını kullanmalı");
  assert.match(flowSource, /sizes="240px" preferredWidth=\{480\}/, "Yayın akışı kartı gereğinden büyük kaynak görsel indirmemeli");
  assert.doesNotMatch(rail, /<script>test<\/script>/, "Program metni HTML olarak çalıştırılmamalı");
  assert.doesNotMatch(rail, /<b>Ekibi<\/b>/, "Sunucu adı HTML olarak çalıştırılmamalı");
  assert.equal((rail.match(/aria-current="time"/g) || []).length, 1, "Aynı anda yalnız bir program yayında işaretlenmeli");
  assert.equal((rail.match(/>YAYINDA</g) || []).length, 1, "YAYINDA yazısı yalnız o an yayındaki programda görünmeli");
  assert.doesNotMatch(rail, /SIRADAKİ|ŞU ANDA|YAYINLANDI/, "Yayındaki program dışında hiçbir karta rozet konulmamalı");
  assert.match(rail, /class="flow-rail-label"[^>]*>Yayın Akışı</, "Şeridin ne olduğunu söyleyen etiket bulunmalı");
  assert.match(rail, /href="\/canli"/);

  /* Şerit başlıkta olduğu için bütün sayfalarda görünür; manşetin altında ikinci kopyası kalmaz. */
  assert.match(await html("/canli"), /class="flow-rail"/, "Yayın akışı şeridi iç sayfalarda da görünmeli");
  assert.doesNotMatch(home, /broadcast-strip/, "Manşet altındaki eski yayın akışı kaldırılmalı");
  assert.equal((home.match(/class="flow-rail"/g) || []).length, 1, "Yayın akışı sayfada iki kez gösterilmemeli");
  assert.match(home, /<div class="hero-main"><section class="lead /, "Manşet sütununda sliderdan başka öğe kalmamalı");

  /* Logonun içinde motto zaten yazılı; başlıkta ne tanıtım cümlesi ne de ikinci motto kalır. */
  assert.doesNotMatch(home, /HABER MERKEZİ<\/span>/, "Logo yanındaki tanıtım yazısı kaldırılmalı");
  assert.doesNotMatch(home, /masthead-motto|masthead-claim/, "Logonun altında mottonun ikinci kopyası kalmamalı");
  assert.match(home, /aria-label="Koza TV ana sayfa — Şimdi konuşma zamanı"/, "Marka bağlantısı mottoyu erişilebilir ad olarak taşımalı");

  /* Canlı yayın sayfasındaki liste aynı veriyi saat aralığı ve fotoğrafla gösterir. */
  const livePage = await html("/canli");
  assert.match(livePage, /id="yayin-akisi"/);
  assert.match(livePage, /08:00<em>–(?:<!-- -->)?12:00<\/em>/, "Bitişi yazılmayan program sonraki başlangıca kadar gösterilmeli");
  assert.match(livePage, />YAYINDA</, "Canlı yayın sayfasında da yayındaki program işaretlenmeli");
  assert.doesNotMatch(livePage, /SIRADAKİ/, "Canlı yayın listesinde sıradaki rozeti olmamalı");

  const unauthorized = await anonymousRequest("/api/settings", payload);
  assert.equal(unauthorized.status, 401);
  const viewer = await createRoleSession("viewer", "YayinAkisi");
  assert.equal((await anonymousRequest("/api/settings", { ...payload, headers: { ...payload.headers, cookie: viewer.cookie } })).status, 403);
  const invalid = await request("/api/settings", { ...payload, body: JSON.stringify({ broadcastSchedule: [{ time: "25:90", title: "Bozuk" }] }) });
  assert.equal(invalid.status, 400);
  assert.match(await html("/"), /Koza Sabah Akışı/, "Reddedilen kayıt yayındaki programları değiştirmemeli");

  const source = await readFile(new URL("../app/broadcast-flow.tsx", import.meta.url), "utf8");
  assert.match(source, /60_000 - current % 60_000/, "Açık sayfada program her dakika başında güncellenmeli");
  assert.match(source, /visibilitychange/);
  assert.match(source, /removeEventListener/);

  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.flow-card-frame\{[^}]*overflow:hidden/, "Fotoğraf kendi çerçevesinde kalmalı");
  assert.match(css, /\.flow-card-foot\{[^}]*background:#0d141c/, "Program yazısı fotoğrafın üstünde değil kendi bandında durmalı");
  assert.match(css, /\.flow-card-clock\{[^}]*flex-wrap:nowrap/, "Saat ve YAYINDA yazısı alt satıra düşmemeli");
  assert.match(css, /\.flow-card-live>a\{[^}]*border-color:var\(--red\)/, "Yayındaki kart kırmızı çerçeveyle ayrılmalı");
  assert.doesNotMatch(css, /\.flow-card-past/, "Biten programın üzerine gri perde çekilmemeli");
  assert.match(css, /\.flow-card-foot\{[^}]*justify-content:flex-end/, "Program adı ile sunucu adı arasında boşluk kalmamalı");
  const hostStyle = css.match(/\.flow-card-foot>small\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(hostStyle, /white-space:nowrap|text-overflow:ellipsis/, "İki sunuculu programda ikinci isim üç noktayla gizlenmemeli");
  assert.match(hostStyle, /white-space:normal/, "Uzun sunucu adı ikinci satıra geçebilmeli");
  /* Şerit yalnız menünün gizlendiği mobil düzende kendi satırına iner; masaüstünde marka sütununun yanında kalır. */
  const railWrap = css.match(/@media\(max-width:(\d+)px\)\{[^@]*?\.flow-rail\{order:3/);
  assert.ok(railWrap, "Şeridin alt satıra inme kuralı bir mobil kırılma noktasında tanımlı olmalı");
  assert.ok(Number(railWrap[1]) <= 900, `Masaüstünde şerit alta düşmemeli, kural ${railWrap[1]}px'te tanımlanmış`);
  assert.equal((css.match(/\.flow-rail\{order:3/g) ?? []).length, 1, "Şeridi alta indiren tek bir kural olmalı");
  assert.match(css, /\.masthead-brand\{[^}]*flex-direction:column/, "Canlı yayın düğmesi logonun altında durmalı");
  assert.match(css, /\.flow-rail-label\{[^}]*writing-mode:vertical-rl/, "Yayın akışı etiketi dikey durup kart genişliğinden yer almamalı");
  assert.match(css, /\.flow-rail-list\{[^}]*overflow-x:auto/, "Dar ekranda şerit kendi içinde kaymalı");
  assert.match(css, /\.flow-rail a:focus-visible/, "Program bağlantılarının klavye odağı görünür olmalı");
  assert.match(css, /@media\(max-width:600px\)\{[\s\S]*?\.flow-rail-list\{[^}]*grid-auto-columns:minmax\(1[2-9]\dpx/, "Mobilde kartlar okunur genişlikte kalmalı");

  const settingsPanel = await readFile(new URL("../app/admin/site-settings.tsx", import.meta.url), "utf8");
  assert.match(settingsPanel, /Fotoğraf seç/, "Panelde sunucu fotoğrafı seçilebilmeli");
  assert.match(settingsPanel, /Yayın günü/, "Panelde programın hangi günler yayınlanacağı seçilebilmeli");
  assert.match(settingsPanel, /satır bitiş saati/, "Panelde bitiş saati girilebilmeli");
});

test("site ayarları modeli adres, e-posta ve yayın akışı kurallarını uygular", () => {
  const defaults = defaultSettings();
  assert.equal(defaults.siteMotto, "Şimdi konuşma zamanı", "Yeni kurulumun marka mottosu doğru olmalı");
  assert.equal(defaults.newsDirector, "Murat Aydın", "Resmî genel yayın yönetmeni varsayılanı korunmalı");
  assert.equal(defaults.responsibleManager, "Mehlika BİLEN", "Resmî sorumlu yazı işleri müdürü varsayılanı korunmalı");
  assert.equal(defaults.kepAddress, "adanakozaradyotelevizyon@hs02.kep.tr", "Resmî KEP adresi varsayılanı korunmalı");
  assert.equal(defaults.uetsAddress, "", "UETS bilgisi verilene kadar boş kalmalı");
  assert.equal(defaults.hostingProviderInfo, "", "Yer sağlayıcı bilgisi verilene kadar boş kalmalı");
  const good = validateSettings({ siteMotto: "  Şimdi konuşma zamanı  ", liveHlsUrl: "https://yayin.example.com/koza.m3u8", newsEmail: "Haber@KozaTV.com.tr", satelliteInfo: "Türksat 3A", showMarketTicker: false });
  assert.equal(good.valid, true);
  assert.equal(good.values.siteMotto, "Şimdi konuşma zamanı", "Motto çevresindeki boşluklar temizlenmeli");
  assert.equal(good.values.newsEmail, "haber@kozatv.com.tr");
  assert.equal(good.values.showMarketTicker, "0");

  const bad = validateSettings({ liveHlsUrl: "javascript:alert(1)", newsEmail: "gecersiz", socialX: "ftp://x.com/koza" });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.liveHlsUrl);
  assert.ok(bad.errors.newsEmail);
  assert.ok(bad.errors.socialX);

  const schedule = normalizeSchedule([{ time: "19:00", title: "Ana Haber", host: "Merkez" }, { time: "7:5", title: "Bozuk" }, { time: "07:00", title: "Günaydın", host: "" }]);
  assert.deepEqual(schedule.map((row) => row.time), ["07:00", "19:00"], "Geçersiz saat atılmalı ve sıralanmalı");
  assert.equal(validateSettings({ broadcastSchedule: [{ time: "bozuk", title: "x" }] }).valid, false);
  assert.equal(validateSettings({ siteMotto: "" }).valid, false, "Motto boş bırakılamamalı");
  assert.equal(validateSettings({ siteMotto: "x".repeat(81) }).valid, false, "Motto 80 karakteri aşmamalı");
  assert.equal(validateSettings({ kepAddress: "gecersiz-kep" }).valid, false, "KEP alanı e-posta biçimini doğrulamalı");
  assert.equal(validateSettings({ hostingProviderInfo: "x".repeat(501) }).valid, false, "Yer sağlayıcı bilgisi sınırı aşmamalı");
  assert.equal(validateSettings({ uetsAddress: "", hostingProviderInfo: "" }).valid, true, "Sonradan doldurulacak resmî alanlar boş kaydedilebilmeli");
});

test("yönlendirme modeli adresleri tek biçime indirir ve korumalı yolları reddeder", () => {
  assert.equal(normalizePath("https://kozatv.com.tr/Haber/Eski-Adres/"), "/haber/eski-adres");
  assert.equal(normalizePath("haber/x?utm=1#bolum"), "/haber/x");
  assert.equal(validateRedirect({ fromPath: "/admin/panel", toPath: "/" }).valid, false, "Yönetim yolu yönlendirilemez");
  assert.equal(validateRedirect({ fromPath: "/api/x", toPath: "/" }).valid, false);
  assert.equal(validateRedirect({ fromPath: "/", toPath: "/haber/x" }).valid, false, "Ana sayfa yönlendirilemez");
  assert.equal(validateRedirect({ fromPath: "/eski", toPath: "/eski" }).valid, false, "Kendine yönlendirme olmaz");
  assert.equal(validateRedirect({ fromPath: "/eski/spor", toPath: "/kategori/spor" }).valid, true);

  const inventory = parseRedirectInventory("/eski/a, /haber/a\nhttps://kozatv.com.tr/eski/b /kategori/spor\n# yorum satırı\nbozuk-satır\nbozuk satır\nnot: burada iki kelime var\n/eski/a, /haber/tekrar");
  assert.equal(inventory.rows.length, 2);
  assert.equal(inventory.invalid.length, 3, "Serbest metin satırları eşleme sayılmamalı");
  assert.equal(inventory.duplicates, 1);
  assert.ok(inventory.rows.every((row) => row.fromPath.startsWith("/") && row.toPath.startsWith("/")));
});

test("site ayarları panelden kaydedilir ve ziyaretçi sayfalarına yansır", async () => {
  const payload = {
    liveHlsUrl: "https://yayin.example.com/kozatv/index.m3u8",
    siteMotto: "Şimdi test konuşma zamanı",
    liveBackupUrl: "https://yedek.example.com/kozatv.m3u8",
    satelliteInfo: "Türksat 4A • 11919 H",
    platformInfo: "Digitürk 615 • D-Smart 109",
    socialX: "https://x.com/kozatvtest",
    legalName: "Koza Medya Yayıncılık A.Ş.",
    responsibleManager: "Test Sorumlu Müdür",
    address: "Test Yayın Merkezi, Ankara",
    contactEmail: "iletisim@kozatv.test",
    newsEmail: "haber@kozatv.test",
    broadcastSchedule: [{ time: "20:00", title: "Test Ana Haber", host: "Test Merkez" }],
  };
  const saved = await request("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) });
  assert.equal(saved.status, 200);
  assert.equal((await saved.json()).settings.liveHlsUrl, payload.liveHlsUrl);

  const live = await html("/canli");
  assert.match(live, /Türksat 4A/, "Uydu bilgisi ayarlardan gelmeli");
  assert.match(live, /Test Ana Haber/, "Yayın akışı ayarlardan gelmeli");
  assert.match(live, /kozatv\/index\.m3u8/, "Oynatıcı tanımlı yayın adresini kullanmalı");
  assert.doesNotMatch(live, /YAYIN KAYNAĞI TANIMLI DEĞİL/, "Adres tanımlıyken kesinti ekranı gösterilmemeli");

  const kunye = await html("/kurumsal/kunye");
  assert.match(kunye, /Koza Medya Yayıncılık A\.Ş\./);
  assert.match(kunye, /Test Sorumlu Müdür/);

  const contact = await html("/kurumsal/iletisim");
  assert.match(contact, /haber@kozatv\.test/);

  const home = await html("/");
  assert.match(home, /href="https:\/\/x\.com\/kozatvtest"/, "Tanımlı sosyal hesap bağlantı olmalı");
  assert.match(home, /Şimdi test konuşma zamanı/, "Panelden kaydedilen motto site üst bölümüne yansımalı");
  assert.doesNotMatch(home, /Doğru haber\. Güçlü yorum\./, "Eski sabit motto ziyaretçiye gösterilmemeli");
  assert.match(home, /class="social-link"[^>]+aria-label="Koza TV X"/, "Tanımlı sosyal hesap ayrı ve erişilebilir ikon düğmesi olmalı");
  assert.match(home, /href="https:\/\/www\.facebook\.com\/kozatv\/"[^>]+aria-label="Koza TV Facebook"/, "Resmî Facebook hesabı ayrı ikonla görünmeli");
  assert.match(home, /Türksat 4A/);

  const invalid = await request("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ liveHlsUrl: "javascript:alert(1)" }) });
  assert.equal(invalid.status, 400);
  assert.ok((await invalid.json()).fields.liveHlsUrl);

  const anonymous = await anonymousRequest("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ siteMotto: "Yetkisiz motto" }) });
  assert.equal(anonymous.status, 401, "Oturumsuz ayar değişikliği kapalı olmalı");
});

test("Koza TV künyesi resmî başlıklarla panelden yönetilir ve sonra doldurulacak alanları boş gösterir", async () => {
  const officialImprint = {
    newsDirector: "Murat Aydın",
    legalName: "Koza TV",
    responsibleManager: "Mehlika BİLEN",
    address: "CEMALPAŞA MAHALLESİ FUZULİ CADDESİ GALLERİA İŞ MERKEZİ KAT :2 SEYHAN /ADANA",
    phone: "02128434848",
    contactEmail: "info@koza.tv.tr",
    kepAddress: "adanakozaradyotelevizyon@hs02.kep.tr",
    uetsAddress: "",
    hostingProviderInfo: "",
  };
  const saved = await request("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(officialImprint) });
  assert.equal(saved.status, 200);

  const settingsResponse = await request("/api/settings");
  assert.equal(settingsResponse.status, 200);
  const fields = (await settingsResponse.json()).fields;
  const labels = Object.fromEntries(fields.map((field) => [field.key, field.label]));
  assert.equal(labels.newsDirector, "KOZATV.COM.TR Genel Yayın Yönetmeni");
  assert.equal(labels.legalName, "Yayıncı");
  assert.equal(labels.responsibleManager, "Sorumlu Yazı İşleri Müdürü");
  assert.equal(labels.address, "Yönetim yeri");
  assert.equal(labels.phone, "İletişim telefonu");
  assert.equal(labels.contactEmail, "Kurumsal e-posta");
  assert.equal(labels.kepAddress, "Koza TV kayıtlı KEP adresi");
  assert.equal(labels.uetsAddress, "Ulusal Elektronik Tebligat Sistemi");
  assert.equal(labels.hostingProviderInfo, "Yer sağlayıcı ticaret unvanı ve adresi");

  const kunye = await html("/kurumsal/kunye");
  assert.match(kunye, /KOZATV\.COM\.TR Genel Yayın Yönetmeni/);
  assert.match(kunye, /Murat Aydın/);
  assert.match(kunye, /Yayıncı/);
  assert.match(kunye, /Koza TV/);
  assert.match(kunye, /Sorumlu Yazı İşleri Müdürü/);
  assert.match(kunye, /Mehlika BİLEN/);
  assert.match(kunye, /CEMALPAŞA MAHALLESİ FUZULİ CADDESİ GALLERİA İŞ MERKEZİ KAT :2 SEYHAN \/ADANA/);
  assert.match(kunye, /href="tel:02128434848"/);
  assert.match(kunye, /href="mailto:info@koza\.tv\.tr"/);
  assert.match(kunye, /href="mailto:adanakozaradyotelevizyon@hs02\.kep\.tr"/);
  assert.match(kunye, /<dt>Ulusal Elektronik Tebligat Sistemi<\/dt><dd><\/dd>/, "UETS başlığı değeri boşken de ziyaretçiye gösterilmeli");
  assert.match(kunye, /<dt>Yer sağlayıcı ticaret unvanı ve adresi<\/dt><dd><\/dd>/, "Yer sağlayıcı başlığı değeri boşken de ziyaretçiye gösterilmeli");
  assert.doesNotMatch(kunye, /Bilgi yönetim panelinden tanımlanacak/, "Künyede iç sistem yer tutucusu yayımlanmamalı");
  assert.match(kunye, /class="static-contact imprint-contact"/, "Künye kendine özgü okunabilir yerleşimi kullanmalı");

  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /\.imprint-contact dl>div\{[^}]*grid-template-columns:minmax\(210px,\.72fr\) minmax\(0,1\.28fr\)/, "Masaüstünde künye başlık ve değerleri dengeli iki sütunda olmalı");
  assert.match(css, /@media\(max-width:640px\)\{[\s\S]*?\.imprint-contact dl>div\{grid-template-columns:1fr/, "Mobilde künye tek sütuna inmeli");
});

test("hukuk danışmanı adı ve e-postası yalnızca künyede aynı satırda gösterilir", async (t) => {
  const { settings, fields } = await (await request("/api/settings")).json();
  const patch = (values) => ({ method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(values) });
  const save = (values) => request("/api/settings", patch(values));
  assert.equal(fields.find(field => field.key === "legalAdvisor")?.group, "kunye");
  assert.equal(fields.find(field => field.key === "legalAdvisorEmail")?.type, "email");
  t.after(() => save({ legalAdvisor: settings.legalAdvisor, legalAdvisorEmail: settings.legalAdvisorEmail }));

  const both = { legalAdvisor: "  Av. Örnek Danışman  ", legalAdvisorEmail: "Hukuk@example.org" };
  assert.equal((await anonymousRequest("/api/settings", patch(both))).status, 401);
  assert.equal((await save(both)).status, 200);
  const invalid = await save({ legalAdvisor: "A".repeat(121), legalAdvisorEmail: "hatalı" });
  assert.equal(invalid.status, 400);
  const errors = (await invalid.json()).fields;
  assert.ok(errors.legalAdvisor && errors.legalAdvisorEmail);
  const imprint = await html("/kurumsal/kunye");
  assert.match(imprint, /<dt>Hukuk Danışmanı<\/dt><dd>Av\. Örnek Danışman<br\s*\/?><a href="mailto:hukuk@example\.org">hukuk@example\.org<\/a><\/dd>/);
  assert.doesNotMatch(await html("/kurumsal/iletisim"), /Örnek Danışman|hukuk@example\.org/);

  assert.equal((await save({ legalAdvisorEmail: "" })).status, 200);
  assert.match(await html("/kurumsal/kunye"), /<dt>Hukuk Danışmanı<\/dt><dd>Av\. Örnek Danışman<\/dd>/);
  assert.equal((await save({ legalAdvisor: " ", legalAdvisorEmail: "hukuk@example.org" })).status, 200);
  assert.match(await html("/kurumsal/kunye"), /<dt>Hukuk Danışmanı<\/dt><dd><a href="mailto:hukuk@example\.org">/);
  assert.equal((await save({ legalAdvisorEmail: " " })).status, 200);
  assert.doesNotMatch(await html("/kurumsal/kunye"), /<dt>Hukuk Danışmanı<\/dt>/);
});

test("Künye iki başlıkla mevcut kayıtlardan açılır ve Site Ayarları alt menüsünde ayrı yer alır", async () => {
  const admin = await html("/admin");
  const menu = admin.match(/id="settings-branches"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
  for (const label of ["Künye", "Yayın ve canlı akış", "Yayın akışı", "Sosyal medya hesapları", "İletişim", "Google ve ölçüm"]) {
    assert.ok(menu.includes(label), label);
  }
  const settings = (await (await request("/api/settings")).json()).settings;
  const response = await anonymousRequest("/api/kunye");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("cache-control"), /no-store/);
  const data = await response.json();
  assert.deepEqual(Object.keys(data).sort(), ["imprint", "version"]);
  assert.equal((await anonymousRequest(`/api/kunye?version=${data.version}`)).status, 204);
  const [tv, web] = data.imprint.sections;
  assert.equal(tv.title, "Koza TV Künye Bilgileri");
  assert.equal(web.title, "KOZATV COM.TR KÜNYE Bilgileri");
  assert.equal(tv.rows.find(row => row.label === "Yayıncı").value, settings.legalName);
  assert.equal(web.rows[0].value, settings.newsDirector);
  const page = await html("/kurumsal/kunye");
  assert.ok(page.indexOf(tv.title) < page.indexOf(web.title));
  assert.equal(page.match(/class="static-contact imprint-contact"/g)?.length, 2);
});

test("Dinamik künye alanları, sütunları ve sırası birlikte yayımlanır, diğer ayarlar ve eski oturumlar yayını ezemez", async (t) => {
  const db = new Database(process.env.KOZA_DB_PATH);
  t.after(() => {
    db.prepare("DELETE FROM site_settings WHERE key='imprint'").run();
    db.close();
  });
  const read = async () => (await anonymousRequest("/api/kunye")).json();
  const { version, imprint } = await read();
  const settings = (await (await request("/api/settings")).json()).settings;
  const patch = (content, token = version, cookie = adminCookie, origin = baseUrl) => anonymousRequest("/api/kunye", {
    method: "PATCH", headers: { cookie, origin, "content-type": "application/json" },
    body: JSON.stringify({ imprint: content, version: token }),
  });
  assert.equal((await patch(imprint, version, "")).status, 401);
  assert.equal((await patch(imprint, version, adminCookie, "https://example.org")).status, 403);
  for (const role of ["editor", "reporter", "viewer"]) {
    const { cookie } = await createRoleSession(role, "Kunye" + role);
    assert.equal((await patch(imprint, version, cookie)).status, 403);
  }
  const extra = { title: "  Dijital ekip  ", description: "İlk satır\nİkinci satır", columns: ["Görev yeri"], rows: [
    { label: "Gece masası", value: "Örnek <script>kod()</script>", phone: false, email: "Masa@example.org", cells: ["İzmir"] },
    { label: "Nöbetçi hat", value: "+90 (212) 555 01 23", phone: true, email: "", cells: ["Ankara"] },
  ] };
  const custom = { ...imprint, title: "Yeni künye", description: "Güncel bilgiler", sections: [extra, ...imprint.sections.toReversed()] };
  custom.sections[1].title = "Web sitesi";
  custom.sections[2].title = "Televizyon";
  const saved = await patch(custom);
  assert.equal(saved.status, 200);
  const published = await read();
  assert.deepEqual(await saved.json(), published);
  assert.notEqual(published.version, version);
  const refreshed = await anonymousRequest(`/api/kunye?version=${version}`);
  assert.equal(refreshed.status, 200);
  assert.deepEqual(await refreshed.json(), published);
  assert.equal(published.imprint.sections[0].title, "Dijital ekip");
  assert.equal((await patch(imprint)).status, 409);
  const page = await html("/kurumsal/kunye");
  assert.match(page, /<h1>Yeni künye<\/h1>/);
  assert.match(page, /<meta name="description" content="Güncel bilgiler"/);
  assert.match(page, /<h2>Dijital ekip<\/h2>[\s\S]*?Görev yeri[\s\S]*?İzmir[\s\S]*?<h2>Web sitesi<\/h2>[\s\S]*?<h2>Televizyon<\/h2>/);
  assert.match(page, /Örnek &lt;script&gt;/);
  assert.doesNotMatch(page, /<script>kod\(\)<\/script>/);
  assert.match(page, /href="mailto:masa@example.org"/);
  assert.match(page, /href="tel:\+902125550123"/);
  assert.doesNotMatch(await html("/kurumsal/iletisim"), /Gece masası|masa@example.org/);
  assert.deepEqual((await (await request("/api/settings")).json()).settings, settings);
  const general = await request("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" },
    body: JSON.stringify({ siteMotto: settings.siteMotto, imprint: "{}" }) });
  assert.equal(general.status, 200);
  assert.deepEqual(await read(), published);
  const { cookie } = await createRoleSession("publisher", "KunyePublisher");
  const reduced = { ...custom, sections: [custom.sections[1]] };
  assert.equal((await patch(reduced, published.version, cookie)).status, 200);
  assert.doesNotMatch(await html("/kurumsal/kunye"), /Gece masası|Dijital ekip/);
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE entity_type='site_settings' AND detail LIKE '%\"imprint\"%'").get().count, 2);
});

test("Künye eksik başlığı, hatalı bağlantıyı, bozuk sütunları ve sınır aşımlarını kayıt değiştirmeden reddeder", async () => {
  const read = async () => (await anonymousRequest("/api/kunye")).json();
  const current = await read();
  const section = current.imprint.sections[0];
  const row = section.rows[0];
  for (const invalid of [
    { title: " " }, { sections: [] }, { sections: Array(13).fill(section) },
    ...[{ title: "" }, { rows: [] }, { rows: Array(51).fill(row) }, { columns: ["Ad"] },
      { columns: ["", ""] }, { rows: [null] },
      ...[{ label: "  " }, { value: "x".repeat(2001) }, { value: 3 }, { email: "hatalı" },
        { email: "a@b.org?bcc=x" }, { phone: true, value: "abc" }].map(patch => ({ rows: [{ ...row, ...patch }] })),
    ].map(patch => ({ sections: [{ ...section, ...patch }] })),
  ]) {
    const result = await request("/api/kunye", { method: "PATCH", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...current, imprint: { ...current.imprint, ...invalid } }) });
    assert.equal(result.status, 400);
    assert.ok((await result.json()).error);
  }
  assert.deepEqual(await read(), current);
});

test("eski adresler panelden eşlenir ve ziyaretçiyi kalıcı olarak yeni adrese gönderir", async () => {
  const created = await request("/api/redirects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fromPath: "/eski/ekonomi-sayfasi", toPath: "/kategori/ekonomi", note: "Eski site taşıması" }) });
  assert.equal(created.status, 201);

  const hop = await request("/eski/ekonomi-sayfasi", { redirect: "manual" });
  assert.ok([301, 308].includes(hop.status), `Kalıcı yönlendirme beklenir, gelen: ${hop.status}`);
  assert.match(hop.headers.get("location") ?? "", /\/kategori\/ekonomi$/);

  /* Var olan dinamik rotanın altındaki eski adres de taşınabilmeli. */
  const legacyArticle = await request("/api/redirects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fromPath: "/haber/eski-piyasa-haberi", toPath: "/haber/piyasalar-yeni-karara-odaklandi" }) });
  assert.equal(legacyArticle.status, 201);
  const articleHop = await request("/haber/eski-piyasa-haberi", { redirect: "manual" });
  assert.ok([301, 308].includes(articleHop.status), `Haber yolunda yönlendirme beklenir, gelen: ${articleHop.status}`);

  /* Büyük harf aynı eşlemeye düşer; sondaki eğik çizgi çerçevenin kendi adımından sonra hedefe varır. */
  const upperCase = await request("/Eski/Ekonomi-Sayfasi", { redirect: "manual" });
  assert.ok([301, 308].includes(upperCase.status), "Büyük harfli eski adres de yönlenmeli");
  assert.match(upperCase.headers.get("location") ?? "", /\/kategori\/ekonomi$/);
  const withSlash = await request("/Eski/Ekonomi-Sayfasi/", { redirect: "follow" });
  assert.equal(withSlash.status, 200);
  assert.match(withSlash.url, /\/kategori\/ekonomi$/, "Sondaki eğik çizgili adres de hedefe varmalı");

  const inventory = await request("/api/redirects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ inventory: "/eski/spor, /kategori/spor\n/eski/dunya, /kategori/dunya\nbozuk" }) });
  assert.equal(inventory.status, 201);
  const inventoryBody = await inventory.json();
  assert.equal(inventoryBody.created, 2);
  assert.equal(inventoryBody.invalid.length, 1);

  const check = await request("/api/redirects", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "check" }) });
  assert.equal(check.status, 200);
  const checkBody = await check.json();
  assert.ok(checkBody.checked >= 4);
  assert.deepEqual(checkBody.broken, [], "Tanımlı hedeflerin tamamı açılmalı");

  const listed = await (await request("/api/redirects")).json();
  const record = listed.redirects.find((item) => item.fromPath === "/eski/ekonomi-sayfasi");
  assert.ok(record.hits >= 2, "Kullanım sayacı artmalı");

  const stopped = await request("/api/redirects", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id: record.id, active: false }) });
  assert.equal(stopped.status, 200);
  const afterStop = await request("/eski/ekonomi-sayfasi", { redirect: "manual", headers: { accept: "text/html" } });
  assert.equal(afterStop.status, 404, "Durdurulan eşleme yönlendirmemeli");

  const removed = await request(`/api/redirects?id=${record.id}`, { method: "DELETE" });
  assert.equal(removed.status, 200);

  const anonymous = await anonymousRequest("/api/redirects", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fromPath: "/x", toPath: "/y" }) });
  assert.equal(anonymous.status, 401);
});

test("piyasa modeli BIST, altın ve döviz değişimlerini güvenli biçimde ayrıştırır", () => {
  const parsed = parseMynetMarketPayload({
    XU100: { price: "14.641,56", percent: "% 0.45", date: "28 Ağustos 2026 18:10" },
    GAUTRY: { price: "6.908,7430", percent: "% -3.01", date: "28 Ağustos 2026 23:59" },
    USDTRY: { price: "48,2370", percent: "% 0.18", date: "28 Ağustos 2026 23:59" },
    EURTRY: { price: "55,9200", percent: "% 0", date: "28 Ağustos 2026 23:59" },
  });

  assert.equal(parsed.source, "Mynet Finans");
  assert.equal(parsed.date, "28.08.2026");
  assert.deepEqual(parsed.rates.map(({ code, value, change, direction }) => ({ code, value, change, direction })), [
    { code: "XU100", value: "14.642", change: "%0,45", direction: "up" },
    { code: "GOLD", value: "6.909", change: "%-3,01", direction: "down" },
    { code: "USD", value: "48,24", change: "%0,18", direction: "up" },
    { code: "EUR", value: "55,92", change: "%0,00", direction: "neutral" },
  ]);
  assert.throws(() => parseMynetMarketPayload({}), /XU100 verisi eksik/);
  assert.throws(() => parseMynetMarketPayload(null), /nesne değil/);
});

test("piyasa bandı geçici kaynak hatasında son başarılı tam veriyi korur", () => {
  const fullRates = [
    { code: "XU100", name: "BIST 100", value: "13.317", change: "%0,24", direction: "up", asOf: "21 Eylül 2026" },
    { code: "GOLD", name: "Altın", value: "6.784", change: "%-1,19", direction: "down", asOf: "21 Eylül 2026" },
    { code: "USD", name: "Dolar", value: "48,80", change: "%0,06", direction: "up", asOf: "21 Eylül 2026" },
    { code: "EUR", name: "Euro", value: "56,01", change: "%-0,06", direction: "down", asOf: "21 Eylül 2026" },
  ];
  const partialRates = fullRates.filter((rate) => ["USD", "EUR"].includes(rate.code)).map((rate) => ({ ...rate, change: "", direction: "neutral" }));
  const stored = { rates: fullRates, rateSource: "Mynet Finans", rateDate: "21.09.2026", weather: { label: "İstanbul", value: "25°" } };
  const partial = { rates: partialRates, rateSource: "TCMB", rateDate: "21.09.2026", weather: null };

  assert.equal(hasCompleteMarketRates(fullRates), true);
  assert.equal(hasCompleteMarketRates(partialRates), false);
  assert.deepEqual(preferCompleteMarketSnapshot(partial, stored), stored, "İki kurluk yedek tam piyasa bandını ve hava durumunu silmemeli");
  assert.deepEqual(preferCompleteMarketSnapshot(partial, null).rates, partialRates, "Son başarılı kayıt yoksa yalnız doğrulanmış yedek değerler gösterilmeli");
});

test("piyasa göstergesi sunucu tarafından okunur ve veri yoksa uydurma değer üretmez", async () => {
  const response = await request("/api/piyasa");
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(typeof data.ok, "boolean");
  if (data.ok) {
    assert.equal(typeof data.fetchedAt, "number", "Son veri kontrol zamanı belirtilmeli");
    assert.ok(Array.isArray(data.rates));
    for (const rate of data.rates) {
      assert.match(rate.value, /^\d{1,3}(\.\d{3})*(,\d{2})?$/, "Piyasa değeri Türkçe biçimde olmalı");
      assert.ok(["XU100", "GOLD", "USD", "EUR"].includes(rate.code));
      assert.ok(["up", "down", "neutral"].includes(rate.direction));
      if (rate.change) assert.match(rate.change, /^%-?\d{1,3},\d{2}$/);
    }
    if (data.rates.length) assert.ok(["Mynet Finans", "TCMB"].includes(data.rateSource), "Piyasa kaynağı belirtilmeli");
  } else {
    assert.deepEqual(data.rates, [], "Veri yoksa kur listesi boş olmalı");
  }

  /* Sabit kur değerleri koddan kaldırılmış olmalı. */
  const client = await readFile(new URL("../app/site-client.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(client, /41,12|48,06|55,74/, "Üst bantta sabit kur değeri kalmamalı");
  assert.doesNotMatch(client, /frankfurter/, "Kur isteği tarayıcıdan üçüncü tarafa gitmemeli");
  assert.match(client, /MARKET_REFRESH_MS\s*=\s*5\s*\*\s*60\s*\*\s*1000/, "Piyasa verisi sayfa açıkken beş dakikada bir kontrol edilmeli");
  assert.match(client, /setInterval\(refresh, MARKET_REFRESH_MS\)/, "Otomatik yenileme zamanlayıcısı kurulmalı");
  assert.match(client, /cache:\s*["']no-store["']/, "Tarayıcı eski piyasa yanıtını önbellekten göstermemeli");
  assert.match(client, /visibilitychange/, "Kullanıcı sekmeye döndüğünde piyasa verisi tekrar kontrol edilmeli");
  assert.match(client, /addEventListener\(["']online["'], refresh\)/, "Bağlantı geri geldiğinde piyasa verisi tekrar kontrol edilmeli");
  assert.match(client, /market-trend/, "Yükseliş ve düşüş yönü görsel olarak işaretlenmeli");
  assert.match(client, /directionLabel/, "Yükseliş ve düşüş yönü erişilebilir metinle açıklanmalı");
  assert.doesNotMatch(client, /live-data-source|data\.rateSource|Mynet Finans/, "Üçüncü taraf piyasa kaynağı ziyaretçi bandında marka olarak gösterilmemeli");
  assert.match(client, /aria-live=["']polite["']/, "Kur değişimi ekran okuyucuyu bölmeden duyurulmalı");
  assert.match(client, /hasCompleteMarketRates\(current\.rates\).*hasCompleteMarketRates\(payload\.rates\)/s, "Eksik yenileme tarayıcıdaki tam piyasa bandını ezmemeli");

  const route = await readFile(new URL("../app/api/piyasa/route.ts", import.meta.url), "utf8");
  assert.match(route, /https:\/\/finans\.mynet\.com\/api\/real-time/, "BIST, altın ve değişim verisi Koza'nın kullandığı piyasa akışından okunmalı");
  assert.match(route, /https:\/\/www\.tcmb\.gov\.tr\/kurlar\/today\.xml/, "TCMB güvenli yedek kur kaynağı olarak korunmalı");
  assert.match(route, /const CACHE_MS = 5 \* 60 \* 1000/, "Piyasa kaynağı kontrollü aralıkla yeniden okunmalı");
  assert.match(route, /const DEGRADED_CACHE_MS = 30 \* 1000/, "Eksik piyasa yanıtı kısa sürede yeniden denenmeli");
  assert.match(route, /KOZA_MARKET_CACHE_PATH|market-cache\.json/, "Worker'lar son başarılı piyasa verisini ortak dosyada paylaşmalı");
  assert.match(route, /writeSharedCache/, "Tam piyasa verisi kalıcı ortak önbelleğe yazılmalı");
  assert.match(route, /cache-control": "no-store"/, "Eksik veya eski piyasa yanıtı tarayıcı ara önbelleğinde tutulmamalı");
});

test("operasyon kurgusu izleme, kurtarma hedefi ve canlıya geçiş kapılarını tanımlar", async () => {
  const plan = await readFile(new URL("../deployment/OPERASYON.md", import.meta.url), "utf8");
  for (const heading of ["İzleme kurgusu", "Olay müdahale akışı", "Yedekleme ve kurtarma hedefleri", "Canlıya geçiş kontrol listesi"]) {
    assert.ok(plan.includes(heading), `${heading} bölümü bulunmalı`);
  }
  assert.match(plan, /RPO/, "Kabul edilebilir veri kaybı hedefi yazılmalı");
  assert.match(plan, /RTO/, "Ayağa kalkma süresi hedefi yazılmalı");
  assert.match(plan, /aynı sunucuda/, "Yedeklerin tek lokasyonda olduğu riski açıkça yazılmalı");
  assert.match(plan, /P1/, "Alarm seviyeleri tanımlanmalı");
  const addresses = plan.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) ?? [];
  assert.deepEqual(addresses.filter((address) => address !== "127.0.0.1"), [], "Ortak dokümanda dış sunucu adresi paylaşılmamalı");
  assert.doesNotMatch(plan, /(parola|şifre|password|token|secret)\s*[:=]\s*\S/i, "Operasyon dokümanında gizli değer yazılmamalı");
});

test("eski site aktarımı yalnızca kurumun kendi alan adından veri çeker", () => {
  assert.equal(isAllowedSource("https://www.kozatv.com.tr/haber-x-1.html"), true);
  assert.equal(isAllowedSource("https://kozatv.com.tr/haber-x-1.html"), true);
  assert.equal(isAllowedSource("https://baska-site.com/haber"), false, "Dış alan adından aktarım yapılamaz");
  assert.equal(isAllowedSource("http://127.0.0.1:8201/admin"), false, "İç ağ adresi çekilemez");
  assert.equal(isAllowedSource("file:///etc/passwd"), false);
  assert.equal(isAllowedSource("https://www.kozatv.com.tr.saldirgan.com/x"), false, "Benzer görünen alan adı reddedilmeli");

  const index = `<sitemapindex><sitemap><loc>https://www.kozatv.com.tr/haberler-2026-8.xml</loc></sitemap><sitemap><loc>https://kotu-site.com/x.xml</loc></sitemap></sitemapindex>`;
  assert.deepEqual(parseSitemapLocations(index), ["https://www.kozatv.com.tr/haberler-2026-8.xml"]);

  const urlset = `<urlset><url><loc>https://www.kozatv.com.tr/haber-a-1.html</loc><lastmod>2026-08-24T14:21:55+03:00</lastmod></url><url><loc>https://www.kozatv.com.tr/haber-b-2.html</loc></url></urlset>`;
  const entries = parseSitemapEntries(urlset);
  assert.equal(entries.length, 2);
  assert.ok(entries[0].lastmod > 0, "lastmod okunmalı");
  assert.equal(entries[1].lastmod, null);
});

test("eski ana sayfa haberleri görünür sırayla ve tekrarsız ayrıştırılır", () => {
  const source = `
    <a href="haber-ilk-gundem-100.html">İlk haber</a>
    <a href="https://www.kozatv.com.tr/haber-ikinci-gundem-99.html">İkinci haber</a>
    <a href="haber-ilk-gundem-100.html#yeniden">Tekrar</a>
    <a href="https://saldirgan.example/haber-dis-1.html">Dış kaynak</a>
    <a href="/kategori/gundem">Kategori</a>`;
  assert.deepEqual(parseHomepageEntries(source), [
    { url: "https://www.kozatv.com.tr/haber-ilk-gundem-100.html", lastmod: null },
    { url: "https://www.kozatv.com.tr/haber-ikinci-gundem-99.html", lastmod: null },
  ]);
});

test("demo haberler üretimde kapalı, yalnız açık test ortamında etkindir", async () => {
  assert.equal(shouldSeedDemoContent(undefined), false);
  assert.equal(shouldSeedDemoContent("0"), false);
  assert.equal(shouldSeedDemoContent("1"), true);
  assert.equal(DEMO_ARTICLE_SLUGS.length, 7);
  assert.ok(DEMO_ARTICLE_SLUGS.includes("piyasalar-yeni-karara-odaklandi"));

  const database = await readFile(new URL("../db/index.ts", import.meta.url), "utf8");
  assert.match(database, /DELETE FROM articles WHERE source_url='' AND source_name='Koza TV'/,
    "Var olan prototip kayıtları üretim başlangıcında temizlenmeli");
  assert.match(database, /articleCount === 0 && demoEnabled/,
    "Boş üretim veritabanına kendiliğinden demo haber eklenmemeli");
});

test("eski adresten sabit slug ve site içi yol üretilir", () => {
  assert.equal(slugFromLegacyUrl("https://www.kozatv.com.tr/haber-balcova-baskani-goreve-iade-edildi-9715.html"), "balcova-baskani-goreve-iade-edildi-9715");
  assert.equal(legacyPath("https://www.kozatv.com.tr/Haber-Ornek-1.html"), "/haber-ornek-1.html");
  assert.equal(slugFromLegacyUrl("bozuk-adres", "Türkçe Başlık Örneği"), "turkce-baslik-ornegi");
});

test("eski haber sayfası tam gövde, ara başlık ve alanlarıyla aktarılır", async () => {
  const html = await readFile(new URL("./fixtures/eski-haber.html", import.meta.url), "utf8");
  const url = "https://www.kozatv.com.tr/haber-eski-site-ornek-haberi-4242.html";
  const result = mapLegacyArticle({ url, html });
  assert.equal(result.ok, true);
  const value = result.value;

  assert.equal(value.slug, "eski-site-ornek-haberi-4242");
  assert.equal(value.title, "ESKİ SİTE ÖRNEK HABERİ");
  assert.equal(value.category, "Ekonomi");
  assert.equal(value.author, "Koza TV Ekonomi Servisi");
  assert.equal(new Date(value.publishedAt).toISOString().slice(0, 10), "2024-03-05", "Özgün yayın tarihi korunmalı");
  assert.equal(value.sourceUrl, url);
  assert.match(value.imageUrl, /^https:\/\/www\.kozatv\.com\.tr\/images\//);

  /* Gövde JSON-LD özetinden değil sayfadan okunmalı; özet 500 karakterde kesiliyor. */
  assert.ok(value.body.length > 300, `Tam gövde beklenir, gelen: ${value.body.length}`);
  assert.match(value.body, /Son paragrafta olayın arka planı/, "Gövdenin sonu da alınmalı");
  assert.doesNotMatch(value.body, /yorum bölümündedir/, "Yorum bölümü gövdeye girmemeli");
  assert.doesNotMatch(value.body, /^Paylaş$/m, "Paylaş bağlantısı gövdeye girmemeli");

  const headings = value.blocks.filter((block) => block.type === "heading").map((block) => block.content);
  assert.deepEqual(headings, ["ARA BAŞLIK BURADA", "NE OLMUŞTU?"], "Ara başlıklar korunmalı");
  assert.ok(value.blocks.filter((block) => block.type === "paragraph").length >= 4);

  /* Gövde konteyneri bulunamazsa haber atlanır, uydurma içerik üretilmez. */
  const empty = mapLegacyArticle({ url, html: "<html><head></head><body><p>metin</p></body></html>" });
  assert.equal(empty.ok, false);
  assert.deepEqual(extractBodyBlocks("<div>gövde yok</div>"), []);
});

test("aktarım ucu yetkisiz erişimi ve geçersiz işlemi reddeder", async () => {
  const anonymous = await anonymousRequest("/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "discover" }) });
  assert.equal(anonymous.status, 401, "Oturumsuz aktarım kapalı olmalı");

  const anonymousRead = await anonymousRequest("/api/import");
  assert.equal(anonymousRead.status, 401);

  const anonymousSync = await anonymousRequest("/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "sync_homepage" }) });
  assert.equal(anonymousSync.status, 401, "Canlı ana sayfa eşitlemesi yalnız yetkili yöneticiye açık olmalı");

  const unknown = await request("/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "bilinmeyen" }) });
  assert.equal(unknown.status, 400);

  const status = await request("/api/import");
  assert.equal(status.status, 200);
  const data = await status.json();
  for (const key of ["total", "pending", "imported", "skipped", "failed"]) {
    assert.equal(typeof data.stats[key], "number", `${key} sayacı bulunmalı`);
  }
  assert.ok(Array.isArray(data.items));
});

test("canlı yayın kaynağı YouTube bağlantısını ve HLS adresini ayırt eder", () => {
  /* Koza TV yayını bugün YouTube üzerinden gidiyor; oynatıcı bunu birinci sınıf desteklemeli. */
  for (const address of [
    "https://www.youtube.com/watch?v=fJpho27H7Mk",
    "https://youtu.be/fJpho27H7Mk",
    "https://www.youtube.com/embed/fJpho27H7Mk",
    "https://www.youtube.com/live/fJpho27H7Mk",
  ]) {
    const source = parseLiveSource(address);
    assert.equal(source.kind, "youtube", `${address} YouTube olarak tanınmalı`);
    assert.match(source.embedUrl, /^https:\/\/www\.youtube-nocookie\.com\/embed\/fJpho27H7Mk\?/);
  }

  /* Kanal kimliği verilirse yayın kimliği değişse bile adres güncellemek gerekmez. */
  const channel = parseLiveSource("https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv");
  assert.equal(channel.kind, "youtube");
  assert.match(channel.embedUrl, /embed\/live_stream\?channel=UCabcdefghijklmnopqrstuv/);

  const hls = parseLiveSource("https://yayin.example.com/koza/index.m3u8");
  assert.equal(hls.kind, "hls");
  assert.equal(hls.src, "https://yayin.example.com/koza/index.m3u8");
  assert.equal(parseLiveSource("https://yayin.example.com/koza.m3u8?token=1").kind, "hls");

  assert.equal(parseLiveSource("").kind, "none");
  assert.equal(parseLiveSource("javascript:alert(1)").kind, "invalid");
  assert.equal(parseLiveSource("https://example.com/video.mp4").kind, "invalid");
  const handle = parseLiveSource("https://www.youtube.com/@KozaTv");
  assert.equal(handle.kind, "invalid");
  assert.match(handle.reason, /kullanıcı adı gömülemez/);

  /* Ayar kaydında da aynı kural uygulanır. */
  assert.equal(validateSettings({ liveHlsUrl: "https://www.youtube.com/watch?v=fJpho27H7Mk" }).valid, true);
  const rejected = validateSettings({ liveHlsUrl: "https://example.com/video.mp4" });
  assert.equal(rejected.valid, false);
  assert.ok(rejected.errors.liveHlsUrl);
});

test("canlı yayın sayfası YouTube kaynağını gömülü oynatıcıyla sunar", async () => {
  const saved = await request("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ liveHlsUrl: "https://www.youtube.com/watch?v=fJpho27H7Mk" }) });
  assert.equal(saved.status, 200);

  const body = await html("/canli");
  assert.match(body, /youtube-nocookie\.com\/embed\/fJpho27H7Mk/, "YouTube gömülü oynatıcısı kurulmalı");
  assert.match(body, /title="Koza TV canlı yayın"/);
  assert.doesNotMatch(body, /YAYIN KAYNAĞI TANIMLI DEĞİL/, "Kaynak tanımlıyken kesinti ekranı gösterilmemeli");

  /* Kaynak boşaltılınca sahte oynatıcı değil kesinti ekranı gösterilir. */
  const cleared = await request("/api/settings", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ liveHlsUrl: "" }) });
  assert.equal(cleared.status, 200);
  const offline = await html("/canli");
  assert.match(offline, /YAYIN KAYNAĞI TANIMLI DEĞİL/);
  assert.doesNotMatch(offline, /youtube-nocookie/);
});

test("taşıma rehberi veri taşıma ve dağıtım değişkeni kurallarını tanımlar", async () => {
  const guide = await readFile(new URL("../deployment/TASIMA.md", import.meta.url), "utf8");
  for (const heading of ["Neden kolay", "Taşıma adımları", "Dikkat edilecek noktalar"]) {
    assert.ok(guide.includes(heading), `${heading} bölümü bulunmalı`);
  }
  assert.match(guide, /PostgreSQL/, "Üretim veritabanı mimarisi yazılmalı");
  assert.match(guide, /kozatv-postgres-backup/, "Doğrulanmış yedekleme yolu yazılmalı");
  assert.match(guide, /pg_restore --exit-on-error/, "Geri yükleme yolu yazılmalı");
  assert.match(guide, /KOZA_HOST/, "Dağıtım değişkeni yazılmalı");

  /* Dağıtım hattı sunucu adresini değişkenden okumalı; taşımada kod değişmemeli. */
  const workflow = await readFile(new URL("../.github/workflows/production.yml", import.meta.url), "utf8");
  assert.match(workflow, /vars\.KOZA_HOST/, "Sunucu adresi GitHub değişkeninden gelmeli");
  assert.ok(workflow.includes("known_hosts"), "Sabit SSH host anahtarı doğrulaması korunmalı");
  assert.doesNotMatch(workflow, /46\.225\.169\.52|HETZNER_SSH_KEY|deployment\/hetzner/, "Eski Hetzner stage dağıtım hedefi kalmamalı");

  const domainCaddy = await readFile(new URL("../deployment/radore/Caddyfile.domain", import.meta.url), "utf8");
  assert.match(domainCaddy, /^kozatv\.com\.tr \{/m, "Kök alan adı Caddy yapılandırmasında bulunmalı");
  assert.match(domainCaddy, /^www\.kozatv\.com\.tr \{/m, "Kanonik www alan adı Caddy yapılandırmasında bulunmalı");
  assert.match(domainCaddy, /redir https:\/\/www\.kozatv\.com\.tr\{uri\} permanent/, "Kök alan adı kanonik www adresine yönlenmeli");
  assert.match(domainCaddy, /reverse_proxy 127\.0\.0\.1:8201/, "Alan adı trafiği yalnız yerel uygulamaya aktarılmalı");
  assert.match(domainCaddy, /Strict-Transport-Security/, "HTTPS yanıtlarında HSTS korunmalı");
});

test("büyük harfli arşiv başlıkları okunur biçimde gösterilir, kısaltmalar korunur", () => {
  assert.equal(displayTitle("CHP'NİN MİTİNGİ YARIN"), "CHP'nin Mitingi Yarın");
  assert.equal(displayTitle("TBMM'DE BÜTÇE GÖRÜŞMESİ"), "TBMM'de Bütçe Görüşmesi");
  assert.equal(displayTitle("PKK SİLAH BIRAKTI"), "PKK Silah Bıraktı");
  assert.equal(displayTitle("SON DAKİKA: İSTANBUL'DA DEPREM"), "Son Dakika: İstanbul'da Deprem");
  assert.equal(displayTitle("HZ. MUHAMMED'E HAKARET"), "Hz. Muhammed'e Hakaret");
  assert.equal(displayTitle("UEFA LİGİ: (MAÇ SONUCU)"), "UEFA Ligi: (Maç Sonucu)");
  assert.equal(displayTitle("200'DEN FAZLA KEZ ÇIKTI"), "200'den Fazla Kez Çıktı");

  /* Zaten normal yazılmış başlığa dokunulmaz. */
  const normal = "Piyasalar yeni karara odaklandı: Ekonomistler ne bekliyor?";
  assert.equal(displayTitle(normal), normal);
  assert.equal(displayTitle(""), "");

  /* Spot başlığın kopyasıysa kartta ikinci kez gösterilmez. */
  const title = "NEVADA'DAKİ YANGIN 61 BİN DÖNÜMÜ KÜL ETTİ";
  assert.equal(displaySpot(title, title), "");
  assert.equal(displaySpot("", title), "");
  assert.equal(displaySpot("Yangın iki gündür sürüyor.", title), "Yangın iki gündür sürüyor.");
});

test("ana sayfa düzeni beş manşet, iki manşet yanı ve dört manşet altı haberle sınırlıdır", async (t) => {
  const db = new Database(process.env.KOZA_DB_PATH);
  const now = Date.now();
  const slugs = Array.from({ length: 16 }, (_, index) => `duzen-testi-${process.pid}-${index + 1}`);
  const insert = db.prepare("INSERT INTO articles (slug,title,spot,body,category,status,hero_image,image_alt,homepage_placement,homepage_order,published_at,created_at,updated_at) VALUES (@slug,@title,@spot,'<p>Düzen testi gövdesi.</p>','Gündem','published','/news/gorsel-yok.svg','Koza TV görseli',@placement,@order,@publishedAt,@publishedAt,@publishedAt)");
  const previous = db.prepare("SELECT id, homepage_placement, homepage_order FROM articles WHERE status='published'").all();

  t.after(() => {
    db.prepare(`DELETE FROM articles WHERE slug IN (${slugs.map(() => "?").join(",")})`).run(...slugs);
    const restore = db.prepare("UPDATE articles SET homepage_placement=?, homepage_order=? WHERE id=?");
    for (const row of previous) restore.run(row.homepage_placement, row.homepage_order, row.id);
    db.close();
  });

  /* Kapasitenin üzerinde haber seçilse bile ana sayfa yalnız tanımlı sayıda kart göstermeli. */
  db.transaction(() => {
    db.prepare("UPDATE articles SET homepage_placement='latest' WHERE status='published'").run();
    slugs.forEach((slug, index) => {
      const placement = index < 7 ? "slider" : index < 11 ? "side" : index < 16 ? "below" : "latest";
      insert.run({ slug, title: `Düzen testi haberi ${index + 1}`, spot: `Düzen testi spotu ${index + 1}.`, placement, order: (index % 7) + 1, publishedAt: now - (index + 1) * 60_000 });
    });
  })();

  const body = await html("/");
  assert.match(body, /5\. manşeti göster/, "Manşet sliderı beş haber taşımalı");
  assert.doesNotMatch(body, /6\. manşeti göster/, "Manşet sliderı beşten fazla haber taşımamalı");

  const sideMarkup = body.match(/<aside class="hero-side-news"[\s\S]*?<\/aside>/)?.[0] ?? "";
  assert.equal((sideMarkup.match(/class="hero-side-card/g) ?? []).length, 2, "Manşetin yanında tam iki haber olmalı");

  const belowMarkup = body.match(/<section class="headline-below"[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.equal((belowMarkup.match(/class="headline-below-card/g) ?? []).length, 4, "Manşetin altında tam dört haber olmalı");

  /* Manşet satırında yalnız slider durur; kaldırılan yayın akışı yerine boşluk bırakılmaz. */
  assert.match(body, /<div class="hero-main"><section class="lead /, "Manşet sütununda sliderdan başka öğe kalmamalı");
  assert.doesNotMatch(body, /broadcast-strip|broadcast-programs/, "Manşet altındaki eski yayın akışı şeridi kaldırılmış olmalı");
});

test("ana sayfa gerçek arşiv içeriğiyle bütün bölümleri doldurur", async () => {
  const body = await html("/");

  /* Az haber olan kurulumda da hiçbir bölüm boş kalmamalı. */
  for (const marker of ["Öne Çıkanlar", "Son Haberler", "SON DAKİKA"]) {
    assert.match(body, new RegExp(marker), `${marker} bölümü görünmeli`);
  }
  const cards = body.match(/class="news-card/g) ?? [];
  assert.ok(cards.length >= 4, `Haber ızgarasında yeterli kart olmalı, bulunan: ${cards.length}`);
  assert.match(body, /class="hero-side-news"/, "Eski Günün Akışı alanında görselli manşet yanı haberleri olmalı");
  assert.match(body, /class="hero-side-card/, "Manşet yanında en az bir haber kartı olmalı");
  const sideNewsMarkup = body.match(/<aside class="hero-side-news"[\s\S]*?<\/aside>/)?.[0] ?? "";
  assert.ok(sideNewsMarkup, "Manşet yanı haber alanı HTML içinde bulunmalı");
  assert.doesNotMatch(sideNewsMarkup, /<span|<time|breaking-ribbon/, "Manşet yanı haberlerde etiket, tarih veya son dakika şeridi bulunmamalı");
  assert.match(body, /class="headline-below"/, "Manşet altı için ayrı haber alanı olmalı");
  assert.match(body, /class="headline-below-card/, "Manşet altı alanında haber kartı olmalı");
  assert.doesNotMatch(body, /class="home-flow-lower"/, "Günün Akışı ana sayfadan kaldırılmış olmalı");
  assert.doesNotMatch(body, /class="writers-showcase"/, "Köşe Yazarları vitrini ana sayfadan kaldırılmış olmalı");
  assert.doesNotMatch(body, /class="spotlight(?:-card)?/, "Manşetin altında resmi tekrar kapatan Spotlight alanı bulunmamalı");

  /* Masthead'deki boş reklam kutusu kaldırıldı. */
  assert.doesNotMatch(body, /970 × 90/, "Ana sayfada boş reklam yer tutucusu kalmamalı");

  /* Kart görselleri tembel yüklenmeli. */
  assert.match(body, /loading="lazy"/);
  assert.match(body, /aria-roledescription="carousel"/, "Manşet erişilebilir carousel olarak tanımlanmalı");
  assert.match(body, /Otomatik geçişi duraklat/, "Otomatik manşetin duraklatma kontrolü olmalı");
  assert.match(body, /Günün Öne Çıkanları/, "Ana sayfa güçlü bir editoryal giriş taşımalı");

  const pageSource = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(pageSource, /selectHomepageLeads/, "Konumu seçilmeyen Son Haberler otomatik olarak slidera taşınmamalı");
  const panelSource = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  const studioSource = await readFile(new URL("../app/admin/workflow-studio.tsx", import.meta.url), "utf8");
  for (const source of [panelSource, studioSource]) {
    assert.match(source, /Ana sayfa konumu/);
    assert.match(source, /Manşet · Slider/);
    assert.match(source, /Manşet-sol · Günün Akışı alanı/);
    assert.match(source, /Manşet altı/);
    assert.match(source, /Son Haberler \(varsayılan\)/);
  }
});

test("Son Haberler ilk kartı galeri seçiminden bağımsız son dakika kutusunun yanında başlığını korur", async (t) => {
  const fixtureDb = new Database(process.env.KOZA_DB_PATH);
  const flags = fixtureDb.prepare("SELECT id,is_homepage_gallery FROM articles").all();
  const lead = fixtureDb.prepare(`SELECT * FROM articles WHERE status='published' AND homepage_placement='latest' ORDER BY ${homepageLatestOrderSql} LIMIT 1`).get();
  const title = "Çukurova’da uzun başlıklı haberler de eksiksiz okunmalı: mahalle sakinlerinin beklediği yeni düzenlemenin bütün ayrıntıları açıklandı";
  t.after(() => {
    const restore = fixtureDb.prepare("UPDATE articles SET is_homepage_gallery=? WHERE id=?");
    fixtureDb.transaction(() => { for (const row of flags) restore.run(row.is_homepage_gallery, row.id); })();
    fixtureDb.prepare("UPDATE articles SET title=? WHERE id=?").run(lead.title, lead.id);
    fixtureDb.close();
  });
  fixtureDb.prepare("UPDATE articles SET title=? WHERE id=?").run(title, lead.id);
  fixtureDb.prepare("UPDATE articles SET is_homepage_gallery=0").run();
  const withoutGallery = await html("/");
  assert.match(withoutGallery, /class="latest-lead-layout latest-with-breaking"/);
  assert.doesNotMatch(withoutGallery, /<aside class="home-photo-gallery/);
  assert.ok(withoutGallery.includes(`<h3>${title}</h3>`));
  fixtureDb.prepare("UPDATE articles SET is_homepage_gallery=1 WHERE id IN (SELECT id FROM articles WHERE status='published' AND id<>? AND hero_image<>'' AND hero_image<>'/news/gorsel-yok.svg' LIMIT 3)").run(lead.id);
  const withGallery = await html("/");
  assert.match(withGallery, /class="latest-lead-layout latest-with-breaking"/);
  assert.doesNotMatch(withGallery, /<aside class="home-photo-gallery/);
  assert.match(withGallery, /<aside class="home-breaking-news/);
  assert.ok(withGallery.includes(`<h3>${title}</h3>`), "Uzun başlık galeri seçimi değişince kaybolmamalı");
  const styles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(styles, /\.home \.latest-lead-layout \.news-card\.featured \.news-thumb\{[^}]*width:100%[^}]*aspect-ratio:auto/, "Görsel sabit yüksekliği nedeniyle metin alanına doğru genişleyememeli");
  assert.match(styles, /\.home \.latest-lead-layout \.news-card\.featured \.card-body\{[^}]*position:relative[^}]*z-index:1[^}]*min-width:0/, "Galeri varken metin görselin üstünde ve daralabilir bir alanda olmalı");
  assert.match(styles, /\.home \.latest-lead-layout \.news-card\.featured h3\{[^}]*overflow-wrap:anywhere/, "Uzun ve boşluksuz başlıklar karttan taşmamalı");
});

test("Son Haberler ana haberden sonra dörderli üç sırayı boş hücre bırakmadan doldurur", async () => {
  const pageSource = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  const layoutSource = await readFile(new URL("../app/admin/homepage-layout.tsx", import.meta.url), "utf8");

  assert.match(pageSource, /listHomepageArticles\("latest",\s*13\)/, "Son Haberler görünür sınırı 1 ana ve 12 kart için 13 olmalı");
  assert.doesNotMatch(pageSource, /homepagePlacement === "latest"\)\.slice\(0, 8\)/, "Eski sekiz haber sınırı geri gelmemeli");
  assert.match(layoutSource, /en güncel 13 haber görünür: 1 ana haber ve dörderli üç sıra kart/, "Yöneticiye görünür sınır açıkça anlatılmalı");
  const styles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(styles, /\.home \.latest-news-grid\{[^}]*grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/, "Masaüstünde Son Haberler dörderli olmalı");
});

test("ana sayfa haber kartlarının altında tarih ve saat göstermez", async () => {
  const body = await html("/");
  const belowStart = body.indexOf('class="headline-below"');
  const belowEnd = body.indexOf('class="main-columns latest-news-section"', belowStart);
  const latestStart = body.indexOf('class="news-grid latest-news-grid"');
  const latestEnd = body.indexOf('class="video-section"', latestStart);

  assert.ok(belowStart >= 0 && belowEnd > belowStart, "Manşet altı haber alanı bulunmalı");
  assert.ok(latestStart >= 0 && latestEnd > latestStart, "Son Haberler kart alanı bulunmalı");
  assert.doesNotMatch(body.slice(belowStart, belowEnd), /<time/, "Manşet altı haberlerin altında tarih veya saat olmamalı");
  assert.doesNotMatch(body.slice(latestStart, latestEnd), /<time/, "Son Haberler kartlarının altında tarih veya saat olmamalı");
});

test("ana sayfa manşeti güncel ve gerçek görselli haberleri seçer", async () => {
  const latest = [
    { id: 10, heroImage: "/media/2026/08/guncel-1.webp" },
    { id: 11, heroImage: "/media/2026/08/guncel-2.webp" },
    { id: 12, heroImage: "/news/gorsel-yok.svg" },
    { id: 13, heroImage: "/media/2026/08/guncel-3.webp" },
  ];
  const oldDemo = { id: 1, heroImage: "/news/gundem.jpg" };
  const leads = selectHomepageLeads({ featured: [oldDemo, latest[1]], latest, limit: 3, recentWindow: 4 });

  assert.deepEqual(leads.map((article) => article.id), [11, 10, 13], "Güncel editör seçimi öne alınmalı, eski demo ve yer tutucu gerçek görsellerin önüne geçmemeli");
  assert.equal(selectHomepageLeads({ featured: [], latest: [latest[2]], limit: 1 })[0].id, 12, "Başka içerik yoksa görselsiz haber de kaybolmamalı");

  const slider = await readFile(new URL("../app/site-client.tsx", import.meta.url), "utf8");
  const { getSwipeDirection, SWIPE_THRESHOLD_PX } = await import("../app/slider-gesture.mjs");
  assert.match(slider, /const ROTATION_MS = 5000/);
  assert.match(slider, /window\.setTimeout/, "Manşet belirli aralıkla otomatik ilerlemeli");
  assert.match(slider, /prefers-reduced-motion: reduce/, "Hareket azaltma tercihi otomatik geçişi durdurmalı");
  assert.match(slider, /Otomatik geçişi sürdür/);
  assert.doesNotMatch(slider, /KOZA TV MANŞET/, "Gereksiz manşet etiketi kaldırılmalı");
  assert.doesNotMatch(slider, /<p>\{item\.summary\}<\/p>/, "Manşet görselinin üstünde spot/alt yazı gösterilmemeli");
  assert.doesNotMatch(slider, /lead-eyebrow|\{item\.category\}/, "Sliderda kategori etiketi bulunmamalı");
  assert.doesNotMatch(slider, /lead-meta|\{item\.published|Haberi oku/, "Sliderda tarih ve okuma butonu bulunmamalı");
  assert.doesNotMatch(slider, /breaking-ribbon-hero/, "Slider görselinde Son Dakika şeridi bulunmamalı");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  for (const position of ["left-top", "left-bottom", "right-top", "right-bottom"]) {
    assert.match(slider, new RegExp(`lead-copy-\\$\\{position\\}`), "Manşet metni seçilen köşe sınıfını kullanmalı");
    assert.match(css, new RegExp(`\\.home \\.lead-copy-${position}`), `${position} konumu stillenmiş olmalı`);
  }

  assert.equal(SWIPE_THRESHOLD_PX, 42);
  assert.equal(getSwipeDirection({ x: 240, y: 100 }, { x: 160, y: 104 }), "next", "Sola kaydırma sonraki manşeti açmalı");
  assert.equal(getSwipeDirection({ x: 120, y: 100 }, { x: 205, y: 97 }), "previous", "Sağa kaydırma önceki manşeti açmalı");
  assert.equal(getSwipeDirection({ x: 200, y: 100 }, { x: 175, y: 101 }), null, "Kısa dokunuş manşeti değiştirmemeli");
  assert.equal(getSwipeDirection({ x: 200, y: 100 }, { x: 150, y: 190 }), null, "Dikey sayfa kaydırması manşeti değiştirmemeli");
  assert.match(slider, /onPointerDown=/, "Manşet dokunma başlangıcını dinlemeli");
  assert.match(slider, /onPointerUp=/, "Manşet dokunma bitişini dinlemeli");
  assert.match(slider, /suppressClickRef/, "Kaydırma sonrasında haber bağlantısı yanlışlıkla açılmamalı");
  assert.match(css, /\.home \.lead\{[^}]*touch-action:pan-y/, "Mobil dikey sayfa kaydırması korunmalı");
  assert.match(css, /\.home \.lead-copy\{z-index:3;[^}]*opacity:1\}/, "Manşet metni animasyon beklemeden görünür olmalı");
  assert.match(css, /\.home \.lead-copy h1\{[^}]*font-size:45px;[^}]*font-family:sans-serif;/, "Masaüstü manşet başlığı 45px ve sans-serif olmalı");
  assert.match(css, /@media\(max-width:760px\)\{[\s\S]*?\.home \.lead-copy h1\{font-size:27px/, "Mobil manşet başlığı 45px olmamalı; duyarlı 27px ölçü korunmalı");
  assert.match(css, /@media\(max-width:500px\)\{[\s\S]*?\.home \.lead-copy h1\{font-size:22px/, "Dar mobil manşet başlığı 22px'e inmeli");
  assert.match(css, /letter-spacing:-\.75px/, "Manşet başlığındaki geniş harf aralığı sıkılaştırılmalı");
  assert.doesNotMatch(css, /\.home \.lead-copy h1 a:hover\{text-decoration:underline/, "Başlık üzerine gelince dikkat dağıtan alt çizgi oluşmamalı");
  assert.doesNotMatch(css, /\.home \.lead-shade\{[^}]*rgba\([^)]*,\.96\)/, "Manşetteki ağır yüzde 96 karartma kaldırılmalı");
  const admin = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  assert.match(admin, /Manşet yazısı konumu/, "Editörde dört köşeli manşet yerleşimi seçilebilmeli");
  for (const position of ["left-top", "left-bottom", "right-top", "right-bottom"]) assert.match(admin, new RegExp(`value="${position}"`));
  assert.match(css, /@media\(max-width:500px\)\{[\s\S]*\.home \.writer-list\{grid-template-columns:1fr\}/,
    "Mobil yazar şeridi sayfayı yatay genişletmemeli");
});

test("kapak görseli olmayan haberde tarafsız yer tutucu kullanılır", async () => {
  /* Eski aktarım, görseli olmayan haberlere gerçek bir haber karesini yedek olarak yazıyordu;
     bu, okura ilgisiz bir fotoğrafı haberin görseli gibi gösteriyordu. */
  const placeholder = await readFile(new URL("../public/news/gorsel-yok.svg", import.meta.url), "utf8");
  assert.match(placeholder, /Bu haberde görsel bulunmuyor/, "Yer tutucu eksikliği açıkça belirtmeli");

  const importRoute = await readFile(new URL("../app/api/import/route.ts", import.meta.url), "utf8");
  assert.match(importRoute, /MISSING_IMAGE = "\/news\/gorsel-yok\.svg"/);
  assert.doesNotMatch(importRoute, /heroImage: heroImage \|\| "\/news\//, "Aktarımda gerçek haber karesi yedek olarak kullanılmamalı");
});

test("görsel türü içerik imzasından tanınır ve aktarım hatası sebebiyle raporlanır", async () => {
  /* Kaynak sunucu yanlış content-type gönderse bile tür dosya imzasından bulunmalı.
     TypeScript kaynağı testte doğrudan çalıştırılamadığı için kural kaynak üzerinden doğrulanır. */
  const storage = await readFile(new URL("../db/media-storage.ts", import.meta.url), "utf8");
  assert.match(storage, /export function detectImageType/, "İmza tabanlı tür tanıma bulunmalı");
  assert.match(storage, /declared\?\.signature\(buffer\).*detectMediaType\(buffer, requiredKind\)/s, "Hatalı content-type imzayla düzeltilmeli");

  /* Aktarım artık görsel hatasını yutmuyor; sebep kaydediliyor ve yeniden deneme sunuluyor. */
  const route = await readFile(new URL("../app/api/import/route.ts", import.meta.url), "utf8");
  assert.match(route, /reason: `Görsel indirilemedi \(HTTP \$\{response\.status\}\)`/);
  assert.match(route, /payload\.action === "images"/, "Eksik görseller için yeniden deneme işlemi olmalı");
  assert.doesNotMatch(route, /\} catch \{\s*return "";\s*\}/, "Görsel hatası sessizce yutulmamalı");

  const unauthorized = await anonymousRequest("/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "images" }) });
  assert.equal(unauthorized.status, 401);

  const retry = await request("/api/import", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ action: "images", limit: 5 }) });
  assert.equal(retry.status, 200);
  const data = await retry.json();
  assert.equal(typeof data.checked, "number");
  assert.equal(typeof data.recovered, "number");
  assert.equal(typeof data.reasons, "object");
});

test("kapak görseli onarım aracı depolama kurallarını uygulamayla aynı tutar", async () => {
  /* Araç derlenmiş uygulamadan bağımsız çalıştığı için depolama kuralları iki yerde tanımlı;
     ikisi ayrışırsa aynı görsel iki farklı adla kaydedilir. Bu test ayrışmayı yakalar. */
  const script = await readFile(new URL("../scripts/kapak-gorsellerini-onar.mjs", import.meta.url), "utf8");
  const storage = await readFile(new URL("../db/media-storage.ts", import.meta.url), "utf8");

  for (const rule of ['digest("hex").slice(0, 32)', "getUTCFullYear()", "flag: \"wx\""]) {
    assert.ok(script.includes(rule), `Araç ${rule} kuralını içermeli`);
    assert.ok(storage.includes(rule), `Uygulama ${rule} kuralını içermeli`);
  }
  for (const mimeType of ["image/jpeg", "image/png", "image/webp", "image/gif"]) {
    assert.ok(script.includes(mimeType) && storage.includes(mimeType), `${mimeType} iki tarafta da tanımlı olmalı`);
  }

  /* Araç yalnız eksik görselleri hedefler; var olanları ellemez. */
  assert.match(script, /hero_image=\?[\s\S]{0,40}source_url<>''/, "Yalnız yer tutuculu kayıtlar seçilmeli");
  assert.match(script, /PLACEHOLDER = "\/news\/gorsel-yok\.svg"/);
  assert.doesNotMatch(script, /DELETE|DROP/i, "Onarım aracı veri silmemeli");
});

test("resmî sosyal hesaplar, sade Son Haberler ve yönetilebilir haber şeridi korunur", async () => {
  const defaults = defaultSettings();
  assert.deepEqual(
    Object.fromEntries(Object.keys(officialSocialAccounts).map((key) => [key, defaults[key]])),
    officialSocialAccounts,
    "Dört resmî sosyal hesap yeni kurulum varsayılanı olmalı",
  );

  const databaseSource = await readFile(new URL("../db/index.ts", import.meta.url), "utf8");
  assert.match(databaseSource, /_official_social_accounts_v1/, "Mevcut boş ayarlar için bir defalık geçiş bulunmalı");
  assert.match(databaseSource, /TRIM\(site_settings\.value\)=''/, "Yönetici tarafından değiştirilmiş sosyal hesap ezilmemeli");

  const home = await html("/");
  const latestItems = home.match(/class="latest-item"/g) ?? [];
  assert.equal(latestItems.length, 0, "Son Haberler yanında eski koyu canlı akış sütunu kalmamalı");
  assert.doesNotMatch(home, /aria-label="Son dakika haber akışı"/, "Kaldırılan koyu akış erişilebilirlik ağacında da kalmamalı");
  assert.doesNotMatch(home, /class="home-photo-gallery"/, "Foto Galeri ana sayfadan kaldırıldı");
  assert.match(home, /class="home-breaking-news"/, "Yerinde son dakika akışı bulunmalı");
  assert.doesNotMatch(home, />\d+ FOTOĞRAF</, "Ana sayfa Foto Galeri kartlarında fotoğraf sayacı gösterilmemeli");
  assert.doesNotMatch(home, /class="home-flow-lower"/, "Günün Akışı ana sayfada render edilmemeli");
  assert.doesNotMatch(home, /class="writers-showcase"/, "Köşe Yazarları vitrini ana sayfada render edilmemeli");
  assert.doesNotMatch(home, /class="breaking-ribbon breaking-ribbon-hero/, "Son dakika işareti slider görselini kapatmamalı");

  const breakingArticle = await html("/haber/turkiyenin-gundemi-koza-tv-haber-merkezinde");
  assert.match(breakingArticle, /class="article-breaking"/, "Son dakika haberi detay bandı taşımalı");
  assert.match(breakingArticle, /class="breaking-ribbon"/, "Son dakika haberi görsel şeridi taşımalı");
  assert.match(breakingArticle, /#SonDakika/);

  const regularArticle = await html("/haber/piyasalar-yeni-karara-odaklandi");
  assert.doesNotMatch(regularArticle, /class="article-breaking"/, "Normal habere yanlış son dakika bandı basılmamalı");
  assert.doesNotMatch(regularArticle, /#SonDakika/, "Normal habere yanlış son dakika etiketi basılmamalı");

  const client = await readFile(new URL("../app/site-client.tsx", import.meta.url), "utf8");
  const styles = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(client, /className="weather-chip"/);
  assert.match(client, /market-chip market-/, "Piyasa kartları yön durumunu sınıfında taşımalı");
  assert.match(styles, /@media\(max-width:500px\)[\s\S]*\.breaking-ribbon/, "Haber şeridinin mobil boyutu tanımlanmalı");
  assert.match(styles, /\.weather-chip>span\{display:block!important\}/, "Mobilde sıcaklık metni güneş simgesiyle birlikte görünmeli");
  assert.match(styles, /\.masthead \.live-button\{[^}]*font-size:8px/, "Mobil canlı yayın düğmesi anlaşılır metnini korumalı");
  assert.match(styles, /\.breaking-ribbon\{[^}]*right:14px[^}]*animation:koza-breaking-pulse/s, "Son dakika şeridi görselin sağında ve hareketli olmalı");
  assert.match(styles, /@keyframes koza-breaking-pulse/, "Son dakika şeridinin dikkat animasyonu tanımlanmalı");
  assert.match(styles, /@media\(min-width:1101px\)[\s\S]*?\.home \.lead\{[^}]*aspect-ratio:735\/410/, "Masaüstü manşet eski Koza görsel oranını korumalı");
  assert.match(styles, /\.home \.lead\{[^}]*width:100%[^}]*align-self:start/, "Masaüstü slider sağ akışın altında taşmamalı");
  assert.match(styles, /@media\(max-width:760px\)[\s\S]*?\.home \.lead-slides\{[^}]*aspect-ratio:735\/410/, "Mobil manşet görseli kırpılmadan kendi oranında kalmalı");
  assert.match(styles, /@media\(max-width:520px\)\{[\s\S]*?\.home \.lead\{height:clamp\(330px,calc\(55\.8vw \+ 135px\),365px\);min-height:0\}/, "Mobil manşetin gereksiz siyah yüksekliği sınırlandırılmalı");
});


test("ana sayfa Günün Akışı ve imza vitrinini şimdilik göstermez", async () => {
  const home = await html("/");
  assert.doesNotMatch(home, /class="home-flow-lower"/);
  assert.doesNotMatch(home, /class="writers-showcase"/);
  assert.doesNotMatch(home, /Köşe Yazarları &amp; Haber Servisleri/);

  const pageSource = await readFile(new URL("../app/page.tsx", import.meta.url), "utf8");
  assert.doesNotMatch(pageSource, /listAuthors\(/, "Kaldırılan vitrin için ana sayfada gereksiz yazar sorgusu çalışmamalı");
  assert.doesNotMatch(pageSource, /className="home-flow-lower"/, "Günün Akışı JSX'i ana sayfada kalmamalı");
  assert.doesNotMatch(pageSource, /className="writers-showcase"/, "İmza vitrini JSX'i ana sayfada kalmamalı");
});

test("reklam merkezi yönetim kılavuzu açılır, görselli ve gerçek panel diliyle hazırlanmıştır", async () => {
  const manualPath = new URL("../docs/yonetim/Koza-TV-Reklam-Merkezi-Yonetim-Kilavuzu.docx", import.meta.url).pathname;
  const manual = await stat(manualPath);
  assert.ok(manual.size > 300_000, `Görselli yönetim kılavuzu beklenenden küçük: ${manual.size} bayt`);

  const archive = unzipSync(new Uint8Array(await readFile(manualPath)));
  const documentEntry = archive["word/document.xml"];
  assert.ok(documentEntry, "Kılavuz geçerli bir Word belgesi ve document.xml içermeli");
  const documentXml = new TextDecoder().decode(documentEntry);
  for (const phrase of [
    "Reklam Merkezi",
    "Yönetici",
    "Yayın Yönetmeni",
    "Altı reklam alanını tanıyın",
    "Site üstü lider alan",
    "Masaüstü sol duvar",
    "Masaüstü sağ duvar",
    "Ana sayfa marka panosu",
    "Bölüm içi reklam",
    "Haber sağ sütun",
    "Türkiye saati",
    "Sitede kontrol et",
  ]) {
    assert.ok(documentXml.includes(phrase), `Kılavuzda gerçek panel ifadesi bulunmalı: ${phrase}`);
  }
  assert.ok((documentXml.match(/descr="[^"]+"/g) ?? []).length >= 7, "Her ekran görüntüsü ve logo erişilebilir açıklama taşımalı");

  const entries = Object.keys(archive);
  assert.ok(entries.filter((entry) => /^word\/media\//.test(entry)).length >= 6, "Kılavuz logo dahil en az altı benzersiz gömülü medya içermeli");
});

test("zengin metin modeli düz metin projeksiyonunu, blok dönüşümünü ve sınırları uygular", async () => {
  const { blocksToHtml, htmlToPlainText, normalizeArticleHtml, plainTextToHtml, MAX_BODY_HTML } = await import("../db/rich-text.mjs");

  /* Arama ve en az 1 karakter kuralı `body` sütununu kullandığı için projeksiyon doğru olmalı. */
  assert.equal(htmlToPlainText("<h2>Başlık</h2><p>Birinci <strong>cümle</strong>.</p><p>İkinci cümle.</p>"), "Başlık\n\nBirinci cümle.\n\nİkinci cümle.", "Blok sınırları boş satıra dönmeli ki bloklar yeniden üretilebilsin");
  assert.equal(htmlToPlainText("<p>Satır bir<br>Satır iki</p>"), "Satır bir\nSatır iki");
  assert.equal(htmlToPlainText("<p>Koza &amp; TV &quot;canlı&quot; &#39;yayın&#39;&nbsp;akışı</p>"), 'Koza & TV "canlı" \'yayın\' akışı');
  assert.equal(htmlToPlainText("<p>Metin</p><script>alert(1)</script><style>p{color:red}</style>"), "Metin", "Betik ve stil içeriği düz metne karışmamalı");
  assert.equal(htmlToPlainText("<ul><li><p>Bir</p></li><li><p>İki</p></li></ul>"), "Bir\n\nİki");
  assert.equal(htmlToPlainText(""), "");
  assert.equal(htmlToPlainText(null), "");

  /* Arşivdeki blok dizisi editöre yüklenebilir HTML'e çevrilir. */
  const html = blocksToHtml([
    { id: "1", type: "heading", content: "Ara başlık" },
    { id: "2", type: "paragraph", content: "Birinci paragraf" },
    { id: "3", type: "list", content: "Bir\nİki" },
    { id: "4", type: "quote", content: "Alıntı" },
    { id: "5", type: "image", content: "/media/2026/09/a.jpg", caption: "Fotoğraf açıklaması" },
    { id: "6", type: "paragraph", content: "   " },
  ]);
  assert.match(html, /<h2>Ara başlık<\/h2>/);
  assert.match(html, /<p>Birinci paragraf<\/p>/);
  assert.match(html, /<ul><li><p>Bir<\/p><\/li><li><p>İki<\/p><\/li><\/ul>/);
  assert.match(html, /<blockquote><p>Alıntı<\/p><\/blockquote>/);
  assert.match(html, /<img src="\/media\/2026\/09\/a\.jpg" alt="Fotoğraf açıklaması">/);
  assert.equal((html.match(/<p>/g) ?? []).length, 4, "Boş blok HTML'e taşınmamalı");

  /* Blok metni HTML olarak değil, metin olarak taşınır. */
  const escaped = blocksToHtml([{ id: "1", type: "paragraph", content: '<script>alert("x")</script> & <b>kalın</b>' }]);
  assert.doesNotMatch(escaped, /<script>/);
  assert.doesNotMatch(escaped, /<b>/);
  assert.match(escaped, /&lt;script&gt;/);
  assert.match(escaped, /&amp;/);

  assert.equal(plainTextToHtml("Birinci\n\nİkinci"), "<p>Birinci</p><p>İkinci</p>");
  assert.equal(plainTextToHtml("Tek satır\nalt satır"), "<p>Tek satır<br>alt satır</p>");
  assert.equal(plainTextToHtml(""), "");

  assert.equal(normalizeArticleHtml("   "), "");
  assert.equal(normalizeArticleHtml("<p></p>"), "", "İçeriği olmayan gövde boş sayılmalı");
  assert.match(normalizeArticleHtml('<img src="/media/2026/09/a.jpg">'), /<img/, "Yalnız görsel taşıyan gövde korunmalı");
  assert.equal(normalizeArticleHtml(`<p>${"a".repeat(MAX_BODY_HTML)}</p>`).length, MAX_BODY_HTML, "Aşırı uzun gövde sınırda kesilmeli");
  assert.equal(normalizeArticleHtml(undefined), "");
});

test("zengin metin gövdesi yayında gösterilir; arşivdeki haberler eski düzenini korur", async (t) => {
  const zenginHtml = '<h2>Kesintisiz yayın başlığı</h2><p>Bu paragrafta <strong>vurgulu</strong> ve <em>eğik</em> metin ile <a href="/kategori/gundem">iç bağlantı</a> bulunur.</p>'
    + "<ol><li><p>Birinci madde</p></li><li><p>İkinci madde</p></li></ol>"
    + "<table><tbody><tr><th><p>Şehir</p></th><th><p>Derece</p></th></tr><tr><td><p>İstanbul</p></td><td><p>27</p></td></tr></tbody></table>"
    + "<blockquote><p>Zengin metin alıntısı.</p></blockquote>";
  const ortak = { category: "Teknoloji", status: "published", heroImage: "/news/studio.jpg", imageAlt: "Koza TV test görseli", videoUrl: "", author: "Test Editörü", sourceName: "Koza TV", sourceUrl: "", seoTitle: "", seoDescription: "", isBreaking: 0, isFeatured: 0, isHomepageGallery: 0, homepagePlacement: "latest", headlinePosition: "left-bottom" };

  const zengin = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    ...ortak, slug: "", title: "Zengin metin editoru yayin testi", spot: "Zengin metin gövdesinin yayında doğru gösterildiğini doğrulayan test spotu.",
    body: "Bu paragrafta vurgulu ve eğik metin ile iç bağlantı bulunur. Birinci madde. İkinci madde. Zengin metin alıntısı burada yer alır.",
    bodyHtml: zenginHtml,
  }) });
  assert.equal(zengin.status, 201);
  const zenginKayit = (await zengin.json()).article;
  assert.equal(zenginKayit.bodyHtml, zenginHtml, "Zengin gövde SQLite üzerinde olduğu gibi korunmalı");

  const eski = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    ...ortak, slug: "", title: "Klasik blok duzeni yayin testi", spot: "Zengin gövdesi olmayan haberin eski düzenini koruduğunu doğrulayan test spotu.",
    body: "Klasik blok düzeniyle kaydedilen haber metni burada başlar.\n\n## ARA BAŞLIK\n\nİkinci paragraf eski blok düzeniyle yayımlanır.",
  }) });
  assert.equal(eski.status, 201);
  const eskiKayit = (await eski.json()).article;
  assert.equal(eskiKayit.bodyHtml, "", "Zengin gövde gönderilmeyen haber eski düzeninde kalmalı");

  t.after(async () => {
    const db = new Database(process.env.KOZA_DB_PATH);
    db.prepare("DELETE FROM articles WHERE id IN (?,?)").run(zenginKayit.id, eskiKayit.id);
    db.close();
  });

  const zenginSayfa = primaryArticleHtml(await html(`/haber/${zenginKayit.slug}`));
  const govde = zenginSayfa.match(/<div class="rich-body">[\s\S]*?<\/div>/)?.[0] ?? "";
  assert.ok(govde, "Zengin gövdeli haberde rich-body alanı bulunmalı");
  assert.match(govde, /<h2>Kesintisiz yayın başlığı<\/h2>/);
  assert.match(govde, /<strong>vurgulu<\/strong>/);
  assert.match(govde, /<em>eğik<\/em>/);
  assert.match(govde, /<a href="\/kategori\/gundem">iç bağlantı<\/a>/, "Cümle içi bağlantı yayında çalışmalı");
  assert.match(govde, /<ol>/, "Numaralı liste yayında görünmeli");
  assert.match(govde, /<table>[\s\S]*<th>/, "Tablo yayında görünmeli");
  assert.match(govde, /<blockquote>/);

  /* Arşivdeki haber eskisi gibi blok blok gösterilir. */
  /* Kesintisiz okuma bölümü sayfaya başka haberlerin gövdesini de getirdiği için
     yalnız haberin kendi gövdesi incelenir. */
  const eskiSayfa = primaryArticleHtml(await html(`/haber/${eskiKayit.slug}`));
  assert.doesNotMatch(eskiSayfa, /class="rich-body"/, "Zengin gövdesi olmayan haberde rich-body açılmamalı");
  assert.match(eskiSayfa, /<h2>ARA BAŞLIK<\/h2>/, "Eski ara başlık düzeni korunmalı");
  assert.match(eskiSayfa, /Klasik blok düzeniyle kaydedilen haber metni/);

  /* Zengin gövdenin düz metin projeksiyonu arama ve karakter kuralı için gerekli. */
  const arama = await html("/arama?q=" + encodeURIComponent("iç bağlantı bulunur"));
  assert.match(arama, /Zengin metin editoru yayin testi/, "Zengin gövdeli haber arama sonuçlarında çıkmalı");

  /* Tek karakterlik zengin haber son dakika akışı için kabul edilmeli. */
  const kisa = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    ...ortak, slug: "", title: "Cok kisa govdeli zengin haber", spot: "Tek karakterlik gövdenin kabul edildiğini doğrulayan yeterince uzun test spotu.",
    body: "A", bodyHtml: "<p>A</p>",
  }) });
  assert.equal(kisa.status, 201, "Tek karakterlik haber metni kaydedilebilmeli");
  const kisaKayit = (await kisa.json()).article;
  const db = new Database(process.env.KOZA_DB_PATH);
  db.prepare("DELETE FROM articles WHERE id=?").run(kisaKayit.id);
  db.close();
});

test("zengin metin editörü yalnız yönetim paketine girer ve gerekli araçları taşır", async () => {
  const source = await readFile(new URL("../app/admin/rich-editor.tsx", import.meta.url), "utf8");
  for (const [arac, iz] of [
    ["kalın", "toggleBold"], ["italik", "toggleItalic"], ["altı çizili", "toggleUnderline"],
    ["bağlantı", "setLink"], ["numaralı liste", "toggleOrderedList"], ["madde listesi", "toggleBulletList"],
    ["hizalama", "setTextAlign"], ["tablo", "insertTable"], ["görsel", "insertMedia"],
    ["başlık", "toggleHeading"], ["alıntı", "toggleBlockquote"], ["punto", "setFontSize"],
    ["yazı rengi", "setColor"], ["vurgu", "setHighlight"], ["geri al", "undo"], ["kelime sayacı", "characterCount"],
  ]) assert.match(source, new RegExp(iz), `Editörde ${arac} aracı bulunmalı`);
  assert.match(source, /shouldRerenderOnTransaction: true/, "Araç çubuğu imleç konumuna göre güncellenmeli");
  assert.match(source, /immediatelyRender: false/, "Editör sunucu tarafında render edilmemeli");

  const panel = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  const studio = await readFile(new URL("../app/admin/workflow-studio.tsx", import.meta.url), "utf8");
  for (const [ekran, kaynak] of [["Yeni Haber", panel], ["Yayın Stüdyosu", studio]]) {
    assert.match(kaynak, /<RichEditor/, `${ekran} ekranı zengin editörü kullanmalı`);
    assert.match(kaynak, /htmlToPlainText/, `${ekran} ekranı düz metin projeksiyonunu üretmeli`);
    assert.match(kaynak, /blocksToHtml/, `${ekran} ekranı arşivdeki haberi editöre yükleyebilmeli`);
  }
  assert.doesNotMatch(panel, /className="body-editor"/, "Düz metin yazı alanı kaldırılmış olmalı");

  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  for (const kural of [/\.rich-body h3\{/, /\.rich-body ol\{/, /\.rich-body table\{/, /\.rich-body blockquote\{/, /\.rich-body img\{/]) {
    assert.match(css, kural, "Zengin gövdenin yayın stilleri tanımlı olmalı");
  }

  /* Editör paketi ziyaretçi tarafına sızmamalı: ProseMirror yalnız yönetim parçasında bulunmalı. */
  const chunkDir = new URL("../dist/client/_next/static/chunks/", import.meta.url);
  const chunks = await readdir(chunkDir);
  const contents = await Promise.all(chunks.filter((name) => name.endsWith(".js")).map(async (name) => [name, await readFile(new URL(name, chunkDir), "utf8")]));
  const editorChunks = contents.filter(([, code]) => code.includes("prosemirror")).map(([name]) => name);
  assert.ok(editorChunks.length > 0, "Editör paketi derlemede bulunmalı");
  assert.ok(editorChunks.every((name) => name.startsWith("panel-")), `Editör yalnız yönetim paketinde olmalı, bulunan: ${editorChunks.join(", ")}`);
  for (const [name, code] of contents) {
    if (name.startsWith("index-") || name.startsWith("site-client-") || name.startsWith("framework-")) {
      assert.doesNotMatch(code, /prosemirror/, `${name} ziyaretçi paketinde editör kodu bulunmamalı`);
    }
  }
});

test("haber başlığı ve spotu düz metin kalır, manşet yazısı sarmal etiket almaz", async (t) => {
  /* Başlık ve spot zengin metin kabul etmez. Bir sarmal etiket (ör. <span>) manşette ve kartlarda
     kategori rozetinin stilini devralıp yazıyı küçük ve kırmızı gösterdiği için ayrıca korunur. */
  const baslik = "Mansette baslik sarmali regresyon testi haberi";
  const spot = "Manşet başlığının rozet stilini devralmadığını doğrulayan yeterince uzun test spotu.";
  const ortak = { category: "Teknoloji", status: "published", heroImage: "/news/studio.jpg", imageAlt: "Koza TV test görseli", videoUrl: "", author: "Test Editörü", sourceName: "Koza TV", sourceUrl: "", seoTitle: "", seoDescription: "", isBreaking: 0, isHomepageGallery: 0, headlinePosition: "left-bottom",
    body: "Manşet başlığının yayında düz metin olarak basıldığını doğrulayan yeterince uzun haber metni burada yer alır." };

  const manset = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    ...ortak, slug: "", title: baslik, spot, isFeatured: 1, homepagePlacement: "slider", homepageOrder: 100,
  }) });
  assert.equal(manset.status, 201);
  const kayit = (await manset.json()).article;

  const etiketli = await request("/api/articles", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
    ...ortak, slug: "", isFeatured: 0, homepagePlacement: "latest",
    title: '<span style="color: #dc151d">Etiketli</span> baslik yayinda islenmemeli',
    spot: "Spota yazılan <strong>etiket</strong> yayında düz metin görünmeli, biçim olarak uygulanmamalı.",
  }) });
  assert.equal(etiketli.status, 201);
  const etiketliKayit = (await etiketli.json()).article;

  t.after(() => {
    const db = new Database(process.env.KOZA_DB_PATH);
    db.prepare("DELETE FROM articles WHERE id IN (?,?)").run(kayit.id, etiketliKayit.id);
    db.close();
  });

  /* Kayıtta başlık ve spotun ikinci bir zengin sürümü yoktur; gönderilen metin olduğu gibi saklanır. */
  assert.equal(kayit.title, baslik, "Başlık gönderildiği gibi saklanmalı");
  assert.equal(kayit.spot, spot, "Spot gönderildiği gibi saklanmalı");
  assert.ok(!("titleHtml" in kayit), "Haber kaydında zengin başlık alanı bulunmamalı");
  assert.ok(!("spotHtml" in kayit), "Haber kaydında zengin spot alanı bulunmamalı");
  assert.ok("bodyHtml" in kayit, "Haber gövdesinin zengin sürümü korunmalı");

  const home = await html("/");
  const mansetBlok = home.match(/<div class="lead-copy[^"]*"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? "";
  assert.ok(mansetBlok, "Manşet yazı bloğu bulunmalı");
  assert.match(mansetBlok, new RegExp(baslik), "Yeni manşet başlığı manşette görünmeli");
  assert.doesNotMatch(mansetBlok, /<span/, "Manşet başlığı rozet stilini devralan <span> sarmalı almamalı");
  assert.doesNotMatch(home, /class="rich-title"|class="rich-spot"/, "Ana sayfada zengin başlık veya spot sarmalı bulunmamalı");

  /* Başlığa yazılan etiket biçim olarak uygulanmaz; okura metin olarak görünür. */
  const sayfa = primaryArticleHtml(await html(`/haber/${etiketliKayit.slug}`));
  assert.match(sayfa, /&lt;span style=&quot;color: #dc151d&quot;&gt;Etiketli&lt;\/span&gt;/, "Başlıktaki etiket kaçışlı basılmalı");
  assert.doesNotMatch(sayfa, /<h1>[^<]*<span/, "Başlık etiketi canlı biçime dönüşmemeli");
  assert.match(sayfa, /&lt;strong&gt;etiket&lt;\/strong&gt;/, "Spottaki etiket kaçışlı basılmalı");
});

test("yönetimde başlık ve spot düz metin kutusu, zengin editör yalnız haber metni içindir", async () => {
  const richEditor = await readFile(new URL("../app/admin/rich-editor.tsx", import.meta.url), "utf8");
  const panel = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  const studio = await readFile(new URL("../app/admin/workflow-studio.tsx", import.meta.url), "utf8");

  assert.match(panel, /<input value=\{form\.title\}/, "Yeni Haber ekranında başlık düz metin kutusu olmalı");
  assert.match(panel, /<textarea value=\{form\.spot\}/, "Yeni Haber ekranında spot düz metin kutusu olmalı");
  assert.match(studio, /value=\{selected\.title\}/, "Yayın Stüdyosunda başlık düz metin kutusu olmalı");
  assert.match(studio, /<textarea disabled=\{!canEdit\} maxLength=\{500\} rows=\{5\} value=\{selected\.spot\}/, "Yayın Stüdyosunda spot düz metin kutusu olmalı");

  for (const [ekran, kaynak] of [["Yeni Haber", panel], ["Yayın Stüdyosu", studio]]) {
    assert.equal((kaynak.match(/<RichEditor/g) ?? []).length, 1, `${ekran} ekranında zengin editör yalnız haber metninde açılmalı`);
    assert.match(kaynak, /<RichEditor value=\{(?:form|selected)\.bodyHtml\}/, `${ekran} ekranında zengin editör haber gövdesine bağlı olmalı`);
    assert.doesNotMatch(kaynak, /titleHtml|spotHtml/, `${ekran} ekranı başlık ve spot için zengin alan taşımamalı`);
  }

  /* Editörün sadeleştirilmiş başlık kipi ve satır içi yardımcıları kaldırıldı. */
  assert.doesNotMatch(richEditor, /variant/, "Editörde sadeleştirilmiş başlık kipi kalmamalı");
  const richText = await readFile(new URL("../db/rich-text.mjs", import.meta.url), "utf8");
  for (const yardimci of ["inlineHtmlToPlainText", "wrapInlineHtml", "unwrapInlineHtml", "normalizeInlineHtml", "displayRichTitle"]) {
    assert.doesNotMatch(richText, new RegExp(yardimci), `Satır içi yardımcı ${yardimci} kaldırılmış olmalı`);
  }
  const dbIndex = await readFile(new URL("../db/index.ts", import.meta.url), "utf8");
  assert.doesNotMatch(dbIndex, /title_html|spot_html/, "Başlık ve spot için zengin sütun yazılmamalı");
  assert.match(dbIndex, /body_html/, "Gövdenin zengin sütunu korunmalı");

  /* Yayın tarafında başlık ve spot düz metin yardımcılarıyla basılır. */
  for (const sayfa of ["page.tsx", "son-dakika/page.tsx", "kategori/[slug]/page.tsx", "arama/page.tsx", "yazar/[slug]/page.tsx", "haber/[slug]/page.tsx"]) {
    const kaynak = await readFile(new URL(`../app/${sayfa}`, import.meta.url), "utf8");
    assert.match(kaynak, /displayTitle\(/, `${sayfa} başlığı düz metin yardımcısıyla basmalı`);
    assert.doesNotMatch(kaynak, /articleTitle\(|articleSpot\(/, `${sayfa} zengin başlık yardımcısını kullanmamalı`);
  }
});

test("son dakika etiketi akışı, şerit başlığı ve manşet görseli ilgili haberi açar", async () => {
  const home = await html("/");

  const { JSDOM } = await import("jsdom");
  const ticker = new JSDOM(home).window.document.querySelector("#sondakika");
  const links = ticker.querySelectorAll("a");
  assert.equal(links.length, 2, "Etiket ve haber ayrı bağlantılar olmalı");
  assert.equal(links[0].textContent.trim(), "SON DAKİKA");
  assert.equal(links[0].getAttribute("href"), "/son-dakika");
  assert.match(links[1].getAttribute("href"), /^\/haber\/[^/]+$/);
  assert.ok(links[1].querySelector("p").textContent.trim());
  assert.match(links[1].textContent, /Habere git/);

  /* Manşette görselin üstündeki katman başlıkla aynı habere gider. */
  const katmanHedefi = home.match(/<a class="lead-hit" href="([^"]+)"/)?.[1] ?? "";
  const baslikHedefi = home.match(/<div class="lead-copy[^"]*"[^>]*><h1><a href="([^"]+)"/)?.[1] ?? "";
  assert.ok(katmanHedefi, "Manşet görselinde tıklama katmanı bulunmalı");
  assert.equal(katmanHedefi, baslikHedefi, "Görsele ve başlığa tıklamak aynı habere gitmeli");
  assert.match(home, /<a class="lead-hit"[^>]*tabindex="-1"[^>]*aria-hidden="true"/,
    "Katman klavye ve ekran okuyucu için yinelenen bir bağlantı üretmemeli");

  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.breaking-label:hover[^{]*\{[^}]*text-decoration:\s*underline/, "Kırmızı etiketin üzerine gelince alt çizgi çıkmamalı");
  assert.match(css, /\.breaking-story:hover p\{[^}]*text-decoration:\s*underline/, "Haber başlığının alt çizgisi korunmalı");
  const katmanZ = Number(css.match(/\.home \.lead-hit\{[^}]*z-index:(\d+)/)?.[1] ?? 0);
  const yaziZ = Number(css.match(/\.home \.lead-copy\{z-index:(\d+)/)?.[1] ?? 0);
  const kumandaZ = Number(css.match(/\.slider-dock\{[^}]*z-index:(\d+)/)?.[1] ?? 0);
  assert.ok(katmanZ >= 2, "Tıklama katmanı görselin ve gölgenin üstünde olmalı");
  assert.ok(kumandaZ > katmanZ, "Slider okları ve noktaları katmanın üstünde tıklanabilir kalmalı");
  assert.ok(yaziZ > katmanZ, "Manşet yazısı katmanın üstünde kalmalı");
  assert.match(css, /\.home \.lead-copy\{pointer-events:none\}/, "Yazı bloğu görselin tıklamasını yutmamalı");
  assert.match(css, /\.home \.lead-copy h1 a\{pointer-events:auto\}/, "Başlık bağlantısı tıklanabilir kalmalı");
});

test("kategori ve son dakika başlıkları aynı ince düzeni, açıklamayı ve haber sayısını korur", async () => {
  const { JSDOM } = await import("jsdom");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  for (const [path, title] of [
    ["/kategori/ekonomi", "Ekonomi"], ["/kategori/dunya", "Dünya"],
    ["/kategori/yasam", "Yaşam"], ["/son-dakika", "Son Dakika"],
  ]) {
    const { window } = new JSDOM(await html(path), { url: baseUrl + path });
    const style = window.document.createElement("style");
    style.textContent = css;
    window.document.head.append(style);
    const hero = window.document.querySelector(".section-hero");
    assert.equal(hero.querySelector("h1").textContent, title);
    assert.match(hero.querySelector("small").textContent, /\d+.*haber/);
    assert.ok(hero.querySelector("p").textContent.trim());
    const computed = window.getComputedStyle(hero);
    assert.ok(parseFloat(computed.paddingTop) <= 10, title + " üst boşluğu");
    assert.ok(parseFloat(computed.paddingBottom) <= 10, title + " alt boşluğu");
    window.close();
  }
});

test("YouTube akışı yalnız Koza TV'nin en yeni dört benzersiz videosunu güvenli adreslerle seçer", async () => {
  const xml = await readFile(new URL("./fixtures/youtube-feed.xml", import.meta.url), "utf8");
  const videos = parseYouTubeFeed(xml);
  assert.deepEqual(videos.map((v) => v.id), ["kaVj9bRu3-Y", "k3cUd8U8WtQ", "KMdA8u-Z8Jk", "l-fygDf30WQ"]);
  assert.equal(videos[0].title, "Koza TV: Türkiye & dünya — en yeni video");
  assert.match(videos[1].title, /<script>alert\(1\)<\/script> "özel" İ '/);
  assert.equal(videos[2].title, "Üçüncü video: gündem & yorum");
  for (const video of videos) {
    assert.equal(video.href, `https://www.youtube.com/watch?v=${video.id}`);
    assert.equal(video.image, `https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`);
  }
  const empty = xml.replace(/<entry>[\s\S]*?<\/entry>/g, "");
  assert.deepEqual(parseYouTubeFeed(empty), []);
  assert.equal(parseYouTubeFeed(empty.replace("</feed>", `${xml.match(/<entry>[\s\S]*?<\/entry>/)[0]}</feed>`)).length, 1);
  for (const bad of ["", "<html>hata</html>", xml.replace(/<\/feed>/, ""), xml.replace("4Ohyy56H4EZAy0Pagsv3iA", "foreign"), `<!DOCTYPE feed>${xml}`, `<!ENTITY file SYSTEM 'file:///etc/passwd'>${xml}`, xml + " ".repeat(256 * 1024)]) {
    assert.throws(() => parseYouTubeFeed(bad));
  }
  assert.throws(() => parseYouTubeFeed(xml.replace(/<yt:videoId>[^<]+</g, "<yt:videoId>../bad<")));
});

test("YouTube yenilemesi tek istekle çalışır; süre sonunda yeniler, kesintide son listeyi korur ve eskimiş listeyi bırakır", async () => {
  const xml = await readFile(new URL("./fixtures/youtube-feed.xml", import.meta.url), "utf8");
  let time = 1000;
  let calls = 0;
  let mode = "ok";
  const loader = createYouTubeFeedLoader({ now: () => time, fetcher: async (url, options) => {
    calls++;
    assert.equal(url, KOZA_YOUTUBE_FEED_URL);
    assert.equal(options.redirect, "error");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
    if (mode === "throw") throw new Error("YouTube erişilemiyor");
    if (mode === "503") return new Response("Kesinti", { status: 503 });
    if (mode === "invalid") return new Response("<html>hata</html>");
    return new Response(mode === "updated" ? xml.replace("en yeni video", "yenilenmiş video") : xml);
  }});
  const result = await Promise.all([loader(), loader(), loader()]);
  assert.equal(calls, 1);
  assert.deepEqual(result[0], result[2]);
  time += YOUTUBE_REFRESH_MS - 1;
  await loader(); assert.equal(calls, 1);
  time++; mode = "updated";
  assert.match((await loader())[0].title, /yenilenmiş video/); assert.equal(calls, 2);
  const refreshedAt = time;
  for (const failure of ["throw", "503", "invalid"]) {
    time += YOUTUBE_REFRESH_MS; mode = failure;
    assert.match((await loader())[0].title, /yenilenmiş video/);
    const count = calls;
    await loader(); assert.equal(calls, count, "Kesintide her ziyaret yeni istek göndermemeli");
  }
  time = refreshedAt + YOUTUBE_STALE_MS;
  assert.deepEqual(await loader(), [], "24 saati geçen kayıtlar kullanılmamalı");
  time += 60_000; mode = "ok";
  assert.equal((await loader()).length, 4, "Kaynak geri geldiğinde kendiliğinden düzelmeli");
});

test("YouTube başlangıç hatası, zaman aşımı ve büyük yanıt ana sayfayı düşürmez", async () => {
  for (const fetcher of [async () => new Response("Yetkisiz", { status: 403 }), async () => new Response("x", { headers: { "content-length": String(300 * 1024) } }), async () => new Response("x".repeat(300 * 1024))]) {
    assert.deepEqual(await createYouTubeFeedLoader({ fetcher })(), []);
  }
  let aborted = false;
  const loader = createYouTubeFeedLoader({ timeoutMs: 20, fetcher: (_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => { aborted = true; reject(signal.reason); }, { once: true });
  }) });
  assert.deepEqual(await loader(), []);
  assert.equal(aborted, true);
});

test("ana sayfa YouTube vitrininde bir büyük ve üç küçük video gösterir, mevcut Video Merkezi korunur", async () => {
  const body = await html("/");
  const section = body.match(/<section[^>]*id="video"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.match(section, /data-video-source="youtube"/);
  assert.equal((section.match(/class="video-main"/g) ?? []).length, 1);
  assert.equal((section.match(/https:\/\/www.youtube.com\/watch\?v=/g) ?? []).length, 4);
  assert.match(section, /class="video-main" href="https:\/\/www.youtube.com\/watch\?v=kaVj9bRu3-Y"/);
  assert.match(section, /href="https:\/\/www.youtube.com\/@KozaTv\/videos"/);
  assert.equal((section.match(/target="_blank" rel="noopener noreferrer"/g) ?? []).length, 5);
  assert.match(section, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(section, /<script>|javascript:|Eski beşinci video|Mükerrer|Başka kanal/);
  assert.doesNotMatch(section, /YouTube’da izle/);
  assert.doesNotMatch(body.match(/<nav class="nav"[\s\S]*?<\/nav>/)?.[0] ?? "", /href="\/videolar"/, "Video Merkezi ana menüde gösterilmemeli");
  assert.equal((await request("/videolar")).status, 200);
  assert.equal((await fetch(`${baseUrl}/api/settings`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ socialYoutube: "https://example.com" }) })).status, 401);
  const db = new Database(process.env.KOZA_DB_PATH);
  try { assert.equal(db.prepare("SELECT count(*) AS count FROM articles WHERE title LIKE '%en yeni video%'").get().count, 0, "YouTube videoları haber olarak kaydedilmemeli"); } finally { db.close(); }
});

test("YouTube kesintisinde gerçek videolu haberler kullanılır; boş listede sahte video kartı üretilmez", async () => {
  const dir = await mkdtemp(join(tmpdir(), "koza-youtube-fallback-"));
  const dbPath = join(dir, "content.sqlite");
  const fallbackPort = port + 1;
  const server = spawn(process.execPath, ["--import", new URL("./fixtures/youtube-fetch.mjs", import.meta.url).href, new URL("../dist/standalone/server.js", import.meta.url).pathname], {
    cwd: new URL("../dist/standalone/", import.meta.url), env: { ...process.env, KOZA_DB_PATH: dbPath, KOZA_TEST_YOUTUBE_FAILURE: "1", HOST: "127.0.0.1", PORT: String(fallbackPort) }, stdio: "ignore",
  });
  let db;
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { if ((await fetch(`http://127.0.0.1:${fallbackPort}/`)).ok) { ready = true; break; } } catch { /* İzole sunucunun başlangıcını bekle. */ }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.ok(ready, "Kesintili YouTube ana sayfanın açılmasını engellememeli");
    db = new Database(dbPath);
    db.prepare("UPDATE articles SET video_url=''").run();
    const article = db.prepare("SELECT id, slug FROM articles WHERE status='published' LIMIT 1").get();
    db.prepare("UPDATE articles SET video_url='https://www.youtube.com/watch?v=kaVj9bRu3-Y' WHERE id=?").run(article.id);
    const section = async () => (await (await fetch(`http://127.0.0.1:${fallbackPort}/`)).text()).match(/<section[^>]*id="video"[^>]*>[\s\S]*?<\/section>/)?.[0] ?? "";
    const single = await section();
    assert.match(single, /data-video-source="site"/);
    assert.match(single, new RegExp(`class="video-main" href="/haber/${article.slug}"`));
    assert.match(single, /video-grid-single/);
    assert.doesNotMatch(single, /class="video-list"|YouTube’da izle/);
    db.prepare("UPDATE articles SET video_url=''").run();
    const empty = await section();
    assert.match(empty, /class="video-main" href="\/canli"/);
    assert.doesNotMatch(empty, /class="video-list"|href="\/haber\//);
  } finally { db?.close(); server.kill("SIGTERM"); }
});

test("YouTube büyük kartı uzun yan listeye uzarken kendi sütun genişliğini aşmaz", async () => {
  const css = await readFile(new URL("../app/home-videos.css", import.meta.url), "utf8");
  const main = css.match(/\.home \.video-main\{([^}]+)\}/)?.[1] ?? "";
  assert.match(main, /(?:^|;)width:100%[;}]/, "Aspect ratio ve stretch birlikteyken genişlik sütuna sabitlenmeli");
  assert.match(main, /min-width:0/);
  assert.match(css, /@media\(max-width:600px\)[\s\S]*\.home \.video-main>div\{position:relative/, "Mobil uzun başlık görselin altında doğal akışta kalmalı");
  assert.match(css, /\.home \.video-main>div\{[^}]*right:25px/);
  assert.match(css, /\.home \.video-section a:focus-visible\{[^}]*outline:3px solid #fff/);
});

test("ana sayfa haber akışı kutusu son eklenen beş yayındaki haberi sıralar ve yeni haberde en eskiyi çıkarır", async (t) => {
  const db = new Database(process.env.KOZA_DB_PATH);
  const ids = [];
  t.after(() => {
    db.transaction(() => { for (const id of ids) db.prepare("DELETE FROM articles WHERE id=?").run(id); })();
    db.close();
  });
  /* Yayın saatleri arşivdeki en yeni kayıttan da ileriye konur ki sıra deterministik olsun. */
  const latestPublished = Number(db.prepare("SELECT COALESCE(MAX(published_at),0) AS newest FROM articles").get().newest);
  const base = Math.max(Date.now(), latestPublished) + 3_600_000;
  const insert = (index, status = "published", flag = 0, publishedAt = base + index * 60_000) => {
    const result = db.prepare("INSERT INTO articles(slug,title,spot,body,category,status,is_breaking,published_at,created_at,updated_at) VALUES (?,?, 'Test spotu','Test gövdesi','Gündem',?,?,?,?,?)").run(`akis-kutusu-${index}`, `Akış ${index}: İstanbul’dan güncel gelişmeler`, status, flag, publishedAt, Date.now(), Date.now());
    ids.push(Number(result.lastInsertRowid));
    return Number(result.lastInsertRowid);
  };
  const read = async () => {
    const response = await fetch(`${baseUrl}/api/breaking-news`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const { items } = await response.json();
    assert.ok(isBreakingItems(items));
    for (const item of items) assert.deepEqual(Object.keys(item).sort(), ["id", "publishedAt", "slug", "title"]);
    return items;
  };

  /* Kutu son dakika işaretine bakmaz: işaretsiz haberler de akışa girer. */
  for (let n = 1; n <= 6; n++) insert(n);
  assert.deepEqual((await read()).map((item) => item.slug), [6, 5, 4, 3, 2].map((n) => `akis-kutusu-${n}`));

  /* Yayında olmayanlar akışa hiç girmez. */
  insert(7, "draft"); insert(8, "review"); insert(9, "scheduled");
  assert.deepEqual((await read()).map((item) => item.slug), [6, 5, 4, 3, 2].map((n) => `akis-kutusu-${n}`));

  /* Yeni haber en üste girer, beşinci haber listeden düşer. */
  insert(10);
  const afterNewest = (await read()).map((item) => item.slug);
  assert.deepEqual(afterNewest, [10, 6, 5, 4, 3].map((n) => `akis-kutusu-${n}`));
  assert.ok(!afterNewest.includes("akis-kutusu-2"), "Kutu beş haberi aşmamalı, en eski düşmeli");

  const home = await html("/");
  const aside = home.match(/<aside class="home-breaking-news"[\s\S]*?<\/aside>/)?.[0] || "";
  assert.equal((aside.match(/<li>/g) || []).length, 5);
  assert.doesNotMatch(home, /<aside class="home-photo-gallery/);
  assert.match(aside, /<h2 id="home-breaking-heading">Haber Akışı<\/h2>/, "Kutu başlığı Haber Akışı olmalı");
  assert.doesNotMatch(aside, /Son Dakika/, "Kutuda son dakika adlandırması kalmamalı");
  assert.match(aside, /ANLIK/);
  assert.doesNotMatch(aside, /Son Haberler/, "Ana bölüm başlığı sağ kutunun içinde tekrarlanmamalı");
  assert.match(aside, /<time dateTime=|<time datetime=/);
  assert.match(aside, /Tüm haberleri gör/);
  assert.match(aside, /href="\/son-dakika"/);
  for (const item of await read()) assert.match(aside, new RegExp(`/haber/${item.slug}`));

  /* Aynı yayın saatinde id kararlı sıralama sağlar. */
  const stamp = base + 10_000_000;
  insert(11, "published", 0, stamp); insert(12, "published", 0, stamp);
  assert.deepEqual((await read()).map((item) => item.slug).slice(0, 2), ["akis-kutusu-12", "akis-kutusu-11"]);
  db.prepare("UPDATE articles SET status='draft' WHERE slug='akis-kutusu-12'").run();
  assert.equal((await read())[0].slug, "akis-kutusu-11");

  /* Son dakika işaretini kaldırmak akışı değiştirmez; kutu artık işarete bağlı değil. */
  db.prepare("UPDATE articles SET is_breaking=1 WHERE slug='akis-kutusu-3'").run();
  assert.equal((await read())[0].slug, "akis-kutusu-11", "Son dakika işareti sıralamayı öne çekmemeli");

  const beforeCount = db.prepare("SELECT count(*) AS n FROM articles").get().n;
  assert.equal((await fetch(`${baseUrl}/api/breaking-news`, { method: "POST", body: "{}" })).status, 405);
  assert.equal(db.prepare("SELECT count(*) AS n FROM articles").get().n, beforeCount);

  const component = await readFile(new URL("../app/home-breaking-news.tsx", import.meta.url), "utf8");
  assert.match(component, /Yeni eklenen haberler burada görünecek/, "Boş akışın metni tanımlı olmalı");
});

test("son dakika canlı yenilemesi geçerli listeyi alır; hata ve bozuk yanıtta korur, durdurulunca güncellemez", async () => {
  assert.equal(BREAKING_REFRESH_MS, 60000);
  const item = {id:1,slug:"test-haber",title:"İstanbul’da son dakika",publishedAt:Date.now()};
  assert.deepEqual(toBreakingItems([{...item,body:"gizli",assignedTo:2}]),[item]);
  for (const invalid of [null,{},[null],[{...item,slug:"//evil.test"}],[{...item,publishedAt:Infinity}],[item,item],Array(6).fill(item)]) assert.equal(isBreakingItems(invalid),false);
  let mode = "ok"; let calls = 0; const applied = [];
  const refresher = createBreakingRefresh({onItems: items => applied.push(items), fetcher: async (url, options) => {
    calls++; assert.equal(url,"/api/breaking-news"); assert.equal(options.cache,"no-store"); assert.ok(options.signal);
    if (mode === "network") throw new Error("offline");
    if (mode === "http") return new Response("unavailable", {status:503});
    return Response.json({items:mode === "invalid" ? [{...item,slug:"javascript:alert(1)"}] : mode === "empty" ? [] : [item]});
  }});
  await Promise.all([refresher.refresh(),refresher.refresh()]); assert.equal(calls,1); assert.deepEqual(applied,[[item]]);
  for (mode of ["network","http","invalid"]) await refresher.refresh();
  assert.equal(applied.length,1);
  mode="empty"; await refresher.refresh(); assert.deepEqual(applied.at(-1),[]);
  mode="ok"; await refresher.refresh(); assert.deepEqual(applied.at(-1),[item]);
  refresher.stop(); const stoppedCalls=calls; await refresher.refresh(); assert.equal(calls,stoppedCalls);
  let finish; const late = createBreakingRefresh({onItems: () => assert.fail("Durdurulmuş bileşen güncellenmemeli"),fetcher: () => new Promise(resolve => { finish=resolve; })});
  const pending=late.refresh(); late.stop(); finish(Response.json({items:[item]})); await pending;
});

test("üst son dakika şeridi yalnız işaretli yayındaki beş haberi döndürür ve kaldırılan işareti canlı akıştan çıkarır", async (t) => {
  assert.equal(BREAKING_ROTATION_MS, 6000);
  const items = [
    { id: 1, slug: "bir", title: "Bir", publishedAt: Date.now() },
    { id: 2, slug: "iki", title: "İki", publishedAt: Date.now() },
    { id: 3, slug: "uc", title: "Üç", publishedAt: Date.now() },
  ];
  assert.equal(nextBreakingId(items, 1), 2);
  assert.equal(nextBreakingId(items, 3), 1, "Son haberden sonra ilk habere dönmeli");
  assert.equal(nextBreakingId(items, 99), 1, "Görünür haber kaldırıldıysa en yeni haber seçilmeli");
  assert.equal(reconcileBreakingId(items, 2), 2);
  assert.equal(reconcileBreakingId(items, 99), 1);
  assert.equal(reconcileBreakingId([], 1), null);

  const db = new Database(process.env.KOZA_DB_PATH);
  const ids = [];
  t.after(() => {
    db.transaction(() => { for (const id of ids) db.prepare("DELETE FROM articles WHERE id=?").run(id); })();
    db.close();
  });
  const latestPublished = Number(db.prepare("SELECT COALESCE(MAX(published_at),0) AS newest FROM articles").get().newest);
  const base = Math.max(Date.now(), latestPublished) + 7_200_000;
  const insert = (index, status, flag, publishedAt) => {
    const result = db.prepare("INSERT INTO articles(slug,title,spot,body,category,status,is_breaking,published_at,created_at,updated_at) VALUES (?,?, 'Test spotu','Test gövdesi','Gündem',?,?,?,?,?)")
      .run(`ust-serit-${index}`, `Üst şerit ${index}`, status, flag, publishedAt, Date.now(), Date.now());
    ids.push(Number(result.lastInsertRowid));
    return Number(result.lastInsertRowid);
  };
  for (let index = 1; index <= 6; index++) insert(index, "published", 1, base + index * 60_000);
  insert(7, "published", 0, base + 8 * 60_000);
  insert(8, "draft", 1, base + 9 * 60_000);

  const read = async () => {
    const response = await fetch(`${baseUrl}/api/breaking-ticker`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    const payload = await response.json();
    assert.ok(isBreakingItems(payload.items));
    return payload.items;
  };
  assert.deepEqual((await read()).map((item) => item.slug), [6, 5, 4, 3, 2].map((index) => `ust-serit-${index}`));
  const home = await html("/");
  const ticker = home.match(/<section class="breaking"[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.match(ticker, /data-active-id="[^"]+"/);
  assert.match(ticker, /href="\/haber\/ust-serit-6"/);
  assert.match(ticker, /href="\/son-dakika"/);

  db.prepare("UPDATE articles SET is_breaking=0 WHERE slug='ust-serit-6'").run();
  const withoutFlag = await read();
  assert.deepEqual(withoutFlag.map((item) => item.slug), [5, 4, 3, 2, 1].map((index) => `ust-serit-${index}`));
  assert.ok(!withoutFlag.some((item) => item.slug === "ust-serit-6"), "İşareti kaldırılan haber canlı listeden çıkmalı");
  db.prepare("UPDATE articles SET status='draft' WHERE slug='ust-serit-5'").run();
  assert.ok(!(await read()).some((item) => item.slug === "ust-serit-5"), "Yayından alınan haber şeritte kalmamalı");
  assert.equal((await fetch(`${baseUrl}/api/breaking-ticker`, { method: "POST", body: "{}" })).status, 405);

  let requested = "";
  const refresher = createBreakingRefresh({
    endpoint: "/api/breaking-ticker",
    onItems() {},
    fetcher: async (url) => { requested = url; return Response.json({ items: [] }); },
  });
  await refresher.refresh();
  assert.equal(requested, "/api/breaking-ticker");
  refresher.stop();

  const component = await readFile(new URL("../app/breaking-ticker.tsx", import.meta.url), "utf8");
  assert.match(component, /window\.setTimeout/);
  assert.match(component, /nextBreakingId\(items, current\)/);
  assert.match(component, /BREAKING_ROTATION_MS/);
  assert.match(component, /prefers-reduced-motion: reduce/);
  assert.match(component, /onMouseEnter|onFocusCapture/);
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /@keyframes breaking-ticker-in/);
  assert.match(css, /@media\(prefers-reduced-motion:reduce\)\{\.breaking-story p\{animation:none!important\}\}/);
});

test("son dakika görsel yazısı yayın saatinden dört saat sonra otomatik kalkar", async (t) => {
  assert.equal(BREAKING_LABEL_TTL_MS, 4 * 60 * 60_000);
  const now = Date.now();
  assert.equal(isActiveBreaking({ isBreaking: 1, publishedAt: now - BREAKING_LABEL_TTL_MS + 1 }, now), true);
  assert.equal(isActiveBreaking({ isBreaking: 1, publishedAt: now - BREAKING_LABEL_TTL_MS }, now), false, "Tam dört saat dolduğunda vurgu kalkmalı");
  assert.equal(isActiveBreaking({ isBreaking: 0, publishedAt: now }, now), false);
  assert.equal(isActiveBreaking({ isBreaking: 1, publishedAt: null }, now), false);
  const adminPanel = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  const workflowStudio = await readFile(new URL("../app/admin/workflow-studio.tsx", import.meta.url), "utf8");
  assert.match(adminPanel, /Son dakika olarak öne çıkar \(4 saat\)/);
  assert.match(workflowStudio, /Son dakika olarak öne çıkar \(4 saat\)/);

  const db = new Database(process.env.KOZA_DB_PATH);
  const slugs = [`dort-saat-yeni-${process.pid}`, `dort-saat-eski-${process.pid}`];
  t.after(() => {
    db.prepare(`DELETE FROM articles WHERE slug IN (?,?)`).run(...slugs);
    db.close();
  });
  const insert = (slug, title, publishedAt) => db.prepare("INSERT INTO articles(slug,title,spot,body,category,status,is_breaking,hero_image,image_alt,published_at,created_at,updated_at) VALUES (?,?, 'Dört saat kuralını doğrulayan test spotu','Haber yayında kalırken yalnız son dakika vurgusu zamanında kaldırılır.','Gündem','published',1,'/news/gundem.jpg','Son dakika testi',?,?,?)")
    .run(slug, title, publishedAt, publishedAt, publishedAt);
  insert(slugs[0], "Dört saat dolmamış son dakika haberi", now - BREAKING_LABEL_TTL_MS + 60_000);
  insert(slugs[1], "Dört saati dolmuş normal haber", now - BREAKING_LABEL_TTL_MS - 60_000);

  const ticker = await (await fetch(`${baseUrl}/api/breaking-ticker`)).json();
  assert.ok(ticker.items.some((item) => item.slug === slugs[0]), "Dört saati dolmayan haber üst şeritte kalmalı");
  assert.ok(!ticker.items.some((item) => item.slug === slugs[1]), "Dört saati dolan haber üst şeritten çıkmalı");

  const recent = await html(`/haber/${slugs[0]}`);
  assert.match(recent, /class="breaking-ribbon"/);
  assert.match(recent, /class="article-breaking"/);

  const expiredResponse = await fetch(`${baseUrl}/haber/${slugs[1]}`);
  assert.equal(expiredResponse.status, 200, "Süre dolunca haber yayından kaldırılmamalı");
  const expired = await expiredResponse.text();
  assert.match(expired, /Dört saati dolmuş normal haber/);
  assert.doesNotMatch(expired, /class="breaking-ribbon"|class="article-breaking"|#SonDakika/);
});

test("medya boyutu sınırları ve kaydedilen duyarlı genişlik", async () => {
  const { clampMediaWidth, mediaWidthAttributes } = await import("../app/admin/media-size-model.mjs");
  assert.equal(clampMediaWidth(20, 600), 120);
  assert.equal(clampMediaWidth(900, 600), 600);
  assert.equal(clampMediaWidth(320.4, 600), 320);
  assert.equal(clampMediaWidth(200, 90), 90);
  for (const invalid of [null, "", -20, Infinity, "bozuk", 4097]) assert.deepEqual(mediaWidthAttributes(invalid), {});
  assert.deepEqual(mediaWidthAttributes(320), { width: "320", style: "width:320px;max-width:100%;height:auto" });
});

test("ziyaretçiye özel çerez paneli, sabit düğme veya tercih formu gösterilmez", async () => {
  for (const path of ['/', '/kurumsal/cerez-politikasi', '/admin/giris']) {
    const body = await html(path);
    assert.doesNotMatch(body, /koza-cookie-panel|koza-cookie-reopen|koza-cookie-preferences|Seçimlerimi kaydet/);
  }
  const source = await readFile(new URL('../app/google-services.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(source, /koza-cookie-reopen|setOpen|koza-cookie-panel|CookiePreferences/);
  assert.match(source, /return null/);
});

test("haber sorumlusu geçişi yalnız kanıtlı ilk kayıt ve en son işlemi kullanır", async () => {
  const { backfillArticleActors } = await import("../db/article-archive-model.mjs");
  const db = new Database(":memory:");
  try {
    db.exec(`CREATE TABLE articles(id INTEGER,created_by TEXT,updated_by TEXT);
      CREATE TABLE article_revisions(id INTEGER,article_id INTEGER,version INTEGER,reason TEXT,actor_name TEXT,created_at INTEGER);
      CREATE TABLE workflow_events(id INTEGER,article_id INTEGER,action TEXT,actor_name TEXT,created_at INTEGER);
      CREATE TABLE audit_logs(id INTEGER,entity_id INTEGER,entity_type TEXT,action TEXT,actor TEXT,created_at INTEGER);
      INSERT INTO articles VALUES(1,'',''),(2,'',''),(3,'Mevcut kişi','Mevcut kişi');
      INSERT INTO article_revisions VALUES(1,1,1,'save','İlk Editör',100),(2,1,2,'save','İkinci Editör',200),(3,2,5,'save','Arşivi Düzenleyen',200);
      INSERT INTO workflow_events VALUES(1,1,'publish','Yayınlayan',300),(2,1,'comment','Yorum Yazan',400);`);
    backfillArticleActors(db);
    const rows = db.prepare("SELECT * FROM articles ORDER BY id").all();
    assert.deepEqual(rows, [{id:1,created_by:"İlk Editör",updated_by:"Yayınlayan"},{id:2,created_by:"",updated_by:"Arşivi Düzenleyen"},{id:3,created_by:"Mevcut kişi",updated_by:"Mevcut kişi"}]);
    backfillArticleActors(db);
    assert.deepEqual(db.prepare("SELECT * FROM articles ORDER BY id").all(), rows);
  } finally { db.close(); }
});

test("arşiv araması yüz kayıttan fazlasını sayfalar, Türkçe ve rol filtrelerini korur", async (t) => {
  const reporter = await createRoleSession("reporter", "ArsivMuhabiri");
  const db = new Database(process.env.KOZA_DB_PATH);
  const sample = db.prepare("SELECT * FROM articles LIMIT 1").get();
  const columns = Object.keys(sample).filter(key => key !== "id");
  const insert = db.prepare(`INSERT INTO articles (${columns.join(",")}) VALUES (${columns.map(() => "?").join(",")})`);
  const ids = [];
  db.transaction(() => {
    for (let index = 0; index < 123; index++) {
      const row = { ...sample, slug: `archive-regression-${index}`, title: `ArşivDenetim İZMİR ${index}`, spot: "Yüzde %_ ifadesi", source_name: "KaynakDenetim", created_by: "İlkDenetim", updated_by: "SonDenetim", status: index === 122 ? "draft" : "published", assigned_to: index === 122 ? reporter.user.id : null, updated_at: Date.now() - index, published_at: Date.now() - index };
      ids.push(Number(insert.run(...columns.map(key => row[key])).lastInsertRowid));
    }
  })();
  t.after(() => { db.prepare(`DELETE FROM articles WHERE id IN (${ids.map(() => "?").join(",")})`).run(...ids); db.close(); });
  const first = await (await request("/api/articles?q=arsivdenetim%20izmir&limit=50")).json();
  assert.equal(first.pagination.total, 123); assert.equal(first.pagination.totalPages, 3); assert.equal(first.articles.length, 50);
  const second = await (await request("/api/articles?q=arsivdenetim&limit=50&page=2")).json();
  const third = await (await request("/api/articles?q=arsivdenetim&limit=50&page=3")).json();
  assert.equal(new Set([...first.articles, ...second.articles, ...third.articles].map(a => a.id)).size, 123);
  const draft = await (await request("/api/articles?q=arsivdenetim&status=draft")).json();
  assert.equal(draft.articles.length, 1); assert.equal(draft.articles[0].id, ids[122]);
  for (const term of ["ilkdenetim", "sondenetim", "kaynakdenetim", "%_"]) {
    const found = await (await request(`/api/articles?q=${encodeURIComponent(term)}`)).json(); assert.equal(found.pagination.total, 123);
  }
  const empty = await (await request("/api/articles?q=olmayanArsivKaydi987")).json(); assert.equal(empty.pagination.total, 0);
  assert.equal((await request("/api/articles?page=NaN")).status, 400);
  assert.equal((await request("/api/articles?limit=101")).status, 400);
  assert.equal((await anonymousRequest("/api/articles?q=arsivdenetim")).status, 401);
  const own = await (await request("/api/articles?q=arsivdenetim", {headers:{cookie:reporter.cookie}})).json();
  assert.equal(own.pagination.total, 1); assert.equal(own.articles[0].id, ids[122]);
});

test("medya ölçüleri kayıt ve yayında korunur; ilk ekleyen değişmez, güncelleyen oturumdan alınır", async (t) => {
  const { mediaWidthAttributes } = await import("../app/admin/media-size-model.mjs");
  const sized = width => Object.entries(mediaWidthAttributes(width)).map(([key,value]) => `${key}="${value}"`).join(" ");
  const bodyHtml = '<p>Haber metni içindeki fotoğraf ve videoların kaydedilen ölçülerinin korunduğunu doğrulayan kapsamlı deneme metni.</p>' + `<img src="/news/studio.jpg" alt="Deneme" ${sized(320)}><video controls src="/media/deneme.mp4" ${sized(240)}></video><div data-youtube-video=""><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ" ${sized(400)}></iframe></div>`;
  const input = {title:"Medya ölçüsü kayıt ve sorumlu testi",spot:"Medya boyutlarının ve kaydı yapan kişilerin korunmasını doğrulayan test haberi.",body:"Haber metni içindeki fotoğraf ve videoların kaydedilen ölçülerinin korunduğunu doğrulayan kapsamlı deneme metni.",bodyHtml,category:"Gündem",status:"published",heroImage:"/news/studio.jpg",imageAlt:"Test",author:"Haber İmzası",sourceName:"Koza TV",createdBy:"Sahte İlk Kişi",updatedBy:"Sahte Son Kişi"};
  const createdResponse = await request("/api/articles",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(input)});
  assert.equal(createdResponse.status,201);
  const created = (await createdResponse.json()).article;
  t.after(() => { const db = new Database(process.env.KOZA_DB_PATH); db.prepare("DELETE FROM articles WHERE id=?").run(created.id); db.close(); });
  assert.equal(created.createdBy,"Koza Test Yöneticisi"); assert.equal(created.updatedBy,created.createdBy);
  const other = await createRoleSession("admin","MedyaYoneticisi");
  const updatedResponse = await request("/api/articles",{method:"PATCH",headers:{"content-type":"application/json",cookie:other.cookie},body:JSON.stringify({...created,createdBy:"Sahte",updatedBy:"Sahte",spot:"Güncellenen medya ölçüleri ve işlem sahiplerini doğrulayan yeni haber spotu."})});
  assert.equal(updatedResponse.status,200);
  const updated = (await updatedResponse.json()).article;
  assert.equal(updated.createdBy,created.createdBy); assert.equal(updated.updatedBy,other.user.fullName); assert.equal(updated.bodyHtml,bodyHtml);
  const publicHtml = await html(`/haber/${created.slug}`);
  for (const width of [320,240,400]) assert.ok(publicHtml.includes(`width:${width}px;max-width:100%;height:auto`));
  const viewer = await createRoleSession("viewer","MedyaIzleyicisi");
  assert.equal((await request("/api/articles",{method:"PATCH",headers:{"content-type":"application/json",cookie:viewer.cookie},body:JSON.stringify(updated)})).status,403);
});

test("ana menü bağlantıları eşit yan sütunlarla ortalanır ve dar alanda kaydırılır", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  assert.match(css, /grid-template-columns:42px minmax\(0,1fr\) 42px/);
  assert.match(css, /\.nav-links\{[^}]*justify-content:safe center[^}]*overflow-x:auto/);
  assert.match(css, /\.nav-inner>\.nav-search.open input\{position:absolute/);
  assert.match(await html("/"), /class="nav-links"/);
});

test("sosyal gömme bağlantı ve kodlarını güvenli sağlayıcı adreslerine dönüştürür", async () => {
  const { parseSocialEmbed: parse } = await import('../db/social-embed.mjs');
  const { moveSocialEmbedsToEnd } = await import('../db/rich-text.mjs');
  for (const link of ['https://x.com/KozaTv/status/1234567890?s=20','https://twitter.com/KozaTv/status/1234567890']) {
    assert.deepEqual(parse(link), {type:'twitter',id:'1234567890',url:'https://x.com/KozaTv/status/1234567890'});
  }
  assert.equal(parse('<blockquote class="twitter-tweet"><a href="https://x.com/KozaTv/status/1234567890">Gönderi</a></blockquote><script src="https://evil.example/code.js"></script>').url,'https://x.com/KozaTv/status/1234567890');
  assert.equal(parse('<blockquote class="twitter-tweet"><a href="https://x.com/Interior">@Interior</a><a href="https://twitter.com/Interior/status/463440424141459456">Date</a></blockquote>').id, '463440424141459456');
  for (const link of ['https://youtu.be/dQw4w9WgXcQ','https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=10','https://www.youtube.com/shorts/dQw4w9WgXcQ','https://www.youtube.com/live/dQw4w9WgXcQ','<iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" onload="alert(1)"></iframe>']) {
    assert.deepEqual(parse(link),{type:'youtube',id:'dQw4w9WgXcQ',url:'https://www.youtube.com/watch?v=dQw4w9WgXcQ'});
  }
  for (const input of ['', 'https://x.com/KozaTv', 'https://x.com.evil.example/KozaTv/status/1','javascript:alert(1)','https://evil.example/embed/dQw4w9WgXcQ','https://user:password@youtube.com/watch?v=dQw4w9WgXcQ','https://youtube.com/watch?v=invalid','a'.repeat(20001)]) assert.equal(parse(input),null,input);
  const editor = await readFile(new URL('../app/admin/rich-editor.tsx',import.meta.url),'utf8');
  assert.match(editor,/Bilgisayardan fotoğraf yükle/);
  assert.match(editor,/fetch\("\/api\/media", \{ method: "POST", body: form \}\)/);
  assert.match(editor,/insertMedia\("image", \{ src: data.media.publicUrl/);
  assert.match(editor,/insertSocialEmbed\("youtube"/);
  assert.match(editor,/insertContentAt\(active.state.doc.content.size/);
  assert.match(editor,/role="alert"/);
  assert.match(editor,/onClick=\{applyEmbed\}>Habere ekle/);
  const siralanan = moveSocialEmbedsToEnd('<p>Birinci paragraf.</p><div data-youtube-video=""><iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe></div><p>Son paragraf.</p><blockquote class="twitter-tweet"><a href="https://x.com/KozaTv/status/1234567890">X</a></blockquote>');
  assert.ok(siralanan.indexOf('Son paragraf.') < siralanan.indexOf('data-youtube-video'), 'YouTube metnin sonuna taşınmalı');
  assert.ok(siralanan.indexOf('data-youtube-video') < siralanan.indexOf('twitter-tweet'), 'Gömmelerin kendi sırası korunmalı');
});

test("sosyal gömmeler her zaman haber metninin sonunda kaydedilir; son dakika bandı yalnız işaretli manşette görünür", async t => {
  const input = {title:'Sosyal gömme ve manşet bandı denetimi',spot:'Haber içi sosyal gönderi ve manşet son dakika işaretini doğrulayan deneme.',body:'Haber içi sosyal gönderinin kayıttan sonra görünmesini ve son dakika bandının yalnız işaretli haberde çıkmasını doğrulayan deneme metni. Son metin paragrafı.',bodyHtml:'<p>Haber içi sosyal gönderinin kayıttan sonra görünmesini doğrulayan giriş.</p><blockquote class="twitter-tweet" data-dnt="true"><a href="https://twitter.com/KozaTv/status/1234567890">X / Twitter gönderisini görüntüle</a></blockquote><p>Son metin paragrafı.</p><div data-youtube-video=""><iframe src="https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ" width="400"></iframe></div>',category:'Gündem',status:'published',heroImage:'/news/studio.jpg',imageAlt:'Test',author:'Koza TV',sourceName:'Koza TV',homepagePlacement:'slider',isBreaking:true};
  const response = await request('/api/articles',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(input)});
  assert.equal(response.status,201);
  const created = (await response.json()).article;
  t.after(()=>{const db=new Database(process.env.KOZA_DB_PATH);db.prepare('DELETE FROM articles WHERE id=?').run(created.id);db.close();});
  assert.ok(created.bodyHtml.indexOf('Son metin paragrafı.') < created.bodyHtml.indexOf('twitter-tweet'), 'X gömmesi kayıt sırasında metnin sonuna taşınmalı');
  assert.ok(created.bodyHtml.indexOf('twitter-tweet') < created.bodyHtml.indexOf('data-youtube-video'), 'X ve YouTube gömmelerinin kendi sırası korunmalı');
  const detail = await html(`/haber/${created.slug}`);
  assert.match(detail,/class="twitter-tweet"/);
  assert.ok(detail.indexOf('Son metin paragrafı.') < detail.indexOf('twitter-tweet'), 'Yayında metin sosyal gömmelerden önce tamamlanmalı');
  assert.ok(detail.indexOf('twitter-tweet') < detail.indexOf('data-youtube-video'), 'Yayında X ve YouTube gömmeleri sonda ve kendi sırasıyla görünmeli');
  assert.match(await html('/'),/class="lead-breaking"/);
  const changed = await request('/api/articles',{method:'PATCH',headers:{'content-type':'application/json'},body:JSON.stringify({...created,isBreaking:false})});
  assert.equal(changed.status,200);
  assert.doesNotMatch(await html('/'),/class="lead-breaking"/);
  const css=await readFile(new URL('../app/globals.css',import.meta.url),'utf8');
  assert.match(css,/\.home \.lead-breaking\{[^}]*top:18px;right:18px/);
  assert.match(css,/\.home \.lead-breaking\{[^}]*white-space:nowrap;writing-mode:horizontal-tb/);
  assert.match(css,/@media\(max-width:680px\)\{\.home \.lead-breaking\{top:10px;right:10px/);
});

test("admin haber editörü ve arşivi büyük, yalnız yönetime özel yazı ölçeği kullanır", async () => {
  const panel = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  const studio = await readFile(new URL("../app/admin/workflow-studio.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

  for (const source of [panel, studio]) {
    assert.match(source, /className="(?:wide )?editor-title-field"[^>]*>Haber başlığı/);
    assert.match(source, /className="(?:wide )?editor-spot-field"[^>]*>Spot/);
  }

  const scale = css.match(/\/\* Admin editör okuma ölçeği başlangıcı\. \*\/[\s\S]*?\/\* Admin editör okuma ölçeği sonu\. \*\//)?.[0] || "";
  assert.ok(scale, "Yalnız admin paneline ait okuma ölçeği bloğu bulunmalı");
  assert.match(scale, /\.newsroom-shell \.editor-title-field input\{[^}]*font-size:22px[^}]*line-height:1\.45/);
  assert.match(scale, /--admin-editor-copy-size:18px/);
  assert.match(scale, /\.newsroom-shell \.editor-spot-field textarea\{[^}]*font:var\(--admin-editor-copy-size\)\/1\.65 var\(--font-inter\),Arial,sans-serif/);
  assert.match(scale, /\.newsroom-shell \.rt-surface \.tiptap\{[^}]*font:var\(--admin-editor-copy-size\)\/1\.65 var\(--font-inter\),Arial,sans-serif/);
  assert.match(scale, /@media\(max-width:600px\)\{\.newsroom-shell\{--admin-editor-copy-size:17px\}/);
  assert.match(scale, /\.newsroom-shell \.article-table \.article-cell strong\{[^}]*font-size:15px[^}]*line-height:1\.45/);
  assert.match(scale, /\.newsroom-shell \.article-table \.table-source small\{[^}]*font-size:12px/);
  assert.match(scale, /\.newsroom-shell \.table-actions>a,[^}]*font-size:11px/);
  assert.doesNotMatch(scale, /\.home\b|\.article-body\b|\.site-|\.lead-|\.news-card/,
    "Büyük yazı kuralları ziyaretçi yüzeylerine sızmamalı");
});

test("admin görünüm ölçeği kullanıcıya özel, erişilebilir ve yalnız yönetim yüzeyine uygulanır", async () => {
  const panel = await readFile(new URL("../app/admin/panel.tsx", import.meta.url), "utf8");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

  assert.match(panel, /const adminScaleOptions = \[[\s\S]*percent: 90[\s\S]*percent: 100[\s\S]*percent: 115[\s\S]*percent: 130[\s\S]*\] as const/);
  assert.match(panel, /`koza-admin-scale:\$\{currentUser\.id\}`/,
    "Tercih anahtarı oturum açan kullanıcının kimliğini içermeli");
  assert.match(panel, /data-admin-scale=\{adminScale\.id\}/);
  assert.match(panel, /role="group" aria-label="Admin görünüm boyutu"/);
  assert.match(panel, /aria-label="Admin görünümünü küçült"/);
  assert.match(panel, /aria-label="Admin görünümünü büyüt"/);
  assert.match(panel, /<output aria-live="polite">\{adminScale\.percent\}%<\/output>/);

  const accessibility = css.match(/\/\* Admin kullanıcı görünüm ölçeği başlangıcı\. \*\/[\s\S]*?\/\* Admin kullanıcı görünüm ölçeği sonu\. \*\//)?.[0] || "";
  assert.ok(accessibility, "Admin kullanıcı görünüm ölçeği CSS bloğu bulunmalı");
  assert.match(accessibility, /\.newsroom-shell\[data-admin-scale="small"\]\{--admin-ui-scale:\.9\}/);
  assert.match(accessibility, /\.newsroom-shell\[data-admin-scale="large"\]\{--admin-ui-scale:1\.15\}/);
  assert.match(accessibility, /\.newsroom-shell\[data-admin-scale="xlarge"\]\{--admin-ui-scale:1\.3\}/);
  assert.match(accessibility, /zoom:var\(--admin-ui-scale\)/);
  assert.doesNotMatch(accessibility, /width:calc\(/,
    "Tarayıcının zoom yeniden akışı ikinci kez daraltılmamalı");
  assert.match(accessibility, /\.admin-accessibility button:focus-visible/);
  assert.doesNotMatch(accessibility, /\.home\b|\.article-body\b|\.site-|\.lead-|\.news-card/,
    "Kullanıcı görünüm ölçeği ziyaretçi yüzeylerine sızmamalı");
});

test("haber gövdesi masaüstü, tablet ve mobilde rahat okuma ölçeğini korur", async () => {
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const scale = css.match(/\/\* Haber okuma ölçeği başlangıcı\. \*\/[\s\S]*?\/\* Haber okuma ölçeği sonu\. \*\//)?.[0] || "";

  assert.ok(scale, "Haber okuma ölçeği için bağımsız CSS bloğu bulunmalı");
  assert.match(scale, /\.article-body,\.continuous-body\{font-size:19px;line-height:1\.78\}/,
    "Ana haber metni masaüstünde 19 px olmalı");
  assert.match(scale, /@media\(max-width:900px\)\{\.article-body\{width:100%;max-width:720px;margin-inline:auto\}\}/,
    "Tablet okuma sütunu 720 px ile sınırlanıp ortalanmalı");
  assert.match(scale, /@media\(max-width:600px\)\{\.article-body,\.continuous-body\{font-size:18px;line-height:1\.75\}\}/,
    "Ana haber ve kesintisiz okuma metni mobilde 18 px olmalı");
  assert.doesNotMatch(scale, /figcaption|source-box|article-meta/,
    "Okuma ölçeği yardımcı metinlerin boyutunu değiştirmemeli");
});

test("haber paylaşımında her platformun renkli logosu ve doğru paylaşım bağlantısı görünür", async () => {
  const { JSDOM } = await import("jsdom");
  const path = "/haber/turkiyenin-gundemi-koza-tv-haber-merkezinde";
  const { window } = new JSDOM(await html(path), { url: baseUrl + path });
  const doc = window.document;
  const css = doc.createElement("style");
  css.textContent = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  doc.head.append(css);
  for (const selector of [".share-buttons", ".article-share"]) {
    const group = doc.querySelector(selector);
    const links = [...group.querySelectorAll("a")];
    assert.equal(links.length, 3);
    for (const [label, host, color] of [
      ["Facebook'ta paylaş", "www.facebook.com", "#0866ff"],
      ["X'te paylaş", "twitter.com", "#000000"],
      ["WhatsApp'ta paylaş", "api.whatsapp.com", "#25d366"],
    ]) {
      const link = links.find(item => item.getAttribute("aria-label") === label);
      assert.ok(link?.querySelector('svg[aria-hidden="true"][focusable="false"] path'), label);
      assert.equal(window.getComputedStyle(link).getPropertyValue("--share-brand").trim(), color);
      const target = new URL(link.href);
      assert.equal(target.hostname, host);
      assert.ok([...target.searchParams.values()].some(value => value.includes("https://www.kozatv.com.tr" + path)));
      assert.equal(link.target, "_blank");
    }
    assert.ok(group.querySelector('button[aria-label="Haber bağlantısını kopyala"]'));
  }
});

test("masaüstü haber başlığında tarih ve paylaşım düğmeleri onaylanan boyutları kullanır", async () => {
  const { JSDOM } = await import("jsdom");
  const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");
  const { document } = new JSDOM(`<style>${css}</style>`, { url: baseUrl }).window;
  const rules = Array.from(document.styleSheets[0].cssRules)
    .filter(rule => rule.media?.mediaText.replace(/\s/g, "") === "(min-width:1024px)")
    .flatMap(rule => Array.from(rule.cssRules));
  function styleFor(selector) {
    const rule = rules.find(rule => rule.selectorText?.split(",").some(part => part.trim() === selector));
    assert.ok(rule, `Masaüstü kuralı eksik: ${selector}`);
    return rule.style;
  }
  assert.equal(styleFor(".article-meta .article-dates").getPropertyValue("font-size"), "16px");
  assert.equal(styleFor(".article-meta .article-dates time").getPropertyValue("font-weight"), "600");
  for (const tag of ["a", "button"]) {
    const style = styleFor(`.article-meta .share-buttons ${tag}`);
    assert.deepEqual(["font-size", "width", "height"].map(key => style.getPropertyValue(key)), ["18px", "44px", "44px"]);
  }
});

test("ana navbar bütün ziyaretçi sayfalarında aynı bağlantıları gösterir", async () => {
  function navSignature(page) {
    const nav = page.match(/<nav class="nav"[\s\S]*?<\/nav>/)?.[0] ?? "";
    assert.ok(nav, "Sayfada ana navbar bulunmalı");
    return [...nav.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)]
      .map(([, href, label]) => `${href}:${label.trim()}`);
  }

  const paths = [
    "/",
    "/son-dakika",
    "/kategori/gundem",
    "/canli",
    "/haber/turkiyenin-gundemi-koza-tv-haber-merkezinde",
  ];
  const signatures = await Promise.all(paths.map(async (path) => navSignature(await html(path))));
  const expected = signatures[0];

  for (let index = 1; index < signatures.length; index += 1) {
    assert.deepEqual(signatures[index], expected, `${paths[index]} navbarı ana sayfayla aynı olmalı`);
  }
  assert.ok(expected.includes("/kategori/teknoloji:Teknoloji"));
  assert.ok(!expected.some((item) => item.endsWith(":Video") || item.endsWith(":Videolar")),
    "Video bağlantısı sayfa değiştirince navbar içinde belirmemeli");
});

test("haber içeriğinin güncelleme saati manşet sırasından bağımsızdır", async (t) => {
  const { JSDOM } = await import("jsdom");
  const db = new Database(process.env.KOZA_DB_PATH);
  const ids = [];
  t.after(() => {
    for (const id of ids) db.prepare("DELETE FROM articles WHERE id=?").run(id);
    db.close();
  });
  const json = (method, data) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  const input = { title: "Haber güncelleme saati denemesi", spot: "İlk yayın ve sonraki değişiklikleri doğrulayan haber.", body: "İlk bilgiler.", category: "Yayın saati testi", status: "published", heroImage: "/news/studio.jpg", homepagePlacement: "slider", publishedAt: Date.now() - 3600000 };
  async function create(data) {
    const response = await request("/api/articles", json("POST", data));
    assert.equal(response.status, 201);
    const { article } = await response.json();
    ids.push(article.id);
    return article;
  }
  async function checkPage(article, modified) {
    const document = new JSDOM(await html("/haber/" + article.slug)).window.document;
    const times = [...document.querySelectorAll(".article-meta time")];
    const dates = [article.publishedAt, ...(modified == null ? [] : [modified])];
    assert.deepEqual(times.map(time => time.dateTime), dates.map(value => new Date(value).toISOString()));
    const labels = ["Yayın tarihi", "Son güncelleme"];
    dates.forEach((value, i) => {
      const formatted = new Intl.DateTimeFormat("tr-TR", { dateStyle: "long", timeStyle: "short", timeZone: "Europe/Istanbul" }).format(value);
      assert.equal(times[i].parentElement.textContent, labels[i] + " " + formatted);
      assert.equal(times[i].textContent, formatted);
    });
    const expected = new Date(modified ?? article.publishedAt).toISOString();
    assert.equal(document.querySelector('meta[name="datePublished"]').content, times[0].dateTime);
    assert.equal(document.querySelector('meta[name="dateModified"]').content, expected);
    assert.equal(document.querySelector('meta[property="article:modified_time"]').content, expected);
    assert.equal(JSON.parse(document.querySelector('script[type="application/ld+json"]').textContent).dateModified, expected);
  }
  const article = await create(input);
  await checkPage(article, null);
  async function patch(data) {
    const response = await request("/api/articles", json("PATCH", data));
    assert.equal(response.status, 200);
    return (await response.json()).article;
  }
  const updated = await patch({ ...article, publishedAt: null, body: "Yeni bilgiler doğrulandı.", blocks: [] });
  assert.equal(updated.publishedAt, article.publishedAt);
  assert.ok(updated.contentModifiedAt > article.publishedAt);
  await checkPage(article, updated.contentModifiedAt);
  const same = await patch({ ...updated, publishedAt: Date.now(), blocks: [], homepageOrder: 4 });
  assert.equal(same.publishedAt, article.publishedAt);
  assert.equal(same.contentModifiedAt, updated.contentModifiedAt);
  assert.equal((await anonymousRequest("/api/articles", json("PATCH", same))).status, 401);
  assert.equal((await request("/api/articles", json("PATCH", updated))).status, 409);

  const next = await create({ ...input, title: "Saat testi için ikinci manşet haberi", publishedAt: Date.now() });
  const { revision, layout } = await (await request("/api/homepage-layout")).json();
  const order = Object.fromEntries(["slider", "side", "below"].map(key => [key, layout[key].map(item => item.id)]));
  order.slider = [article.id, next.id, ...order.slider.filter(id => id !== article.id && id !== next.id)];
  const moved = await request("/api/homepage-layout", json("PATCH", { revision, layout: order }));
  assert.equal(moved.status, 200);
  assert.deepEqual((await moved.json()).layout.slider.slice(0, 2).map(item => item.id), [article.id, next.id]);
  await checkPage(article, updated.contentModifiedAt);
  await checkPage(next, null);
  const sitemapResponse = await request("/sitemap.xml");
  assert.equal(sitemapResponse.status, 200);
  const sitemap = new JSDOM(await sitemapResponse.text(), { contentType: "text/xml" }).window.document;
  const entry = [...sitemap.querySelectorAll("url")].find(node => node.querySelector("loc").textContent.endsWith("/haber/" + article.slug));
  assert.equal(entry.querySelector("lastmod").textContent, new Date(updated.contentModifiedAt).toISOString());
  const continuous = new JSDOM(await html("/haber/" + next.slug)).window.document.querySelector(`.continuous-article[data-article-path="/haber/${article.slug}"]`);
  assert.ok(continuous, "Aynı kategorideki önceki haber kesintisiz okumada bulunmalı");
  assert.deepEqual([...continuous.querySelectorAll("time")].map(time => time.previousSibling.textContent.trim()), ["Yayın tarihi", "Son güncelleme"]);
  assert.equal(continuous.querySelectorAll("time")[1].dateTime, new Date(updated.contentModifiedAt).toISOString());
});

test("taslak düzenlemesi, ilk yayın, yeniden yayın ve düzeltme ayrı zamanlar kullanır", async (t) => {
  const db = new Database(process.env.KOZA_DB_PATH);
  const send = async (path, method, data, status) => {
    const response = await request(path, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
    assert.equal(response.status, status);
    return (await response.json()).article;
  };
  const input = { title: "Zamanlanmış haberin editoryal saatleri", spot: "Taslak ve yayın zamanları için ayrı bir haber.", body: "İlk metin.", category: "Gündem", status: "draft", heroImage: "/news/studio.jpg" };
  const draft = await send("/api/articles", "POST", input, 201);
  t.after(() => { db.prepare("DELETE FROM articles WHERE id=?").run(draft.id); db.close(); });
  const save = article => send("/api/articles", "PATCH", article, 200);
  const planned = await save({ ...draft, status: "scheduled", scheduledAt: Date.now()-60000, body: "Yayına hazır.", blocks: [] });
  assert.equal(planned.publishedAt, null);
  await html("/haber/" + planned.slug);
  const first = (await (await request("/api/articles?q=Zamanlanmış%20haberin%20editoryal")).json()).articles[0];
  assert.equal(first.contentModifiedAt, null);
  assert.equal(first.publishedAt, planned.scheduledAt);
  const old = await save({ ...first, status: "draft" });
  const edited = await save({ ...old, spot: "Taslakta hazırlanan yeni gelişmeler ve ayrıntılar." });
  assert.equal(edited.contentModifiedAt, null);
  const published = await save({ ...edited, status: "published", publishedAt: null });
  assert.equal(published.publishedAt, first.publishedAt);
  assert.ok(published.contentModifiedAt > first.publishedAt);
  const correction = { type: "workflow", articleId: first.id, action: "correction", note: "İsim yazımı düzeltildi." };
  const corrected = await send("/api/editorial", "POST", correction, 200);
  assert.ok(corrected.contentModifiedAt > published.contentModifiedAt);
  const same = await send("/api/editorial", "POST", correction, 200);
  assert.equal(same.contentModifiedAt, corrected.contentModifiedAt);
  const assign = await send("/api/editorial", "POST", { type: "workflow", articleId: first.id, action: "assign" }, 200);
  assert.equal(assign.contentModifiedAt, corrected.contentModifiedAt);
  assert.equal(assign.publishedAt, first.publishedAt);
  assert.deepEqual(db.prepare("SELECT created_at FROM audit_logs WHERE entity_type='article' AND entity_id=? AND action='content_update' ORDER BY id").all(first.id).map(row => row.created_at), [published.contentModifiedAt, corrected.contentModifiedAt]);
});

test("isteğe bağlı yazar kaynaktan bağımsız kaydedilir ve haber tarihleri imzasız da görünür", async (t) => {
  const { JSDOM } = await import("jsdom");
  const db = new Database(process.env.KOZA_DB_PATH);
  const ids = [];
  t.after(() => {
    for (const id of ids) db.prepare("DELETE FROM articles WHERE id=?").run(id);
    db.close();
  });
  const input = {
    title: "Koza TV’de ekonomi gündemi", body: "Günün ekonomi haberleri Koza TV bülteninde ele alındı.",
    spot: "Günün ekonomi haberleri Koza TV bülteninde ele alındı.", category: "İmza denemesi",
    status: "published", heroImage: "/news/studio.jpg", sourceName: "AA", publishedAt: Date.now() - 3600000,
  };
  const json = (method, data) => ({ method, headers: { "content-type": "application/json" }, body: JSON.stringify(data) });
  async function save(data) {
    const response = await request("/api/articles", json(data.id ? "PATCH" : "POST", data));
    assert.equal(response.status, data.id ? 200 : 201);
    const { article } = await response.json();
    if (!data.id) ids.push(article.id);
    return article;
  }
  async function page(article) {
    return new JSDOM(await html("/haber/" + article.slug)).window.document;
  }
  function checkUnsigned(doc, dates) {
    assert.equal(doc.querySelector(".article-author, .author-badge, .article-tags a[href^='/yazar/'], a[href='/yazar/']"), null);
    assert.equal(doc.querySelector('meta[property="article:author"]'), null);
    assert.equal(JSON.parse(doc.querySelector('script[type="application/ld+json"]').textContent).author, undefined);
    assert.deepEqual([...doc.querySelectorAll(".article-meta time")].map(el => el.dateTime), dates.map(ts => new Date(ts).toISOString()));
    assert.ok(!doc.querySelector(".article-meta").textContent.includes("AA"));
    assert.equal(doc.querySelector(".article-body .source-box strong").textContent, "AA");
  }
  const first = await save(input);
  assert.equal(first.author, "");
  checkUnsigned(await page(first), [first.publishedAt]);
  const signed = await save({ ...first, author: "  Ayşe Yılmaz  " });
  assert.equal(signed.author, "Ayşe Yılmaz");
  const signedPage = await page(signed);
  assert.equal(signedPage.querySelector(".article-author").getAttribute("href"), "/yazar/ayse-yilmaz");
  assert.equal(signedPage.querySelector(".author-badge").textContent, "AY");
  assert.equal(signedPage.querySelector(".article-body .source-box strong").textContent, "AA");
  const { author, ...withoutField } = signed;
  const kept = await save(withoutField);
  assert.equal(kept.author, author);
  assert.equal(kept.contentModifiedAt, signed.contentModifiedAt);
  const clear = { ...kept, author: "   " };
  assert.equal((await anonymousRequest("/api/articles", json("PATCH", clear))).status, 401);
  assert.equal((await request("/api/articles", json("PATCH", { ...kept, author: {} }))).status, 400);
  const cleared = await save(clear);
  assert.equal(cleared.author, "");
  assert.equal(db.prepare("SELECT author FROM articles WHERE id=?").get(first.id).author, "");
  assert.ok(cleared.contentModifiedAt > first.publishedAt);
  checkUnsigned(await page(cleared), [first.publishedAt, cleared.contentModifiedAt]);
  const next = await save({ ...input, title: "Akşam bülteninde ekonomi gündemi", publishedAt: Date.now(), author: "" });
  const previous = (await page(next)).querySelector(`.continuous-article[data-article-path="/haber/${first.slug}"]`);
  assert.ok(previous);
  assert.equal(previous.querySelector(".continuous-meta a"), null);
  assert.equal(previous.querySelector(".source-box strong").textContent, "AA");
  assert.deepEqual([...previous.querySelectorAll(".continuous-meta time")].map(el => el.dateTime), [first.publishedAt, cleared.contentModifiedAt].map(ts => new Date(ts).toISOString()));
});

test("ziyaretçi haber görselleri hazır WebP adaylarını sunar ve paylaşım kapağını korur", async (t) => {
  const db = new Database(process.env.KOZA_DB_PATH);
  const prefix = "webp-rota-denemesi-";
  t.after(() => {
    db.prepare("DELETE FROM articles WHERE slug LIKE ?").run(prefix + "%");
    db.close();
  });
  const hash = "abcdeabcdeabcdeabcdeabcdeabcde12";
  const original = `/media/2099/11/${hash}.jpg`;
  const sourceFile = join(process.env.KOZA_MEDIA_PATH, original.slice("/media/".length));
  await mkdir(dirname(sourceFile), { recursive: true });
  await sharp({ create: { width: 1600, height: 900, channels: 3, background: "#557799" } }).jpeg().toFile(sourceFile);
  const add = db.prepare(`INSERT INTO articles
    (slug,title,spot,body,category,status,hero_image,image_alt,author,video_url,is_featured,
     homepage_order,is_breaking,published_at,created_at,updated_at,content_blocks)
    VALUES (?,?,'Spot','Metin',?,'published',?,'Deneme fotoğrafı','Webp Muhabiri',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',1,0,1,?,?,?,?)`);
  const latest = db.prepare("SELECT MAX(published_at) AS last FROM articles").get().last;
  const now = Math.max(Date.now(), latest + 10);
  const blocks = JSON.stringify([{ id: "foto", type: "image", content: original, caption: "Haber içi fotoğraf" }]);
  for (let index = 0; index < 10; index++) {
    const at = now - index;
    add.run(prefix + index, "Webprota haber " + index, index === 2 ? "Ekonomi" : "Gündem", original, at, at, at, blocks);
  }
  const articlePath = "/haber/" + prefix + "0";
  const routes = [
    [articlePath, [".article-figure", ".continuous-article > figure", ".article-inline-media"]],
    ["/canli", [".live-news-list"]],
    ["/son-dakika", [".section-lead", ".section-grid", ".feed-row", ".aside-row"]],
    ["/kategori/gundem", [".section-lead", ".section-grid", ".aside-row"]],
    ["/arama?q=Webprota", [".category-list"]],
    ["/yazar/webp-muhabiri", [".category-list"]],
    ["/videolar", [".video-center-grid"]],
    ["/foto-galeri", [".photo-gallery-lead", ".photo-gallery-grid"]],
    ["/foto-galeri/" + prefix + "0", [".photo-gallery-frames"]],
  ];
  const expected = responsiveImageAttributes(original, { sizes: "100vw" });
  for (const [path, containers] of routes) {
    const { document } = new JSDOM(await html(path)).window;
    for (const container of containers) {
      const images = [...document.querySelectorAll(container + " img")].filter(img => img.src.includes(hash));
      assert.ok(images.length, path + " " + container + " test fotoğrafını göstermeli");
      for (const img of images) {
        assert.equal(img.srcset, expected.srcSet, path + " " + container);
        assert.match(img.getAttribute("src"), /^\/media\/_variants\/.+\.webp$/);
        assert.ok(img.sizes);
      }
    }
    if (path === articlePath) {
      assert.ok(document.querySelector('meta[property="og:image"]').content.endsWith(original));
      assert.notEqual(document.querySelector(".article-figure img").getAttribute("loading"), "lazy");
      assert.equal(document.querySelector(".continuous-article > figure img").getAttribute("loading"), "lazy");
    }
  }
  const thumbnail = await anonymousRequest(responsiveImageAttributes(original, { preferredWidth: 480 }).src);
  assert.equal(thumbnail.status, 200);
  assert.equal(thumbnail.headers.get("content-type"), "image/webp");
  assert.equal((await sharp(Buffer.from(await thumbnail.arrayBuffer())).metadata()).width, 480);
});
