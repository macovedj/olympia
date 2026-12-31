(() => {
  let lastKey = '__init__';
  let lastSentAt = 0;
  let debounceTimer = 0;

  function safeSpotifyUrl(rawHref) {
    if (!rawHref) return undefined;
    try {
      const u = new URL(rawHref, 'https://open.spotify.com');
      if (u.protocol === 'https:' && u.hostname === 'open.spotify.com') {
        return u.href;
      }
    } catch {
      // ignore
    }
    return undefined;
  }

  function safeImageUrl(rawSrc) {
    if (!rawSrc) return undefined;
    try {
      const u = new URL(rawSrc, window.location.origin);
      if (u.protocol === 'https:') return u.href;
    } catch {
      // ignore
    }
    return undefined;
  }

  function detectIsPlaying() {
    const btn = document.querySelector('[data-testid="control-button-playpause"]');
    if (btn) {
      const label = (
        btn.getAttribute('aria-label') ||
        btn.getAttribute('title') ||
        ''
      ).trim().toLowerCase();
      if (label) {
        if (/^(pause|pausa|pausieren|mettre en pause|pausar|一時停止|暂停|일시정지)/.test(label)) {
          return true;
        }
        if (/^(play|reproducir|abspielen|lecture|tocar|再生|播放|재생)/.test(label)) {
          return false;
        }
      }
    }
    // Fallback: Spotify formats document.title as "Track • Artist" only while playing
    const title = (document.title || '').trim();
    if (title.includes(' • ') || title.includes(' · ')) {
      return !/^spotify\b/i.test(title);
    }
    return false;
  }

  function readCurrentTrack() {
    if (!detectIsPlaying()) return null;

    const widget = document.querySelector('[data-testid="now-playing-widget"]');
    const titleEl =
      document.querySelector('[data-testid="context-item-link"]') ||
      document.querySelector('[data-testid="context-item-info-title"] a') ||
      widget?.querySelector('a[href*="/track/"]') ||
      widget?.querySelector('a[href*="/episode/"]') ||
      widget?.querySelector('a[href*="/album/"]');

    let title = (titleEl?.textContent || '').trim();
    let url = safeSpotifyUrl(titleEl?.getAttribute('href'));

    const artistNodes = Array.from(
      document.querySelectorAll(
        '[data-testid="context-item-info-subtitles"] a, [data-testid="context-item-info-artist"]'
      )
    );
    const seenArtists = new Set();
    let artist = artistNodes
      .map((el) => (el.textContent || '').trim())
      .filter((name) => {
        if (!name || seenArtists.has(name)) return false;
        seenArtists.add(name);
        return true;
      })
      .join(', ');

    // Fallback to document.title ("Track • Artist") if Spotify changed DOM testids
    if (!title) {
      const docTitle = (document.title || '').trim();
      const parts = docTitle.split(/\s+[•·]\s+/);
      if (parts.length >= 2 && !/^spotify\b/i.test(parts[0])) {
        title = parts[0].trim();
        if (!artist) artist = parts.slice(1).join(' · ').trim();
      }
    }

    if (!title) return null;

    const imgEl =
      document.querySelector('[data-testid="cover-art-image"]') ||
      widget?.querySelector('img');
    const albumArt = safeImageUrl(imgEl?.getAttribute('src'));

    return {
      title: title.slice(0, 120),
      artist: artist.slice(0, 120),
      url: url || 'https://open.spotify.com/',
      albumArt,
      source: 'extension',
      isPlaying: true,
      updatedAt: Date.now(),
    };
  }

  function pushUpdate(force = false) {
    const track = readCurrentTrack();
    const key = track
      ? `${track.title}|${track.artist}|${track.url || ''}|${track.albumArt || ''}`
      : 'null';
    const now = Date.now();
    if (!force && key === lastKey && now - lastSentAt < 20_000) return;
    lastKey = key;
    lastSentAt = now;
    try {
      chrome.runtime.sendMessage({ type: 'olympia_spotify_update', track }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // extension reloaded
    }
  }

  function schedulePush() {
    window.clearTimeout(debounceTimer);
    debounceTimer = window.setTimeout(() => pushUpdate(false), 350);
  }

  const observer = new MutationObserver(schedulePush);
  if (document.body) {
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['aria-label', 'title', 'href', 'src'],
    });
  }
  const titleEl = document.querySelector('title');
  if (titleEl) {
    observer.observe(titleEl, { childList: true, characterData: true, subtree: true });
  }

  pushUpdate(true);
  window.setInterval(() => pushUpdate(false), 4000);

  window.addEventListener('pagehide', () => {
    try {
      chrome.runtime.sendMessage({ type: 'olympia_spotify_update', track: null });
    } catch {
      // ignore
    }
  });
})();
