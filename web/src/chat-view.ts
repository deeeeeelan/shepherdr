import { ChatPoller, mergeChatMessages, sendChatPrompt, type ChatMessage, type ChatTarget } from "./chat-model";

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

function argSummary(args: Record<string, unknown>): string {
  const preferred = ["command", "path", "file_path", "pattern", "url", "prompt"];
  for (const name of preferred) {
    const value = args[name];
    if (typeof value === "string" && value !== "") return value;
  }
  const first = Object.entries(args)[0];
  if (!first) return "";
  const [name, value] = first;
  return `${name}: ${typeof value === "string" ? value : JSON.stringify(value)}`;
}

// renderText turns one message body into nodes: fenced code becomes a block,
// inline code and bold become inline marks, and blank lines split paragraphs.
function renderText(text: string): DocumentFragment {
  const fragment = document.createDocumentFragment();
  const chunks = text.split(/```/);
  chunks.forEach((chunk, index) => {
    if (index % 2 === 1) {
      const newline = chunk.indexOf("\n");
      const body = newline === -1 ? chunk : chunk.slice(newline + 1);
      fragment.append(element("pre", "chat-code", body.replace(/\n$/, "")));
      return;
    }
    for (const paragraph of chunk.split(/\n{2,}/)) {
      const trimmed = paragraph.trim();
      if (trimmed === "") continue;
      const node = element("p", "chat-text");
      appendInline(node, trimmed);
      fragment.append(node);
    }
  });
  return fragment;
}

const inlinePattern = /(`[^`]+`|\*\*[^*]+\*\*)/g;

function appendInline(node: HTMLElement, text: string): void {
  let last = 0;
  for (const match of text.matchAll(inlinePattern)) {
    const index = match.index ?? 0;
    if (index > last) node.append(document.createTextNode(text.slice(last, index)));
    const token = match[0];
    if (token.startsWith("`")) node.append(element("code", "chat-inline", token.slice(1, -1)));
    else node.append(element("strong", undefined, token.slice(2, -2)));
    last = index + token.length;
  }
  if (last < text.length) node.append(document.createTextNode(text.slice(last)));
}

// ChatPage renders one agent transcript as chat bubbles. It reads, it does not
// send: the composer stays on the terminal page for now.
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
  #target: ChatTarget;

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
    if (options.onTerminal) {
      header.append(action("Terminal", options.onTerminal, "chat-terminal-action"));
    }
    this.#list = element("div", "chat-list");
    this.#list.setAttribute("role", "log");
    this.#list.setAttribute("aria-live", "polite");
    this.#empty = element("p", "chat-empty", "No messages yet.");
    this.#list.append(this.#empty);
    const surface = element("div", "chat-surface");
    if (options.subtitle) surface.append(element("p", "chat-subtitle", options.subtitle));
    surface.append(this.#list);
    surface.append(this.#mountComposer());
    host.className = "chat-screen";
    host.replaceChildren(header, surface);

    this.#poller = new ChatPoller({
      target,
      onStatus: (status) => { this.#status.textContent = status === "live" ? "live" : "waiting"; },
      onMessages: (incoming, poll) => {
        this.#messages = mergeChatMessages(this.#messages, incoming);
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
    this.#composer = undefined;
    this.#send = undefined;
    this.#sendNote = undefined;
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
      if (message) this.#list.append(this.#renderMessage(message));
    }
    if (follow || this.#pinned) {
      this.#list.scrollTop = this.#list.scrollHeight;
      this.#pinned = false;
    }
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
    const body = element("div", "chat-body");
    for (const block of message.blocks) {
      switch (block.kind) {
        case "text":
          body.append(renderText(block.text));
          break;
        case "thinking": {
          const details = element("details", "chat-thinking");
          details.append(element("summary", undefined, "thinking"));
          details.append(element("pre", "chat-pre", block.text));
          body.append(details);
          break;
        }
        case "tool_call": {
          const card = element("div", "chat-tool");
          const label = element("div", "chat-tool-name", block.name || "tool");
          card.append(label);
          const summary = argSummary(block.args);
          if (summary) card.append(element("pre", "chat-pre", summary));
          const details = element("details", "chat-tool-args");
          details.append(element("summary", undefined, "arguments"));
          details.append(element("pre", "chat-pre", JSON.stringify(block.args, null, 2)));
          card.append(details);
          body.append(card);
          break;
        }
        case "tool_result": {
          const details = element("details", "chat-result");
          details.append(element("summary", undefined, "result"));
          details.append(element("pre", "chat-pre", block.text));
          body.append(details);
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
}
