import type { Herdr } from "./home-model";

export interface ChatRoute {
  // herdr names the Herdr that holds the terminal, as the terminal route does.
  herdr: Herdr | "unknown";
  paneID: string;
  terminalID?: string;
}

export function parseChatRoute(hash: string): ChatRoute | undefined {
  if (!hash.startsWith("#chat=")) return undefined;
  const parameters = new URLSearchParams(hash.slice(1));
  const paneID = parameters.get("chat");
  if (!paneID) return undefined;
  const terminalID = parameters.get("terminal_id");
  const named = parameters.get("herdr") ?? "tui";
  const herdr = named === "tui" || named === "core" ? named : "unknown";
  return { herdr, paneID, ...(terminalID ? { terminalID } : {}) };
}

export function chatHash(herdr: Herdr, paneID: string, terminalID?: string): string {
  const terminal = terminalID === undefined ? "" : `&terminal_id=${encodeURIComponent(terminalID)}`;
  return `chat=${encodeURIComponent(paneID)}${terminal}&herdr=${herdr}`;
}
