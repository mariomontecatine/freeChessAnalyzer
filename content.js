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
  toast.style.zIndex = "10000";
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
  const match = url.match(
    /(\/game\/live\/|\/live\/game\/|\/game\/daily\/|\/game\/)(\d+)/,
  );
  return match ? match[2] : null;
}

async function exportToLichess() {
  const gameId = getGameId();

  if (!gameId) {
    showNotification("⚠️ Game ID not found. Open a game first.", "error");
    return;
  }

  showNotification("⏳ Fetching PGN from Chess.com...");

  try {
    const responseMeta = await fetch(
      `https://www.chess.com/callback/live/game/${gameId}`,
      { credentials: "include" },
    );

    if (!responseMeta.ok) throw new Error("Failed to connect to Chess.com API");
    const metaData = await responseMeta.json();

    if (!metaData.game || !metaData.game.pgnHeaders) {
      throw new Error("Game data not available.");
    }

    const username = metaData.game.pgnHeaders.White;
    const dateStr = metaData.game.pgnHeaders.Date;
    const [year, month] = dateStr.split(".");

    const publicApiUrl = `https://api.chess.com/pub/player/${username}/games/${year}/${month}`;

    const responsePublic = await fetch(publicApiUrl, { cache: "no-store" });
    const archives = await responsePublic.json();

    const targetGame = archives.games.find((g) => g.url.includes(gameId));

    if (!targetGame || !targetGame.pgn) {
      throw new Error("PGN not found in public API yet.");
    }

    const pgn = targetGame.pgn;
    showNotification("✅ PGN found! Opening Lichess...");

    uploadToLichessViaForm(pgn);
  } catch (error) {
    console.error(error);
    showNotification(`❌ Error: ${error.message}`, "error");
  }
}

function uploadToLichessViaForm(pgnString) {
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
  inputAnalyse.value = "1";

  form.appendChild(inputPgn);
  form.appendChild(inputAnalyse);

  document.body.appendChild(form);
  form.submit();
  document.body.removeChild(form);
}

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  if (request.action === "exportGame") {
    exportToLichess();
  }
});
