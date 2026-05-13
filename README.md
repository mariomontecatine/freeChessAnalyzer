# freeChessAnalyzer

Chrome extension that exports your Chess.com games to Lichess for free analysis with one click.

## Installation

1. Clone or download this repository.
2. Open Chrome and go to `chrome://extensions`.
3. Enable **Developer mode** (top-right toggle).
4. Click **Load unpacked** and select the project folder.

## Usage

1. Open any finished game on Chess.com (e.g. `chess.com/game/live/123456`).
2. Click the extension icon in the toolbar.
3. The game opens automatically on Lichess with the engine analysis started.

### Toggle auto-analysis

Right-click the extension icon → **Auto-analyze on Lichess: ON/OFF** to toggle whether Lichess opens the engine automatically.

## Supported URL formats

- `chess.com/game/live/<id>`
- `chess.com/live/game/<id>`
- `chess.com/game/daily/<id>`
- `chess.com/analysis/game/live/<id>`

## Known limitations

- The game must be **finished**. Ongoing games have no PGN in the public API yet.
- Very recently finished games (seconds old) may not be in the Chess.com public API yet — wait a few seconds and try again.
- Only works on `www.chess.com` and `chess.com` domains.

## Troubleshooting

| Error | Cause | Fix |
|---|---|---|
| "Game ID not found" | Not on a game page | Navigate to a finished game first |
| "PGN not available yet" | Game still processing | Wait ~10 s and click again |
| "Chess.com API error (401)" | Not logged in | Log in to Chess.com |
| "Request timed out" | Slow connection | Check internet and retry |
