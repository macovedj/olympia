const STORAGE_TRACK_KEY = 'olympiaNowPlaying';
const STORAGE_TAB_KEY = 'olympiaSpotifyTabId';
const STORAGE_ENABLED_KEY = 'olympiaEnabled';

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get([STORAGE_ENABLED_KEY], (res) => {
    if (typeof res[STORAGE_ENABLED_KEY] !== 'boolean') {
      chrome.storage.local.set({ [STORAGE_ENABLED_KEY]: true });
    }
  });
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return;

  if (msg.type === 'olympia_spotify_update') {
    const tabId = sender.tab?.id ?? null;
    const track = msg.track && typeof msg.track.title === 'string' ? msg.track : null;
    chrome.storage.local.set({
      [STORAGE_TRACK_KEY]: track,
      [STORAGE_TAB_KEY]: track ? tabId : null,
    });
    sendResponse?.({ ok: true });
    return;
  }

  if (msg.type === 'olympia_set_enabled') {
    chrome.storage.local.set({ [STORAGE_ENABLED_KEY]: Boolean(msg.enabled) });
    sendResponse?.({ ok: true });
    return;
  }
});

chrome.tabs.onRemoved.addListener((closedTabId) => {
  chrome.storage.local.get([STORAGE_TAB_KEY], (res) => {
    if (res[STORAGE_TAB_KEY] === closedTabId) {
      chrome.storage.local.set({
        [STORAGE_TRACK_KEY]: null,
        [STORAGE_TAB_KEY]: null,
      });
    }
  });
});
