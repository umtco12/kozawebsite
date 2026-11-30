import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import test from "node:test";
import { runInNewContext } from "node:vm";
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import ts from "typescript";

const require = createRequire(import.meta.url);
const origin = "https://www.kozatv.com.tr";
const key = "koza.haberBildirimleri.ertelemeBitisi";
async function compile(name) {
  const source = await readFile(new URL("../app/" + name, import.meta.url), "utf8");
  return ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS,
    jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022 } }).outputText;
}
const [component, sdk] = await Promise.all([compile("news-notifications.tsx"), compile("bildirt-subscription.ts")]);

async function mount(t, { url = origin, permission = "default", answer = "granted", invitePage = true, registered = false, supported = true, userAgent, touchPoints = 0, standalone, displayStandalone = false, until, enroll } = {}) {
  const {window} = new JSDOM((invitePage ? '<div id="haber-bildirim-daveti" tabindex="-1"></div>' : "") + "<main></main>", {url});
  window.isSecureContext = true;
  if (userAgent) Object.defineProperty(window.navigator, "userAgent", {value: userAgent});
  Object.defineProperty(window.navigator, "maxTouchPoints", {value: touchPoints});
  if (standalone !== undefined) window.navigator.standalone = standalone;
  window.matchMedia = query => ({matches: query === "(display-mode: standalone)" && displayStandalone});
  const calls = { prompts: 0, registrations: 0 };
  if (supported) {
    window.PushManager = class {};
    window.navigator.serviceWorker = {};
    window.Notification = { permission, async requestPermission() {
      calls.prompts++; this.permission = await (typeof answer === "function" ? answer() : answer); return this.permission;
    } };
  }
  if (registered) window.localStorage.setItem("Bildirt_token_id", "confirmed");
  if (until) window.localStorage.setItem(key, String(until));
  const api = {};
  runInNewContext(component, { exports: api, window, navigator: window.navigator, localStorage: window.localStorage,
    document:window.document, require: name => name === "./bildirt-subscription" ? { newsOrigin: origin, async subscribeToNews() {
      calls.registrations++; if (enroll) await enroll();
    } } : require(name) });
  const previous = new Map(["window","document","IS_REACT_ACT_ENVIRONMENT"].map(k=>[k,Object.getOwnPropertyDescriptor(globalThis,k)]));
  Object.assign(globalThis,{window,document:window.document,IS_REACT_ACT_ENVIRONMENT:true});
  const root = createRoot(window.document.querySelector("main"));
  t.after(async () => {
    await act(async()=>root.unmount()); window.close();
    for (const [k,d] of previous) { if(d) Object.defineProperty(globalThis,k,d); else delete globalThis[k]; }
  });
  await act(async()=>root.render(React.createElement(api.NewsNotifications)));
  return { window, calls, card:()=>window.document.querySelector("aside"), text:()=>window.document.body.textContent,
    click:label=>act(async()=>{
      const button=[...window.document.querySelectorAll("button")].find(el=>el.textContent===label);
      assert.ok(button,label); button.click();
    }) };
}

test("İlk ziyarette ana sayfa ve haberde davet görünür, tarayıcı izni tıklamayı bekler", async t=>{
  for(const [name,settings,shown] of [["ana sayfa",{},true],["haber",{url:origin+"/haber/deneme"},true],["kategori",{invitePage:false},false],["mevcut abone",{permission:"granted",registered:true},false],["başka alan adı",{url:"http://localhost"},false],
    ["izin kapalı",{permission:"denied"},false],["desteksiz",{supported:false},false],["ertelenmiş",{until:Date.now()+60000},false],["süresi dolmuş",{until:Date.now()-1},true]]) {
    await t.test(name,async t=>{
      const ui=await mount(t,settings);
      assert.equal(!!ui.card(),shown); assert.deepEqual(ui.calls,{prompts:0,registrations:0});
    });
  }
});

const iphone = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";

test("iPhone tarayıcısında davet ve alt bağlantı Ana Ekran adımlarını gösterir", async t => {
  for (const [name, options, button] of [
    ["Safari haber sayfası", {supported: false}, "Nasıl açılır?"],
    ["Bildirim arayüzü bulunan tarayıcı sekmesi", {supported: true}, "Nasıl açılır?"],
    ["Ana sayfa alt bağlantısı", {}, "Haber bildirimlerini aç"],
    ["Masaüstü kimliğiyle iPad", {userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)", touchPoints: 5}, "Nasıl açılır?"],
  ]) await t.test(name, async t => {
    const ui = await mount(t, {userAgent: iphone, ...options});
    assert.equal(Boolean(ui.card()), true);
    await ui.click(button);
    const status = ui.window.document.querySelector('[role="status"]');
    assert.match(status.textContent, /Safari.*Paylaş.*Ana Ekrana Ekle/);
    assert.match(status.textContent, /Koza TV simgesi/);
    assert.doesNotMatch(status.textContent, /Bir haberi aç/);
    assert.doesNotMatch(ui.text(), /Tekrar dene|bildirimleriniz açık/);
    assert.deepEqual(ui.calls, {prompts: 0, registrations: 0});
  });
});

test("Ana Ekrandan açılan iPhone web uygulaması yalnız düğmeye dokununca abonelik ister", async t => {
  for (const mode of [{standalone: true}, {displayStandalone: true}]) {
    await t.test(JSON.stringify(mode), async t => {
      const ui = await mount(t, {userAgent: iphone, ...mode});
      assert.deepEqual(ui.calls, {prompts: 0, registrations: 0});
      await ui.click("Bildirimleri aç");
      assert.deepEqual(ui.calls, {prompts: 1, registrations: 1});
      assert.match(ui.card().textContent, /Haber bildirimleriniz açık/);
    });
  }
});

test("iPhone daveti ertelenirken alt bağlantı kurulum adımlarına erişimi korur", async t => {
  const ui = await mount(t, {userAgent: iphone, supported: false});
  await ui.click("Şimdi değil");
  assert.equal(ui.card(), null);
  assert.ok(Number(ui.window.localStorage.getItem(key)) > Date.now());
  await ui.click("Haber bildirimlerini aç");
  assert.match(ui.text(), /Ana Ekrana Ekle/);
  assert.deepEqual(ui.calls, {prompts: 0, registrations: 0});
});

test("Şimdi değil üç gün erteler ve abonelik oluşturmaz",async t=>{
  const ui=await mount(t); const now=Date.now();
  await ui.click("Şimdi değil"); assert.equal(ui.card(),null);
  const until=Number(ui.window.localStorage.getItem(key));
  assert.ok(until>=now+259200000 && until<=Date.now()+259200000);
  assert.deepEqual(ui.calls,{prompts:0,registrations:0});
});

test("Ana sayfa davetini erteleyen okur sayfa altındaki düğmeden abone olabilir", async t => {
  const ui = await mount(t);
  await ui.click("Şimdi değil");
  assert.equal(ui.card(), null);
  assert.deepEqual(ui.calls, {prompts: 0, registrations: 0});
  await ui.click("Haber bildirimlerini aç");
  assert.deepEqual(ui.calls, {prompts: 1, registrations: 1});
  assert.match(ui.window.document.querySelector("#haber-bildirimleri button").textContent, /Haber bildirimleri açık/);
});

test("İzin cevabına ve gerçek kayıt sonucuna göre kart geri bildirim verir",async t=>{
  for(const [name,opts,prompts,registrations,message] of [
    ["verilen izin",{},1,1,/Haber bildirimleriniz açık/], ["önceden izinli",{permission:"granted"},0,1,/Haber bildirimleriniz açık/],
    ["kapatılan izin",{answer:"default"},1,0,/İzin verilmedi/],["engellenen izin",{answer:"denied"},1,0,/izni kapalı/],
    ["sağlayıcı hatası",{enroll:()=>Promise.reject(Error())},1,1,/doğrulanamadı/],
  ]) await t.test(name,async t=>{
    const ui=await mount(t,opts); await ui.click("Bildirimleri aç");
    assert.deepEqual(ui.calls,{prompts,registrations}); assert.match(ui.card().textContent,message);
  });
});

test("Yanıtsız izin isteği karttan kapatılabilir, yinelenen tıklama ikinci izin isteğini açmaz",async t=>{
  let finish;
  const ui=await mount(t,{answer:()=>new Promise(r=>{finish=r;})});
  await ui.click("Bildirimleri aç"); await ui.click("İşlem sürüyor…"); await ui.click("Kapat");
  assert.equal(ui.card(),null); assert.deepEqual(ui.calls,{prompts:1,registrations:0});
  await act(async()=>finish("default"));
});

function provider({ url=origin, permission="granted", lookup="", failure=false, acknowledge=true, requireActive=false, firstPushError=false, stalledToken=false }={}) {
  const records=new Map(), calls={scripts:[],lookups:0,writes:0};
  const localStorage={getItem:k=>records.get(k),setItem:(k,v)=>records.set(k,v)};
  const window={location:{origin:url},setTimeout:(fn,ms)=>setTimeout(fn,(ms<6000 || (stalledToken && ms===20000))?0:ms),clearTimeout};
  const worker = new EventTarget();
  worker.state = "installing";
  const registration = { active:null, installing:worker, waiting:null, pushManager:{getSubscription:async()=>({})} };
  let tokenRequests=0;
  const navigator = {serviceWorker:{ async register(path, options){
    assert.equal(path,"/BildirtSDK-sw.js"); assert.equal(options.scope,"/bildirt-bildirim-sistemi");
    setTimeout(()=>{ registration.active=worker; worker.state="activated"; worker.dispatchEvent(new Event("statechange")); },5);
    return registration;
  }}};
  const api={};
  const document={createElement:()=>({remove(){}}),head:{appendChild(el){
    calls.scripts.push(el.src);
    queueMicrotask(()=>{
      if(failure) return el.onerror();
      window.firebase={apps:[{}],messaging:()=>({getToken:async options=>{
        if(stalledToken && tokenRequests++===0) return new Promise(()=>{});
        if(requireActive) assert.ok(registration.active && options.serviceWorkerRegistration===registration,"İlk anahtar isteği aktif Bildirt worker’ını beklemeli.");
        if(firstPushError) { firstPushError=false; throw Object.assign(new Error("Push service starting"),{name:"AbortError"}); }
        return "test-token";
      }})};
      window.saveToken=()=>{calls.writes++;if(acknowledge)localStorage.setItem("Bildirt_token_id","confirmed");};
      el.onload();
    });
  }}};
  runInNewContext(sdk,{exports:api,document,window,navigator,localStorage,URL,AbortSignal,Notification:{permission},
    fetch:async u=>{calls.lookups++;assert.equal(u.searchParams.get("token"),"test-token");return {ok:true,text:async()=>lookup};}});
  return { subscribe:api.subscribeToNews,calls };
}

test("Bildirt SDK izin ve canlı alan adıyla sınırlıdır; boş sorgu sonucu, tekrar deneme ve sunucu onayı işlenir",async ()=>{
  for(const config of [{url:"http://localhost"},{permission:"denied"},{permission:"default"}]){
    const p=provider(config);await assert.rejects(p.subscribe());assert.equal(p.calls.scripts.length,0);
  }
  const p=provider(); await Promise.all([p.subscribe(),p.subscribe()]);
  assert.deepEqual(p.calls,{scripts:["https://cdn2.bildirt.com/BildirtSDKfiles.js"],lookups:1,writes:1});
  const existing=provider({lookup:'{"t_id":23}'});await existing.subscribe();assert.equal(existing.calls.writes,0);
  const broken=provider({failure:true}); await assert.rejects(broken.subscribe()); await assert.rejects(broken.subscribe());assert.equal(broken.calls.scripts.length,2);
  const missing=provider({acknowledge:false});await assert.rejects(missing.subscribe(),/doğrulanamadı/);
});

test("İlk abonelikte Bildirt worker etkinleşmeden Firebase anahtarı istenmez",async ()=>{
  const p=provider({requireActive:true}); await p.subscribe(); assert.equal(p.calls.writes,1);
});

test("Tarayıcı push servisi bir kez geçici hata verirse yeni izin sormadan kayıt tamamlanır",async ()=>{
  const p=provider({requireActive:true,firstPushError:true}); await p.subscribe(); assert.equal(p.calls.writes,1);
});

test("SDK ilk anahtar çağrısını yanıtsız bıraksa da tarayıcı aboneliği oluştuğunda kaydı tamamlar",async ()=>{
  const p=provider({requireActive:true,stalledToken:true}); await p.subscribe(); assert.equal(p.calls.writes,1);
});
