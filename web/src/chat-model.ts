import type { Herdr } from "./home-model";

// ChatBlock mirrors internal/chat Block. The discriminant is the wire `kind`.
export type ChatBlock =
  | { kind: "text"; text: string }
  | { kind: "thinking"; text: string }
  | { kind: "tool_call"; name: string; args: Record<string, unknown> }
  | { kind: "tool_result"; text: string }
  | { kind: "image"; image: string }
  | { kind: "compaction"; text: string }
  | { kind: "model"; text: string; name?: string };

export type ChatRole = "user" | "assistant" | "tool" | "system";

export interface ChatMessage {
  id: string;
  role: ChatRole;
  at: string;
  cost?: number;
  model?: string;
  blocks: ChatBlock[];
}

export interface ChatPoll {
  agent?: string;
  cursor: number;
  start: number;
  hasMore: boolean;
  // session is the file on screen; live is false for an earlier conversation.
  session?: string;
  title?: string;
  live: boolean;
  compacting?: boolean;
  messages: ChatMessage[];
  reason?: string;
}

export interface ChatTarget {
  herdr: Herdr | "unknown";
  paneID: string;
  terminalID: string;
  session?: string;
}

const pollInterval = 2000;

export function chatRequestURL(target: ChatTarget, after: number, before?: number, limit?: number): string {
  const parameters = new URLSearchParams({
    herdr: target.herdr === "core" ? "core" : "tui",
    pane: target.paneID,
    terminal: target.terminalID,
  });
  if (before !== undefined) parameters.set("before", String(before));
  else parameters.set("after", String(after));
  if (limit !== undefined) parameters.set("limit", String(limit));
  if (target.session !== undefined) parameters.set("session", target.session);
  return `/api/chat?${parameters.toString()}`;
}

// chatPageRequest asks for one page. A page with before walks backwards, so a
// long transcript opens with its tail and fills in as the reader scrolls up.
export async function fetchChatPage(target: ChatTarget, options: { before?: number; after?: number; limit?: number } = {}): Promise<ChatPoll | undefined> {
  try {
    const response = await fetch(chatRequestURL(target, options.after ?? 0, options.before, options.limit), {
      headers: { accept: "application/json" },
      credentials: "same-origin",
    });
    if (!response.ok) return undefined;
    return parseChatPoll(await response.json());
  } catch {
    return undefined;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseBlocks(value: unknown): ChatBlock[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const blocks: ChatBlock[] = [];
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.kind !== "string") return undefined;
    switch (raw.kind) {
      case "text":
        if (typeof raw.text === "string") blocks.push({ kind: "text", text: raw.text });
        break;
      case "thinking":
        if (typeof raw.text === "string") blocks.push({ kind: "thinking", text: raw.text });
        break;
      case "tool_call": {
        const name = typeof raw.name === "string" ? raw.name : "";
        const args = isRecord(raw.args) ? raw.args : {};
        blocks.push({ kind: "tool_call", name, args });
        break;
      }
      case "tool_result":
        if (typeof raw.text === "string") blocks.push({ kind: "tool_result", text: raw.text });
        break;
      case "image":
        if (typeof raw.image === "string") blocks.push({ kind: "image", image: raw.image });
        break;
      case "compaction":
        if (typeof raw.text === "string") blocks.push({ kind: "compaction", text: raw.text });
        break;
      case "model":
        if (typeof raw.text === "string") {
          const block: ChatBlock = typeof raw.name === "string"
            ? { kind: "model", text: raw.text, name: raw.name }
            : { kind: "model", text: raw.text };
          blocks.push(block);
        }
        break;
      default:
        break;
    }
  }
  return blocks;
}

function parseMessage(value: unknown): ChatMessage | undefined {
  if (!isRecord(value)) return undefined;
  const { id, role, at } = value;
  if (typeof id !== "string" || typeof at !== "string") return undefined;
  if (role !== "user" && role !== "assistant" && role !== "tool" && role !== "system") return undefined;
  const blocks = parseBlocks(value.blocks);
  if (blocks === undefined) return undefined;
  const message: ChatMessage = { id, role, at, blocks };
  if (typeof value.cost === "number") message.cost = value.cost;
  if (typeof value.model === "string") message.model = value.model;
  return message;
}

// parseChatPoll validates one poll. Transports are the boundary: everything
// past this point is trusted shape.
export function parseChatPoll(value: unknown): ChatPoll | undefined {
  if (!isRecord(value) || typeof value.cursor !== "number" || !Array.isArray(value.messages)) return undefined;
  const messages: ChatMessage[] = [];
  for (const raw of value.messages) {
    const message = parseMessage(raw);
    if (message) messages.push(message);
  }
  const poll: ChatPoll = {
    cursor: value.cursor,
    messages,
    start: typeof value.start === "number" ? value.start : 0,
    hasMore: value.has_more === true,
    live: value.live !== false,
  };
  if (value.compacting === true) poll.compacting = true;
  if (typeof value.agent === "string") poll.agent = value.agent;
  if (typeof value.session === "string") poll.session = value.session;
  if (typeof value.title === "string") poll.title = value.title;
  if (typeof value.reason === "string") poll.reason = value.reason;
  return poll;
}

export function mergeChatMessages(current: readonly ChatMessage[], incoming: readonly ChatMessage[]): ChatMessage[] {
  if (incoming.length === 0) return current as ChatMessage[];
  const seen = new Set(current.map((message) => message.id));
  const merged = [...current];
  for (const message of incoming) {
    if (seen.has(message.id)) continue;
    seen.add(message.id);
    merged.push(message);
  }
  return merged;
}

export interface ChatModel {
  provider: string;
  id: string;
  name?: string;
}

export interface ChatModelsResult {
  ok: boolean;
  models: ChatModel[];
  error?: string;
}

function parseModel(value: unknown): ChatModel | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.provider !== "string" || typeof value.id !== "string") return undefined;
  const model: ChatModel = { provider: value.provider, id: value.id };
  if (typeof value.name === "string") model.name = value.name;
  return model;
}

export async function fetchChatModels(): Promise<ChatModelsResult> {
  try {
    const response = await fetch("/api/chat/models", {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return { ok: false, models: [], error: "Model list unavailable." };
    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.models)) return { ok: false, models: [], error: "Model list unreadable." };
    const models: ChatModel[] = [];
    for (const entry of body.models) {
      const model = parseModel(entry);
      if (model) models.push(model);
    }
    return { ok: true, models };
  } catch {
    return { ok: false, models: [], error: "Model list unavailable: offline." };
  }
}

// latestModel reads the model the session is on now. A model_change event or
// an assistant turn both carry it; the newest in transcript order wins.
export function latestModel(messages: readonly ChatMessage[]): string | undefined {
  let model: string | undefined;
  for (const message of messages) {
    if (message.role === "assistant" && message.model) model = message.model;
    for (const block of message.blocks) {
      if (block.kind === "model" && block.text !== "") model = block.text;
    }
  }
  return model;
}

export function modelLabel(model: ChatModel): string {
  return model.name ?? model.id;
}

export function modelReference(model: ChatModel): string {
  return `${model.provider}/${model.id}`;
}

export interface ChatSendResult {
  ok: boolean;
  error?: string;
}

// sendChatPrompt submits text to the agent in a pane. Herdr delivers it; the
// browser sends no keystrokes.
export async function sendChatPrompt(target: ChatTarget, text: string): Promise<ChatSendResult> {
  try {
    const response = await fetch("/api/chat/send", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        herdr: target.herdr === "core" ? "core" : "tui",
        pane: target.paneID,
        text,
      }),
    });
    if (response.ok) return { ok: true };
    let message = "Send failed.";
    try {
      const body: unknown = await response.json();
      if (isRecord(body) && typeof body.error === "string") message = body.error;
    } catch {
      // Keep the generic message.
    }
    return { ok: false, error: message };
  } catch {
    return { ok: false, error: "Send failed: offline." };
  }
}

export interface ChatPollerOptions {
  target: ChatTarget;
  onMessages(messages: ChatMessage[], poll: ChatPoll): void;
  onStatus(status: "live" | "waiting" | "signed-out"): void;
}

// ChatPoller owns the poll loop and cursor. Polling survives the background tab
// freeze that drops the terminal WebSocket.
export class ChatPoller {
  #options: ChatPollerOptions;
  #cursor = 0;
  #initialCursor: number | undefined;
  #timer: number | undefined;
  #stopped = true;
  #inFlight = false;

  constructor(options: ChatPollerOptions) {
    this.#options = options;
  }

  start(from?: number): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    if (from !== undefined) this.#cursor = from;
    void this.#poll();
  }

  stop(): void {
    this.#stopped = true;
    if (this.#timer !== undefined) window.clearTimeout(this.#timer);
    this.#timer = undefined;
  }

  get cursor(): number {
    return this.#cursor;
  }

  // pollNow asks for the next batch without waiting for the interval.
  pollNow(): void {
    if (this.#stopped) return;
    if (this.#timer !== undefined) window.clearTimeout(this.#timer);
    this.#timer = undefined;
    void this.#poll();
  }

  async #poll(): Promise<void> {
    if (this.#stopped || this.#inFlight) return;
    this.#inFlight = true;
    try {
      const response = await fetch(chatRequestURL(this.#options.target, this.#cursor), {
        headers: { accept: "application/json" },
        credentials: "same-origin",
      });
      if (!response.ok) {
        this.#options.onStatus("waiting");
        return;
      }
      // Behind Access an expired session answers with HTML or a redirect.
      if (!(response.headers.get("content-type") ?? "").includes("application/json")) {
        this.#options.onStatus("signed-out");
        return;
      }
      const poll = parseChatPoll(await response.json());
      if (!poll) {
        this.#options.onStatus("waiting");
        return;
      }
      this.#cursor = poll.cursor;
      this.#options.onStatus("live");
      this.#options.onMessages(poll.messages, poll);
    } catch {
      this.#options.onStatus("waiting");
    } finally {
      this.#inFlight = false;
      this.#schedule();
    }
  }

  #schedule(): void {
    if (this.#stopped) return;
    this.#timer = window.setTimeout(() => void this.#poll(), pollInterval);
  }
}

export interface PiSession {
  file: string;
  title?: string;
  started?: string;
  updated?: string;
  messages: number;
  model?: string;
  cost: number;
  live?: boolean;
}

export interface PiSessions {
  cwd: string;
  live?: string;
  sessions: PiSession[];
}

export async function fetchPiSessions(target: ChatTarget): Promise<PiSessions | undefined> {
  const parameters = new URLSearchParams({
    herdr: target.herdr === "core" ? "core" : "tui",
    pane: target.paneID,
    terminal: target.terminalID,
  });
  try {
    const response = await fetch(`/api/pi/sessions?${parameters.toString()}`, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return undefined;
    const body: unknown = await response.json();
    if (!isRecord(body) || !Array.isArray(body.sessions)) return undefined;
    const sessions: PiSession[] = [];
    for (const raw of body.sessions) {
      if (!isRecord(raw) || typeof raw.file !== "string") continue;
      const session: PiSession = {
        file: raw.file,
        messages: numberOrValue(raw.messages),
        cost: numberOrValue(raw.cost),
      };
      if (typeof raw.title === "string") session.title = raw.title;
      if (typeof raw.started === "string") session.started = raw.started;
      if (typeof raw.updated === "string") session.updated = raw.updated;
      if (typeof raw.model === "string") session.model = raw.model;
      if (raw.live === true) session.live = true;
      sessions.push(session);
    }
    return {
      cwd: typeof body.cwd === "string" ? body.cwd : "",
      ...(typeof body.live === "string" ? { live: body.live } : {}),
      sessions,
    };
  } catch {
    return undefined;
  }
}

function numberOrValue(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}
