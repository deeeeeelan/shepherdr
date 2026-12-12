# UI theme

Shepherdr follows Material 3 roles with MUI's blue primary. One token set serves
both themes; components read tokens only.

## Palette

| Material role | Token | Light | Dark |
| --- | --- | --- | --- |
| `primary` | `--accent` | `#1976d2` | `#90caf9` |
| `onPrimary` | `--accent-ink` | `#ffffff` | `#04121f` |
| `primaryContainer` | `--accent-soft` | `#e3f2fd` | `#0d2d4d` |
| `background.default` | `--paper` | `#fafafa` | `#121212` |
| `background.paper` | `--paper-raised` | `#ffffff` | `#1e1e1e` |
| `surfaceVariant` | `--paper-recessed` | `#f5f5f5` | `#262626` |
| `text.primary` | `--ink` | `rgba(0,0,0,.87)` | `rgba(255,255,255,.87)` |
| `text.secondary` | `--ink-muted` | `rgba(0,0,0,.60)` | `rgba(255,255,255,.60)` |
| `divider` | `--line` | `rgba(0,0,0,.12)` | `rgba(255,255,255,.12)` |
| `outline` | `--line-strong` | `rgba(0,0,0,.24)` | `rgba(255,255,255,.24)` |
| `success` | `--done` | `#2e7d32` | `#81c784` |
| `error` | `--blocked` | `#d32f2f` | `#ef5350` |
| `warning` | `--idle` | `#b45309` | `#ffb74d` |
| `info` | `--working` | `#0277bd` | `#4fc3f7` |

MUI ships `warning #ed6c02` and `info #0288d1`. Both fail 4.5:1 on white for
text, at 3.11 and 3.86, so the table carries darker light values at 5.02 and 4.80.

## Components

| Element | Rule |
| --- | --- |
| filled button | height 40, radius 20, `accent` on `accent-ink`, `--shadow-1` |
| tonal button | `accent-soft` on the container text |
| outlined button | 1 dp `--line-strong`, no fill |
| chip | height 32, radius 8, 1 dp `--line`; selected uses `accent-soft` |
| row, card, panel | radius 12, `--shadow-1` |
| app bar | `--paper-raised`, `--shadow-1` |
| text field | radius 8, 1 dp `--line-strong` |
| scrim | `rgba(0,0,0,.54)` |
| spacing | 4 dp grid |

## Theme switch

`auto` follows `prefers-color-scheme`, `light` and `dark` are explicit. The
choice lives in `localStorage` under `shepherdr.theme`, and `theme-color`
follows the effective theme. Toggles: `◐` in the Home masthead, `◐ <choice>` in
the chat toolbar.

The terminal keeps its own dark surface in both themes through
`--terminal-bg` and `--terminal-ink`, because a terminal in light mode loses
colour fidelity against a bright page.
