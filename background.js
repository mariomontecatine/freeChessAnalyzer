chrome.action.onClicked.addListener((tab) => {
  if (tab.url.includes("chess.com")) {
    chrome.tabs.sendMessage(tab.id, { action: "exportGame" });
  }
});
