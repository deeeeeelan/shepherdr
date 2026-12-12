import {
  ChatPoller,
  fetchChatModels,
  mergeChatMessages,
  modelLabel,
  modelReference,
  sendChatPrompt,
  type ChatMessage,
  type ChatModel,
  type ChatTarget,
} from "./chat-model";
import { looksLikeHtml, renderMarkdown } from "./chat-markdown";

const resultsPreferenceKey = "shepherdr.chat.results";

function readResultsShown(): boolean {
  try {
    return window.localStorage.getItem(resultsPreferenceKey) === "shown";
  } catch {
    return false;
  }
}

function rememberResultsShown(shown: boolean): void {
  try {
    window.localStorage.setItem(resultsPreferenceKey, shown ? "shown" : "hidden");
  } catch {
    // A browser that refuses storage keeps the choice for this page only.
  }
}

interface ChatPageOptions {
  title: string;
  subtitle?: string;
  onHome(): void;
  onTerminal?(): void;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function action(text: string, run: () => void, className?: string): HTMLButtonElement {
  const node = element("button", className, text);
  node.type = "button";
  node.addEventListener("click", run);
  return node;
}

function timeOf(stamp: string): string {
  const at = new Date(stamp);
  if (Number.isNaN(at.getTime())) return "";
  return at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

// previewLine is the one line a collapsed block shows before it is opened.
function previewLine(text: string, limit = 72): string {
  const first = text.split("\n").find((line) => line.trim() !== "") ?? "";
  const trimmed = first.trim();
  return trimmed.length > limit ? `${trimmed.slice(0, limit)}…` : trimmed;
}

function argSummary(args: Record<string, unknown>): string {
  const preferred = ["command", "path", "file_path", "pattern", "url", "prompt"];
  for (const name of preferred) {
    const value = args[name];
    if (typeof value === "string" && value !== "") return previewLine(value, 60);
  }
  const first = Object.entries(args)[0];
  if (!first) return "";
  const [name, value] = first;
  return previewLine(`${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`, 60);
}

// folded builds a closed disclosure with a short summary line.
function folded(className: string, summary: string, document: Document): { details: HTMLDetailsElement; body: HTMLElement } {
  const details = document.createElement("details");
  details.className = className;
  const head = document.createElement("summary");
  head.textContent = summary;
  const body = document.createElement("div");
  body.className = "chat-fold-body";
  details.append(head, body);
  return { details, body };
}

// ChatPage renders one agent transcript as chat bubbles and offers a composer.
export class ChatPage {
  readonly paneID: string;
  readonly terminalID: string;
  readonly herdr: "tui" | "core";
  #host: HTMLElement;
  #list: HTMLElement;
  #status: HTMLElement;
  #messages: ChatMessage[] = [];
  #poller: ChatPoller | undefined;
  #renderedCount = 0;
  #pinned = true;
  #empty: HTMLElement;
  #composer: HTMLTextAreaElement | undefined;
  #send: HTMLButtonElement | undefined;
  #sendNote: HTMLElement | undefined;
  #modelAction: HTMLButtonElement | undefined;
  #resultsAction: HTMLButtonElement | undefined;
  #resultsShown = false;
  #toLatest: HTMLButtonElement | undefined;
  #unseen = 0;
  #modelSheet: HTMLElement | undefined;
  #target: ChatTarget;
  #agent: string | undefined;
  #model: string | undefined;
  #models: ChatModel[] | undefined;

  constructor(host: HTMLElement, target: ChatTarget, options: ChatPageOptions) {
    this.#host = host;
    this.#target = target;
    this.paneID = target.paneID;
    this.terminalID = target.terminalID;
    this.herdr = target.herdr === "core" ? "core" : "tui";
    const header = element("header", "terminal-header chat-header");
    const title = element("div", "terminal-title");
    const heading = element("h1", undefined, options.title);
    this.#status = element("span", "terminal-connection", "connecting");
    title.append(heading, this.#status);
    header.append(action("Home", options.onHome, "terminal-home"), title);
    this.#modelAction = action("model", () => void this.#openModels(), "chat-model-action");
    this.#modelAction.hidden = true;
    if (options.onTerminal) {
      header.append(action("Terminal", options.onTerminal, "chat-terminal-action"));
    }
    this.#list = element("div", "chat-list");
    this.#list.setAttribute("role", "log");
    this.#list.setAttribute("aria-live", "polite");
    this.#list.addEventListener("scroll", () => this.#updateLatestAction(), { passive: true });
    this.#empty = element("p", "chat-empty", "No messages yet.");
    this.#list.append(this.#empty);
    const surface = element("div", "chat-surface");
    if (options.subtitle) surface.append(element("p", "chat-subtitle", options.subtitle));
    surface.append(this.#list);
    this.#toLatest = action("", () => this.#scrollToLatest(), "chat-to-bottom");
    this.#toLatest.hidden = true;
    surface.append(this.#toLatest);
    const toolbar = element("div", "chat-toolbar");
    this.#resultsShown = readResultsShown();
    this.#resultsAction = action("", () => this.#toggleResults(), "chat-results-action");
    this.#updateResultsAction();
    toolbar.append(this.#modelAction, this.#resultsAction);
    surface.append(toolbar);
    surface.append(this.#mountComposer());
    host.className = this.#resultsShown ? "chat-screen" : "chat-screen chat-results-hidden";
    host.replaceChildren(header, surface);

    this.#poller = new ChatPoller({
      target,
      onStatus: (status) => { this.#status.textContent = status === "live" ? "live" : "waiting"; },
      onMessages: (incoming, poll) => {
        this.#messages = mergeChatMessages(this.#messages, incoming);
        if (poll.agent) this.#agent = poll.agent;
        if (this.#messages.length > 0) this.#empty.hidden = true;
        if (poll.reason && this.#messages.length === 0) {
          this.#empty.hidden = false;
          this.#empty.textContent = poll.reason === "no agent session"
            ? "This pane runs no agent with a readable session."
            : "This agent session is not readable yet.";
        }
        this.#renderNew();
      },
    });
    this.#poller.start();
    document.addEventListener("visibilitychange", this.#onVisibility);
  }

  #mountComposer(): HTMLElement {
    const form = element("form", "chat-composer");
    const field = element("textarea", "chat-input");
    field.rows = 1;
    field.placeholder = "Message the agent";
    field.setAttribute("aria-label", "Message the agent");
    field.addEventListener("input", () => {
      field.style.height = "auto";
      field.style.height = `${Math.min(field.scrollHeight, 160)}px`;
    });
    field.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.shiftKey) {
        event.preventDefault();
        void this.#submit();
      }
    });
    const send = element("button", "chat-send", "Send");
    send.type = "submit";
    const note = element("p", "chat-send-note", "");
    note.hidden = true;
    form.append(field, send, note);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.#submit();
    });
    this.#composer = field;
    this.#send = send;
    this.#sendNote = note;
    return form;
  }

  async #submit(): Promise<void> {
    const field = this.#composer;
    const send = this.#send;
    if (!field || !send) return;
    const text = field.value.trim();
    if (text === "" || send.disabled) return;
    send.disabled = true;
    if (this.#sendNote) this.#sendNote.hidden = true;
    const result = await sendChatPrompt(this.#target, text);
    send.disabled = false;
    if (result.ok) {
      field.value = "";
      field.style.height = "auto";
      this.#pinned = true;
      this.#poller?.pollNow();
      return;
    }
    if (this.#sendNote) {
      this.#sendNote.hidden = false;
      this.#sendNote.textContent = result.error ?? "Send failed.";
    }
  }

  // #openModels offers a model switch for a pi pane. pi switches on
  // "/model provider/id", which the composer path already delivers.
  async #openModels(): Promise<void> {
    if (this.#modelSheet) {
      this.#modelSheet.remove();
      this.#modelSheet = undefined;
      return;
    }
    const sheet = element("section", "chat-model-sheet");
    sheet.setAttribute("aria-label", "Switch model");
    const head = element("div", "chat-model-head");
    head.append(element("strong", undefined, "Switch model"));
    head.append(action("Close", () => { sheet.remove(); this.#modelSheet = undefined; }, "chat-model-close"));
    sheet.append(head);
    const list = element("div", "chat-model-list");
    list.append(element("p", "chat-model-note", "Loading models…"));
    sheet.append(list);
    this.#host.append(sheet);
    this.#modelSheet = sheet;

    if (this.#models === undefined) {
      const result = await fetchChatModels();
      this.#models = result.models;
      if (!result.ok && result.error) {
        list.replaceChildren(element("p", "chat-model-note", result.error));
        return;
      }
    }
    if (this.#models.length === 0) {
      list.replaceChildren(element("p", "chat-model-note", "pi lists no models."));
      return;
    }
    const nodes: HTMLElement[] = [];
    for (const model of this.#models) {
      const item = action(modelLabel(model), () => void this.#switchModel(model), "chat-model-item");
      if (model.id === this.#model) item.classList.add("chat-model-current");
      item.append(element("span", "chat-model-id", modelReference(model)));
      nodes.push(item);
    }
    list.replaceChildren(...nodes);
  }

  async #switchModel(model: ChatModel): Promise<void> {
    this.#modelSheet?.remove();
    this.#modelSheet = undefined;
    const result = await sendChatPrompt(this.#target, `/model ${modelReference(model)}`);
    if (!result.ok && this.#sendNote) {
      this.#sendNote.hidden = false;
      this.#sendNote.textContent = result.error ?? "Model switch failed.";
      return;
    }
    this.#model = model.id;
    this.#updateModelAction();
    this.#poller?.pollNow();
  }

  #toggleResults(): void {
    this.#resultsShown = !this.#resultsShown;
    rememberResultsShown(this.#resultsShown);
    this.#host.classList.toggle("chat-results-hidden", !this.#resultsShown);
    this.#updateResultsAction();
  }

  #updateResultsAction(): void {
    if (!this.#resultsAction) return;
    this.#resultsAction.textContent = this.#resultsShown ? "results: shown" : "results: hidden";
    this.#resultsAction.setAttribute("aria-label", this.#resultsShown ? "Hide tool results" : "Show tool results");
    this.#resultsAction.classList.toggle("chat-results-on", this.#resultsShown);
  }

  #updateModelAction(): void {
    if (!this.#modelAction) return;
    const pi = this.#agent === "pi";
    this.#modelAction.hidden = !pi;
    if (!pi) return;
    this.#modelAction.textContent = `model: ${this.#model ?? "unknown"}`;
    this.#modelAction.setAttribute("aria-label", `Model: ${this.#model ?? "unknown"}. Switch model.`);
  }

  #onVisibility = (): void => {
    if (!this.#poller) return;
    if (document.hidden) this.#poller.stop();
    else this.#poller.start();
  };

  updateTarget(title: string, subtitle?: string): void {
    const heading = this.#host.querySelector<HTMLElement>(".terminal-title h1");
    if (heading) heading.textContent = title;
    const note = this.#host.querySelector<HTMLElement>(".chat-subtitle");
    if (note && subtitle !== undefined) note.textContent = subtitle;
  }

  destroy(): void {
    this.#poller?.stop();
    this.#poller = undefined;
    document.removeEventListener("visibilitychange", this.#onVisibility);
    this.#modelSheet?.remove();
    this.#modelSheet = undefined;
    this.#list.replaceChildren();
    this.#host.replaceChildren();
  }

  #nearBottom(): boolean {
    const list = this.#list;
    return list.scrollHeight - list.scrollTop - list.clientHeight < 120;
  }

  #renderNew(): void {
    const follow = this.#nearBottom();
    for (; this.#renderedCount < this.#messages.length; this.#renderedCount += 1) {
      const message = this.#messages[this.#renderedCount];
      if (!message) continue;
      this.#list.append(this.#renderMessage(message));
      if (!follow && !this.#pinned) this.#unseen += 1;
    }
    const current = [...this.#messages].reverse().find((message) => message.role === "assistant" && message.model);
    if (current?.model) this.#model = current.model;
    this.#updateModelAction();
    if (follow || this.#pinned) {
      this.#list.scrollTop = this.#list.scrollHeight;
      this.#pinned = false;
      this.#unseen = 0;
    }
    this.#updateLatestAction();
  }

  // #updateLatestAction shows "latest" only when the newest message is out of
  // view, and counts what arrived while the reader was away.
  #updateLatestAction(): void {
    if (!this.#toLatest) return;
    const away = !this.#nearBottom();
    if (!away) this.#unseen = 0;
    this.#toLatest.hidden = !away;
    if (!away) return;
    this.#toLatest.textContent = this.#unseen > 0 ? `↓ ${this.#unseen} new` : "↓ latest";
    this.#toLatest.setAttribute("aria-label", this.#unseen > 0 ? `Jump to ${this.#unseen} new messages` : "Jump to the latest message");
  }

  #scrollToLatest(): void {
    this.#unseen = 0;
    this.#pinned = true;
    this.#list.scrollTo({ top: this.#list.scrollHeight, behavior: "smooth" });
    this.#updateLatestAction();
  }

  #renderMessage(message: ChatMessage): HTMLElement {
    const row = element("article", `chat-row chat-${message.role}`);
    const head = element("div", "chat-meta");
    head.append(element("span", "chat-role", message.role === "tool" ? "tool result" : message.role));
    const stamp = timeOf(message.at);
    if (stamp) head.append(element("span", "chat-time", stamp));
    if (message.model) head.append(element("span", "chat-model", message.model));
    if (message.cost !== undefined && message.cost > 0) {
      head.append(element("span", "chat-cost", `$${message.cost.toFixed(4)}`));
    }
    row.append(head);
    // A tool result is already a collapsed block; it needs no bubble around it.
    const body = element("div", message.role === "tool" ? "chat-body chat-body-plain" : "chat-body");
    for (const block of message.blocks) {
      switch (block.kind) {
        case "text": {
          if (message.role === "tool") {
            body.append(this.#foldedResult(block.text));
            break;
          }
          if (looksLikeHtml(block.text)) {
            body.append(this.#foldedHtml(block.text));
            break;
          }
          body.append(renderMarkdown(block.text, document));
          break;
        }
        case "thinking": {
          const thinking = folded("chat-thinking", `thinking · ${previewLine(block.text, 60)}`, document);
          thinking.body.append(element("pre", "chat-pre", block.text));
          body.append(thinking.details);
          break;
        }
        case "tool_call": {
          const summary = argSummary(block.args);
          const label = block.name || "tool";
          const call = folded("chat-tool", summary === "" ? label : `${label} · ${summary}`, document);
          call.body.append(element("pre", "chat-pre", JSON.stringify(block.args, null, 2)));
          body.append(call.details);
          break;
        }
        case "tool_result": {
          body.append(this.#foldedResult(block.text));
          break;
        }
        case "image": {
          const image = element("img", "chat-image");
          image.src = block.image;
          image.alt = "attachment";
          body.append(image);
          break;
        }
        default:
          break;
      }
    }
    if (body.childElementCount > 0) row.append(body);
    return row;
  }

  #foldedResult(text: string): HTMLElement {
    const foldedResult = folded("chat-result", `result · ${previewLine(text, 60)}`, document);
    foldedResult.body.append(element("pre", "chat-pre", text));
    return foldedResult.details;
  }

  // #foldedHtml previews a message that is markup, in a sandbox with no
  // scripts, no same-origin access, and no forms.
  #foldedHtml(text: string): HTMLElement {
    const foldedHtml = folded("chat-html", "HTML preview", document);
    const frame = element("iframe", "chat-frame");
    frame.setAttribute("sandbox", "");
    frame.setAttribute("referrerpolicy", "no-referrer");
    frame.setAttribute("title", "HTML preview");
    frame.srcdoc = text;
    foldedHtml.body.append(frame);
    const source = element("pre", "chat-pre", text);
    foldedHtml.body.append(source);
    return foldedHtml.details;
  }
}
