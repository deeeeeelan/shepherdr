# Chat UI plan

Goal: a ChatGPT-style transcript view for agent panes, next to the existing terminal view.

Status 2026-12-12: waves 1 and 2 are implemented and deployed on the operator's
fork. Read, composer, and the Home entry all run. Accepted by the operator after
a live trial on a phone.

## Data source

Terminal output is not the source. Parsing `xterm` bytes into messages fails on wrapped lines, progress redraws, and ANSI color.

The source is the agent's own session file. For pi:

```
~/.pi/agent/sessions/<cwd-with-dashes>/<timestamp>_<uuid>.jsonl
```

Verified shape, newest file in this repo's home:

| Line type | Content |
| --- | --- |
| `session` | `id`, `timestamp`, `cwd` |
| `model_change` | `provider`, `modelId` |
| `message` | `message.role`, `message.content[]` |

Role counts in one 216-line session: `user: 20`, `assistant: 102`, `toolResult: 86`, `system: 1`.

Content blocks: `text`, `thinking`, `toolCall`, `image`. Assistant messages carry `usage.cost.total`.

## Two shapes

### Shape A — server-side reader, poll endpoint (chosen)

```go
// internal/chat/chat.go
type Block struct {
    Kind  string // text | thinking | tool_call | tool_result | image
    Text  string
    Name  string
    Args  map[string]any
    Image string // data URL
}

type Message struct {
    ID        string
    Role      string // user | assistant | tool
    Blocks    []Block
    At        time.Time
    CostTotal float64
}

type Reader interface {
    // Locate returns session files for a pane, newest last.
    Locate(cwd string, since time.Time) ([]string, error)
    // Parse returns messages after byte offset off, plus the new offset.
    Parse(path string, off int64) ([]Message, int64, error)
}

func For(agentKind string) Reader // "pi" now, others later
```

Route: `GET /api/chat?workspace=w1&terminal=term_x&after=<seq>` returns
`{"messages":[Message],"cursor":1234,"source":"pi"}`.

Web: `web/src/chat-view.ts` renders bubbles, `web/src/chat-model.ts` merges polls
into a message list. Composer reuses `terminal-input.ts` to send prompt text, so
one send path exists.

Why: one owner per concern. Server owns discovery and parsing, the browser owns
rendering and scroll. Polling survives the tab freeze that already breaks the
terminal WebSocket, so returning to the tab shows fresh state with no reattach.

### Shape B — chat frames on the existing terminal WebSocket

Parse in the poller and push `chat.message` frames beside terminal bytes.

Rejected: couples one socket to two lifetimes, and the frame fan-out hides parse
errors. Revisit only if poll latency shows up on the phone.

## Delivered

| Wave | Content |
| --- | --- |
| 1 | transcript reader, `GET /api/chat`, chat page with tool cards and cost |
| 2 | `POST /api/chat/send` through `agent.prompt`, composer, Home row Chat action |
| 3 | tool calls, thinking, results and HTML previews collapsed by default; markdown renderer for headings, lists, tables and quotes; `GET /api/chat/models` and a pi model picker |
| 4 | paged transcript (`limit`, `before`), tool results and images behind one verbose chip, compact button for pi, jump-to-latest button, build-stamped asset URLs |

## Non-goals

- Streaming token-by-token output.
- Agents other than pi. `Locate` is the seam; a Claude reader lands later.
- Herdr Core sending. Core chat stays read-only.

## Toolchain

| Need | Version | State |
| --- | --- | --- |
| Go | 1.27.4 | installed with `mise use -g go@1.27.4` |
| Node | 26+ per README | 22.23.2 present, build passes |
| npm deps | `web/package.json` | needs `npm ci --prefix web` |

## Paging

`GET /api/chat` serves three reads: `before=<offset>` walks backwards, no
`after`/`before` returns the newest `limit` messages, `after=<offset>` continues a
poll. A page carries `start`, `cursor` and `has_more`. The browser opens with one
page of 80 and prepends older pages as the reader nears the top, holding the
scroll position.

## Model switching

pi switches model when it receives `/model provider/id`. The chat view sends that
through the composer path, so one send mechanism serves prompts and model changes.
`GET /api/chat/models` reads `~/.pi/agent/models-store.json` for the list.

## HTML preview

A text block that starts with markup renders in a collapsed `<details>` holding a
`<iframe sandbox="">`. No scripts, no same-origin access, no forms.

## Ownership

| Piece | Owner |
| --- | --- |
| transcript discovery, parsing | `internal/chat`, server |
| message list, scroll, render | `web/src/chat-*` |
| prompt send | existing `web/src/terminal-input.ts` |
| route classification | `internal/server/access_boundary.go` |
