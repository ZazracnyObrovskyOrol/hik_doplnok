// Klik na ikonu doplnku prepne nástroj a pôvodné rozhranie kamery.
browser.browserAction.onClicked.addListener((tab) => {
  if (tab.id == null) return;
  browser.tabs.sendMessage(tab.id, { type: 'hik-toggle' }).catch(() => {});
});
