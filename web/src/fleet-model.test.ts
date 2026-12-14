import assert from "node:assert/strict";
import test from "node:test";

import { attentionRank, contextLevel, fleetBadge, needsAttention, parseFleet, sortFleet, stalledText } from "./fleet-model";

const payload = {
  herdr: "tui",
  cards: [
    {
      pane: "w1:p2",
      terminal: "term_a",
      workspace: "w1",
      herdr: "tui",
      agent: "pi",
      status: "working",
      model: "deepseek-flash",
      provider: "deepseek",
      context_used: 464977,
      context_limit: 1000000,
      context_percent: 46.5,
      cost_turn: 0.003345708,
      last_event: "2026-12-13T18:43:37Z",
    },
    {
      pane: "w2:p2",
      terminal: "term_b",
      workspace: "w2",
      herdr: "tui",
      status: "idle",
      context_used: 0,
      context_limit: 0,
      context_percent: 0,
      cost_turn: 0,
      stalled_seconds: 420,
    },
  ],
};

test("a fleet payload becomes a map keyed by pane", () => {
  const fleet = parseFleet(payload);
  assert.equal(fleet.size, 2);
  assert.equal(fleet.get("w1:p2")?.model, "deepseek-flash");
  assert.equal(fleet.get("w1:p2")?.contextUsed, 464977);
});

test("rows survive a partial or broken card", () => {
  const fleet = parseFleet({ cards: [payload.cards[0], { status: "idle" }, "nonsense", null] });
  assert.equal(fleet.size, 1);
  assert.equal(parseFleet({}).size, 0);
  assert.equal(parseFleet(null).size, 0);
});

test("a badge stays one short line", () => {
  const fleet = parseFleet(payload);
  assert.equal(fleetBadge(fleet.get("w1:p2")), "ctx 47% · $0.003");
  assert.equal(fleetBadge(fleet.get("w2:p2")), "");
  assert.equal(fleetBadge(undefined), "");
});

test("context level marks the thresholds the console acts on", () => {
  const base = parseFleet(payload).get("w1:p2");
  assert.ok(base);
  assert.equal(contextLevel({ ...base, contextPercent: 10 }), "ok");
  assert.equal(contextLevel({ ...base, contextPercent: 70 }), "warn");
  assert.equal(contextLevel({ ...base, contextPercent: 85 }), "full");
  assert.equal(contextLevel({ ...base, contextLimit: 0 }), "none");
  assert.equal(contextLevel(undefined), "none");
});

test("a quiet agent says how long", () => {
  const fleet = parseFleet(payload);
  assert.equal(stalledText(fleet.get("w2:p2")), "quiet 7m");
  assert.equal(stalledText(fleet.get("w1:p2")), "");
});

test("the fleet sorts what needs a person first", () => {
  const cards = [
    { pane: "w4", status: "idle", contextLimit: 0 },
    { pane: "w3", status: "working", contextLimit: 0 },
    { pane: "w2", status: "blocked", contextLimit: 0 },
    { pane: "w1", status: "working", contextLimit: 0, stalledSeconds: 300 },
    { pane: "w5", status: "done", contextLimit: 0 },
  ].map((card) => ({
    terminal: "", workspace: card.pane, herdr: "tui", contextUsed: 0, contextPercent: 0, costTurn: 0, ...card,
  }));
  assert.deepEqual(sortFleet(cards).map((card) => card.pane), ["w2", "w1", "w3", "w5", "w4"]);
  assert.equal(needsAttention(cards), 2);
  assert.equal(attentionRank(cards[2]), 0);
  assert.equal(attentionRank(cards[3]), 1);
});
