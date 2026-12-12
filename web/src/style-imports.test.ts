import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// style.css carries the shared tokens. Dropping a leading @import silently
// unstyled the terminal reader and the key bar, so the list is pinned here.
const expectedImports = [
  '@import "@xterm/xterm/css/xterm.css";',
  '@import "./terminal-reader.css";',
  '@import "./terminal-keys.css";',
];

test("style.css keeps its imported stylesheets", () => {
  const css = readFileSync(new URL("./style.css", import.meta.url), "utf8");
  const head = css.slice(0, css.indexOf(":root"));
  for (const line of expectedImports) {
    assert.ok(head.includes(line), `style.css lost ${line}`);
  }
  assert.ok(
    head.trim().split("\n").every((line) => line.startsWith("@import") || line.trim() === ""),
    "style.css has rules before its imports",
  );
});

test("the imported stylesheets define the reader and key layout", () => {
  const reader = readFileSync(new URL("./terminal-reader.css", import.meta.url), "utf8");
  const keys = readFileSync(new URL("./terminal-keys.css", import.meta.url), "utf8");
  assert.match(reader, /\.reader-output\b/);
  assert.match(keys, /\.keys-grid\b/);
});
