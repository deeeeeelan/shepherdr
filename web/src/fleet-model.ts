// Fleet data is what lets Home say how an agent is doing without opening it:
// which model, how full its context is, what the last turn cost, and whether it
// has gone quiet while still marked working.

export interface FleetCard {
  pane: string;
  terminal: string;
  workspace: string;
  workspaceLabel?: string;
  tabLabel?: string;
  title?: string;
  herdr: string;
  agent?: string;
  status: string;
  model?: string;
  provider?: string;
  contextUsed: number;
  contextLimit: number;
  contextPercent: number;
  costTurn: number;
  lastEvent?: string;
  stalledSeconds?: number;
}

export type Fleet = ReadonlyMap<string, FleetCard>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberOr(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseCard(value: unknown): FleetCard | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.pane !== "string" || typeof value.status !== "string") return undefined;
  const card: FleetCard = {
    pane: value.pane,
    terminal: typeof value.terminal === "string" ? value.terminal : "",
    workspace: typeof value.workspace === "string" ? value.workspace : "",
    herdr: typeof value.herdr === "string" ? value.herdr : "tui",
    status: value.status,
    contextUsed: numberOr(value.context_used, 0),
    contextLimit: numberOr(value.context_limit, 0),
    contextPercent: numberOr(value.context_percent, 0),
    costTurn: numberOr(value.cost_turn, 0),
  };
  if (typeof value.agent === "string") card.agent = value.agent;
  if (typeof value.workspace_label === "string") card.workspaceLabel = value.workspace_label;
  if (typeof value.tab_label === "string") card.tabLabel = value.tab_label;
  if (typeof value.title === "string") card.title = value.title;
  if (typeof value.model === "string") card.model = value.model;
  if (typeof value.provider === "string") card.provider = value.provider;
  if (typeof value.last_event === "string") card.lastEvent = value.last_event;
  if (typeof value.stalled_seconds === "number") card.stalledSeconds = value.stalled_seconds;
  return card;
}

export function parseFleet(value: unknown): Fleet {
  const fleet = new Map<string, FleetCard>();
  if (!isRecord(value) || !Array.isArray(value.cards)) return fleet;
  for (const raw of value.cards) {
    const card = parseCard(raw);
    if (card) fleet.set(card.pane, card);
  }
  return fleet;
}

export async function fetchFleet(): Promise<Fleet | undefined> {
  try {
    const response = await fetch("/api/fleet", {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
    });
    if (!response.ok) return undefined;
    return parseFleet(await response.json());
  } catch {
    return undefined;
  }
}

// fleetBadge is the one short line a Home row can show: context, then cost.
// The model stays in the chat toolbar, where there is room for it.
export function fleetBadge(card: FleetCard | undefined): string {
  if (!card) return "";
  const parts: string[] = [];
  if (card.contextLimit > 0) parts.push(`ctx ${Math.round(card.contextPercent)}%`);
  if (card.costTurn > 0) parts.push(`$${card.costTurn.toFixed(3)}`);
  return parts.join(" · ");
}

// contextLevel names how close a pane is to its window, for styling.
export function contextLevel(card: FleetCard | undefined): "none" | "ok" | "warn" | "full" {
  if (!card || card.contextLimit <= 0) return "none";
  if (card.contextPercent >= 85) return "full";
  if (card.contextPercent >= 70) return "warn";
  return "ok";
}

export function stalledText(card: FleetCard | undefined): string {
  if (!card || card.stalledSeconds === undefined || card.stalledSeconds <= 0) return "";
  const minutes = Math.floor(card.stalledSeconds / 60);
  return minutes >= 1 ? `quiet ${minutes}m` : `quiet ${card.stalledSeconds}s`;
}

// attentionRank orders a fleet the way a person triages it: blocked first, then
// an agent that has gone quiet while working, then live work, then the rest.
export function attentionRank(card: FleetCard): number {
  if (card.status === "blocked") return 0;
  if (card.status === "working" && (card.stalledSeconds ?? 0) > 0) return 1;
  if (card.status === "working") return 2;
  if (card.status === "done") return 3;
  if (card.status === "idle") return 4;
  return 5;
}

export function sortFleet(cards: readonly FleetCard[]): FleetCard[] {
  return [...cards].sort((left, right) => {
    const rank = attentionRank(left) - attentionRank(right);
    if (rank !== 0) return rank;
    const quiet = (right.stalledSeconds ?? 0) - (left.stalledSeconds ?? 0);
    if (quiet !== 0) return quiet;
    const workspace = left.workspace.localeCompare(right.workspace);
    if (workspace !== 0) return workspace;
    return left.pane.localeCompare(right.pane);
  });
}

// needsAttention counts what a person must look at, for a badge.
export function needsAttention(cards: readonly FleetCard[]): number {
  return cards.filter((card) => attentionRank(card) <= 1).length;
}
