/**
 * Pure helpers for locating a Chess.com game and its PGN.
 *
 * Everything here is side-effect free and free of `chrome.*` APIs so it can be
 * unit tested under Node (see `test/chess-game.test.js`).
 */

/** Chess.com game categories that expose a `/callback/<type>/game/<id>` endpoint. */
const GAME_TYPES = ["live", "daily"];

/** How many monthly archives we are willing to probe before giving up. */
export const MAX_ARCHIVE_PROBES = 3;

const isNumericId = (segment) => /^\d+$/.test(segment);

/**
 * Extracts the game id and category from a Chess.com URL.
 *
 * Matching is done on path *segments* rather than with a substring regex, so
 * unrelated paths that merely contain "/game/" (e.g. `/a/game/999`) are
 * rejected instead of producing a bogus id.
 *
 * @param {string} rawUrl
 * @returns {{id: string, type: ('live'|'daily'|null)}|null}
 *   `type` is null when the URL does not state the category.
 */
export function parseGameRef(rawUrl) {
  let segments;
  try {
    segments = new URL(rawUrl).pathname.split("/").filter(Boolean);
  } catch {
    return null;
  }

  // `/analysis/game/live/123` is the same game as `/game/live/123`.
  if (segments[0] === "analysis") segments = segments.slice(1);

  const [first, second, third] = segments;

  // /game/live/123 and /game/daily/123
  if (first === "game" && GAME_TYPES.includes(second) && isNumericId(third)) {
    return { id: third, type: second };
  }
  // /live/game/123 and /daily/game/123
  if (GAME_TYPES.includes(first) && second === "game" && isNumericId(third)) {
    return { id: third, type: first };
  }
  // /game/123 — the id is valid but the category is not stated. Live and daily
  // ids share a numbering space and BOTH callback endpoints answer 200 for the
  // same number with *different* games, so guessing here would silently import
  // a stranger's game. Report the ambiguity instead.
  if (first === "game" && isNumericId(second)) {
    return { id: second, type: null };
  }

  return null;
}

/**
 * Private endpoint that returns a game's metadata (and sometimes its PGN).
 * Live and daily games live under different paths — using the live one for a
 * daily game returns a 404.
 *
 * @param {{id: string, type: ('live'|'daily')}} ref
 * @returns {string}
 */
export function callbackUrl({ id, type }) {
  return `https://www.chess.com/callback/${type}/game/${id}`;
}

/** Parses a PGN `YYYY.MM.DD` date tag. */
function parsePgnDate(value) {
  const match = /^(\d{4})\.(\d{2})\.(\d{2})$/.exec(String(value ?? ""));
  if (!match) return null;
  const [, year, month] = match;
  if (Number(month) < 1 || Number(month) > 12) return null;
  return { year, month };
}

/** Converts a Unix timestamp in seconds to a `{year, month}` pair in UTC. */
function monthFromUnixSeconds(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) {
    return null;
  }
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return null;
  return {
    year: String(date.getUTCFullYear()),
    month: String(date.getUTCMonth() + 1).padStart(2, "0"),
  };
}

function shiftMonth({ year, month }, delta) {
  const index = Number(year) * 12 + (Number(month) - 1) + delta;
  return {
    year: String(Math.floor(index / 12)),
    month: String((index % 12) + 1).padStart(2, "0"),
  };
}

/**
 * Monthly archives that may contain the game, most likely first.
 *
 * Chess.com buckets its public archives by the month a game *ended*, while the
 * PGN `Date` tag is when it *started*. For daily games those are routinely
 * months apart, and even a blitz game started at 23:59 UTC can end in the next
 * month. `game.endTime` (Unix seconds) is the only authoritative end date the
 * callback endpoint exposes — the `EndDate` PGN tag is absent for live games —
 * so it comes first, with the neighbouring months as fallbacks.
 *
 * @param {{endTime?: number, pgnHeaders?: Record<string, string>}} game
 * @returns {Array<{year: string, month: string}>} Possibly empty.
 */
export function archiveMonths(game = {}) {
  const headers = game.pgnHeaders ?? {};
  const endTime = monthFromUnixSeconds(game.endTime);
  const endDate = parsePgnDate(headers.EndDate);
  const startDate = parsePgnDate(headers.Date);
  const anchor = endTime ?? endDate ?? startDate;

  const candidates = [
    endTime,
    endDate,
    startDate,
    anchor && shiftMonth(anchor, 1),
    anchor && shiftMonth(anchor, -1),
  ];

  const seen = new Set();
  const months = [];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const key = `${candidate.year}-${candidate.month}`;
    if (seen.has(key)) continue;
    seen.add(key);
    months.push(candidate);
  }

  return months.slice(0, MAX_ARCHIVE_PROBES);
}

/**
 * Public monthly-archive endpoint for a player.
 * The username comes from PGN data, so it is encoded rather than interpolated.
 *
 * @param {string} username
 * @param {{year: string, month: string}} month
 * @returns {string}
 */
export function archiveUrl(username, { year, month }) {
  return `https://api.chess.com/pub/player/${encodeURIComponent(
    username.toLowerCase(),
  )}/games/${year}/${month}`;
}

/**
 * Finds a game in an archive payload by exact id.
 *
 * A substring match on the URL is unsafe: searching for "12345" would happily
 * return game 1234567890 and silently import the wrong game.
 *
 * @param {unknown} games Archive `games` array (untrusted shape).
 * @param {string} id
 * @returns {object|null}
 */
export function findGameById(games, id) {
  if (!Array.isArray(games)) return null;
  return (
    games.find((game) => {
      if (!game || typeof game.url !== "string") return false;
      const ref = parseGameRef(game.url);
      return ref !== null && ref.id === id;
    }) ?? null
  );
}

/**
 * Where to send the user once the PGN is on Lichess.
 *
 * `/analysis/<id>` opens the analysis board with the local engine available to
 * anonymous users; `/<id>` is the plain replay view.
 *
 * @param {string} lichessGameId
 * @param {boolean} analyse
 * @returns {string}
 */
export function lichessGameUrl(lichessGameId, analyse) {
  const base = "https://lichess.org";
  return analyse ? `${base}/analysis/${lichessGameId}` : `${base}/${lichessGameId}`;
}
