// Chat markdown renders the subset agents actually write: headings, lists,
// tables, quotes, fenced code, and inline marks. It builds DOM nodes, never
// HTML strings, so message text can never inject markup.

export function renderMarkdown(text: string, document: Document): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  let index = 0;
  let paragraph: string[] = [];

  const flushParagraph = (): void => {
    if (paragraph.length === 0) return;
    const node = document.createElement("p");
    node.className = "chat-text";
    appendInline(node, paragraph.join("\n"), document);
    fragment.append(node);
    paragraph = [];
  };

  while (index < lines.length) {
    const line = lines[index] ?? "";

    if (line.startsWith("```")) {
      flushParagraph();
      const language = line.slice(3).trim();
      const body: string[] = [];
      index += 1;
      while (index < lines.length && !(lines[index] ?? "").startsWith("```")) {
        body.push(lines[index] ?? "");
        index += 1;
      }
      index += 1;
      fragment.append(codeBlock(body.join("\n"), language, document));
      continue;
    }

    if (line.trim() === "") {
      flushParagraph();
      index += 1;
      continue;
    }

    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      const level = Math.min(6, heading[1].length);
      const node = document.createElement(`h${level}`);
      node.className = "chat-heading";
      appendInline(node, heading[2].trim(), document);
      fragment.append(node);
      index += 1;
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      flushParagraph();
      const rule = document.createElement("hr");
      rule.className = "chat-rule";
      fragment.append(rule);
      index += 1;
      continue;
    }

    if (/^\s*>/.test(line)) {
      flushParagraph();
      const quoted: string[] = [];
      while (index < lines.length && /^\s*>/.test(lines[index] ?? "")) {
        quoted.push((lines[index] ?? "").replace(/^\s*>\s?/, ""));
        index += 1;
      }
      const quote = document.createElement("blockquote");
      quote.className = "chat-quote";
      appendInline(quote, quoted.join("\n"), document);
      fragment.append(quote);
      continue;
    }

    if (isTableStart(lines, index)) {
      flushParagraph();
      const table = tableNode(lines, index, document);
      index = table.next;
      fragment.append(table.node);
      continue;
    }

    if (/^\s*([-*+]|\d+[.)])\s+/.test(line)) {
      flushParagraph();
      const list = listNode(lines, index, document);
      index = list.next;
      fragment.append(list.node);
      continue;
    }

    paragraph.push(line);
    index += 1;
  }
  flushParagraph();
  return fragment;
}

function codeBlock(body: string, language: string, document: Document): HTMLElement {
  const wrapper = document.createElement("div");
  wrapper.className = "chat-code-block";
  if (language !== "") {
    const label = document.createElement("span");
    label.className = "chat-code-language";
    label.textContent = language;
    wrapper.append(label);
  }
  const pre = document.createElement("pre");
  pre.className = "chat-code";
  pre.textContent = body;
  wrapper.append(pre);
  return wrapper;
}

function isTableStart(lines: readonly string[], index: number): boolean {
  const header = lines[index] ?? "";
  const separator = lines[index + 1] ?? "";
  if (!header.includes("|") || !separator.includes("|")) return false;
  return /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(separator) && separator.includes("-");
}

// splitRow splits a table row on pipes that are not inside an inline code span,
// so a cell holding `| --- |` stays one cell.
export function splitRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  const cells: string[] = [];
  let cell = "";
  let inCode = false;
  for (const character of trimmed) {
    if (character === "`") {
      inCode = !inCode;
      cell += character;
      continue;
    }
    if (character === "|" && !inCode) {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += character;
  }
  cells.push(cell.trim());
  return cells;
}

function tableNode(lines: readonly string[], index: number, document: Document): { node: HTMLElement; next: number } {
  const header = splitRow(lines[index] ?? "");
  const cells = (line: string): string[] => {
    const row = splitRow(line);
    // A short or overlong row still lines up with the header.
    while (row.length < header.length) row.push("");
    return row.slice(0, header.length);
  };

  const table = document.createElement("table");
  table.className = "chat-table";
  const head = document.createElement("thead");
  const headRow = document.createElement("tr");
  for (const value of header) {
    const cell = document.createElement("th");
    appendInline(cell, value, document);
    headRow.append(cell);
  }
  head.append(headRow);
  table.append(head);

  const body = document.createElement("tbody");
  let cursor = index + 2;
  while (cursor < lines.length && (lines[cursor] ?? "").includes("|") && (lines[cursor] ?? "").trim() !== "") {
    const row = document.createElement("tr");
    for (const value of cells(lines[cursor] ?? "")) {
      const cell = document.createElement("td");
      appendInline(cell, value, document);
      row.append(cell);
    }
    body.append(row);
    cursor += 1;
  }
  table.append(body);
  // Wide tables scroll sideways instead of squeezing columns into one letter
  // per line on a phone.
  const scroller = document.createElement("div");
  scroller.className = "chat-table-scroll";
  scroller.append(table);
  return { node: scroller, next: cursor };
}

function listNode(lines: readonly string[], index: number, document: Document): { node: HTMLElement; next: number } {
  const ordered = /^\s*\d+[.)]\s+/.test(lines[index] ?? "");
  const list = document.createElement(ordered ? "ol" : "ul");
  list.className = "chat-list-items";
  let cursor = index;
  const itemPattern = ordered ? /^\s*\d+[.)]\s+/ : /^\s*[-*+]\s+/;
  while (cursor < lines.length && itemPattern.test(lines[cursor] ?? "")) {
    const item = document.createElement("li");
    appendInline(item, (lines[cursor] ?? "").replace(itemPattern, ""), document);
    list.append(item);
    cursor += 1;
  }
  return { node: list, next: cursor };
}

const inlinePattern = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*|~~[^~]+~~|\[[^\]\n]+\]\([^)\s]+\))/g;

export function appendInline(node: HTMLElement, text: string, document: Document): void {
  let last = 0;
  for (const match of text.matchAll(inlinePattern)) {
    const index = match.index ?? 0;
    if (index > last) node.append(document.createTextNode(text.slice(last, index)));
    const token = match[0];
    if (token.startsWith("`")) {
      node.append(inlineNode("code", "chat-inline", token.slice(1, -1), document));
    } else if (token.startsWith("**")) {
      node.append(inlineNode("strong", undefined, token.slice(2, -2), document));
    } else if (token.startsWith("~~")) {
      node.append(inlineNode("del", undefined, token.slice(2, -2), document));
    } else if (token.startsWith("[")) {
      const link = linkNode(token, document);
      if (link) node.append(link);
      else node.append(document.createTextNode(token));
    } else {
      node.append(inlineNode("em", undefined, token.slice(1, -1), document));
    }
    last = index + token.length;
  }
  if (last < text.length) node.append(document.createTextNode(text.slice(last)));
}

function inlineNode(tag: string, className: string | undefined, text: string, document: Document): HTMLElement {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.textContent = text;
  return node;
}

function linkNode(token: string, document: Document): HTMLAnchorElement | undefined {
  const parsed = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
  if (!parsed) return undefined;
  const href = parsed[2];
  if (!/^https?:\/\//i.test(href) && !href.startsWith("/")) return undefined;
  const anchor = document.createElement("a");
  anchor.className = "chat-link";
  anchor.href = href;
  anchor.textContent = parsed[1];
  if (/^https?:\/\//i.test(href)) {
    anchor.target = "_blank";
    anchor.rel = "noreferrer noopener";
  }
  return anchor;
}

// looksLikeHtml reports a block that a browser could render: a document, a
// doctype, or a closed tag pair. Plain comparisons like "a < b" stay text.
export function looksLikeHtml(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed === "") return false;
  if (/^<!doctype html/i.test(trimmed)) return true;
  if (/^<(html|body|div|section|table|svg|iframe|form|figure|ul|ol|p)\b[^>]*>/i.test(trimmed)) return true;
  return false;
}
