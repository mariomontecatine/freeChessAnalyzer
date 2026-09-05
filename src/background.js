import {
  archiveMonths,
  archiveUrl,
  callbackUrl,
  findGameById,
  isLichessUrl,
  LICHESS_PASTE_URL,
  parseGameRef,
  mentionsBothPlayers,
  pickGameRef,
} from "./lib/chess-game.js";

const MENU_ID = "toggleAutoAnalyse";
const CONTENT_SCRIPT = "src/content.js";
const REQUEST_TIMEOUT_MS = 10_000;
const TAB_LOAD_TIMEOUT_MS = 15_000;

/** Tabs with an export already in flight, so a double click cannot import twice. */
const busyTabs = new Set();

/* -------------------------------------------------------------------------- */
/* Preferences                                                                */
/* -------------------------------------------------------------------------- */

async function getAutoAnalyse() {
  try {
    const { autoAnalyse } = await chrome.storage.local.get("autoAnalyse");
    return autoAnalyse ?? true;
  } catch (error) {
    console.warn("[lichess-export] could not read preferences:", error);
    return true;
  }
}

const menuTitle = (autoAnalyse) =>
  `Auto-analyse on Lichess: ${autoAnalyse ? "ON" : "OFF"}`;

async function buildMenu() {
  const autoAnalyse = await getAutoAnalyse();
  // Menus do not survive an extension reload, so recreate rather than update.
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: MENU_ID,
    title: menuTitle(autoAnalyse),
    contexts: ["action"],
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  try {
    // Seed the default only when unset: `onInstalled` also fires on update, and
    // overwriting here would silently reset the user's choice on every release.
    const stored = await chrome.storage.local.get("autoAnalyse");
    if (typeof stored.autoAnalyse !== "boolean") {
      await chrome.storage.local.set({ autoAnalyse: true });
    }
  } catch (error) {
    console.warn("[lichess-export] could not seed preferences:", error);
  }
  await buildMenu();
});

// Keeps the menu label in sync after a browser restart.
chrome.runtime.onStartup.addListener(() => {
  buildMenu();
});

chrome.contextMenus.onClicked.addListener(async (info) => {
  if (info.menuItemId !== MENU_ID) return;
  const next = !(await getAutoAnalyse());
  await chrome.storage.local.set({ autoAnalyse: next });
  await chrome.contextMenus.update(MENU_ID, { title: menuTitle(next) });
});

/* -------------------------------------------------------------------------- */
/* Toasts                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Shows a toast in the page, injecting the content script first if the tab was
 * opened before the extension was installed or reloaded. Without this fallback
 * `sendMessage` rejects with "Receiving end does not exist" and the click
 * appears to do nothing at all.
 */
async function notify(tabId, message, type = "info") {
  try {
    await chrome.tabs.sendMessage(tabId, { action: "toast", message, type });
  } catch {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: [CONTENT_SCRIPT],
      });
      await chrome.tabs.sendMessage(tabId, { action: "toast", message, type });
    } catch (error) {
      // The page may be a restricted URL; there is nothing else we can do.
      console.warn("[lichess-export] could not reach tab", tabId, error);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Networking                                                                 */
/* -------------------------------------------------------------------------- */

async function fetchWithTimeout(url, options = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetches a game from one of the two callback namespaces.
 * Returns null when that namespace has no such game, so the caller can try the
 * other one instead of treating a 404 as a hard failure.
 */
async function fetchGameByType(id, type) {
  const response = await fetchWithTimeout(callbackUrl({ id, type }), {
    credentials: "include",
  });

  if (response.status === 404) return null;
  if (response.status === 401 || response.status === 403) {
    throw new Error("Log in to Chess.com and try again.");
  }
  if (!response.ok) {
    throw new Error(`Chess.com did not return the game (HTTP ${response.status}).`);
  }

  const data = await response.json();
  return data?.game?.pgnHeaders ? data.game : null;
}

/**
 * Resolves a reference to the actual game.
 *
 * A bare `/game/<id>` URL — what Chess.com leaves in the address bar when a game
 * ends — does not say whether the id belongs to the live or the daily namespace.
 * Both are asked: in practice only one answers, because the id ranges have long
 * since diverged. For the low ids where they still overlap, both answer with
 * *different* games, and the page title decides which one is on screen.
 */
async function resolveGame(ref, tabId) {
  const missing = () =>
    new Error("Chess.com does not have this game yet. Is it finished?");

  if (ref.type) {
    const game = await fetchGameByType(ref.id, ref.type);
    if (!game) throw missing();
    return game;
  }

  // allSettled, not all: a 401 or a 5xx on one namespace must not discard a
  // perfectly good answer from the other. The error is only surfaced when
  // neither namespace produced a game.
  const outcomes = await Promise.allSettled([
    fetchGameByType(ref.id, "live"),
    fetchGameByType(ref.id, "daily"),
  ]);
  const found = outcomes
    .filter((outcome) => outcome.status === "fulfilled" && outcome.value)
    .map((outcome) => outcome.value);

  if (found.length === 0) {
    const failure = outcomes.find((outcome) => outcome.status === "rejected");
    throw failure ? failure.reason : missing();
  }
  if (found.length === 1) return found[0];

  const page = await readPageContext(tabId);
  const identity = `${page.title ?? ""} ${page.ogTitle ?? ""}`;
  const matches = found.filter((game) =>
    mentionsBothPlayers(identity, game.pgnHeaders),
  );
  if (matches.length === 1) return matches[0];

  throw new Error(
    "A live and a daily game share this number. Open the game from its own page to disambiguate.",
  );
}

/** Walks the candidate monthly archives looking for the game's PGN. */
async function fetchPgnFromArchives(game, gameId) {
  const username = game.pgnHeaders?.White;
  if (typeof username !== "string" || !username) {
    throw new Error("Game metadata has no player information.");
  }

  const months = archiveMonths(game);
  if (months.length === 0) {
    throw new Error("Game metadata has no usable date, cannot locate the PGN.");
  }

  for (const month of months) {
    const response = await fetchWithTimeout(archiveUrl(username, month), {
      cache: "no-store",
    });
    if (response.status === 404) continue; // No archive for that month.
    if (!response.ok) {
      throw new Error(
        `Chess.com public API error (HTTP ${response.status}). Try again shortly.`,
      );
    }

    const payload = await response.json();
    const match = findGameById(payload?.games, gameId);
    if (match?.pgn) return match.pgn;
  }

  throw new Error(
    "PGN not published yet — the game may still be processing. Wait a few seconds and retry.",
  );
}

/**
 * Runs inside the Chess.com page. Gathers anything that looks like a link to a
 * game so the service worker can work out which game is on screen.
 *
 * Returns raw strings rather than a parsed result because the parsing lives in
 * the unit-tested library, which a content script cannot import.
 */
function collectGameLinks() {
  const inDialog = [];
  const anywhere = [];

  for (const anchor of document.querySelectorAll("a[href]")) {
    if (!/\/(?:game|live|daily)\//.test(anchor.href)) continue;
    const dialog = anchor.closest('[role="dialog"], dialog, [class*="modal"]');
    (dialog ? inDialog : anywhere).push(anchor.href);
  }

  return {
    canonical: document.querySelector('link[rel="canonical"]')?.href,
    og: document.querySelector('meta[property="og:url"]')?.content,
    title: document.title,
    ogTitle: document.querySelector('meta[property="og:title"]')?.content,
    inDialog,
    anywhere,
  };
}

/** Reads the links and titles the Chess.com page exposes. */
async function readPageContext(tabId) {
  try {
    const [outcome] = await chrome.scripting.executeScript({
      target: { tabId },
      func: collectGameLinks,
    });
    return outcome?.result ?? {};
  } catch (error) {
    console.warn("[lichess-export] could not scan the page:", error);
    return {};
  }
}

/**
 * Runs inside the Lichess import page.
 *
 * Submitting from within lichess.org is what makes the computer-analysis
 * request possible at all: the POST then carries `Origin: https://lichess.org`
 * (lila rejects cross-origin POSTs to /import with HTTP 403) and the user's
 * session cookie, which is what lila's `ctx.me` check requires before it will
 * queue a fishnet analysis.
 */
function fillLichessImportForm(pgn, analyse) {
  const form = document.querySelector('form[action="/import"]');
  const textarea = form?.querySelector('textarea[name="pgn"]');
  if (!textarea) return false;

  textarea.value = pgn;
  textarea.dispatchEvent(new Event("input", { bubbles: true }));

  const analyseBox = form.querySelector('input[name="analyse"]');
  if (analyseBox) analyseBox.checked = Boolean(analyse);

  // requestSubmit runs the page's own submit handlers; submit() does not.
  if (typeof form.requestSubmit === "function") form.requestSubmit();
  else form.submit();
  return true;
}

/** Resolves once `tabId` has finished loading, is gone, or the timeout expires. */
function whenTabLoaded(tabId) {
  return new Promise((resolve) => {
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      clearTimeout(timer);
      resolve();
    };
    // The URL is checked too: a freshly created tab can report "complete" for
    // its initial blank document before the navigation to Lichess even starts.
    const onUpdated = (id, info, updated) => {
      if (id === tabId && info.status === "complete" && isLichessUrl(updated?.url)) {
        done();
      }
    };
    const onRemoved = (id) => {
      if (id === tabId) done();
    };

    const timer = setTimeout(done, TAB_LOAD_TIMEOUT_MS);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);

    // The page can be up before the listener is attached — on a warm connection
    // that is the common case. Without this poll the export would then sit out
    // the whole timeout with the finished page already on screen.
    chrome.tabs.get(tabId).then(
      (tab) => {
        if (tab.status === "complete" && isLichessUrl(tab.url)) done();
      },
      () => done(), // Tab already closed.
    );
  });
}

/**
 * Opens Lichess' import page and hands it the PGN.
 *
 * Importing through `POST /api/import` from here would be simpler, but that
 * endpoint's JSON branch never queues an analysis — lila only calls fishnet on
 * the HTML branch of /import, which is unreachable from an extension origin.
 */
async function openLichessImport(pgn, analyse, openerTab) {
  const tab = await chrome.tabs.create({
    url: LICHESS_PASTE_URL,
    // Without an explicit window the tab lands in whichever one is focused,
    // where `openerTab.index` means something else entirely.
    windowId: openerTab.windowId,
    index: openerTab.index + 1,
    openerTabId: openerTab.id,
  });

  await whenTabLoaded(tab.id);

  // A redirect, a slow load that hit the timeout, or the user typing in the
  // address bar can all leave something other than Lichess in this tab. The
  // game is never handed to a page that is not Lichess' own. `url` is only
  // populated for hosts we hold permission on, so anything else fails closed.
  const loaded = await chrome.tabs.get(tab.id).catch(() => null);
  if (!loaded || !isLichessUrl(loaded.url)) {
    throw new Error(
      "The Lichess tab went somewhere else before the game could be sent. Try again.",
    );
  }

  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: fillLichessImportForm,
    args: [pgn, analyse],
  });

  if (result?.result !== true) {
    throw new Error(
      "Could not fill the Lichess import form. Paste the PGN manually in the tab that just opened.",
    );
  }
}

/* -------------------------------------------------------------------------- */
/* Main flow                                                                  */
/* -------------------------------------------------------------------------- */

async function exportGame(tab) {
  // The URL is the fastest source. Chess.com's play interface can also leave it
  // without any id at all, in which case the page itself is asked.
  const ref = parseGameRef(tab.url) ?? pickGameRef(await readPageContext(tab.id));

  if (!ref) {
    await notify(
      tab.id,
      "⚠️ No finished game found on this page. Open the game or its review.",
      "error",
    );
    return;
  }

  await notify(tab.id, "⏳ Fetching the PGN from Chess.com…");

  const game = await resolveGame(ref, tab.id);
  // The callback endpoint returns an encoded `moveList` rather than a PGN for
  // the game types checked so far, but it costs one property read to skip the
  // archive round-trip whenever a PGN is present.
  const pgn = game.pgn ?? (await fetchPgnFromArchives(game, ref.id));

  const analyse = await getAutoAnalyse();
  await notify(tab.id, "✅ PGN found. Sending it to Lichess…");

  await openLichessImport(pgn, analyse, tab);
}

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab?.id) return;

  let hostname;
  try {
    ({ hostname } = new URL(tab.url ?? ""));
  } catch {
    return; // No host permission for this tab, or no URL at all.
  }
  if (hostname !== "www.chess.com" && hostname !== "chess.com") return;

  if (busyTabs.has(tab.id)) return; // Guard against double clicks.
  busyTabs.add(tab.id);

  try {
    await exportGame(tab);
  } catch (error) {
    const message =
      error.name === "AbortError"
        ? "❌ Request timed out. Check your connection and retry."
        : `❌ ${error.message}`;
    console.error("[lichess-export]", error);
    await notify(tab.id, message, "error");
  } finally {
    busyTabs.delete(tab.id);
  }
});

chrome.tabs.onRemoved.addListener((tabId) => busyTabs.delete(tabId));
