import assert from "node:assert/strict";
import test from "node:test";
import { activeArticleAt, syncArticleLocation } from "../app/haber/[slug]/article-url-model.mjs";

const articles = [
  { path: "/haber/ana-haber", title: "Ana haber", top: -900 },
  { path: "/haber/ikinci-haber", title: "İkinci haber", top: 250 },
  { path: "/haber/ucuncu-haber", title: "Üçüncü haber", top: 1450 },
];

test("kesintisiz okumada görünür haber adresi ileri ve geri kaydırmada değişir", () => {
  const location = { pathname: "/haber/ana-haber" };
  const document = { title: "Ana haber | Koza TV" };
  const browser = { location, document, innerHeight: 200 };
  const calls = [];
  const history = {
    state: { router: "korunmalı" },
    replaceState(state, _unused, path) { calls.push({ state, path }); location.pathname = path; },
  };

  browser.history = history;
  assert.equal(activeArticleAt(articles, 200)?.path, "/haber/ana-haber");
  assert.equal(syncArticleLocation(articles, browser), false);
  browser.innerHeight = 400;
  assert.equal(syncArticleLocation(articles, browser), true);
  assert.equal(location.pathname, "/haber/ikinci-haber");
  assert.equal(document.title, "İkinci haber | Koza TV");
  assert.deepEqual(calls, [{ state: history.state, path: "/haber/ikinci-haber" }]);
  assert.equal(syncArticleLocation(articles, browser), false, "Aynı haberde tekrar geçmiş yazılmamalı");
  browser.innerHeight = 1600;
  assert.equal(syncArticleLocation(articles, browser), true);
  assert.equal(location.pathname, "/haber/ucuncu-haber");
  browser.innerHeight = 400;
  assert.equal(syncArticleLocation([articles[0], { ...articles[1], top: 900 }, { ...articles[2], top: 2100 }], browser), true);
  assert.equal(location.pathname, "/haber/ana-haber", "Yukarı kaydırınca ilk haberin adresi geri gelmeli");
  assert.equal(document.title, "Ana haber | Koza TV");
});

test("boş ve geçersiz haber işaretleri adresi değiştirmez", () => {
  const location = { pathname: "/haber/ana-haber" };
  const document = { title: "Ana haber | Koza TV" };
  const history = { state: null, replaceState() { throw new Error("Geçersiz URL yazılmamalı"); } };
  const browser = { location, history, document, innerHeight: 300 };
  assert.equal(activeArticleAt([], 300), null);
  assert.equal(syncArticleLocation([], browser), false);
  assert.equal(syncArticleLocation([{ path: "https://example.com/", title: "Dış adres", top: 0 }], browser), false);
  assert.equal(syncArticleLocation([{ path: "/haber/taslak/alt-yol", title: "Geçersiz", top: 0 }], browser), false);
  assert.equal(location.pathname, "/haber/ana-haber");
  assert.equal(document.title, "Ana haber | Koza TV");
});


test("kartın ilk görünür pikseli adresi değiştirir, görünür ekranı terk edince önceki adres döner", () => {
  for (const visualViewport of [undefined, {offsetTop: 80, height: 480}]) {
    const browser = {
      innerHeight: 800, visualViewport,
      location: {pathname: articles[0].path},
      document: {title: "Ana haber | Koza TV"},
      history: {replaceState(_state, _unused, url) { browser.location.pathname = url; }},
    };
    const bottom = visualViewport ? 560 : 800;
    const sync = top => syncArticleLocation([articles[0], {...articles[1], top}], browser);
    assert.equal(sync(bottom + 1), false);
    assert.equal(sync(bottom), false);
    assert.equal(sync(bottom - 1), true);
    assert.equal(browser.location.pathname, articles[1].path);
    assert.equal(sync(bottom - 40), false);
    assert.equal(sync(bottom), true);
    assert.equal(browser.location.pathname, articles[0].path);
  }
});
