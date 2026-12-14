# Fleet and cache

Two things a console needs that a transcript view cannot give: how every agent is
doing without opening it, and reads cheap enough to poll.

## GET /api/fleet

One payload, one card per pane, from the snapshot the server already holds plus
one cached transcript read.

| Field | Meaning |
| --- | --- |
| `pane`, `terminal`, `workspace`, `herdr` | identity |
| `agent`, `status` | `pi`, and `working` / `blocked` / `idle` / `done` |
| `model`, `provider` | from the newest assistant message |
| `context_used`, `context_limit`, `context_percent` | `input + cacheRead` against the model's `contextWindow` |
| `cost_turn` | newest assistant `usage.cost.total` |
| `last_event` | newest message timestamp |
| `stalled_seconds` | set only while `working` and quiet past two minutes |

Measured on this Pi: 335 bytes for one pane, 1.4 ms per request.

## Transcript cache

`internal/chat.Cache` keeps, per session file:

| State | Purpose |
| --- | --- |
| message offsets, append-only | paging backwards is a slice read, not a scan |
| newest `Summary` | model, provider, context tokens, cost, last event |
| last 64 KB | reserved for callers that need raw tail |

Rules:

| Event | Behaviour |
| --- | --- |
| file grew | read only from the last scanned offset |
| size or mtime unchanged | zero reads, counted as a hit |
| file shrank | rewritten by compaction; drop offsets and rescan |
| over budget | evict least recently used until it fits |

Budget is 32 MB, reported by `GET /api/debug/cache` with hits and misses.

## Fleet screen

`#fleet` lists every pane as a card, ordered by attention:

| Rank | State |
| --- | --- |
| 1 | blocked |
| 2 | working and quiet past two minutes |
| 3 | working |
| 4 | done |
| 5 | idle |
| 6 | unknown |

A card carries the pane title, `ctx %` and last turn cost, a line with status and
agent, then Chat and Terminal actions. Cards refresh every four seconds, and the
page keeps its place across a tab resume. Home opens it with the Fleet button.

## Client use

| Where | Reads | Interval |
| --- | --- | --- |
| Home rows | `ctx 48% · $0.004`, `quiet 7m` when stalled | debounced 1.5 s after a home frame |
| Chat toolbar | `ctx 48%`, amber at 70 %, red at 85 % | 10 s while visible |

Tapping the chat context chip sends `/compact`, the same path as the compact chip.

## Not built

- No database. Files and memory are enough.
- No per-pane worker. One cache, one poller.
- No polling under two seconds.
