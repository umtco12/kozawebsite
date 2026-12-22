import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

test("görsel işleme paketi güvenlik düzeltmesi içeren sharp sürümünü kullanır", async () => {
  const manifest = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  const lock = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));
  const [major, minor, patch] = lock.packages["node_modules/sharp"].version.split(".").map(Number);
  assert.ok(major > 0 || minor > 35 || (minor === 35 && patch >= 5), "sharp 0.35.5 altına düşmemeli");
  assert.match(manifest.dependencies.sharp, /0\.35\.[5-9]|0\.3[6-9]\./);
});

test("üretimdeki semver 7 kopyaları düzeltme içeren 7.8.6 veya daha yeni bir sürümdedir", async () => {
  const { packages } = JSON.parse(await readFile(new URL("../package-lock.json", import.meta.url), "utf8"));
  for (const [name, pkg] of Object.entries(packages)) {
    if (pkg.dev || !name.endsWith("/semver")) continue;
    const [major, minor, patch] = pkg.version.split(".").map(Number);
    if (major === 7) assert.ok(minor > 8 || (minor === 8 && patch >= 6), name + " " + pkg.version);
  }
});
