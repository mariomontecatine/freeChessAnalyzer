function showNotification(message, type = "info") {
  const existing = document.getElementById("lichess-toast");
  if (existing) existing.remove();

  const toast = document.createElement("div");
  toast.id = "lichess-toast";
  toast.innerText = message;

  toast.style.position = "fixed";
  toast.style.top = "20px";
  toast.style.right = "20px";
  toast.style.padding = "12px 20px";
  toast.style.backgroundColor = type === "error" ? "#ff4d4d" : "#363636";
  toast.style.color = "white";
  toast.style.borderRadius = "8px";
  toast.style.zIndex = "2147483647"; // Fix #: max z-index to avoid conflicts with Chess.com UI
  toast.style.fontFamily = "Arial, sans-serif";
  toast.style.boxShadow = "0 4px 12px rgba(0,0,0,0.3)";
  toast.style.opacity = "0";
  toast.style.transition = "opacity 0.3s ease";
  toast.style.pointerEvents = "none";

  document.body.appendChild(toast);

  requestAnimationFrame(() => {
    toast.style.opacity = "1";
  });

  setTimeout(() => {
    toast.style.opacity = "0";
    setTimeout(() => toast.remove(), 300);
  }, 4000);
}

function getGameId() {
  const url = window.location.href;
  // Fix #9: Extended pattern to cover /analysis/game/... URLs too
  const match = url.match(
    /(?:\/analysis)?(?:\/game\/live\/|\/live\/game\/|\/game\/daily\/|\/game\/)(\d+)/,
  );
  return match ? match[1] : null;
}

// Fix #4: Centralised fetch with AbortController timeout
function fetchWithTimeout(url, options = {}, timeoutMs = 10000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() =>
    clearTimeout(timer),
  );
}

async function exportToLichess() {
  const gameId = getGameId();

  if (!gameId) {
    showNotification("⚠️ Game ID not found. Open a game first.", "error");
    return;
  }

  showNotification("⏳ Fetching PGN from Chess.com...");

  try {
    const responseMeta = await fetchWithTimeout(
      `https://www.chess.com/callback/live/game/${gameId}`,
      { credentials: "include" },
    );

    if (!responseMeta.ok) {
      throw new Error(
        `Failed to connect to Chess.com API (${responseMeta.status})`,
      );
    }

    const metaData = await responseMeta.json();

    if (!metaData.game || !metaData.game.pgnHeaders) {
      throw new Error("Game data not available.");
    }

    // Fix #7: Validate that White and Date headers actually exist
    const username = metaData.game.pgnHeaders.White;
    const dateStr = metaData.game.pgnHeaders.Date;

    if (!username || !dateStr) {
      throw new Error("Missing player or date information in game metadata.");
    }

    // Fix #3: Validate date format before splitting
    if (!/^\d{4}\.\d{2}\.\d{2}$/.test(dateStr)) {
      throw new Error(
        `Unexpected date format: "${dateStr}". Cannot build API URL.`,
      );
    }

    // Fix #8: Use PGN from private API directly when available, skipping second fetch
    if (metaData.game.pgn) {
      showNotification("✅ PGN found! Opening Lichess...");
      await uploadToLichessViaForm(metaData.game.pgn);
      return;
    }

    const [year, month] = dateStr.split(".");
    const publicApiUrl = `https://api.chess.com/pub/player/${username}/games/${year}/${month}`;

    // Fix #1: Check .ok before parsing public API response
    const responsePublic = await fetchWithTimeout(publicApiUrl, {
      cache: "no-store",
    });
    if (!responsePublic.ok) {
      throw new Error(
        `Chess.com public API error (${responsePublic.status}). Try again in a few seconds.`,
      );
    }
    const archives = await responsePublic.json();

    // Fix #2: Validate archives.games exists and is an array before calling .find()
    if (!archives.games || !Array.isArray(archives.games)) {
      throw new Error("Unexpected response from Chess.com public API.");
    }

    const targetGame = archives.games.find((g) => g.url.includes(gameId));

    // Fix #10: Actionable error message instead of a dead-end
    if (!targetGame || !targetGame.pgn) {
      throw new Error(
        "PGN not available yet — the game may still be processing. Wait a few seconds and try again.",
      );
    }

    showNotification("✅ PGN found! Opening Lichess...");
    await uploadToLichessViaForm(targetGame.pgn);
  } catch (error) {
    if (error.name === "AbortError") {
      showNotification(
        "❌ Request timed out. Check your connection and try again.",
        "error",
      );
    } else {
      console.error(error);
      showNotification(`❌ ${error.message}`, "error");
    }
  }
}

async function uploadToLichessViaForm(pgnString) {
  // Fix #11: Read user preference from storage instead of hardcoding
  const { autoAnalyse = true } = await chrome.storage.local.get("autoAnalyse");

  const form = document.createElement("form");
  form.method = "POST";
  form.action = "https://lichess.org/api/import";
  form.target = "_blank";

  const inputPgn = document.createElement("input");
  inputPgn.type = "hidden";
  inputPgn.name = "pgn";
  inputPgn.value = pgnString;

  const inputAnalyse = document.createElement("input");
  inputAnalyse.type = "hidden";
  inputAnalyse.name = "analyse";
  inputAnalyse.value = autoAnalyse ? "1" : "0";

  form.appendChild(inputPgn);
  form.appendChild(inputAnalyse);

  document.body.appendChild(form);
  form.submit();
  document.body.removeChild(form);
}

// Fix #5: Return true to keep channel open for async sendResponse
// Fix #14: Guard against duplicate listener registration on script re-injection
if (!window._lichessExportListenerRegistered) {
  window._lichessExportListenerRegistered = true;
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    if (request.action === "exportGame") {
      exportToLichess()
        .then(() => sendResponse({ success: true }))
        .catch((err) => sendResponse({ success: false, error: err.message }));
      return true;
    }
  });
}
