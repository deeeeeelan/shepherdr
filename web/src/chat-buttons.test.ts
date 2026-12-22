import assert from "node:assert/strict";
import test from "node:test";

import { parsePromptButtons } from "./chat-buttons";

test("a single comment becomes one button and leaves the text", () => {
  const input = 'Done.\n\n<!-- telegram_button {"label":"✅ Works","prompt":"It works."} -->';
  const parsed = parsePromptButtons(input);
  assert.equal(parsed.text, "Done.");
  assert.deepEqual(parsed.rows, [[{ label: "✅ Works", prompt: "It works." }]]);
});

test("a matrix keeps rows and cells", () => {
  const input = 'Question?\n<!-- telegram_button [[{"label":"A","prompt":"a"}][{"label":"B","prompt":"b"}]] -->';
  const parsed = parsePromptButtons(input);
  assert.equal(parsed.rows.length, 2);
  assert.equal(parsed.rows[0]?.[0]?.label, "A");
  assert.equal(parsed.rows[1]?.[0]?.label, "B");
});

test("a fence payload also works and bad payloads vanish", () => {
  const fenced = 'Pick:\n```telegram_button\n[{"label":"Yes","prompt":"yes"},{"label":"No","prompt":"no"}]\n```\n';
  const parsed = parsePromptButtons(fenced);
  // A flat array is one button per row; a nested array is a row of cells.
  assert.deepEqual(parsed.rows.map((row) => row.map((b) => b.label)), [["Yes"], ["No"]]);
  assert.equal(parsed.text, "Pick:");
  const broken = parsePromptButtons('text <!-- telegram_button not json --> more');
  assert.equal(broken.rows.length, 0);
  assert.doesNotMatch(broken.text, /telegram_button/);
});
