import assert from "node:assert/strict";
import test from "node:test";

import type { ChatMessage } from "./chat-model";
import { latestModel, parseChatPoll } from "./chat-model";

function assistant(id: string, model: string): ChatMessage {
  return { id, role: "assistant", at: "2026-12-12T00:00:00Z", model, blocks: [{ kind: "text", text: "hi" }] };
}

function modelChange(id: string, model: string): ChatMessage {
  return { id, role: "system", at: "2026-12-12T00:00:01Z", blocks: [{ kind: "model", name: "deepseek", text: model }] };
}

test("model change events override the previous assistant model", () => {
  const messages = [assistant("a1", "deepseek-v4-pro"), modelChange("m1", "deepseek-flash")];
  assert.equal(latestModel(messages), "deepseek-flash");
});

test("a later assistant turn overrides an earlier model change", () => {
  const messages = [modelChange("m1", "deepseek-v4-pro"), assistant("a1", "deepseek-flash")];
  assert.equal(latestModel(messages), "deepseek-flash");
});

test("chat poll keeps model blocks so the header can follow a switch", () => {
  const poll = parseChatPoll({
    cursor: 10,
    messages: [
      { id: "m1", role: "system", at: "2026-12-12T00:00:01Z", blocks: [{ kind: "model", name: "deepseek", text: "deepseek-flash" }] },
    ],
  });
  assert.ok(poll);
  assert.deepEqual(poll.messages[0]?.blocks[0], { kind: "model", text: "deepseek-flash", name: "deepseek" });
});
