import type { Herdr } from "./home-model";

export interface ChatRoute {
  // herdr names the Herdr that holds the terminal, as the terminal route does.
  herdr: Herdr | "unknown";
  paneID: string;
  terminalID?: string;
  // session names an earlier pi conversation to read instead of the live one.
  session?: string;
}

export function parseChatRoute(hash: string): ChatRoute | undefined {
  if (!hash.startsWith("#chat=")) return undefined;
  const parameters = new URLSearchParams(hash.slice(1));
  const paneID = parameters.get("chat");
  if (!paneID) return undefined;
  const terminalID = parameters.get("terminal_id");
  const session = parameters.get("session");
  const named = parameters.get("herdr") ?? "tui";
  const herdr = named === "tui" || named === "core" ? named : "unknown";
  return {
    herdr,
    paneID,
    ...(terminalID ? { terminalID } : {}),
    ...(session && /^[A-Za-z0-9._-]+\.jsonl$/.test(session) ? { session } : {}),
  };
}

export function chatHash(herdr: Herdr, paneID: string, terminalID?: string, session?: string): string {
  const terminal = terminalID === undefined ? "" : `&terminal_id=${encodeURIComponent(terminalID)}`;
  const chosen = session === undefined ? "" : `&session=${encodeURIComponent(session)}`;
  return `chat=${encodeURIComponent(paneID)}${terminal}${chosen}&herdr=${herdr}`;
}
