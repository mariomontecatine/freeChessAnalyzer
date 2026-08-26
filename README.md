# freeChessAnalyzer

> Chrome extension that exports your Chess.com games to Lichess for free engine analysis, in one click.

Chess.com puts game review behind a paywall and limits free accounts to a handful
of analyses per day. Lichess gives it away. This extension bridges the two: open a
finished game, click the toolbar icon, and the same position lands on a Lichess
analysis board.

[![CI](https://github.com/mariomontecatine/freeChessAnalyzer/actions/workflows/ci.yml/badge.svg)](https://github.com/mariomontecatine/freeChessAnalyzer/actions/workflows/ci.yml)
[![License: Apache 2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)

## Demo

<!-- TODO: record a short GIF of the flow and drop it in docs/demo.gif, then uncomment:
![Demo](docs/demo.gif)
-->

## How it works

```mermaid
flowchart LR
    A["Toolbar click<br/>(chess.com tab)"] --> B["Service worker<br/>parses the game URL"]
    B --> C["chess.com/callback<br/>live or daily metadata"]
    C -->|PGN embedded| E
    C -->|PGN missing| D["api.chess.com<br/>monthly archives"]
    D --> E["New tab:<br/>lichess.org/paste"]
    E --> F["Injected script fills<br/>the form and submits"]
    F --> G["lichess.org/&lt;id&gt;<br/>+ analysis queued"]
```

All network calls run in the service worker, which holds the host permissions.
The content script on Chess.com is a toast renderer and nothing else.

The PGN reaches Lichess through its own import form rather than through
`POST /api/import`, and that is deliberate. lila queues a computer analysis only
on the HTML branch of `/import`, and it rejects cross-origin POSTs to that route
with HTTP 403. Submitting from inside the Lichess tab sends
`Origin: https://lichess.org` plus the user's session cookie, which is what
lila's `ctx.me` check needs before it will call fishnet. The PGN cannot be passed
as `/paste?pgn=…` either: that returns HTTP 400 past roughly 2 KB of query
string, and a Chess.com PGN with clock annotations is about 4.4 KB.

## Install

**From source (development)**

1. Clone the repository.
2. Open `chrome://extensions` and enable **Developer mode**.
3. Click **Load unpacked** and select the project folder.

**Build a distributable zip**

```bash
npm run package   # -> dist/free-chess-analyzer-<version>.zip
```

## Usage

1. Open a **finished** game on Chess.com.
2. Click the extension icon in the toolbar.
3. A new tab opens with the game on Lichess.

### Auto-analyse toggle

Right-click the extension icon → **Auto-analyse on Lichess: ON/OFF**. It controls
whether the "Request a computer analysis" box on the import form is ticked.

> **A Lichess account is required for engine analysis.** lila only queues a
> fishnet analysis when the import request carries a logged-in session, so with
> the toggle ON and no Lichess login the game still imports and opens — just
> without the server-side analysis. The board's local engine works either way.

## Where it finds the game

The game id is read from the URL when it is there:

| Pattern                                     | Example                                  |
| ------------------------------------------- | ---------------------------------------- |
| `chess.com/game/<id>`                       | `chess.com/game/173565275452`            |
| `chess.com/game/live/<id>`                  | `chess.com/game/live/123456789`          |
| `chess.com/game/daily/<id>`                 | `chess.com/game/daily/123456`            |
| `chess.com/live/game/<id>`                  | `chess.com/live/game/123456789`          |
| `chess.com/analysis/game/{live,daily}/<id>` | `chess.com/analysis/game/live/123456789` |

The first one is the important one: it is what Chess.com leaves in the address
bar when a game ends, which is exactly when you want to analyse it. It does not
say whether the id is a live or a daily game, and the two share a numbering
space, so both callback namespaces are asked. In practice only one answers,
because the id ranges diverged years ago; for the low ids where they still
overlap, both answer with different games and the page title decides.

Those are the only routes Chess.com serves a game on. `/game/review/<id>`,
`/play/game/<id>` and `/analysis/game/<id>` all answer 404.

That matters because **a game you just finished usually has no id in the URL at
all**: the play interface keeps you on `chess.com/play/online` and shows the
result in a modal. So when the URL carries no game, the extension reads the page
instead — the canonical/`og:url` tags first, then links inside the open dialog,
then any game link on the page, newest id first. None of that depends on
Chess.com's class names.

## Limitations

- The game must be **finished**; ongoing games have no PGN yet.
- Games that ended seconds ago may not be in the public archive yet — retry shortly.
- Lichess rate-limits imports to 200 games/hour when logged in, 100 when not.
- Server-side computer analysis requires a Lichess account.

## Troubleshooting

| Message                              | Cause                         | Fix                           |
| ------------------------------------ | ----------------------------- | ----------------------------- |
| `Open a finished game first.`        | Not on a game page            | Navigate to a finished game   |
| `Log in to Chess.com and try again.` | Session expired (401/403)     | Log in to Chess.com           |
| `PGN not published yet`              | Game still processing         | Wait ~10 s and click again    |
| `Lichess rate limit reached`         | >100 anonymous imports in 1 h | Wait, or import fewer games   |
| `Request timed out`                  | Slow connection               | Check your internet and retry |

## Development

```bash
npm install
npm test           # unit tests (node:test, no runtime dependencies)
npm run lint       # eslint
npm run check      # lint + format check + tests
```

### Layout

```
manifest.json           MV3 manifest
src/background.js       Service worker: permissions, network, tab handling
src/content.js          Shadow-DOM toast renderer
src/lib/chess-game.js   Pure, dependency-free, unit-tested game/URL logic
test/                   node:test suites
```

`src/lib/chess-game.js` deliberately contains no `chrome.*` calls: every piece of
parsing and matching logic is pure, which is what makes it testable under Node
without a browser or a mocking framework.

## License

[Apache License 2.0](LICENSE).
