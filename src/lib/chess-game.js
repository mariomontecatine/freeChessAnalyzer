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
  // /game/123 — this is what Chess.com leaves in the address bar when a game
  // ends, so it matters most of all. The category is missing and live and daily
  // ids share a numbering space, so the caller must resolve it by asking both
  // callback endpoints rather than guessing.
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
    String(username).toLowerCase(),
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
 * Extracts every game reference found in a list of URL-ish strings, keeping the
 * first occurrence of each id.
 *
 * @param {Array<string>} values
 * @returns {Array<{id: string, type: 'live'|'daily'}>}
 */
export function collectGameRefs(values = []) {
  const seen = new Set();
  const refs = [];
  for (const value of values) {
    if (typeof value !== "string") continue;
    const ref = parseGameRef(value);
    if (!ref?.type || seen.has(ref.id)) continue;
    seen.add(ref.id);
    refs.push(ref);
  }
  return refs;
}

/** Game ids grow monotonically, so the largest is the most recently played. */
function newest(refs) {
  return refs.reduce(
    (best, ref) => (best === null || Number(ref.id) > Number(best.id) ? ref : best),
    null,
  );
}

/**
 * Picks the game a page is "about" from the links it exposes.
 *
 * Needed because Chess.com's play interface keeps the URL at /play/online when
 * a game ends and shows the result in a modal, so there is no id to parse. The
 * strategies run in descending order of confidence, and none of them depends on
 * Chess.com's class names:
 *
 *   1. `<link rel=canonical>` / `og:url` — what the page says it is.
 *   2. Links inside an open dialog — the end-of-game modal.
 *   3. Any game link on the page, newest id first.
 *
 * @param {{canonical?: string, og?: string, inDialog?: string[], anywhere?: string[]}} page
 * @returns {{id: string, type: 'live'|'daily'}|null}
 */
export function pickGameRef(page = {}) {
  for (const value of [page.canonical, page.og]) {
    const ref = parseGameRef(value ?? "");
    if (ref?.type) return ref;
  }
  for (const list of [page.inDialog, page.anywhere]) {
    const refs = collectGameRefs(list ?? []);
    if (refs.length > 0) return newest(refs);
  }
  return null;
}

/**
 * Whether a page's title refers to both players of a game.
 *
 * Used only to break a tie when a bare `/game/<id>` URL resolves in both the
 * live and the daily namespace, which happens for the low id ranges where the
 * two overlap.
 *
 * @param {string} text Page title, or any text identifying the game.
 * @param {Record<string, string>} pgnHeaders
 * @returns {boolean}
 */
export function mentionsBothPlayers(text, pgnHeaders = {}) {
  const haystack = String(text ?? "").toLowerCase();
  const white = String(pgnHeaders.White ?? "").toLowerCase();
  const black = String(pgnHeaders.Black ?? "").toLowerCase();
  if (!haystack || !white || !black) return false;
  return haystack.includes(white) && haystack.includes(black);
}

/** The only origin the PGN is ever handed to. */
export const LICHESS_ORIGIN = "https://lichess.org";

/**
 * Lichess' PGN import page.
 *
 * The PGN is filled into this page's form rather than passed as a query
 * parameter: `/paste?pgn=…` returns HTTP 400 beyond roughly 2 KB of query
 * string, and a Chess.com PGN with clock annotations is comfortably larger.
 */
export const LICHESS_PASTE_URL = `${LICHESS_ORIGIN}/paste`;

/**
 * Whether a URL is served by Lichess itself.
 *
 * Compared on the parsed origin rather than with a prefix test, so lookalikes
 * such as `https://lichess.org.example.com/` and `https://evil/?x=lichess.org`
 * are rejected. Used to make sure the game is never typed into a page that
 * merely happens to be open in the tab we created.
 *
 * @param {string|undefined} rawUrl
 * @returns {boolean}
 */
export function isLichessUrl(rawUrl) {
  try {
    return new URL(rawUrl ?? "").origin === LICHESS_ORIGIN;
  } catch {
    return false;
  }
}
