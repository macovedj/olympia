import { useCallback, useEffect, useRef, useState } from 'react';
import type { NowPlaying } from './model';

const MANUAL_TRACK_KEY = 'olympia-now-playing-manual-v1';
const EXT_CHANNEL = 'olympia-now-playing-ext';

function loadManualTrack(): NowPlaying | null {
  try {
    const raw = localStorage.getItem(MANUAL_TRACK_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as NowPlaying;
    if (parsed && typeof parsed.title === 'string' && parsed.title.trim()) {
      return {
        title: parsed.title.trim().slice(0, 120),
        artist: typeof parsed.artist === 'string' ? parsed.artist.trim().slice(0, 120) : '',
        url: typeof parsed.url === 'string' ? parsed.url : undefined,
        albumArt: typeof parsed.albumArt === 'string' ? parsed.albumArt : undefined,
        source: 'link',
        isPlaying: true,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function saveManualTrack(track: NowPlaying | null): void {
  try {
    if (!track) localStorage.removeItem(MANUAL_TRACK_KEY);
    else localStorage.setItem(MANUAL_TRACK_KEY, JSON.stringify(track));
  } catch {
    // ignore
  }
}

function sanitizeExtensionTrack(raw: unknown): NowPlaying | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 120) : '';
  if (!title) return null;
  const artist = typeof obj.artist === 'string' ? obj.artist.trim().slice(0, 120) : '';
  const url = typeof obj.url === 'string' && obj.url.startsWith('https://') ? obj.url : undefined;
  const albumArt =
    typeof obj.albumArt === 'string' && obj.albumArt.startsWith('https://') ? obj.albumArt : undefined;
  return {
    title,
    artist,
    url,
    albumArt,
    source: 'extension',
    isPlaying: obj.isPlaying !== false,
    updatedAt: typeof obj.updatedAt === 'number' ? obj.updatedAt : Date.now(),
  };
}

export function useSpotify(notify?: (text: string) => void) {
  const [extensionInstalled, setExtensionInstalled] = useState(false);
  const [extensionVersion, setExtensionVersion] = useState<string | null>(null);
  const [extensionEnabled, setExtensionEnabledState] = useState(true);
  const [extensionTrack, setExtensionTrack] = useState<NowPlaying | null>(null);
  const [manualTrack, setManualTrack] = useState<NowPlaying | null>(() => loadManualTrack());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const pingExtension = useCallback(() => {
    try {
      window.postMessage({ channel: EXT_CHANNEL, type: 'ping' }, window.location.origin);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data as
        | {
            channel?: string;
            type?: string;
            version?: string;
            enabled?: boolean;
            nowPlaying?: unknown;
          }
        | undefined;
      if (!data || data.channel !== EXT_CHANNEL || data.type !== 'state') return;

      setExtensionInstalled(true);
      if (typeof data.version === 'string') setExtensionVersion(data.version);
      const enabled = data.enabled !== false;
      setExtensionEnabledState(enabled);
      setExtensionTrack(enabled ? sanitizeExtensionTrack(data.nowPlaying) : null);
    };

    window.addEventListener('message', onMessage);
    pingExtension();
    const retryTimer = window.setTimeout(pingExtension, 600);
    const onFocus = () => pingExtension();
    window.addEventListener('focus', onFocus);

    return () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('focus', onFocus);
      window.clearTimeout(retryTimer);
    };
  }, [pingExtension]);

  const setExtensionEnabled = useCallback((enabled: boolean) => {
    setExtensionEnabledState(enabled);
    if (!enabled) setExtensionTrack(null);
    try {
      window.postMessage(
        { channel: EXT_CHANNEL, type: 'set_enabled', enabled },
        window.location.origin
      );
    } catch {
      // ignore
    }
    notifyRef.current?.(enabled ? 'Resumed Spotify extension sync' : 'Paused Spotify extension sync');
  }, []);

  const setFromSpotifyLink = useCallback(async (rawUrl: string): Promise<boolean> => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return false;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/spotify/oembed?url=${encodeURIComponent(trimmed)}`, {
        cache: 'no-store',
      });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        track?: { title: string; artist: string; url?: string; albumArt?: string };
      };
      if (!res.ok || !data.ok || !data.track) {
        setError(data.error || 'Could not load track from that Spotify link.');
        return false;
      }
      const next: NowPlaying = {
        title: data.track.title,
        artist: data.track.artist,
        url: data.track.url,
        albumArt: data.track.albumArt,
        source: 'link',
        isPlaying: true,
        updatedAt: Date.now(),
      };
      saveManualTrack(next);
      setManualTrack(next);
      notifyRef.current?.(`Sharing "${next.title}"`);
      return true;
    } catch {
      setError('Could not resolve that Spotify link right now.');
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const setManualNowPlaying = useCallback((title: string, artist: string, url?: string) => {
    const cleanTitle = title.trim().slice(0, 120);
    if (!cleanTitle) return;
    const next: NowPlaying = {
      title: cleanTitle,
      artist: artist.trim().slice(0, 120),
      url: url?.trim() || undefined,
      source: 'link',
      isPlaying: true,
      updatedAt: Date.now(),
    };
    saveManualTrack(next);
    setManualTrack(next);
    setError(null);
    notifyRef.current?.(`Sharing "${next.title}"`);
  }, []);

  const clearNowPlaying = useCallback(() => {
    saveManualTrack(null);
    setManualTrack(null);
    if (extensionInstalled && extensionEnabled && extensionTrack) {
      setExtensionEnabled(false);
    }
    setError(null);
  }, [extensionInstalled, extensionEnabled, extensionTrack, setExtensionEnabled]);

  const nowPlaying: NowPlaying | null = extensionTrack ?? manualTrack;

  return {
    nowPlaying,
    extensionInstalled,
    extensionVersion,
    extensionEnabled,
    setExtensionEnabled,
    pingExtension,
    busy,
    error,
    setFromSpotifyLink,
    setManualNowPlaying,
    clearNowPlaying,
  };
}
