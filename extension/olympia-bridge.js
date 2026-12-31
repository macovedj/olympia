(() => {
  const CHANNEL = 'olympia-now-playing-ext';
  const STORAGE_TRACK_KEY = 'olympiaNowPlaying';
  const STORAGE_ENABLED_KEY = 'olympiaEnabled';
  const VERSION = chrome.runtime.getManifest().version || '1.0.0';

  function emitState(track, enabled) {
    const isEnabled = enabled !== false;
    window.postMessage(
      {
        channel: CHANNEL,
        type: 'state',
        version: VERSION,
        enabled: isEnabled,
        nowPlaying: isEnabled ? track || null : null,
      },
      window.location.origin
    );
  }

  function syncFromStorage() {
    chrome.storage.local.get([STORAGE_TRACK_KEY, STORAGE_ENABLED_KEY], (res) => {
      if (chrome.runtime.lastError) return;
      emitState(res[STORAGE_TRACK_KEY] ?? null, res[STORAGE_ENABLED_KEY]);
    });
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (STORAGE_TRACK_KEY in changes || STORAGE_ENABLED_KEY in changes) {
      syncFromStorage();
    }
  });

  window.addEventListener('message', (event) => {
    if (event.source !== window || event.origin !== window.location.origin) return;
    const data = event.data;
    if (!data || data.channel !== CHANNEL) return;

    if (data.type === 'ping') {
      syncFromStorage();
    } else if (data.type === 'set_enabled') {
      chrome.runtime.sendMessage({ type: 'olympia_set_enabled', enabled: Boolean(data.enabled) }, () => {
        void chrome.runtime.lastError;
        syncFromStorage();
      });
    }
  });

  syncFromStorage();
})();
