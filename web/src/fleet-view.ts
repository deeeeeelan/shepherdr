import {
  fleetBadge,
  sortFleet,
  stalledText,
  type Fleet,
  type FleetCard,
} from "./fleet-model";

export interface FleetPageOptions {
  onHome(): void;
  onChat(card: FleetCard): void;
  onTerminal(card: FleetCard): void;
  load(): Promise<Fleet | undefined>;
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

const refreshInterval = 4_000;

// FleetPage is every pane as one card, ordered by what needs a person first.
export class FleetPage {
  #host: HTMLElement;
  #options: FleetPageOptions;
  #list: HTMLElement;
  #status: HTMLElement;
  #timer: number | undefined;
  #cards = new Map<string, HTMLElement>();
  #empty: HTMLElement;

  constructor(host: HTMLElement, options: FleetPageOptions) {
    this.#host = host;
    this.#options = options;
    const header = element("header", "terminal-header fleet-header");
    const title = element("div", "terminal-title");
    this.#status = element("span", "terminal-connection", "live");
    title.append(element("h1", undefined, "Fleet"), this.#status);
    header.append(action("Home", options.onHome, "terminal-home"), title);
    this.#list = element("div", "fleet-list");
    this.#list.setAttribute("role", "list");
    this.#empty = element("p", "fleet-empty", "No agents yet.");
    this.#list.append(this.#empty);
    host.className = "fleet-screen";
    host.replaceChildren(header, this.#list);
    void this.#refresh();
    this.#timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void this.#refresh();
    }, refreshInterval);
    document.addEventListener("visibilitychange", this.#onVisibility);
  }

  #onVisibility = (): void => {
    if (document.visibilityState === "visible") void this.#refresh();
  };

  destroy(): void {
    if (this.#timer !== undefined) window.clearInterval(this.#timer);
    this.#timer = undefined;
    document.removeEventListener("visibilitychange", this.#onVisibility);
    this.#host.replaceChildren();
  }

  async #refresh(): Promise<void> {
    const fleet = await this.#options.load();
    if (!fleet) {
      this.#status.textContent = "waiting";
      return;
    }
    this.#status.textContent = "live";
    this.#render(fleet);
  }

  #render(fleet: Fleet): void {
    const cards = sortFleet([...fleet.values()]);
    if (cards.length === 0) {
      if (!this.#empty.isConnected) this.#list.append(this.#empty);
      this.#cards.clear();
      return;
    }
    this.#empty.remove();
    const kept = new Set<string>();
    const nodes = cards.map((card) => {
      kept.add(card.pane);
      const existing = this.#cards.get(card.pane);
      const node = existing ?? this.#card(card);
      this.#fill(node, card);
      this.#cards.set(card.pane, node);
      return node;
    });
    for (const pane of [...this.#cards.keys()]) {
      if (!kept.has(pane)) this.#cards.delete(pane);
    }
    this.#list.replaceChildren(...nodes);
  }

  #card(card: FleetCard): HTMLElement {
    const node = element("article", "fleet-card");
    const head = element("div", "fleet-card-head");
    const name = element("div", "fleet-card-name");
    head.append(name, element("span", "fleet-dot"));
    const meta = element("div", "fleet-card-meta");
    const line = element("div", "fleet-card-line");
    const actions = element("div", "fleet-card-actions");
    actions.append(
      action("Chat", () => this.#options.onChat(card), "fleet-chat"),
      action("Terminal", () => this.#options.onTerminal(card), "fleet-terminal"),
    );
    node.append(head, meta, line, actions);
    return node;
  }

  // #fill rewrites one card's text in place, so a refresh never moves focus or
  // rebuilds what a reader is looking at.
  #fill(node: HTMLElement, card: FleetCard): void {
    const name = node.querySelector<HTMLElement>(".fleet-card-name");
    const dot = node.querySelector<HTMLElement>(".fleet-dot");
    const meta = node.querySelector<HTMLElement>(".fleet-card-meta");
    const line = node.querySelector<HTMLElement>(".fleet-card-line");
    const chat = node.querySelector<HTMLButtonElement>(".fleet-chat");
    const terminal = node.querySelector<HTMLButtonElement>(".fleet-terminal");
    const place = card.workspaceLabel ?? card.workspace;
    const title = card.title !== undefined && card.title !== "" ? card.title : place;
    if (name) name.textContent = title;
    if (dot) {
      dot.className = `fleet-dot fleet-dot-${card.status}`;
    }
    if (meta) {
      const badge = fleetBadge(card);
      meta.textContent = badge === "" ? "no session yet" : badge;
    }
    if (line) {
      const quiet = stalledText(card);
      const place = card.title !== undefined && card.title !== "" && card.workspaceLabel !== card.title
        ? card.workspaceLabel
        : undefined;
      line.textContent = [card.status, card.agent, place, quiet].filter(Boolean).join(" · ");
      line.classList.toggle("fleet-card-quiet", quiet !== "");
    }
    if (chat) chat.onclick = () => this.#options.onChat(card);
    if (terminal) terminal.onclick = () => this.#options.onTerminal(card);
  }
}
