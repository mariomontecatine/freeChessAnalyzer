# Changelog

All notable changes to this project are documented here.
The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed

- A failure on one callback namespace no longer discards a good answer from the
  other. `/game/<id>` asks both, and `Promise.all` meant a single 401 or 5xx on
  the namespace that does not have the game sank the request that did.
- The Lichess tab is no longer waited on for the full 15 s timeout when it has
  already finished loading. The listener could be attached after the load event
  had passed, which on a warm connection is the common case.
- The new tab now opens in the same window as the game, next to it.
  `chrome.tabs.create` was given an index but no window, so with more than one
  window open the tab landed in the focused one at an unrelated position.
- Toasts are visible again on a backgrounded tab. Fading them in from
  `requestAnimationFrame` meant nothing was ever shown once the Lichess tab took
  focus — which is exactly where the Lichess-side failure messages appear.
- Remote metadata with a non-string `White` header no longer surfaces as
  "toLowerCase is not a function".

### Security

- The PGN is only ever typed into a page whose origin is `https://lichess.org`.
  The tab can be navigated away between being created and being scripted; the
  origin is now re-checked immediately before injection, and fails closed.
- The MV3 default CSP is stated explicitly in the manifest rather than inherited.

### Changed

- The packaged zip carries valid MS-DOS timestamps. Entries were written with a
  zeroed date, meaning day 0 of month 0, which strict readers reject outright
  (Python's `zipfile` raises `month must be in 1..12` on it). Entries are also
  flagged UTF-8 and marked as a UNIX host, so the `0644` mode already being
  written is actually honoured.
- `README.md` is no longer packaged. It is not read at runtime, and the upload
  has no reason to carry the project's implementation notes.

## [1.2.0]

### Fixed

- `chess.com/game/<id>` works again. This is the URL Chess.com leaves in the
  address bar when a game ends — the moment you most want to analyse it — and it
  was being rejected as ambiguous. Both callback namespaces are now queried;
  only one answers except for the low id range where live and daily still
  overlap, where the page title breaks the tie.

- A game that has just finished can now be exported. Chess.com's play interface
  leaves the URL at `/play/online` and shows the result in a modal, so there is
  no id to parse; the extension now reads the game from the page itself when the
  URL has none.

- **Daily games imported the wrong game.** Every request went to
  `/callback/live/game/<id>`. Live and daily ids share a numbering space, so
  that endpoint returns HTTP 200 with a _different, unrelated_ game rather than
  a 404 (verified: id `650046245` is `erik` vs `Badsha17` as a daily game and
  `ndigby`'s live game on the live endpoint). Daily games now use
  `/callback/daily/game/<id>`, and a URL that does not state the category is
  rejected instead of guessed.
- The game is matched by exact id instead of a URL substring, which could import
  a different game entirely (searching `12345` matched game `1234567890`).
- The monthly archive is now located from `game.endTime` with the neighbouring
  months as fallbacks. Chess.com buckets archives by the month a game _ended_
  while the PGN `Date` tag is the _start_ date, and the callback endpoint does
  not expose an `EndDate` tag for live games at all — so any game crossing a
  month boundary (routine for daily games) was unfindable.
- Clicking the icon on a tab opened before the extension was installed no longer
  fails silently: the content script is injected on demand.
- Updating the extension no longer resets the auto-analyse preference.
- URL parsing is anchored to path segments, so paths such as `/a/game/999` are
  no longer treated as games.
- The player name is URL-encoded before being interpolated into the API URL.
- Malformed archive entries no longer throw during the lookup.
- The context-menu label is rebuilt from storage on browser startup.

### Changed

- All network access moved to the service worker; the Lichess import now uses
  `POST /api/import` plus `chrome.tabs.create`, removing the pop-up-blocker risk
  of a `target="_blank"` form submission.
- The PGN is now handed to Lichess' own import form in a new tab, which is
  filled and submitted by an injected script, instead of being posted to
  `/api/import` from the extension. The previous `analyse=1` field was a no-op
  for two reasons found in lila's `Importer.scala`: the analysis is queued only
  on the HTML branch of `/import`, never on the JSON branch, and only when the
  request carries a logged-in session. Cross-origin POSTs to `/import` are
  rejected with HTTP 403, so submitting from inside the Lichess tab is the only
  way to satisfy both conditions.
- Toasts render inside a shadow root with `role="status"`, so Chess.com's CSS
  cannot affect them and screen readers announce them.
- Removed the unused `activeTab` permission; `scripting` is now actually used.
- Icons are square and shipped at 16/48/128 instead of one 713×665 PNG.
- Content scripts are restricted to `https://(www.)chess.com`.
- Concurrent exports on the same tab are ignored.

### Added

- Unit tests (`node:test`), ESLint, Prettier and a GitHub Actions CI workflow.
- `npm run package` to build a Web Store zip.
- This changelog.

## [1.1]

- Error handling, request timeouts, input validation and the auto-analyse toggle.

## [1.0]

- Initial release.
