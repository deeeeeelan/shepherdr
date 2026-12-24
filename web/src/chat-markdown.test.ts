import assert from "node:assert/strict";
import test from "node:test";
import { Window } from "happy-dom";

import { looksLikeHtml, renderMarkdown, splitRow } from "./chat-markdown";

const window = new Window();
const document = window.document as unknown as Document;

function html(text: string): string {
  const host = document.createElement("div");
  host.append(renderMarkdown(text, document));
  return host.innerHTML;
}

test("headings, rules, and paragraphs become their own blocks", () => {
  const markup = html("# Title\n\nfirst line\nsecond line\n\n---\n");
  assert.match(markup, /<h1 class="chat-heading">Title<\/h1>/);
  assert.match(markup, /<p class="chat-text">first line\nsecond line<\/p>/);
  assert.match(markup, /<hr class="chat-rule">/);
});

test("fenced code keeps its language and body verbatim", () => {
  const markup = html("```sh\nls -la\nrm -rf /tmp/x\n```\n");
  assert.match(markup, /chat-code-language">sh</);
  assert.match(markup, /<pre class="chat-code">ls -la\nrm -rf \/tmp\/x<\/pre>/);
});

test("inline marks render as elements, not punctuation", () => {
  const markup = html("run `npm test` and **keep** the *plan* ~~old~~");
  assert.match(markup, /<code class="chat-inline">npm test<\/code>/);
  assert.match(markup, /<strong>keep<\/strong>/);
  assert.match(markup, /<em>plan<\/em>/);
  assert.match(markup, /<del>old<\/del>/);
});

test("unordered and ordered lists split into items", () => {
  const unordered = html("- one\n- two\n");
  assert.equal((unordered.match(/<li>/g) ?? []).length, 2);
  assert.match(unordered, /<ul class="chat-list-items">/);
  const ordered = html("1. first\n2. second\n");
  assert.match(ordered, /<ol class="chat-list-items">/);
  assert.equal((ordered.match(/<li>/g) ?? []).length, 2);
});

test("a pipe table becomes a real table with a header row", () => {
  const markup = html("| Branch | Commit |\n| --- | --- |\n| master | 4f0170d |\n| feat | 3a2a1de |\n");
  assert.match(markup, /<div class="chat-table-scroll"><table class="chat-table">/);
  assert.equal((markup.match(/<th>/g) ?? []).length, 2);
  assert.equal((markup.match(/<td>/g) ?? []).length, 4);
  assert.match(markup, /<td>3a2a1de<\/td>/);
});

test("blockquotes keep their text out of paragraphs", () => {
  const markup = html("> quoted line\n> second line\n");
  assert.match(markup, /<blockquote class="chat-quote">quoted line\nsecond line<\/blockquote>/);
});

test("links open away from the page and unsafe schemes stay text", () => {
  const safe = html("see [docs](https://example.com/a)");
  assert.match(safe, /<a class="chat-link" href="https:\/\/example.com\/a" target="_blank" rel="noreferrer noopener">docs<\/a>/);
  const unsafe = html("[click](javascript:alert(1))");
  assert.doesNotMatch(unsafe, /<a /);
  assert.match(unsafe, /javascript:alert\(1\)/);
});

test("message text is never parsed as HTML", () => {
  const markup = html('<img src=x onerror="alert(1)"> and <b>bold</b>');
  assert.doesNotMatch(markup, /<img/);
  assert.doesNotMatch(markup, /<b>/);
  assert.match(markup, /&lt;img src=x/);
});

test("looksLikeHtml accepts markup and refuses comparisons", () => {
  assert.equal(looksLikeHtml("<!doctype html><html></html>"), true);
  assert.equal(looksLikeHtml("<div class=\"x\">hi</div>"), true);
  assert.equal(looksLikeHtml("<table><tr><td>a</td></tr></table>"), true);
  assert.equal(looksLikeHtml("if a < b and c > d"), false);
  assert.equal(looksLikeHtml("plain words"), false);
  assert.equal(looksLikeHtml(""), false);
});

test("a pipe inside inline code does not split a cell", () => {
  assert.deepEqual(splitRow("| a | `b | c` | d |"), ["a", "`b | c`", "d"]);
  const markup = html("| col | note |\n| --- | --- |\n| x | raw `| --- |` pipes |\n");
  const bodyCells = markup.match(/<tbody>[\s\S]*<\/tbody>/)?.[0] ?? "";
  assert.equal((bodyCells.match(/<td>/g) ?? []).length, 2);
  assert.match(bodyCells, /<code class="chat-inline">\| --- \|<\/code>/);
});

test("a row shorter than the header is padded to the header width", () => {
  const markup = html("| a | b | c |\n| --- | --- | --- |\n| only |\n");
  const bodyCells = markup.match(/<tbody>[\s\S]*<\/tbody>/)?.[0] ?? "";
  assert.equal((bodyCells.match(/<td>/g) ?? []).length, 3);
});
