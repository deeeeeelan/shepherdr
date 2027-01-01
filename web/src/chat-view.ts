import {
  ChatPoller,
  fetchChatModels,
  fetchChatPage,
  fetchPiSessions,
  latestModel,
  mergeChatMessages,
  modelLabel,
  modelReference,
  sendChatPrompt,
  type ChatMessage,
  type ChatModel,
  type ChatTarget,
} from "./chat-model";
import { groupMessages, latestWorkLine, workSteps, type ChatGroup } from "./chat-group";
import { multiSelectKeyPlan, parseAskQuestions, parsePromptButtons, type AskQuestion, type PromptButton } from "./chat-buttons";
import { contextLevel, fetchFleet, type FleetCard } from "./fleet-model";
import { looksLikeHtml, renderMarkdown } from "./chat-markdown";

const verbosePreferenceKey = "shepherdr.chat.verbose";
const legacyResultsPreferenceKey = "shepherdr.chat.results";
const pageSize = 80;

function readVerboseShown(): boolean {
  try {
    const stored = window.localStorage.getItem(verbosePreferenceKey);
    if (stored !== null) return stored === "shown";
    // A browser that chose under the old name keeps its choice.
    return window.localStorage.getItem(legacyResultsPreferenceKey) === "shown";
  } catch {
    return false;
  }
}

function rememberVerboseShown(shown: boolean): void {
  try {
    window.localStorage.setItem(verbosePreferenceKey, shown ? "shown" : "hidden");
  } catch {
    // A browser that refuses storage keeps the choice for this page only.
  }
}

interface TurnNodes {
  kind: "turn";
  container: HTMLElement;
  work?: HTMLDetailsElement;
  workBody?: HTMLElement;
  summary?: HTMLElement;
  reply?: HTMLElement;
  replyId?: string;
  workIds: string[];
  expanded: boolean;
  label: string;
}

interface MessageNodes {
  kind: "message";
  container: HTMLElement;
}

interface ChatPageOptions {
  title: string;
  subtitle?: string;
  onHome(): void;
  onTerminal?(): void;
  // onTheme cycles auto, light and dark. themeLabel names the current choice.
  onTheme?(): void;
  themeLabel?(): string;
  // onPickSession opens another pi conversation for this pane, or the live one
  // when file is undefined.
  onPickSession?(file: string | undefined): void;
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
  #compactAction: HTMLButtonElement | undefined;
  #contextAction: HTMLButtonElement | undefined;
  #contextTimer: number | undefined;
  #conversationAction: HTMLButtonElement | undefined;
  #attachAction: HTMLButtonElement | undefined;
  #attachInput: HTMLInputElement | undefined;
  #pendingFiles: File[] = [];
  #pendingStrip: HTMLElement | undefined;
  #pendingUrls: string[] = [];
  #questionProgress = new Map<string, number>();
  #multiPicks = new Map<string, Set<number>>();
  #workspaceID: string | undefined;
  #activity: HTMLElement | undefined;
  #thinking: HTMLElement | undefined;
  #compacting: HTMLElement | undefined;
  #pendingModel: string | undefined;
  #stop: HTMLButtonElement | undefined;
  #working = false;
  #compactingNow = false;
  #activityText: HTMLElement | undefined;
  #conversationTitle: HTMLElement | undefined;
  #conversationTag: HTMLElement | undefined;
  #sessionSheet: HTMLElement | undefined;
  #live = true;
  #onPickSession: ((file: string | undefined) => void) | undefined;
  #onTerminal: (() => void) | undefined;
  #loading: HTMLElement | undefined;
  #start = 0;
  #hasMore = true;
  #loadingEarlier = false;
  #messageNodes = new Map<string, HTMLElement>();
  // A turn is identified by every message it contains, so a turn that grows a
  // step or gains older messages keeps the same node instead of a new one.
  #turnsByMessage = new Map<string, TurnNodes>();
  #allTurns = new Set<TurnNodes>();
  #openFolds = new Set<string>();
  #unseen = 0;
  #modelSheet: HTMLElement | undefined;
  #target: ChatTarget;
  #agent: string | undefined;
  #model: string | undefined;
  #models: ChatModel[] | undefined;

  constructor(host: HTMLElement, target: ChatTarget, options: ChatPageOptions) {
    this.#host = host;
    this.#target = target;
    this.#onPickSession = options.onPickSession;
    this.#onTerminal = options.onTerminal;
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
    this.#list.addEventListener("scroll", () => {
      this.#updateLatestAction();
      if (this.#list.scrollTop < 240) void this.#loadEarlier();
    }, { passive: true });
    this.#empty = element("p", "chat-empty", "No messages yet.");
    this.#list.append(this.#empty);
    // Gemini-style live marker: three bouncing dots and a shimmering label at
    // the tail of the conversation while the agent works.
    const thinking = element("div", "chat-thinking-live");
    const dots = element("span", "chat-thinking-dots");
    dots.append(element("span", "chat-thinking-dot"), element("span", "chat-thinking-dot"), element("span", "chat-thinking-dot"));
    thinking.append(dots, element("span", "chat-thinking-label", "Thinking"));
    thinking.setAttribute("role", "status");
    thinking.setAttribute("aria-live", "polite");
    this.#thinking = thinking;
    this.#list.append(thinking);
    // Compaction progress: pi writes its compaction entry only when the work
    // ends, so a server-side terminal check drives this live marker.
    const compacting = element("div", "chat-compacting-live");
    compacting.append(element("span", "chat-compacting-spinner"), element("span", "chat-compacting-label", "Compacting context…"));
    compacting.setAttribute("role", "status");
    compacting.setAttribute("aria-live", "polite");
    this.#compacting = compacting;
    this.#list.append(compacting);
    const surface = element("div", "chat-surface");
    const bar = element("button", "chat-conversation-bar");
    bar.type = "button";
    bar.setAttribute("aria-label", "Switch pi conversation");
    const barTitle = element("span", "chat-conversation-title", "Conversation");
    const activity = element("span", "chat-activity");
    activity.append(element("span", "chat-activity-dot"), element("span", "chat-activity-text", "working"));
    const barTag = element("span", "chat-conversation-tag", "live");
    const barChevron = element("span", "chat-conversation-chevron", "▾");
    barChevron.setAttribute("aria-hidden", "true");
    bar.append(barTitle, activity, barTag, barChevron);
    this.#activity = activity;
    this.#activityText = activity.querySelector<HTMLElement>(".chat-activity-text") ?? undefined;
    this.#setActivity(options.subtitle);
    bar.addEventListener("click", () => void this.#toggleSessions());
    this.#conversationAction = bar;
    this.#conversationTitle = barTitle;
    this.#conversationTag = barTag;
    surface.append(bar);
    if (options.subtitle) surface.append(element("p", "chat-subtitle", options.subtitle));
    this.#loading = element("div", "chat-loading");
    this.#loading.hidden = true;
    this.#loading.setAttribute("role", "status");
    this.#loading.setAttribute("aria-live", "polite");
    this.#loading.append(element("span", "chat-loading-dot"), element("span", "chat-loading-dot"), element("span", "chat-loading-dot"), element("span", "chat-loading-text", "loading"));
    surface.append(this.#loading, this.#list);
    this.#toLatest = action("", () => this.#scrollToLatest(), "chat-to-bottom");
    this.#toLatest.hidden = true;
    surface.append(this.#toLatest);
    const toolbar = element("div", "chat-toolbar");
    this.#resultsShown = readVerboseShown();
    this.#resultsAction = action("", () => this.#toggleResults(), "chat-results-action");
    this.#updateResultsAction();
    // The context chip carries compact: one control, one meaning.
    this.#contextAction = action("ctx", () => void this.#compact(), "chat-context-action");
    this.#contextAction.hidden = true;
    toolbar.append(this.#modelAction, this.#contextAction, this.#resultsAction);
    if (options.onTheme) {
      const theme = action(options.themeLabel?.() ?? "theme", () => {
        options.onTheme?.();
        theme.textContent = options.themeLabel?.() ?? "theme";
      }, "chat-theme-action");
      toolbar.append(theme);
    }
    surface.append(toolbar);
    surface.append(this.#mountComposer());
    host.className = this.#resultsShown ? "chat-screen" : "chat-screen chat-results-hidden";
    host.replaceChildren(header, surface);

    this.#poller = new ChatPoller({
      target,
      onStatus: (status) => {
        this.#status.textContent = status === "live" ? "live" : status === "signed-out" ? "sign in again" : "waiting";
        if (status === "signed-out") this.#showSignIn();
      },
      onMessages: (incoming, poll) => {
        if (poll.agent) this.#agent = poll.agent;
        this.#setLive(poll.live);
        this.#setCompacting(poll.compacting === true);
        if (this.#conversationTitle) {
          this.#conversationTitle.textContent = poll.title && poll.title !== "" ? poll.title : poll.session ?? "Conversation";
        }
        const confirmsModel = incoming.some((message) =>
          message.blocks.some((block) => block.kind === "model") ||
          (message.role === "assistant" && message.model !== undefined),
        );
        if (confirmsModel) this.#pendingModel = undefined;
        this.#messages = mergeChatMessages(this.#messages, incoming);
        this.#showEmpty(poll);
        this.#renderNew();
      },
    });
    void this.#loadTail();
    void this.#refreshContext();
    this.#contextTimer = window.setInterval(() => {
      if (document.visibilityState === "visible") void this.#refreshContext();
    }, 10_000);
    document.addEventListener("visibilitychange", this.#onVisibility);
  }

  // #loadTail opens a transcript at its newest page, so a long conversation with
  // images does not load or render at once.
  async #loadTail(): Promise<void> {
    if (this.#loading) this.#loading.hidden = false;
    const page = await fetchChatPage(this.#target, { limit: pageSize });
    if (this.#loading) this.#loading.hidden = true;
    if (!page) {
      this.#status.textContent = "waiting";
      return;
    }
    if (page.agent) this.#agent = page.agent;
    this.#setCompacting(page.compacting === true);
    this.#messages = page.messages;
    this.#start = page.start;
    this.#hasMore = page.hasMore;
    this.#showEmpty(page);
    this.#pinned = true;
    this.#renderNew();
    this.#poller?.start(page.cursor);
  }

  // #showSignIn offers the one action that helps once Access ended the session.
  #showSignIn(): void {
    if (this.#host.querySelector(".chat-sign-in")) return;
    const notice = element("div", "chat-sign-in");
    notice.append(element("span", undefined, "Session ended."));
    const reload = action("Sign in", () => window.location.reload(), "chat-sign-in-action");
    notice.append(reload);
    this.#host.append(notice);
  }

  #showEmpty(poll: { reason?: string }): void {
    if (this.#messages.length > 0) {
      this.#empty.hidden = true;
      return;
    }
    this.#empty.hidden = false;
    this.#empty.textContent = poll.reason === "no agent session"
      ? "This pane runs no agent with a readable session."
      : poll.reason === undefined
        ? "No messages yet."
        : "This agent session is not readable yet.";
  }

  // #loadEarlier pulls the page above the oldest message and holds the reader's
  // place in the transcript.
  async #loadEarlier(): Promise<void> {
    if (this.#loadingEarlier || !this.#hasMore || this.#start <= 0) return;
    this.#loadingEarlier = true;
    if (this.#loading) this.#loading.hidden = false;
    const before = this.#start;
    const page = await fetchChatPage(this.#target, { before, limit: pageSize });
    if (!page) {
      this.#loadingEarlier = false;
      if (this.#loading) this.#loading.hidden = true;
      return;
    }
    const heightBefore = this.#list.scrollHeight;
    const unseenBefore = this.#unseen;
    const topBefore = this.#list.scrollTop;
    this.#messages = mergeChatMessages(page.messages, this.#messages);
    this.#start = page.start;
    this.#hasMore = page.hasMore;
    this.#renderNew();
    // Older messages are already read, and they push the reader down by exactly
    // their height.
    this.#unseen = unseenBefore;
    this.#list.scrollTop = topBefore + (this.#list.scrollHeight - heightBefore);
    this.#loadingEarlier = false;
    if (this.#loading) this.#loading.hidden = true;
    this.#updateLatestAction();
  }

  #mountComposer(): HTMLElement {
    const form = element("form", "chat-composer");
    const strip = element("div", "chat-attachments");
    strip.hidden = true;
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
    const attachInput = element("input", "chat-attach-input");
    attachInput.type = "file";
    attachInput.multiple = true;
    attachInput.hidden = true;
    attachInput.addEventListener("change", () => {
      const files = Array.from(attachInput.files ?? []);
      attachInput.value = "";
      if (files.length > 0) {
        this.#pendingFiles.push(...files);
        this.#renderPending();
      }
    });
    const attach = action("📎", () => attachInput.click(), "chat-attach");
    attach.setAttribute("aria-label", "Attach files");
    attach.title = "Attach files";
    if (this.herdr === "core") attach.hidden = true;
    const send = element("button", "chat-send", "Send");
    send.type = "submit";
    const stop = action("Stop", () => void this.#stopWorking(), "chat-stop");
    stop.setAttribute("aria-label", "Stop the agent");
    stop.title = "Stop the agent (Escape)";
    stop.hidden = true;
    this.#stop = stop;
    const row = element("div", "chat-composer-row");
    row.append(attach, attachInput, field, send, stop);
    const note = element("p", "chat-send-note", "");
    note.hidden = true;
    form.append(strip, row, note);
    this.#pendingStrip = strip;
    this.#attachAction = attach;
    this.#attachInput = attachInput;
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.#submit();
    });
    this.#composer = field;
    this.#send = send;
    this.#sendNote = note;
    this.#updateStop();
    return form;
  }

  // #renderPending shows staged files above the composer, each with a remove
  // control. They wait for Send so a description can be typed with them.
  #renderPending(): void {
    const strip = this.#pendingStrip;
    if (!strip) return;
    for (const url of this.#pendingUrls) URL.revokeObjectURL(url);
    this.#pendingUrls = [];
    if (this.#pendingFiles.length === 0) {
      strip.hidden = true;
      strip.replaceChildren();
      return;
    }
    strip.hidden = false;
    const cards = this.#pendingFiles.map((file, index) => {
      const card = element("div", "chat-pending");
      if (file.type.startsWith("image/")) {
        const url = URL.createObjectURL(file);
        this.#pendingUrls.push(url);
        const image = element("img", "chat-pending-thumb");
        image.src = url;
        image.alt = file.name;
        card.append(image);
      } else {
        card.append(element("span", "chat-pending-file", file.type.startsWith("image/") ? file.name : `📄 ${file.name}`));
      }
      card.title = file.name;
      const remove = action("×", () => {
        this.#pendingFiles.splice(index, 1);
        this.#renderPending();
      }, "chat-pending-remove");
      remove.setAttribute("aria-label", `Remove ${file.name}`);
      card.append(remove);
      return card;
    });
    strip.replaceChildren(...cards);
  }

  #clearPending(): void {
    this.#pendingFiles = [];
    this.#renderPending();
  }

  async #submit(): Promise<void> {
    const field = this.#composer;
    const send = this.#send;
    if (!field || !send) return;
    const text = field.value.trim();
    if (send.disabled) return;
    if (this.#pendingFiles.length > 0) {
      await this.#sendFiles([...this.#pendingFiles]);
      return;
    }
    if (text === "") return;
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
    this.#pendingModel = model.id;
    this.#updateModelAction();
    this.#poller?.pollNow();
  }

  #toggleResults(): void {
    this.#resultsShown = !this.#resultsShown;
    rememberVerboseShown(this.#resultsShown);
    this.#host.classList.toggle("chat-results-hidden", !this.#resultsShown);
    this.#updateResultsAction();
  }

  #updateResultsAction(): void {
    if (!this.#resultsAction) return;
    this.#resultsAction.textContent = "verbose";
    this.#resultsAction.setAttribute("aria-label", this.#resultsShown ? "Verbose on. Hide tool results and images." : "Verbose off. Show tool results and images.");
    this.#resultsAction.setAttribute("aria-pressed", this.#resultsShown ? "true" : "false");
    this.#resultsAction.classList.toggle("chat-results-on", this.#resultsShown);
  }

  // #compact asks pi to summarize older context, through the same send path.
  async #compact(): Promise<void> {
    const result = await sendChatPrompt(this.#target, "/compact");
    if (!result.ok && this.#sendNote) {
      this.#sendNote.hidden = false;
      this.#sendNote.textContent = result.error ?? "Compact failed.";
    }
  }

  #updateModelAction(): void {
    const pi = this.#agent === "pi";
    if (!this.#modelAction) return;
    this.#modelAction.hidden = !pi;
    if (!pi) return;
    this.#modelAction.textContent = this.#model ?? "model";
    this.#modelAction.setAttribute("aria-label", `Model: ${this.#model ?? "unknown"}. Switch model.`);
  }

  // #sendFiles stages picked files and delivers their paths to the pi agent as
  // a prompt, the same delivery the composer uses.
  async #sendFiles(files: File[]): Promise<void> {
    if (!this.#live) return;
    if (this.#workspaceID === undefined) {
      const fleet = await fetchFleet();
      this.#workspaceID = fleet?.get(this.paneID)?.workspace;
    }
    const note = this.#sendNote;
    if (this.#workspaceID === undefined) {
      if (note) {
        note.hidden = false;
        note.textContent = "Files need a recognized agent with a workspace.";
      }
      return;
    }
    const text = this.#composer?.value.trim() ?? "";
    const envelope = JSON.stringify({
      files: files.map((file) => ({ name: file.name, size: file.size })),
      pane_id: this.paneID,
      takeover: false,
      terminal_id: this.terminalID,
      text,
      workspace_id: this.#workspaceID,
    });
    if (note) note.hidden = true;
    if (this.#attachAction) this.#attachAction.disabled = true;
    try {
      const response = await fetch(`/api/chat/files?herdr=${this.herdr === "core" ? "core" : "tui"}`, {
        method: "POST",
        body: new Blob([envelope, "\n", ...files]),
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json", "Content-Type": "application/octet-stream" },
      });
      let message = "Files were not sent.";
      let result = "not_sent";
      try {
        const body: unknown = await response.json();
        if (typeof body === "object" && body !== null) {
          const record = body as Record<string, unknown>;
          if (typeof record.message === "string") message = record.message;
          if (typeof record.result === "string") result = record.result;
        }
      } catch {
        // Keep the generic message.
      }
      if (response.ok && result === "forwarded") {
        if (this.#composer) {
          this.#composer.value = "";
          this.#composer.style.height = "auto";
        }
        this.#clearPending();
        this.#pinned = true;
        this.#poller?.pollNow();
      } else if (note) {
        note.hidden = false;
        note.textContent = message;
      }
    } catch {
      if (note) {
        note.hidden = false;
        note.textContent = "Files were not sent: offline.";
      }
    } finally {
      if (this.#attachAction) this.#attachAction.disabled = false;
      if (this.#attachInput) this.#attachInput.value = "";
    }
  }

  // #setLive turns the composer off while reading an earlier conversation:
  // sending would otherwise write into the live session this page no longer shows.
  #setLive(live: boolean): void {
    if (live === this.#live) return;
    this.#live = live;
    if (this.#composer) {
      this.#composer.disabled = !live;
      this.#composer.placeholder = live ? "Message the agent" : "Viewing an earlier conversation";
    }
    if (this.#send) this.#send.disabled = !live;
    this.#updateStop();
    if (this.#attachAction) this.#attachAction.hidden = !live || this.herdr === "core";
    if (this.#pendingStrip && !live) this.#pendingStrip.hidden = true;
    else if (this.#pendingStrip && this.#pendingFiles.length > 0) this.#pendingStrip.hidden = false;
    if (this.#conversationTag) this.#conversationTag.textContent = live ? "live" : "history";
    if (this.#conversationAction) this.#conversationAction.classList.toggle("chat-conversation-history", !live);
    if (!live) {
      if (this.#modelAction) this.#modelAction.hidden = true;
      if (this.#contextAction) this.#contextAction.hidden = true;
    } else {
      this.#updateModelAction();
    }
  }

  // #toggleSessions offers pi's conversations for this pane's working directory.
  async #toggleSessions(): Promise<void> {
    if (this.#sessionSheet) {
      this.#sessionSheet.remove();
      this.#sessionSheet = undefined;
      return;
    }
    if (!this.#onPickSession) return;
    const sheet = element("section", "chat-model-sheet chat-session-sheet");
    sheet.setAttribute("aria-label", "Switch conversation");
    const head = element("div", "chat-model-head");
    head.append(element("strong", undefined, "Conversations"));
    head.append(action("Close", () => { sheet.remove(); this.#sessionSheet = undefined; }, "chat-model-close"));
    sheet.append(head);
    const list = element("div", "chat-model-list");
    list.append(element("p", "chat-model-note", "Loading conversations…"));
    sheet.append(list);
    this.#host.append(sheet);
    this.#sessionSheet = sheet;

    const listing = await fetchPiSessions(this.#target);
    if (!listing) {
      list.replaceChildren(element("p", "chat-model-note", "Conversations unavailable."));
      return;
    }
    if (listing.sessions.length === 0) {
      list.replaceChildren(element("p", "chat-model-note", "No conversations for this path."));
      return;
    }
    const nodes: HTMLElement[] = [];
    const create = action("＋ New conversation", () => void this.#newConversation(), "chat-model-item chat-session-new");
    if (!this.#live) {
      create.disabled = true;
      create.append(element("span", "chat-model-id", "return to the live conversation first"));
    } else {
      create.append(element("span", "chat-model-id", "starts a fresh pi session"));
    }
    nodes.push(create);
    for (const entry of listing.sessions) {
      const title = entry.title && entry.title !== "" ? entry.title : entry.file;
      const item = action(title, () => this.#chooseSession(entry.live === true ? undefined : entry.file), "chat-model-item chat-session-item");
      if (entry.live === true) item.classList.add("chat-model-current");
      const when = entry.updated ? new Date(entry.updated).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "";
      const meta = [entry.live === true ? "live" : when, entry.model, `${entry.messages} msgs`, entry.cost > 0 ? `$${entry.cost.toFixed(3)}` : ""]
        .filter(Boolean)
        .join(" · ");
      item.append(element("span", "chat-model-id", meta));
      nodes.push(item);
    }
    list.replaceChildren(...nodes);
  }

  // #newConversation sends pi's own /new, so the fresh session is created by
  // the harness, not by shepherdr.
  async #newConversation(): Promise<void> {
    if (!this.#live) return;
    this.#sessionSheet?.remove();
    this.#sessionSheet = undefined;
    const result = await sendChatPrompt(this.#target, "/new");
    if (!result.ok && this.#sendNote) {
      this.#sendNote.hidden = false;
      this.#sendNote.textContent = result.error ?? "New conversation failed.";
      return;
    }
    this.#poller?.pollNow();
  }

  #chooseSession(file: string | undefined): void {
    this.#sessionSheet?.remove();
    this.#sessionSheet = undefined;
    this.#onPickSession?.(file);
  }

  // #refreshContext keeps the context chip honest: one cheap fleet read.
  async #refreshContext(): Promise<void> {
    const fleet = await fetchFleet();
    const card: FleetCard | undefined = fleet?.get(this.paneID);
    if (card?.workspace) this.#workspaceID = card.workspace;
    const button = this.#contextAction;
    if (!button) return;
    if (!card || card.contextLimit <= 0) {
      button.hidden = true;
      return;
    }
    button.hidden = false;
    button.textContent = `ctx ${Math.round(card.contextPercent)}%`;
    button.dataset.level = contextLevel(card);
    button.setAttribute(
      "aria-label",
      `Context ${Math.round(card.contextPercent)} percent of ${card.contextLimit} tokens. Last turn $${card.costTurn.toFixed(4)}. Tap to compact.`,
    );
  }

  #onVisibility = (): void => {
    if (!this.#poller) return;
    if (document.hidden) this.#poller.stop();
    else this.#poller.start();
  };

  // #setCompacting shows the live compaction marker while pi compacts context.
  #setCompacting(compacting: boolean): void {
    if (!this.#compacting) return;
    const follow = this.#nearBottom() || this.#pinned;
    const changed = this.#compactingNow !== compacting;
    this.#compactingNow = compacting;
    this.#host.classList.toggle("chat-compacting", compacting);
    if (compacting) this.#list.append(this.#compacting);
    if (compacting && follow) this.#list.scrollTop = this.#list.scrollHeight;
    if (changed) this.#updateStop();
    this.#updateLatestAction();
  }

  // #updateStop offers Escape while the agent works or pi compacts context.
  #updateStop(): void {
    if (!this.#stop) return;
    this.#stop.hidden = !(this.#working || this.#compactingNow) || !this.#live;
  }

  // #stopWorking presses Escape in the pane, the same interrupt pi reads at
  // the terminal. The next status update hides the button.
  async #stopWorking(): Promise<void> {
    if (!this.#stop || !this.#live) return;
    this.#stop.disabled = true;
    const error = await this.#pressKeys(["escape"]);
    if (error !== undefined && this.#sendNote) {
      this.#sendNote.hidden = false;
      this.#sendNote.textContent = error;
    }
    window.setTimeout(() => {
      if (this.#stop) this.#stop.disabled = false;
    }, 700);
  }

  // #setActivity shows a pulsing marker while the agent works, so a busy turn
  // reads as alive without opening anything.
  #setActivity(status: string | undefined): void {
    if (!this.#activity) return;
    const working = status === "working";
    const changed = this.#working !== working;
    this.#working = working;
    this.#activity.hidden = !working;
    this.#activity.classList.toggle("chat-activity-working", working);
    this.#host.classList.toggle("chat-agent-working", working);
    if (changed) this.#updateStop();
  }

  updateTarget(title: string, subtitle?: string): void {
    const heading = this.#host.querySelector<HTMLElement>(".terminal-title h1");
    if (heading) heading.textContent = title;
    const note = this.#host.querySelector<HTMLElement>(".chat-subtitle");
    if (note && subtitle !== undefined) note.textContent = subtitle;
    if (subtitle !== undefined) this.#setActivity(subtitle);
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

  // #renderNew reconciles the list against the transcript. A turn's work folds
  // into one layer, so a reply sits right under the message that asked for it.
  // A turn is found by any message it already holds: growing by a step or by an
  // older page updates that turn instead of drawing a second copy beside it.
  #renderNew(explicit?: ChatMessage[]): void {
    if (explicit) this.#messages = explicit;
    const follow = this.#nearBottom() || this.#pinned;
    const previousTop = this.#list.scrollTop;
    const grown = this.#messages.length - this.#renderedCount;
    const groups = groupMessages(this.#messages);
    const usedTurns = new Set<TurnNodes>();
    let cursor: ChildNode | null = this.#list.firstChild;

    for (const group of groups) {
      if (group.kind === "message") {
        let node = this.#messageNodes.get(group.message.id);
        if (node === undefined) {
          node = this.#renderMessage(group.message);
          this.#messageNodes.set(group.message.id, node);
          this.#list.insertBefore(node, cursor);
        }
        cursor = node.nextSibling;
        continue;
      }
      let turn = this.#findTurn(group);
      if (turn === undefined) {
        turn = this.#createTurn(group);
        this.#list.insertBefore(turn.container, cursor);
      } else {
        this.#updateTurn(turn, group);
      }
      this.#registerTurn(turn, group);
      usedTurns.add(turn);
      cursor = turn.container.nextSibling;
    }

    // Turns that no longer exist in the transcript (or stale copies left by an
    // earlier render) leave the list.
    for (const turn of [...this.#allTurns]) {
      if (usedTurns.has(turn)) continue;
      turn.container.remove();
      this.#allTurns.delete(turn);
      for (const [id, owner] of this.#turnsByMessage) {
        if (owner === turn) this.#turnsByMessage.delete(id);
      }
    }

    if (this.#messages.length > 0) {
      this.#empty.remove();
    } else if (!this.#empty.isConnected) {
      this.#list.append(this.#empty);
    }
    if (this.#thinking) this.#list.append(this.#thinking);
    if (this.#compacting) this.#list.append(this.#compacting);
    this.#renderedCount = this.#messages.length;
    if (!follow) this.#list.scrollTop = previousTop;
    if (!follow && grown > 0) this.#unseen += grown;
    const current = this.#pendingModel ?? latestModel(this.#messages);
    if (current !== undefined) this.#model = current;
    this.#updateModelAction();
    if (follow) {
      this.#list.scrollTop = this.#list.scrollHeight;
      this.#pinned = false;
      this.#unseen = 0;
    }
    this.#updateLatestAction();
  }

  #findTurn(group: Extract<ChatGroup, { kind: "turn" }>): TurnNodes | undefined {
    for (const message of group.work) {
      const turn = this.#turnsByMessage.get(message.id);
      if (turn !== undefined) return turn;
    }
    if (group.reply) return this.#turnsByMessage.get(group.reply.id);
    return undefined;
  }

  #registerTurn(turn: TurnNodes, group: Extract<ChatGroup, { kind: "turn" }>): void {
    for (const message of group.work) this.#turnsByMessage.set(message.id, turn);
    if (group.reply) this.#turnsByMessage.set(group.reply.id, turn);
  }

  #createTurn(group: Extract<ChatGroup, { kind: "turn" }>): TurnNodes {
    const container = element("div", "chat-turn");
    const turn: TurnNodes = {
      kind: "turn",
      container,
      workIds: [],
      expanded: group.reply === undefined,
      label: this.#workLabel(group),
    };
    this.#allTurns.add(turn);
    if (group.work.length > 0) this.#mountWork(turn, group);
    if (group.reply) this.#mountReply(turn, group.reply);
    return turn;
  }

  #mountWork(turn: TurnNodes, group: Extract<ChatGroup, { kind: "turn" }>): void {
    const details = this.#workFold(turn, group.reply === undefined);
    turn.work = details;
    turn.summary = details.querySelector<HTMLElement>("summary") ?? undefined;
    turn.workBody = details.querySelector<HTMLElement>(".chat-work-body") ?? undefined;
    turn.container.prepend(details);
    if (!turn.workBody) return;
    for (const message of group.work) turn.workBody.append(this.#renderMessage(message));
    turn.workIds = group.work.map((message) => message.id);
  }

  #mountReply(turn: TurnNodes, reply: ChatMessage): void {
    turn.reply = this.#renderMessage(reply);
    turn.replyId = reply.id;
    turn.container.append(turn.reply);
  }

  // #updateTurn adds what arrived and nothing else. Steps only grow at the end
  // while a turn works or at the front when an older page joins it; any other
  // change rebuilds the fold body, which keeps every block's open state through
  // #openFolds.
  #updateTurn(turn: TurnNodes, group: Extract<ChatGroup, { kind: "turn" }>): void {
    turn.label = this.#workLabel(group);
    const replyId = group.reply?.id;
    if (turn.replyId !== replyId) {
      turn.reply?.remove();
      turn.reply = undefined;
      turn.replyId = undefined;
      if (group.reply) this.#mountReply(turn, group.reply);
    }
    const newIds = group.work.map((message) => message.id);
    if (newIds.length === 0) {
      if (turn.work) {
        turn.work.remove();
        turn.work = undefined;
        turn.workBody = undefined;
        turn.summary = undefined;
        turn.workIds = [];
      }
    } else if (!turn.work) {
      this.#mountWork(turn, group);
    } else {
      const oldIds = turn.workIds;
      const appended = newIds.length >= oldIds.length && oldIds.every((id, index) => newIds[index] === id);
      const prependedCount = newIds.length - oldIds.length;
      const prepended = prependedCount > 0 && oldIds.every((id, index) => newIds[index + prependedCount] === id);
      if (appended && newIds.length > oldIds.length && turn.workBody) {
        for (const message of group.work.slice(oldIds.length)) {
          turn.workBody.append(this.#renderMessage(message));
        }
        turn.workIds = newIds;
      } else if (prepended && turn.workBody) {
        const fragment = document.createDocumentFragment();
        for (const message of group.work.slice(0, prependedCount)) {
          fragment.append(this.#renderMessage(message));
        }
        turn.workBody.prepend(fragment);
        turn.workIds = newIds;
      } else if (!appended && !prepended) {
        if (turn.workBody) {
          turn.workBody.replaceChildren(...group.work.map((message) => this.#renderMessage(message)));
          turn.workIds = newIds;
        }
      } else {
        turn.workIds = newIds;
      }
    }
    if (turn.summary) {
      turn.summary.textContent = `${turn.expanded ? "▾" : "▸"} ${turn.label}`;
    }
    if (turn.work) turn.work.classList.toggle("chat-work-live", group.reply === undefined);
  }

  #workLabel(group: Extract<ChatGroup, { kind: "turn" }>): string {
    const steps = workSteps(group);
    const latest = latestWorkLine(group);
    return [steps > 0 ? `${steps} step${steps === 1 ? "" : "s"}` : "work", latest].filter(Boolean).join(" · ");
  }

  // #workFold is the collapsible layer between a prompt and its answer.
  #workFold(turn: TurnNodes, live: boolean): HTMLDetailsElement {
    const details = element("details", "chat-work");
    details.open = turn.expanded;
    details.classList.toggle("chat-work-live", live);
    details.addEventListener("toggle", () => {
      turn.expanded = details.open;
      if (details.firstElementChild) {
        details.firstElementChild.textContent = `${details.open ? "▾" : "▸"} ${turn.label}`;
      }
    });
    details.append(element("summary", undefined, `${turn.expanded ? "▾" : "▸"} ${turn.label}`));
    details.append(element("div", "chat-work-body"));
    return details;
  }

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
    if (message.role === "system" && message.blocks.some((block) => block.kind === "compaction")) {
      return this.#compactionRow(message);
    }
    if (message.role === "system" && message.blocks.some((block) => block.kind === "model")) {
      return this.#modelRow(message);
    }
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
    let index = 0;
    for (const block of message.blocks) {
      index += 1;
      switch (block.kind) {
        case "text": {
          if (message.role === "tool") {
            body.append(this.#foldedResult(message.id, index, block.text));
            break;
          }
          const parsed = parsePromptButtons(block.text);
          if (parsed.text !== "") {
            if (looksLikeHtml(parsed.text)) {
              body.append(this.#foldedHtml(parsed.text));
            } else {
              body.append(renderMarkdown(parsed.text, document));
            }
          }
          if (parsed.rows.length > 0) body.append(this.#promptButtons(parsed.rows));
          break;
        }
        case "thinking": {
          const thinking = this.#fold(`fold:${message.id}:${index}`, "chat-thinking", `thinking · ${previewLine(block.text, 60)}`);
          thinking.body.append(element("pre", "chat-pre", block.text));
          body.append(thinking.details);
          break;
        }
        case "tool_call": {
          if (block.name === "ask_user_question") {
            const questions = parseAskQuestions(block.args);
            if (questions.length > 0) {
              const latest = this.#messages[this.#messages.length - 1];
              const active = latest !== undefined && latest.id === message.id;
              body.append(this.#questionCard(questions, `${message.id}:${index}`, active));
              break;
            }
          }
          const summary = argSummary(block.args);
          const label = block.name || "tool";
          const call = this.#fold(`fold:${message.id}:${index}`, "chat-tool", summary === "" ? label : `${label} · ${summary}`);
          call.body.append(element("pre", "chat-pre", JSON.stringify(block.args, null, 2)));
          body.append(call.details);
          break;
        }
        case "tool_result": {
          body.append(this.#foldedResult(message.id, index, block.text));
          break;
        }
        case "image": {
          const image = element("img", "chat-image");
          image.src = block.image;
          image.alt = "attachment";
          image.loading = "lazy";
          image.decoding = "async";
          if (this.#resultsShown) {
            body.append(image);
            break;
          }
          const fold = this.#fold(`fold:${message.id}:${index}`, "chat-image-fold", "image");
          fold.body.append(image);
          body.append(fold.details);
          break;
        }
        default:
          break;
      }
    }
    if (body.childElementCount > 0) row.append(body);
    return row;
  }

  // #compactionRow marks where pi summarized older context. The summary stays
  // folded so the transcript reads as one thread with a visible seam.
  #compactionRow(message: ChatMessage): HTMLElement {
    const row = element("article", "chat-row chat-compaction");
    const details = element("details", "chat-compaction-details");
    const summary = element("summary", "chat-compaction-summary");
    summary.append(element("span", "chat-compaction-label", "Context compacted"));
    const stamp = timeOf(message.at);
    if (stamp) summary.append(element("span", "chat-time", stamp));
    details.append(summary);
    for (const block of message.blocks) {
      if (block.kind !== "compaction" || block.text === "") continue;
      details.append(element("pre", "chat-pre chat-compaction-body", block.text));
    }
    row.append(details);
    return row;
  }

  // #modelRow marks where pi changed model, so the switch is visible in the
  // transcript and the header can read the session's current model.
  #modelRow(message: ChatMessage): HTMLElement {
    const row = element("article", "chat-row chat-model-change");
    for (const block of message.blocks) {
      if (block.kind !== "model" || block.text === "") continue;
      const label = element("span", "chat-model-change-label", `Model · ${block.text}`);
      label.title = block.name ? `${block.name}/${block.text}` : block.text;
      row.append(label);
      const stamp = timeOf(message.at);
      if (stamp) row.append(element("span", "chat-time", stamp));
      break;
    }
    return row;
  }

  // #questionCard renders ask_user_question as a readable prompt. Each
  // single-choice option is a button that presses the matching arrows and
  // Enter in the pi dialog; multi-select stays on the terminal dialog.
  #questionCard(questions: AskQuestion[], key: string, active: boolean): HTMLElement {
    const card = element("div", "chat-question");
    const progress = this.#questionProgress.get(key) ?? 0;
    questions.forEach((question, questionIndex) => {
      const block = element("div", "chat-question-block");
      if (question.header) block.append(element("span", "chat-question-header", question.header));
      block.append(element("p", "chat-question-text", question.question));
      if (question.multiSelect) block.append(element("span", "chat-question-tag", "pick any"));
      const choices = element("div", question.multiSelect ? "chat-question-choices chat-question-multi" : "chat-question-choices");
      question.options.forEach((option, optionIndex) => {
        const className = question.multiSelect ? "chat-question-choice chat-question-pick" : "chat-question-choice";
        const run = question.multiSelect
          ? () => this.#togglePick(key, questionIndex, optionIndex, choices)
          : () => void this.#answerQuestion(card, key, questionIndex, optionIndex);
        const button = action(option.label, run, className);
        button.dataset.question = String(questionIndex);
        button.dataset.option = String(optionIndex);
        button.disabled = !this.#live || !active || questionIndex !== progress;
        if (question.multiSelect) button.setAttribute("aria-pressed", "false");
        if (option.description) button.title = option.description;
        choices.append(button);
        if (option.description) choices.append(element("span", "chat-question-description", option.description));
      });
      block.append(choices);
      if (question.multiSelect) {
        const submit = action("Send picks", () => void this.#answerMulti(card, key, questionIndex, question.options.length), "chat-question-submit");
        submit.dataset.question = String(questionIndex);
        submit.disabled = true;
        block.append(submit);
      }
      card.append(block);
    });
    if (this.#onTerminal) {
      const open = action("Answer in Terminal", () => this.#onTerminal?.(), "chat-question-open");
      card.append(open);
    }
    return card;
  }

  #questionOption(option: { label: string; description?: string }): HTMLElement {
    const item = element("li", "chat-question-option");
    item.append(element("span", "chat-question-label", option.label));
    if (option.description) item.append(element("span", "chat-question-description", option.description));
    return item;
  }

  #togglePick(key: string, questionIndex: number, optionIndex: number, choices: HTMLElement): void {
    const mapKey = `${key}:${questionIndex}`;
    let picks = this.#multiPicks.get(mapKey);
    if (!picks) {
      picks = new Set<number>();
      this.#multiPicks.set(mapKey, picks);
    }
    if (picks.has(optionIndex)) picks.delete(optionIndex);
    else picks.add(optionIndex);
    const button = choices.querySelector<HTMLButtonElement>(`.chat-question-pick[data-option="${optionIndex}"]`);
    button?.setAttribute("aria-pressed", picks.has(optionIndex) ? "true" : "false");
    const card = choices.closest<HTMLElement>(".chat-question");
    const submit = card?.querySelector<HTMLButtonElement>(`.chat-question-submit[data-question="${questionIndex}"]`);
    if (submit) submit.disabled = picks.size === 0;
  }

  // #pressKeys sends one key per request in order, so Herdr queues them as typed.
  // After Enter, pi closes one dialog and opens the next; wait for that redraw
  // before the next key, or the key lands before a dialog can take it.
  async #pressKeys(keys: readonly string[], settleAfterEnterMs = 80): Promise<string | undefined> {
    for (const pressed of keys) {
      const response = await fetch("/api/chat/keys", {
        method: "POST",
        cache: "no-store",
        credentials: "same-origin",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({
          herdr: this.herdr === "core" ? "core" : "tui",
          pane: this.paneID,
          key: pressed,
        }),
      });
      if (!response.ok) {
        let message = "Could not answer in the dialog.";
        try {
          const body: unknown = await response.json();
          if (typeof body === "object" && body !== null && "error" in body && typeof body.error === "string") message = body.error;
        } catch {
          // Keep the generic message.
        }
        return message;
      }
      await new Promise((resolve) => window.setTimeout(resolve, pressed === "enter" ? settleAfterEnterMs : 60));
    }
    return undefined;
  }

  // #answerQuestion drives the pi select dialog: one Down per option skipped,
  // then Enter, pressed one at a time in order.
  async #answerQuestion(card: HTMLElement, key: string, questionIndex: number, optionIndex: number): Promise<void> {
    if (!this.#live) return;
    const buttons = Array.from(card.querySelectorAll<HTMLButtonElement>(".chat-question-choice"));
    for (const button of buttons) button.disabled = true;
    const error = await this.#pressKeys([...Array<string>(optionIndex).fill("down"), "enter"]);
    if (error !== undefined) {
      for (const button of buttons) button.disabled = false;
      if (this.#sendNote) {
        this.#sendNote.hidden = false;
        this.#sendNote.textContent = error;
      }
      return;
    }
    this.#questionProgress.set(key, questionIndex + 1);
    this.#advanceQuestion(card, key, questionIndex, optionIndex);
  }

  async #answerMulti(card: HTMLElement, key: string, questionIndex: number, optionCount: number): Promise<void> {
    if (!this.#live) return;
    const picks = this.#multiPicks.get(`${key}:${questionIndex}`);
    if (!picks || picks.size === 0) return;
    const buttons = Array.from(card.querySelectorAll<HTMLButtonElement>(".chat-question-choice, .chat-question-submit"));
    for (const button of buttons) button.disabled = true;
    const plan = multiSelectKeyPlan(optionCount, [...picks]);
    const error = await this.#pressKeys(plan, 550);
    if (error !== undefined) {
      for (const button of buttons) button.disabled = false;
      if (this.#sendNote) {
        this.#sendNote.hidden = false;
        this.#sendNote.textContent = error;
      }
      return;
    }
    this.#questionProgress.set(key, questionIndex + 1);
    for (const pick of picks) {
      const button = card.querySelector<HTMLButtonElement>(`.chat-question-pick[data-question="${questionIndex}"][data-option="${pick}"]`);
      button?.classList.add("chat-question-chosen");
    }
    this.#advanceQuestion(card, key, questionIndex);
  }

  #advanceQuestion(card: HTMLElement, key: string, answered: number, chosenOption?: number): void {
    const next = this.#questionProgress.get(key) ?? answered + 1;
    for (const button of Array.from(card.querySelectorAll<HTMLButtonElement>(".chat-question-choice"))) {
      const index = Number(button.dataset.question ?? "-1");
      button.disabled = index !== next;
      if (chosenOption !== undefined && index === answered && Number(button.dataset.option ?? "-1") === chosenOption) {
        button.classList.add("chat-question-chosen");
      }
    }
    for (const submit of Array.from(card.querySelectorAll<HTMLButtonElement>(".chat-question-submit"))) {
      const index = Number(submit.dataset.question ?? "-1");
      const picks = this.#multiPicks.get(`${key}:${index}`);
      submit.disabled = index !== next || !picks || picks.size === 0;
    }
  }

  // #promptButtons renders assistant-offered choices. A tap sends the prompt
  // through the same path as the composer, and the row locks after one tap.
  #promptButtons(rows: PromptButton[][]): HTMLElement {
    const group = element("div", "chat-buttons");
    const buttons: HTMLButtonElement[] = [];
    for (const row of rows) {
      const line = element("div", "chat-button-row");
      for (const choice of row) {
        const button = action(choice.label, () => {
          if (!this.#live) return;
          for (const candidate of buttons) candidate.disabled = true;
          void sendChatPrompt(this.#target, choice.prompt).then((result) => {
            if (result.ok) {
              this.#pinned = true;
              this.#poller?.pollNow();
              return;
            }
            for (const candidate of buttons) candidate.disabled = false;
            if (this.#sendNote) {
              this.#sendNote.hidden = false;
              this.#sendNote.textContent = result.error ?? "Could not send.";
            }
          });
        }, "chat-button");
        if (!this.#live) button.disabled = true;
        buttons.push(button);
        line.append(button);
      }
      group.append(line);
    }
    return group;
  }

  #foldedResult(messageID: string, index: number, text: string): HTMLElement {
    const foldedResult = this.#fold(`fold:${messageID}:${index}`, "chat-result", `result · ${previewLine(text, 60)}`);
    foldedResult.body.append(element("pre", "chat-pre", text));
    return foldedResult.details;
  }

  // #fold builds a disclosure that remembers being open across rebuilds.
  #fold(key: string, className: string, summary: string): { details: HTMLDetailsElement; body: HTMLElement } {
    const made = folded(className, summary, document);
    made.details.open = this.#openFolds.has(key);
    made.details.addEventListener("toggle", () => {
      if (made.details.open) this.#openFolds.add(key);
      else this.#openFolds.delete(key);
    });
    return made;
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
