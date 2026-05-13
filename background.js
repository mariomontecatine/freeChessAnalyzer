// Fix #11: Initialise storage defaults and context menu on install
chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.set({ autoAnalyse: true });
  chrome.contextMenus.create({
    id: "toggleAutoAnalyse",
    title: "Auto-analyze on Lichess: ON",
    contexts: ["action"],
  });
});

// Fix #11: Toggle auto-analysis preference via right-click on the extension icon
chrome.contextMenus.onClicked.addListener((info) => {
  if (info.menuItemId === "toggleAutoAnalyse") {
    chrome.storage.local.get("autoAnalyse", ({ autoAnalyse }) => {
      const next = !autoAnalyse;
      chrome.storage.local.set({ autoAnalyse: next });
      chrome.contextMenus.update("toggleAutoAnalyse", {
        title: `Auto-analyze on Lichess: ${next ? "ON" : "OFF"}`,
      });
    });
  }
});

// Fix #6: Use URL parsing instead of string includes to prevent spoofing
chrome.action.onClicked.addListener((tab) => {
  try {
    const { hostname } = new URL(tab.url);
    if (hostname === "www.chess.com" || hostname === "chess.com") {
      chrome.tabs.sendMessage(tab.id, { action: "exportGame" });
    }
  } catch (_) {
    // Invalid or missing tab URL — do nothing
  }
});
