import type { ChatMessage } from "./chat-model";

// A transcript reads as a person's message, then the work an agent did, then
// the reply it gave. Grouping makes that shape explicit.

export type ChatGroup =
  | { kind: "message"; message: ChatMessage }
  | { kind: "turn"; key: string; work: ChatMessage[]; reply?: ChatMessage };

function hasText(message: ChatMessage): boolean {
  return message.blocks.some((block) => block.kind === "text");
}

// groupMessages turns a flat transcript into groups. Each run of assistant and
// tool messages becomes one turn. When the run ends with an assistant message
// that carries text, that message is the reply and the rest is the work.
export function groupMessages(messages: readonly ChatMessage[]): ChatGroup[] {
  const groups: ChatGroup[] = [];
  let run: ChatMessage[] = [];

  const flush = (): void => {
    if (run.length === 0) return;
    const last = run[run.length - 1];
    const reply = last !== undefined && last.role === "assistant" && hasText(last) ? last : undefined;
    const work = reply ? run.slice(0, -1) : run;
    // The key is the newest message of the turn, so loading older pages, which
    // joins them to the same run, keeps one identity per turn.
    const lastMessage = run[run.length - 1];
    if (lastMessage) groups.push({ kind: "turn", key: lastMessage.id, work, ...(reply ? { reply } : {}) });
    run = [];
  };

  for (const message of messages) {
    if (message.role === "user" || message.role === "system") {
      flush();
      groups.push({ kind: "message", message });
      continue;
    }
    run.push(message);
  }
  flush();
  return groups;
}

// workSteps counts the assistant steps folded into one turn.
export function workSteps(group: ChatGroup): number {
  if (group.kind !== "turn") return 0;
  return group.work.filter((message) => message.role === "assistant").length;
}

// latestWorkLine names the most recent thing the agent did, for a closed fold.
export function latestWorkLine(group: ChatGroup): string {
  if (group.kind !== "turn") return "";
  const work = [...group.work].reverse();
  for (const message of work) {
    for (const block of [...message.blocks].reverse()) {
      if (block.kind === "tool_call") return block.name ? `${block.name}` : "tool";
      if (block.kind === "thinking" && block.text.trim() !== "") return "thinking";
    }
  }
  return "";
}
