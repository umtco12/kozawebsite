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
const source = await readFile(new URL("../app/admin/site-settings.tsx", import.meta.url), "utf8");
const component = ts.transpileModule(source, { compilerOptions: {
  module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
} }).outputText;
const programs = ["Sabah", "Öğle", "Akşam"].map((title, i) => ({
  time: ["07:00", "12:00", "18:00"][i], end: "", title, host: title + " sunucusu",
  days: "her-gun", image: "/media/" + i + ".jpg",
}));
const photo = { id: 9, publicUrl: "/media/yeni.webp", mimeType: "image/webp", originalName: "Yeni.webp", altText: "Sunucu" };

async function mount(t, { upload, canEdit = true } = {}) {
  const dom = new JSDOM("<main></main>", { url: "http://localhost/admin" });
  const { window } = dom;
  const previous = Object.fromEntries(["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, { window, document: window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const requests = [];
  const settings = { broadcastSchedule: JSON.stringify(programs) };
  const api = {};
  runInNewContext(component, {
    exports: api, window, FormData: window.FormData, AbortController, require: name => name.endsWith(".css") ? {} : require(name),
    async fetch(url, options = {}) {
      requests.push({ url, ...options });
      if (url === "/api/settings") return Response.json({ settings });
      if (url.startsWith("/api/media?")) return Response.json({ media: [photo] });
      assert.equal(url, "/api/media");
      assert.equal(options.method, "POST");
      return upload(options.body);
    },
  });
  const root = createRoot(window.document.querySelector("main"));
  t.after(async () => {
    await act(async () => root.unmount());
    window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  await act(async () => root.render(React.createElement(api.SiteSettingsPanel, { canEdit })));
  await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
  const rows = () => [...window.document.querySelectorAll(".schedule-row")];
  return {
    rows, requests, window, save: window.document.querySelector(".settings-save"),
    choose: async (index, file) => {
      const input = rows()[index].querySelector('input[type=file]');
      assert.ok(input, "Program satırında fotoğraf yükleme alanı bulunmalı");
      Object.defineProperty(input, "files", { configurable: true, value: [file] });
      await act(async () => input.dispatchEvent(new window.Event("change", { bubbles: true })));
    },
    file: (name = "Yeni.webp", type = "image/webp", bytes = 4) => new window.File([new Uint8Array(bytes)], name, { type }),
    remove: index => act(async () => rows()[index].querySelector(".schedule-remove").click()),
  };
}

test("fotoğraf yüklenirken önceki program silinse bile doğru satıra bağlanır ve yalnız kaydet ile yayımlanır", async t => {
  const pending = Promise.withResolvers();
  const ui = await mount(t, { upload: form => {
    assert.equal(form.get("file").name, "Yeni.WEBP");
    assert.equal(form.get("altText"), "Öğle sunucusu");
    return pending.promise;
  } });
  assert.match(ui.rows()[1].querySelector("input[type=file]").getAttribute("aria-label"), /Bilgisayardan yükle/);
  await ui.choose(1, ui.file("Yeni.WEBP", ""));
  assert.equal(ui.save.disabled, true);
  await ui.remove(0);
  await act(async () => pending.resolve(Response.json({ media: photo }, { status: 201 })));
  assert.equal(ui.save.disabled, false);
  assert.equal(ui.rows()[0].querySelector("img").getAttribute("src"), photo.publicUrl);
  assert.equal(ui.requests.some(({ method }) => method === "PATCH"), false);
  await act(async () => ui.save.click());
  const saved = JSON.parse(ui.requests.find(({ method }) => method === "PATCH").body);
  assert.deepEqual(saved.broadcastSchedule, [{ ...programs[1], image: photo.publicUrl }, programs[2]]);
});

test("yükleme yapılan program silinirse tamamlanan görsel yeni satıra taşınmaz", async t => {
  const pending = Promise.withResolvers();
  const ui = await mount(t, { upload: () => pending.promise });
  await ui.choose(0, ui.file());
  await ui.remove(0);
  await act(async () => pending.resolve(Response.json({ media: photo })));
  assert.equal(ui.rows()[0].querySelector("img").getAttribute("src"), programs[1].image);
  assert.equal(ui.save.disabled, false);
});

test("dosya sınırları, yetki reddi, bağlantı hatası ve tekrar deneme mevcut portreyi korur", async t => {
  let count = 0;
  const ui = await mount(t, { upload: () => {
    count++;
    if (count === 1) return Response.json({ error: "Yetkiniz yok." }, { status: 403 });
    if (count === 2) throw new TypeError("Failed to fetch");
    if (count === 3) return Response.json({ media: { ...photo, mimeType: "video/mp4", publicUrl: "/media/yanlis.mp4" } });
    return Response.json({ media: photo });
  } });
  for (const file of [ui.file("film.mp4", "video/mp4"), ui.file("adı.txt", ""), ui.file("boş.png", "image/png", 0), ui.file("büyük.png", "image/png", 12 * 1024 * 1024 + 1)]) {
    await ui.choose(0, file);
    assert.ok(ui.rows()[0].querySelector('[role=alert]').textContent);
  }
  assert.equal(count, 0);
  for (let i = 0; i < 3; i++) {
    await ui.choose(0, ui.file());
    assert.ok(ui.rows()[0].querySelector('[role=alert]').textContent);
    assert.equal(ui.rows()[0].querySelector("img").getAttribute("src"), programs[0].image);
    assert.equal(ui.save.disabled, false);
  }
  await ui.choose(0, ui.file());
  assert.equal(ui.rows()[0].querySelector("img").getAttribute("src"), photo.publicUrl);
});

test("salt okunur panel fotoğraf seçimi, yükleme ve kaydetme sunmaz", async t => {
  const ui = await mount(t, { canEdit: false });
  assert.equal(ui.rows().length, programs.length);
  assert.equal(ui.window.document.querySelector(".schedule-photo button, input[type=file], .settings-save"), null);
});

test("kütüphaneden seçme ve fotoğrafı kaldırma doğrudan yükleme ile birlikte çalışır", async t => {
  const ui = await mount(t);
  const row = ui.rows()[1];
  await act(async () => row.querySelector("[aria-expanded]").click());
  await act(async () => row.querySelector(".schedule-picker button").click());
  assert.equal(row.querySelector("img").getAttribute("src"), photo.publicUrl);
  await act(async () => row.querySelector("button.quiet").click());
  assert.equal(row.querySelector("img"), null);
});
