import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import ts from "typescript";
import { defaultSettings, settingFields } from "../db/settings-model.mjs";

const require = createRequire(import.meta.url);
async function mount(t, fetch) {
  const { window } = new JSDOM("<main></main>", { url: "https://koza.test/admin" });
  const { document } = window;
  const originals = ["window", "document", "IS_REACT_ACT_ENVIRONMENT"].map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]);
  Object.assign(globalThis, { window, document, IS_REACT_ACT_ENVIRONMENT: true });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.scrollTo = () => {};
  const { createRoot } = await import("react-dom/client");
  const root = createRoot(document.querySelector("main"));
  function load(path) {
    const source = readFileSync(new URL(path, import.meta.url), "utf8");
    const { outputText } = ts.transpileModule(source, { compilerOptions: {
      module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022,
    } });
    const exports = {};
    runInNewContext(outputText, {
      exports, document, window, fetch, AbortController, structuredClone,
      requestAnimationFrame: callback => setTimeout(callback, 0),
      require(name) {
        if (name.endsWith(".css")) return {};
        if (name.endsWith("/imprint-model")) return load("../db/imprint-model.ts");
        if (name.endsWith("/imprint-view")) return load("../app/imprint-view.tsx");
        return require(name);
      },
    });
    return exports;
  }
  t.after(async () => {
    await act(async () => root.unmount());
    window.close();
    for (const [key, original] of originals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    }
  });
  const render = async (component, props) => {
    await act(async () => root.render(React.createElement(component, props)));
    await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
  };
  const click = async selector => {
    const button = document.querySelector(selector);
    assert.ok(button, selector);
    await act(async () => button.click());
    await act(async () => new Promise(resolve => setTimeout(resolve, 5)));
  };
  return { document, render, load, click };
}

test("İletişim, sosyal medya, yayın ve ölçüm formları yalnız seçilen grubu kaydeder", async t => {
  const updates = [];
  const settings = defaultSettings();
  const ui = await mount(t, async (url, options) => {
    assert.equal(url, "/api/settings");
    if (options.method === "PATCH") updates.push(JSON.parse(options.body));
    return Response.json({ settings, fields: settingFields.filter(field => !field.key.startsWith("googleAdSense")) });
  });
  const { SiteSettingsPanel } = ui.load("../app/admin/site-settings.tsx");
  for (const groupId of ["iletisim", "sosyal", "yayin", "google", "akis"]) {
    await ui.render(SiteSettingsPanel, { key: groupId, canEdit: true, groupId });
    await ui.click(".settings-save");
    const keys = Object.keys(updates.at(-1));
    assert.ok(keys.length);
    assert.deepEqual(keys, groupId === "akis" ? ["broadcastSchedule"]
      : settingFields.filter(field => field.group === groupId && !field.key.startsWith("googleAdSense")).map(field => field.key));
    assert.equal(!!ui.document.querySelector(".schedule-editor"), groupId === "akis");
  }
});

test("Künye düzenleyicisi boş alanı odaklar, önizlemeyi yayımlamaz ve kayıt hatasında sırayı korur", async t => {
  let dirty = false;
  let writes = 0;
  const ui = await mount(t, async (url, options) => {
    assert.equal(url, "/api/kunye");
    if (options.method === "PATCH") {
      writes++;
      if (writes === 1) throw new Error("Bağlantı kesildi");
      return Response.json({ ...JSON.parse(options.body), version: "2" });
    }
    return Response.json({ imprint: ui.load("../db/imprint-model.ts").readImprint(defaultSettings()), version: "1" });
  });
  const { ImprintEditor } = ui.load("../app/admin/imprint-editor.tsx");
  await ui.render(ImprintEditor, { canEdit: true, onDirtyChange: value => { dirty = value; } });
  await ui.click(".imprint-edit .imprint-add");
  await ui.click(".imprint-publish");
  assert.match(ui.document.activeElement.id, /row-\d+-label$/);
  assert.match(ui.document.querySelector("[role=alert]").textContent, /alanın adını/);
  ui.document.defaultView.confirm = () => true;
  await ui.click(".imprint-fields:not([hidden]) .imprint-remove");
  await ui.click('[aria-label="1. bölümü aşağı taşı"]');
  assert.equal(dirty, true);
  await ui.click(".imprint-actions [aria-pressed]");
  assert.equal(ui.document.querySelector(".imprint-contact h2").textContent, "KOZATV COM.TR KÜNYE Bilgileri");
  assert.equal(writes, 0);
  await ui.click(".imprint-publish");
  assert.ok(ui.document.querySelector("[role=alert]"));
  assert.equal(dirty, true);
  await ui.click(".imprint-publish");
  assert.equal(writes, 2);
  assert.equal(dirty, false);
  assert.equal(ui.document.querySelector(".imprint-contact h2").textContent, "KOZATV COM.TR KÜNYE Bilgileri");
  await ui.render(ImprintEditor, { key: "viewer", canEdit: false, onDirtyChange: () => {} });
  assert.equal(ui.document.querySelectorAll(".imprint-contact").length, 2);
  assert.equal(ui.document.querySelector(".imprint-editor button"), null);
});
