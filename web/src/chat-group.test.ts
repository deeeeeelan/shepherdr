import assert from "node:assert/strict";
import test from "node:test";

import type { ChatBlock, ChatMessage } from "./chat-model";
import { groupMessages, latestWorkLine, workSteps } from "./chat-group";

function message(id: string, role: ChatMessage["role"], blocks: ChatBlock[]): ChatMessage {
  return { id, role, at: "2026-12-12T00:00:00Z", blocks };
}

const text = (value: string): ChatBlock => ({ kind: "text", text: value });
const thinking = (value: string): ChatBlock => ({ kind: "thinking", text: value });
const call = (name: string): ChatBlock => ({ kind: "tool_call", name, args: {} });

test("a person's message stays its own group", () => {
  const groups = groupMessages([message("u1", "user", [text("hello")])]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0]?.kind, "message");
});

test("work folds together and the closing text becomes the reply", () => {
  const groups = groupMessages([
    message("u1", "user", [text("investigate")]),
    message("a1", "assistant", [thinking("look first"), call("bash")]),
    message("t1", "tool", [text("output")]),
    message("a2", "assistant", [call("read")]),
    message("a3", "assistant", [text("Found it.")]),
  ]);
  assert.equal(groups.length, 2);
  const turn = groups[1];
  assert.equal(turn?.kind, "turn");
  if (turn?.kind !== "turn") return;
  assert.equal(turn.reply?.id, "a3");
  assert.equal(turn.key, "a3", "a turn is named by its newest message");
  assert.deepEqual(turn.work.map((m) => m.id), ["a1", "t1", "a2"]);
  assert.equal(workSteps(turn), 2);
});

test("a turn still working keeps everything as work", () => {
  const groups = groupMessages([
    message("u1", "user", [text("go")]),
    message("a1", "assistant", [thinking("plan")]),
    message("a2", "assistant", [call("bash")]),
  ]);
  const turn = groups[1];
  if (turn?.kind !== "turn") return assert.fail("expected a turn");
  assert.equal(turn.reply, undefined);
  assert.deepEqual(turn.work.map((m) => m.id), ["a1", "a2"]);
});

test("thinking and text in one message still reads as a reply", () => {
  const groups = groupMessages([
    message("u1", "user", [text("hi")]),
    message("a1", "assistant", [thinking("short"), text("Done.")]),
  ]);
  const turn = groups[1];
  if (turn?.kind !== "turn") return assert.fail("expected a turn");
  assert.equal(turn.reply?.id, "a1");
  assert.equal(turn.work.length, 0);
});

test("the closed fold names the last thing the agent did", () => {
  const groups = groupMessages([
    message("a1", "assistant", [thinking("one"), call("bash")]),
    message("a2", "assistant", [thinking("two")]),
  ]);
  const turn = groups[0];
  if (turn?.kind !== "turn") return assert.fail("expected a turn");
  assert.equal(latestWorkLine(turn), "thinking");
});
