import {
  archiveMonths,
  archiveUrl,
  callbackUrl,
  findGameById,
  lichessGameUrl,
  parseGameRef,
} from "./lib/chess-game.js";

const MENU_ID = "toggleAutoAnalyse";
const CONTENT_SCRIPT = "src/content.js";
const REQUEST_TIMEOUT_MS = 10_000;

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

/** Fetches the private metadata for a game of a known category. */
async function fetchGameMetadata(ref) {
  const response = await fetchWithTimeout(callbackUrl(ref), {
    credentials: "include",
  });

  if (response.status === 401 || response.status === 403) {
    throw new Error("Log in to Chess.com and try again.");
  }
  if (response.status === 404) {
    throw new Error("Chess.com does not know this game. Is it finished?");
  }
  if (!response.ok) {
    throw new Error(`Chess.com did not return the game (HTTP ${response.status}).`);
  }

  const data = await response.json();
  if (!data?.game?.pgnHeaders) {
    throw new Error("Chess.com returned no data for this game.");
  }
  return data.game;
}

/** Walks the candidate monthly archives looking for the game's PGN. */
async function fetchPgnFromArchives(game, gameId) {
  const username = game.pgnHeaders.White;
  if (!username) throw new Error("Game metadata has no player information.");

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

/** Imports a PGN into Lichess and returns the URL to open. */
async function importToLichess(pgn, analyse) {
  const response = await fetchWithTimeout("https://lichess.org/api/import", {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({ pgn }).toString(),
  });

  if (response.status === 429) {
    throw new Error("Lichess rate limit reached. Try again in a few minutes.");
  }
  if (!response.ok) {
    throw new Error(`Lichess rejected the import (HTTP ${response.status}).`);
  }

  const { id } = await response.json();
  if (!id) throw new Error("Lichess did not return a game id.");
  return lichessGameUrl(id, analyse);
}

/* -------------------------------------------------------------------------- */
/* Main flow                                                                  */
/* -------------------------------------------------------------------------- */

async function exportGame(tab) {
  const ref = parseGameRef(tab.url);
  if (!ref) {
    await notify(tab.id, "⚠️ Open a finished game first.", "error");
    return;
  }
  if (ref.type === null) {
    // Live and daily ids share a numbering space and both endpoints answer for
    // the same number with different games. Refusing beats importing a random
    // stranger's game.
    await notify(
      tab.id,
      "⚠️ This URL does not say whether the game is live or daily. Open it from the game page.",
      "error",
    );
    return;
  }

  await notify(tab.id, "⏳ Fetching the PGN from Chess.com…");

  const game = await fetchGameMetadata(ref);
  // The callback endpoint returns an encoded `moveList` rather than a PGN for
  // the game types checked so far, but it costs one property read to skip the
  // archive round-trip whenever a PGN is present.
  const pgn = game.pgn ?? (await fetchPgnFromArchives(game, ref.id));

  const analyse = await getAutoAnalyse();
  await notify(tab.id, "✅ PGN found. Importing into Lichess…");

  const url = await importToLichess(pgn, analyse);
  await chrome.tabs.create({ url, index: tab.index + 1 });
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
