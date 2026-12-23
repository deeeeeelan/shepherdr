import assert from "node:assert/strict";
import test from "node:test";

import { multiSelectKeyPlan, parseAskQuestions, parsePromptButtons } from "./chat-buttons";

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

test("ask_user_question arguments become readable questions", () => {
  const questions = parseAskQuestions({
    questions: [
      {
        header: "Cadence",
        question: "When should the scan run?",
        multiSelect: true,
        options: [
          { label: "Hourly at :50", description: "9 scans/day." },
          { label: "Every 30 min" },
        ],
      },
    ],
  });
  assert.equal(questions.length, 1);
  assert.equal(questions[0]?.header, "Cadence");
  assert.equal(questions[0]?.multiSelect, true);
  assert.equal(questions[0]?.options.length, 2);
  assert.equal(questions[0]?.options[0]?.description, "9 scans/day.");
  assert.deepEqual(parseAskQuestions({}), []);
  assert.deepEqual(parseAskQuestions({ questions: [{ question: "x", options: [] }] }), []);
});

test("a multi-select plan picks each option then DONE", () => {
  assert.deepEqual(multiSelectKeyPlan(2, [1]), ["down", "enter", "down", "down", "enter"]);
  assert.deepEqual(multiSelectKeyPlan(2, [0, 1]), ["enter", "enter", "down", "enter"]);
  assert.deepEqual(multiSelectKeyPlan(3, [2]), [
    "down", "down", "enter",
    "down", "down", "down", "enter",
  ]);
});
