import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// Installability on Android Chrome needs a manifest with a name, a standalone
// display, a start URL, and 192 and 512 icons.
test("the web manifest keeps what installability needs", () => {
  const manifest = JSON.parse(readFileSync(new URL("./manifest.webmanifest", import.meta.url), "utf8")) as {
    name: string;
    short_name: string;
    start_url: string;
    scope: string;
    display: string;
    icons: Array<{ src: string; sizes: string; purpose?: string }>;
  };
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "/");
  assert.equal(manifest.scope, "/");
  assert.ok(manifest.name.length > 0 && manifest.short_name.length > 0);
  const sizes = new Set(manifest.icons.map((icon) => icon.sizes));
  assert.ok(sizes.has("192x192"), "missing 192 icon");
  assert.ok(sizes.has("512x512"), "missing 512 icon");
  assert.ok(manifest.icons.some((icon) => icon.purpose === "maskable"), "missing maskable icon");
  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith("/"), `icon ${icon.src} must be same-origin`);
  }
});

test("the service worker answers fetch so the app is installable, and skips navigations", () => {
  const worker = readFileSync(new URL("./service-worker.js", import.meta.url), "utf8");
  assert.match(worker, /addEventListener\("fetch"/);
  assert.match(worker, /request\.mode === "navigate"\) return/);
});
