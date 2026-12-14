import assert from "node:assert/strict";
import test from "node:test";

import { chatHash, parseChatRoute } from "./chat-route";

test("a chat route carries an optional earlier conversation", () => {
  const live = parseChatRoute("#chat=w1%3Ap2&terminal_id=term_a&herdr=tui");
  assert.equal(live?.paneID, "w1:p2");
  assert.equal(live?.session, undefined);

  const history = parseChatRoute("#chat=w1%3Ap2&terminal_id=term_a&session=2026-12-11T18-00-00-000Z_a.jsonl&herdr=tui");
  assert.equal(history?.session, "2026-12-11T18-00-00-000Z_a.jsonl");
});

test("a session that looks like a path is refused", () => {
  assert.equal(parseChatRoute("#chat=w1&session=../secret.jsonl")?.session, undefined);
  assert.equal(parseChatRoute("#chat=w1&session=sub/a.jsonl")?.session, undefined);
  assert.equal(parseChatRoute("#chat=w1&session=notes.txt")?.session, undefined);
});

test("the hash keeps the session only when one is chosen", () => {
  assert.equal(chatHash("tui", "w1:p2", "term_a"), "chat=w1%3Ap2&terminal_id=term_a&herdr=tui");
  assert.equal(
    chatHash("tui", "w1:p2", "term_a", "a.jsonl"),
    "chat=w1%3Ap2&terminal_id=term_a&session=a.jsonl&herdr=tui",
  );
});
