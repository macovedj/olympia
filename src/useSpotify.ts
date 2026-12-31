import { useCallback, useEffect, useRef, useState } from 'react';
import type { NowPlaying } from './model';

const SPOTIFY_TOKEN_KEY = 'olympia-spotify-token-v1';
const SPOTIFY_VERIFIER_KEY = 'olympia-spotify-pkce-v1';
const SPOTIFY_MANUAL_KEY = 'olympia-now-playing-manual-v1';
const SPOTIFY_CLIENT_OVERRIDE_KEY = 'olympia-spotify-client-id-v1';
const LASTFM_USER_KEY = 'olympia-lastfm-user-v1';
const LASTFM_KEY_OVERRIDE_KEY = 'olympia-lastfm-key-v1';

type StoredSpotifyAuth = {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  clientId: string;
};

type PkcePending = {
  verifier: string;
  state: string;
  clientId: string;
  redirectUri: string;
  returnUrl: string;
};

function base64Url(bytes: Uint8Array): string {
  let str = '';
  for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function sha256Base64Url(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
  return base64Url(new Uint8Array(digest));
}

function randomVerifier(len = 64): string {
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  return base64Url(bytes).slice(0, len);
}

function loadStoredAuth(): StoredSpotifyAuth | null {
  try {
    const raw = localStorage.getItem(SPOTIFY_TOKEN_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredSpotifyAuth;
    if (parsed && typeof parsed.accessToken === 'string' && typeof parsed.clientId === 'string') {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function saveStoredAuth(auth: StoredSpotifyAuth | null): void {
  try {
    if (!auth) localStorage.removeItem(SPOTIFY_TOKEN_KEY);
    else localStorage.setItem(SPOTIFY_TOKEN_KEY, JSON.stringify(auth));
  } catch {
    // ignore
  }
}

function loadManualTrack(): NowPlaying | null {
  try {
    const raw = localStorage.getItem(SPOTIFY_MANUAL_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as NowPlaying;
    if (parsed && typeof parsed.title === 'string' && parsed.title.trim()) {
      return parsed;
    }
  } catch {
    // ignore
  }
  return null;
}

function saveManualTrack(track: NowPlaying | null): void {
  try {
    if (!track) localStorage.removeItem(SPOTIFY_MANUAL_KEY);
    else localStorage.setItem(SPOTIFY_MANUAL_KEY, JSON.stringify(track));
  } catch {
    // ignore
  }
}

function loadClientIdOverride(): string {
  try {
    return (localStorage.getItem(SPOTIFY_CLIENT_OVERRIDE_KEY) || '').trim();
  } catch {
    return '';
  }
}

function loadLastfmUser(): string {
  try {
    return (localStorage.getItem(LASTFM_USER_KEY) || '').trim();
  } catch {
    return '';
  }
}

function loadLastfmKeyOverride(): string {
  try {
    return (localStorage.getItem(LASTFM_KEY_OVERRIDE_KEY) || '').trim();
  } catch {
    return '';
  }
}

export function useSpotify(notify?: (text: string) => void) {
  const envClientId =
    ((import.meta as { env?: Record<string, string> }).env?.VITE_SPOTIFY_CLIENT_ID || '').trim();

  const [serverClientId, setServerClientId] = useState<string>(envClientId);
  const [customClientId, setCustomClientIdState] = useState<string>(() => loadClientIdOverride());
  const [auth, setAuth] = useState<StoredSpotifyAuth | null>(() => loadStoredAuth());
  const [liveTrack, setLiveTrack] = useState<NowPlaying | null>(null);
  const [lastfmServerEnabled, setLastfmServerEnabled] = useState(false);
  const [lastfmUser, setLastfmUserState] = useState<string>(() => loadLastfmUser());
  const [customLastfmKey, setCustomLastfmKeyState] = useState<string>(() => loadLastfmKeyOverride());
  const [lastfmTrack, setLastfmTrack] = useState<NowPlaying | null>(null);
  const [manualTrack, setManualTrack] = useState<NowPlaying | null>(() => loadManualTrack());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const authRef = useRef(auth);
  authRef.current = auth;
  const lastfmUserRef = useRef(lastfmUser);
  lastfmUserRef.current = lastfmUser;
  const customLastfmKeyRef = useRef(customLastfmKey);
  customLastfmKeyRef.current = customLastfmKey;
  const notifyRef = useRef(notify);
  notifyRef.current = notify;

  const effectiveClientId = serverClientId || customClientId;
  const connected = auth !== null;
  const lastfmConfigured = lastfmServerEnabled || Boolean(customLastfmKey);
  const nowPlaying: NowPlaying | null = liveTrack ?? lastfmTrack ?? manualTrack;

  const setCustomClientId = useCallback((val: string) => {
    const clean = val.trim();
    setCustomClientIdState(clean);
    try {
      if (clean) localStorage.setItem(SPOTIFY_CLIENT_OVERRIDE_KEY, clean);
      else localStorage.removeItem(SPOTIFY_CLIENT_OVERRIDE_KEY);
    } catch {
      // ignore
    }
  }, []);

  const setCustomLastfmKey = useCallback((val: string) => {
    const clean = val.trim();
    setCustomLastfmKeyState(clean);
    try {
      if (clean) localStorage.setItem(LASTFM_KEY_OVERRIDE_KEY, clean);
      else localStorage.removeItem(LASTFM_KEY_OVERRIDE_KEY);
    } catch {
      // ignore
    }
  }, []);

  // Fetch optional Worker-configured SPOTIFY_CLIENT_ID and LASTFM_API_KEY availability
  useEffect(() => {
    let cancelled = false;
    fetch('/spotify/config', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { clientId?: string | null } | null) => {
        if (!cancelled && data?.clientId) {
          setServerClientId(data.clientId);
        }
      })
      .catch(() => {});
    fetch('/lastfm/config', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((data: { enabled?: boolean } | null) => {
        if (!cancelled && data?.enabled) {
          setLastfmServerEnabled(true);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  // Handle Spotify PKCE OAuth callback (`?code=...&state=spotify:...`)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('code');
    const state = params.get('state');
    const oauthErr = params.get('error');
    if (!state || !state.startsWith('spotify:')) return;

    let pending: PkcePending | null = null;
    try {
      const raw = sessionStorage.getItem(SPOTIFY_VERIFIER_KEY);
      if (raw) pending = JSON.parse(raw) as PkcePending;
      sessionStorage.removeItem(SPOTIFY_VERIFIER_KEY);
    } catch {
      // ignore
    }

    // Clean OAuth params from URL immediately
    const cleanReturn = pending?.returnUrl || '/';
    try {
      window.history.replaceState(null, '', cleanReturn);
    } catch {
      // ignore
    }

    if (oauthErr) {
      setError(`Spotify login cancelled (${oauthErr}).`);
      return;
    }
    if (!code || !pending || pending.state !== state) {
      setError('Spotify login session expired. Please try connecting again.');
      return;
    }

    let cancelled = false;
    setBusy(true);
    setError(null);
    const body = new URLSearchParams({
      client_id: pending.clientId,
      grant_type: 'authorization_code',
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
    });

    fetch('https://accounts.spotify.com/api/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    })
      .then(async (res) => {
        const data = (await res.json()) as {
          access_token?: string;
          refresh_token?: string;
          expires_in?: number;
          error_description?: string;
        };
        if (!res.ok || !data.access_token) {
          throw new Error(data.error_description || 'Spotify token exchange failed.');
        }
        const nextAuth: StoredSpotifyAuth = {
          accessToken: data.access_token,
          refreshToken: data.refresh_token,
          expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 - 60_000,
          clientId: pending!.clientId,
        };
        if (!cancelled) {
          saveStoredAuth(nextAuth);
          setAuth(nextAuth);
          notifyRef.current?.('Connected to Spotify');
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not connect to Spotify.');
        }
      })
      .finally(() => {
        if (!cancelled) setBusy(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const refreshAccessToken = useCallback(async (current: StoredSpotifyAuth): Promise<StoredSpotifyAuth | null> => {
    if (!current.refreshToken) return null;
    try {
      const body = new URLSearchParams({
        client_id: current.clientId,
        grant_type: 'refresh_token',
        refresh_token: current.refreshToken,
      });
      const res = await fetch('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: body.toString(),
      });
      if (!res.ok) return null;
      const data = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };
      if (!data.access_token) return null;
      const updated: StoredSpotifyAuth = {
        accessToken: data.access_token,
        refreshToken: data.refresh_token || current.refreshToken,
        expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 - 60_000,
        clientId: current.clientId,
      };
      saveStoredAuth(updated);
      setAuth(updated);
      return updated;
    } catch {
      return null;
    }
  }, []);

  const pollCurrentlyPlaying = useCallback(async () => {
    let cur = authRef.current;
    if (!cur) return;
    if (Date.now() >= cur.expiresAt) {
      const refreshed = await refreshAccessToken(cur);
      if (!refreshed) {
        saveStoredAuth(null);
        setAuth(null);
        setLiveTrack(null);
        return;
      }
      cur = refreshed;
    }

    try {
      let res = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
        headers: { Authorization: `Bearer ${cur.accessToken}` },
      });
      if (res.status === 401) {
        const refreshed = await refreshAccessToken(cur);
        if (!refreshed) {
          saveStoredAuth(null);
          setAuth(null);
          setLiveTrack(null);
          return;
        }
        res = await fetch('https://api.spotify.com/v1/me/player/currently-playing', {
          headers: { Authorization: `Bearer ${refreshed.accessToken}` },
        });
      }
      if (res.status === 204) {
        setLiveTrack(null);
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as {
        is_playing?: boolean;
        item?: {
          name?: string;
          artists?: Array<{ name?: string }>;
          external_urls?: { spotify?: string };
          album?: { images?: Array<{ url?: string }> };
        } | null;
      };
      if (!data.item?.name || !data.is_playing) {
        setLiveTrack(null);
        return;
      }
      const artist = (data.item.artists || [])
        .map((a) => a.name)
        .filter(Boolean)
        .join(', ');
      const imgs = data.item.album?.images || [];
      const albumArt = imgs[imgs.length - 1]?.url || imgs[0]?.url;
      setLiveTrack({
        title: data.item.name.slice(0, 120),
        artist: artist.slice(0, 120),
        url: data.item.external_urls?.spotify,
        albumArt,
        source: 'spotify',
        isPlaying: true,
        updatedAt: Date.now(),
      });
    } catch {
      // network hiccup — retry on next interval
    }
  }, [refreshAccessToken]);

  useEffect(() => {
    if (!auth) {
      setLiveTrack(null);
      return;
    }
    void pollCurrentlyPlaying();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pollCurrentlyPlaying();
      }
    }, 15_000);
    const onFocus = () => void pollCurrentlyPlaying();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [auth, pollCurrentlyPlaying]);

  const connectSpotify = useCallback(
    async (overrideClientId?: string) => {
      const cid = (overrideClientId ?? effectiveClientId).trim();
      if (!cid) {
        setError('Add a Spotify Client ID (from developer.spotify.com) to enable live sync, or paste a track link below.');
        return;
      }
      setError(null);
      const verifier = randomVerifier(64);
      const challenge = await sha256Base64Url(verifier);
      const state = `spotify:${randomVerifier(16)}`;
      const redirectUri = `${window.location.origin}/`;
      const pending: PkcePending = {
        verifier,
        state,
        clientId: cid,
        redirectUri,
        returnUrl: `${window.location.pathname}${window.location.search}${window.location.hash}`,
      };
      try {
        sessionStorage.setItem(SPOTIFY_VERIFIER_KEY, JSON.stringify(pending));
      } catch {
        // ignore
      }
      const params = new URLSearchParams({
        response_type: 'code',
        client_id: cid,
        scope: 'user-read-currently-playing user-read-playback-state',
        redirect_uri: redirectUri,
        state,
        code_challenge_method: 'S256',
        code_challenge: challenge,
      });
      window.location.href = `https://accounts.spotify.com/authorize?${params.toString()}`;
    },
    [effectiveClientId]
  );

  const disconnectSpotify = useCallback(() => {
    saveStoredAuth(null);
    setAuth(null);
    setLiveTrack(null);
    notifyRef.current?.('Disconnected Spotify');
  }, []);

  const pollLastfm = useCallback(async (overrideUser?: string, overrideKey?: string): Promise<boolean> => {
    const user = (overrideUser ?? lastfmUserRef.current).trim();
    if (!user) {
      setLastfmTrack(null);
      return false;
    }
    const key = (overrideKey ?? customLastfmKeyRef.current).trim();
    const params = new URLSearchParams({ user });
    if (key) params.set('apiKey', key);
    try {
      const res = await fetch(`/lastfm/now-playing?${params.toString()}`, { cache: 'no-store' });
      const data = (await res.json()) as {
        ok?: boolean;
        error?: string;
        nowPlaying?: NowPlaying | null;
      };
      if (!res.ok || !data.ok) {
        if (overrideUser) {
          setError(data.error || 'Could not verify that Last.fm username.');
        }
        return false;
      }
      setLastfmTrack(data.nowPlaying ?? null);
      if (overrideUser) setError(null);
      return true;
    } catch {
      if (overrideUser) setError('Could not reach Last.fm right now.');
      return false;
    }
  }, []);

  useEffect(() => {
    if (!lastfmUser) {
      setLastfmTrack(null);
      return;
    }
    void pollLastfm();
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void pollLastfm();
      }
    }, 15_000);
    const onFocus = () => void pollLastfm();
    window.addEventListener('focus', onFocus);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [lastfmUser, customLastfmKey, lastfmServerEnabled, pollLastfm]);

  const connectLastfm = useCallback(
    async (rawUser: string, overrideKey?: string): Promise<boolean> => {
      const clean = rawUser.trim();
      if (!/^[a-zA-Z0-9_-]{2,32}$/.test(clean)) {
        setError('Enter a valid Last.fm username (letters, numbers, _ or -).');
        return false;
      }
      if (overrideKey !== undefined) {
        setCustomLastfmKey(overrideKey);
      }
      setBusy(true);
      setError(null);
      try {
        const ok = await pollLastfm(clean, overrideKey);
        if (!ok) return false;
        setLastfmUserState(clean);
        try {
          localStorage.setItem(LASTFM_USER_KEY, clean);
        } catch {
          // ignore
        }
        notifyRef.current?.(`Connected Last.fm (@${clean})`);
        return true;
      } finally {
        setBusy(false);
      }
    },
    [pollLastfm, setCustomLastfmKey]
  );

  const disconnectLastfm = useCallback(() => {
    setLastfmUserState('');
    setLastfmTrack(null);
    try {
      localStorage.removeItem(LASTFM_USER_KEY);
    } catch {
      // ignore
    }
    notifyRef.current?.('Disconnected Last.fm');
  }, []);

  const refreshNowPlaying = useCallback(async () => {
    await Promise.all([
      authRef.current ? pollCurrentlyPlaying() : Promise.resolve(),
      lastfmUserRef.current ? pollLastfm() : Promise.resolve(),
    ]);
  }, [pollCurrentlyPlaying, pollLastfm]);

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
    setLiveTrack(null);
    setLastfmTrack(null);
    setError(null);
  }, []);

  return {
    nowPlaying,
    connected,
    hasClientId: Boolean(effectiveClientId),
    serverConfigured: Boolean(serverClientId),
    customClientId,
    setCustomClientId,
    lastfmUser,
    lastfmConfigured,
    lastfmServerEnabled,
    customLastfmKey,
    setCustomLastfmKey,
    connectLastfm,
    disconnectLastfm,
    busy,
    error,
    connectSpotify,
    disconnectSpotify,
    refreshNowPlaying,
    setFromSpotifyLink,
    setManualNowPlaying,
    clearNowPlaying,
  };
}
