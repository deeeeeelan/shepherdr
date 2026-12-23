// Telegram buttons ride inside assistant text as hidden commands:
//   <!-- telegram_button {"label":"...","prompt":"..."} -->
//   <!-- telegram_button [{...}{...}] -->
//   ```telegram_button
//   [...]
//   ```
// The chat view renders them as tappable buttons that send the prompt, and keeps
// the commands out of the visible text.

export interface PromptButton {
  label: string;
  prompt: string;
}

interface ParsedButtons {
  text: string;
  rows: PromptButton[][];
}

const commentPattern = /<!--\s*telegram_button\s+([\s\S]*?)\s*-->/g;
const fencePattern = /(^|\n)[ \t]*(```+|~~~+)[ \t]*telegram_button[ \t]*\r?\n([\s\S]*?)\2[ \t]*(?:\n|$)/g;

function toButton(value: unknown): PromptButton | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (typeof record.label !== "string" || typeof record.prompt !== "string") return undefined;
  if (record.label.trim() === "" || record.prompt.trim() === "") return undefined;
  return { label: record.label, prompt: record.prompt };
}

function toRows(payload: unknown): PromptButton[][] {
  const single = toButton(payload);
  if (single) return [[single]];
  if (!Array.isArray(payload)) return [];
  const rows: PromptButton[][] = [];
  for (const entry of payload) {
    const row: PromptButton[] = [];
    if (Array.isArray(entry)) {
      for (const cell of entry) {
        const button = toButton(cell);
        if (button) row.push(button);
      }
    } else {
      const button = toButton(entry);
      if (button) row.push(button);
    }
    if (row.length > 0) rows.push(row);
  }
  return rows;
}

function parsePayload(raw: string): PromptButton[][] {
  const trimmed = raw.trim();
  if (trimmed === "") return [];
  try {
    return toRows(JSON.parse(trimmed));
  } catch {
    // Buttons written as a bare matrix of objects can need a comma between them.
    try {
      return toRows(JSON.parse(trimmed.replace(/}\s*{/g, "},{").replace(/\]\s*\[/g, "],[")));
    } catch {
      return [];
    }
  }
}

export function parsePromptButtons(input: string): ParsedButtons {
  const rows: PromptButton[][] = [];
  let text = input.replace(commentPattern, (_match, payload: string) => {
    rows.push(...parsePayload(payload));
    return "";
  });
  text = text.replace(fencePattern, (_match, _prefix, _fence, payload: string) => {
    rows.push(...parsePayload(payload));
    return "";
  });
  return { text: text.replace(/\n{3,}/g, "\n\n").trim(), rows };
}

export interface AskOption {
  label: string;
  description?: string;
}

export interface AskQuestion {
  question: string;
  header?: string;
  multiSelect: boolean;
  options: AskOption[];
}

// parseAskQuestions reads the ask_user_question tool arguments, so the chat can
// show the question as a card instead of a JSON dump.
export function parseAskQuestions(args: Record<string, unknown>): AskQuestion[] {
  const raw = args.questions;
  if (!Array.isArray(raw)) return [];
  const questions: AskQuestion[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) continue;
    const record = entry as Record<string, unknown>;
    if (typeof record.question !== "string" || record.question.trim() === "") continue;
    const options: AskOption[] = [];
    if (Array.isArray(record.options)) {
      for (const option of record.options) {
        if (typeof option !== "object" || option === null || Array.isArray(option)) continue;
        const fields = option as Record<string, unknown>;
        if (typeof fields.label !== "string" || fields.label.trim() === "") continue;
        options.push({
          label: fields.label,
          ...(typeof fields.description === "string" && fields.description !== "" ? { description: fields.description } : {}),
        });
      }
    }
    if (options.length === 0) continue;
    const question: AskQuestion = {
      question: record.question,
      multiSelect: record.multiSelect === true,
      options,
    };
    if (typeof record.header === "string" && record.header !== "") question.header = record.header;
    questions.push(question);
  }
  return questions;
}
