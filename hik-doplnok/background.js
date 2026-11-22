// Klik na ikonu doplnku prepne nástroj a pôvodné rozhranie kamery.
chrome.action.onClicked.addListener((tab) => {
  if (tab.id == null) return;
  chrome.tabs.sendMessage(tab.id, { type: 'hik-toggle' }).catch(() => {});
});
