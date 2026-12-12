import assert from "node:assert/strict";
import test from "node:test";

import { buildAction, parseBuildId } from "./build-stamp";

test("a build id is a short hex string, nothing else", () => {
  assert.equal(parseBuildId({ id: "0123456789abcdef" }), "0123456789abcdef");
  assert.equal(parseBuildId({ id: "abc" }), undefined);
  assert.equal(parseBuildId({ id: "not-hex-value" }), undefined);
  assert.equal(parseBuildId({ id: 42 }), undefined);
  assert.equal(parseBuildId({}), undefined);
  assert.equal(parseBuildId(null), undefined);
  assert.equal(parseBuildId("0123456789abcdef"), undefined);
});

test("the same build does nothing, a new one reloads", () => {
  assert.equal(buildAction("aaaa1111", "aaaa1111", false), "none");
  assert.equal(buildAction("aaaa1111", "bbbb2222", false), "reload");
});

test("a missing id on either side never reloads", () => {
  assert.equal(buildAction(undefined, "bbbb2222", false), "none");
  assert.equal(buildAction("aaaa1111", undefined, false), "none");
  assert.equal(buildAction(undefined, undefined, false), "none");
});

test("unsent input outranks the reload", () => {
  assert.equal(buildAction("aaaa1111", "bbbb2222", true), "wait");
});
