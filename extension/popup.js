const STORAGE_TRACK_KEY = 'olympiaNowPlaying';
const STORAGE_ENABLED_KEY = 'olympiaEnabled';

const statusPill = document.getElementById('statusPill');
const trackCard = document.getElementById('trackCard');
const trackTitle = document.getElementById('trackTitle');
const trackArtist = document.getElementById('trackArtist');
const toggleBtn = document.getElementById('toggleBtn');

let currentEnabled = true;

function setArt(url) {
  const cur = document.getElementById('artWrap');
  if (!cur) return;
  if (url && url.startsWith('https://')) {
    if (cur.tagName === 'IMG') {
      cur.src = url;
    } else {
      const img = document.createElement('img');
      img.id = 'artWrap';
      img.src = url;
      img.className = 'art';
      img.alt = '';
      cur.replaceWith(img);
    }
    return;
  }
  if (cur.tagName === 'IMG') {
    const div = document.createElement('div');
    div.id = 'artWrap';
    div.className = 'art';
    div.textContent = '♪';
    cur.replaceWith(div);
  } else {
    cur.textContent = '♪';
  }
}

function render(track, enabled) {
  currentEnabled = enabled !== false;
  toggleBtn.textContent = currentEnabled ? 'Pause sharing' : 'Resume sharing';
  toggleBtn.className = currentEnabled ? '' : 'primary';

  if (!currentEnabled) {
    statusPill.textContent = 'Paused';
    statusPill.className = 'pill';
    trackCard.className = 'card';
    setArt(null);
    trackTitle.textContent = 'Sharing paused';
    trackArtist.textContent = 'Click Resume to share your Spotify track';
    return;
  }

  if (track && track.title) {
    statusPill.textContent = 'Live';
    statusPill.className = 'pill live';
    trackCard.className = 'card live';
    setArt(track.albumArt || null);
    trackTitle.textContent = track.title;
    trackArtist.textContent = track.artist || 'Spotify Web Player';
  } else {
    statusPill.textContent = 'Ready';
    statusPill.className = 'pill';
    trackCard.className = 'card';
    setArt(null);
    trackTitle.textContent = 'Nothing playing';
    trackArtist.textContent = 'Play a song on open.spotify.com';
  }
}

function load() {
  chrome.storage.local.get([STORAGE_TRACK_KEY, STORAGE_ENABLED_KEY], (res) => {
    render(res[STORAGE_TRACK_KEY] ?? null, res[STORAGE_ENABLED_KEY]);
  });
}

toggleBtn.addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'olympia_set_enabled', enabled: !currentEnabled }, load);
});

chrome.storage.onChanged.addListener(() => load());
load();
