import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowLeft, Bell, BellRing, Building2, Calendar, Check, ChevronDown, DoorOpen, Download, Layers3, MapPin, Mic, MicOff, Music, Phone, PhoneCall, PhoneOff, Presentation, Sun, Volume2, VolumeX, Wifi, Zap } from 'lucide-react';
import { Chat, Dock, InstallModal, InviteModal, NotificationsModal, ProfileModal } from './Controls';
import { Lobby } from './Lobby';
import { OfficeMap } from './OfficeMap';
import { AvatarIcon, People } from './People';
import { CalendarModal, SpotifyModal } from './RoomExtras';
import {
  buildInviteUrl,
  colors,
  createRoomSlug,
  defaultProfile,
  emojis,
  floors,
  formatRoomTitle,
  HEIGHT,
  randomStartPoint,
  sanitizeRoomId,
  WIDTH,
  type Avatar,
  type Floor,
  type LiveRoomStatus,
  type NowPlaying,
  type Profile,
  type RoomInfo,
} from './model';
import { registerServiceWorker, useInstall } from './useInstall';
import { isSoundEnabled, playSound, setSoundEnabled, stopVibration, subscribeSoundEnabled, unlockSound, vibrateCall } from './sound';
import { useMedia } from './useMedia';
import { usePush } from './usePush';
import { useRoom } from './useRoom';
import { useSpotify } from './useSpotify';
import './index.css';

registerServiceWorker();

const PROFILE_STORAGE_KEY = 'orbit-profile-v2';
const ROOMS_STORAGE_KEY = 'orbit-rooms-v1';
const CLIENT_ID_STORAGE_KEY = 'olympia-client-id-v1';
const floorIcons = { office: Building2, rooftop: Sun, hall: Presentation };
const movementKeys = new Set(['w', 'a', 's', 'd', 'arrowup', 'arrowleft', 'arrowdown', 'arrowright']);

function getStableClientId(): string {
  try {
    const existing = localStorage.getItem(CLIENT_ID_STORAGE_KEY);
    if (existing && existing.length >= 8) return existing;
    const created = globalThis.crypto?.randomUUID?.() ?? `u-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(CLIENT_ID_STORAGE_KEY, created);
    return created;
  } catch {
    return globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2);
  }
}

const clientId = getStableClientId();

function parseInitialInvite(): { invitedRoom: RoomInfo | null; defaultFloor: Floor; autoEnter: boolean } {
  const params = new URLSearchParams(location.search);
  const floorParam = (Object.hasOwn(floors, params.get('floor') || '') ? params.get('floor') : 'office') as Floor;
  const rawRoom = params.get('room');
  const roomId = rawRoom ? sanitizeRoomId(rawRoom) : '';
  const autoEnter = Boolean(params.get('call')) || location.hash === '#in';
  if (!roomId) {
    return { invitedRoom: null, defaultFloor: floorParam, autoEnter: false };
  }
  const hostName = (params.get('host') || '').trim().slice(0, 64);
  const title = (params.get('title') || '').trim().slice(0, 80) || formatRoomTitle(roomId, hostName);
  return {
    invitedRoom: {
      id: roomId,
      title,
      hostName,
      floor: floorParam,
      isMine: false,
    },
    defaultFloor: floorParam,
    autoEnter,
  };
}

function loadSavedProfile(): Profile | null {
  try {
    const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = { ...defaultProfile, ...JSON.parse(raw) } as Profile;
    if (typeof parsed.name === 'string' && parsed.name.trim()) {
      return { ...parsed, name: parsed.name.trim(), role: typeof parsed.role === 'string' ? parsed.role.trim() : '' };
    }
  } catch {}
  return null;
}

function createBlankProfile(): Profile {
  return {
    ...defaultProfile,
    color: colors[Math.floor(Math.random() * colors.length)],
    emoji: emojis[Math.floor(Math.random() * emojis.length)],
  };
}

function loadSavedRooms(): RoomInfo[] {
  try {
    const raw = localStorage.getItem(ROOMS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is RoomInfo => item && typeof item.id === 'string' && sanitizeRoomId(item.id).length > 0)
      .map((item) => ({
        id: sanitizeRoomId(item.id),
        title: typeof item.title === 'string' && item.title.trim() ? item.title.trim().slice(0, 80) : formatRoomTitle(item.id),
        hostName: typeof item.hostName === 'string' ? item.hostName.trim().slice(0, 64) : '',
        floor: (Object.hasOwn(floors, item.floor) ? item.floor : 'office') as Floor,
        isMine: Boolean(item.isMine),
      }))
      .slice(0, 20);
  } catch {
    return [];
  }
}

function persistRooms(rooms: RoomInfo[]): void {
  try {
    localStorage.setItem(ROOMS_STORAGE_KEY, JSON.stringify(rooms.slice(0, 20)));
  } catch {}
}

function upsertRoom(list: RoomInfo[], room: RoomInfo): RoomInfo[] {
  const existing = list.find((item) => item.id === room.id);
  const merged: RoomInfo = {
    ...room,
    title: room.title || existing?.title || formatRoomTitle(room.id, room.hostName),
    hostName: room.hostName || existing?.hostName || '',
    isMine: Boolean(room.isMine || existing?.isMine),
  };
  return [merged, ...list.filter((item) => item.id !== room.id)].slice(0, 20);
}

async function fetchRoomInfo(roomId: string, signal?: AbortSignal): Promise<LiveRoomStatus> {
  try {
    const res = await fetch(`/room/${encodeURIComponent(roomId)}/info`, {
      cache: 'no-store',
      signal,
    });
    const contentType = res.headers.get('content-type') ?? '';
    if (res.ok && contentType.includes('application/json')) {
      const data = (await res.json()) as LiveRoomStatus;
      if (data && data.ok) {
        return {
          ok: true,
          room: roomId,
          title: typeof data.title === 'string' ? data.title : undefined,
          hostName: typeof data.hostName === 'string' ? data.hostName : undefined,
          count: typeof data.count === 'number' ? data.count : Array.isArray(data.peers) ? data.peers.length : 0,
          peers: Array.isArray(data.peers) ? data.peers : [],
        };
      }
    }
  } catch {
    // offline or Vite dev preview
  }
  return { ok: false, room: roomId, count: 0, peers: [], offline: true };
}

async function registerRoomMeta(room: RoomInfo): Promise<void> {
  try {
    await fetch(`/room/${encodeURIComponent(room.id)}/info`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        title: room.title,
        hostName: room.hostName,
      }),
    });
  } catch {
    // best-effort when running without Worker
  }
}

type RoomWorkspaceProps = {
  activeRoom: RoomInfo;
  profile: Profile;
  floor: Floor;
  nowPlaying: NowPlaying | null;
  onChangeFloor: (next: Floor) => void;
  onModeChange: (mode: 'preview' | 'connecting' | 'live') => void;
  onOpenProfile: () => void;
  onOpenInvite: (url: string, title: string) => void;
  onExitLobby: () => void;
  notify: (text: string) => void;
  pwaCanInstall: boolean;
  onOpenInstall: () => void;
};

function RoomWorkspace({
  activeRoom,
  profile,
  floor,
  nowPlaying,
  onChangeFloor,
  onModeChange,
  onOpenProfile,
  onOpenInvite,
  onExitLobby,
  notify,
  pwaCanInstall,
  onOpenInstall,
}: RoomWorkspaceProps) {
  const initialPoint = useMemo(() => randomStartPoint(), []);
  const [point, setPoint] = useState(initialPoint);
  const [target, setTarget] = useState<{ x: number; y: number } | null>(null);
  const [showChat, setShowChat] = useState(false);
  const [showCalendar, setShowCalendar] = useState(false);
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [mediaState, setMediaState] = useState({ mic: false, camera: false, sharing: false });
  const position = useRef(initialPoint);
  const destination = useRef<{ x: number; y: number } | null>(null);
  const keys = useRef(new Set<string>());

  useEffect(() => {
    const id = window.setInterval(() => setNowTick(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, []);

  const local = useMemo<Avatar>(
    () => ({ ...profile, ...point, ...mediaState, id: clientId, floor, nowPlaying }),
    [profile, point, mediaState, floor, nowPlaying]
  );
  const room = useRoom(activeRoom.id, local, activeRoom.title, notify);
  const activeCallPeerId =
    room.call?.status === 'active'
      ? room.call.callerId === local.id
        ? room.call.calleeId
        : room.call.callerId
      : null;
  const media = useMedia({
    local,
    peers: room.peers,
    activeCallPeerId,
    sendSignal: room.sendSignal,
    subscribeSignal: room.subscribeSignal,
    notify,
  });

  const [callElapsedSec, setCallElapsedSec] = useState(0);
  useEffect(() => {
    const call = room.call;
    if (!call || call.status !== 'ringing') {
      stopVibration();
      return;
    }
    if (call.calleeId === local.id) {
      // Incoming call: melodic ringtone + phone vibration repeating until answered/declined
      playSound('ring');
      vibrateCall();
      const timer = window.setInterval(() => {
        playSound('ring');
        vibrateCall();
      }, 2400);
      return () => {
        window.clearInterval(timer);
        stopVibration();
      };
    }
    if (call.callerId === local.id) {
      // Outgoing call: classic gentle ringback tone so caller hears it ringing
      playSound('ringback');
      const timer = window.setInterval(() => playSound('ringback'), 3200);
      return () => window.clearInterval(timer);
    }
  }, [room.call?.id, room.call?.status, room.call?.callerId, room.call?.calleeId, local.id]);

  useEffect(() => {
    const call = room.call;
    if (!call || call.status !== 'active') {
      setCallElapsedSec(0);
      return;
    }
    const update = () => setCallElapsedSec(Math.max(0, Math.floor((Date.now() - call.startedAt) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [room.call]);

  const handleStartCall = useCallback(
    (target: { id: string }) => {
      unlockSound();
      media.enableMic();
      room.startCall(target.id);
    },
    [media, room]
  );

  const handleAcceptCall = useCallback(
    (callId: string) => {
      unlockSound();
      stopVibration();
      media.enableMic();
      room.acceptCall(callId);
    },
    [media, room]
  );

  // If the user tapped "Answer" directly on a mobile push notification (`?call=<id>&autoAccept=1`),
  // accept automatically once the ringing call hydrates from `snapshot.call`.
  const autoAcceptedRef = useRef<string | null>(null);
  useEffect(() => {
    const call = room.call;
    if (!call || call.status !== 'ringing' || call.calleeId !== local.id) return;
    const params = new URLSearchParams(location.search);
    if (params.get('autoAccept') === '1' && params.get('call') === call.id && autoAcceptedRef.current !== call.id) {
      autoAcceptedRef.current = call.id;
      handleAcceptCall(call.id);
      params.delete('autoAccept');
      params.delete('call');
      const nextQs = params.toString();
      history.replaceState(null, '', `${location.pathname}${nextQs ? `?${nextQs}` : ''}${location.hash}`);
    }
  }, [room.call, local.id, handleAcceptCall]);

  useEffect(() => {
    onModeChange(room.mode);
  }, [room.mode, onModeChange]);

  useEffect(() => {
    setMediaState({ mic: media.mic, camera: media.camera, sharing: media.sharing });
  }, [media.mic, media.camera, media.sharing]);

  const peers = useMemo(() => room.peers.filter((p) => p.floor === floor), [room.peers, floor]);

  const move = useCallback((x: number, y: number) => {
    const p = { x: Math.min(WIDTH - 27, Math.max(27, x)), y: Math.min(HEIGHT - 37, Math.max(35, y)) };
    destination.current = p;
    setTarget(p);
  }, []);

  useEffect(() => {
    const entry = randomStartPoint();
    setPoint(entry);
    position.current = entry;
    destination.current = null;
    setTarget(null);
  }, [floor]);

  useEffect(() => {
    let t = 0;
    let frame = 0;
    const tick = (now: number) => {
      const step = Math.min(0.035, (now - t) / 1000) * 170;
      t = now;
      const k = keys.current;
      const p = position.current;
      let dx = Number(k.has('d') || k.has('arrowright')) - Number(k.has('a') || k.has('arrowleft'));
      let dy = Number(k.has('s') || k.has('arrowdown')) - Number(k.has('w') || k.has('arrowup'));
      if (dx || dy) {
        if (destination.current) {
          destination.current = null;
          setTarget(null);
        }
      } else if (destination.current) {
        dx = destination.current.x - p.x;
        dy = destination.current.y - p.y;
      }
      const d = Math.hypot(dx, dy);
      if (d) {
        const scale = destination.current ? Math.min(1, step / d) : step / d;
        const next = {
          x: Math.min(WIDTH - 27, Math.max(27, p.x + dx * scale)),
          y: Math.min(HEIGHT - 37, Math.max(35, p.y + dy * scale)),
        };
        if (next.x !== p.x || next.y !== p.y) {
          position.current = next;
          setPoint(next);
        }
        if (destination.current && d <= step) {
          destination.current = null;
          setTarget(null);
        }
      } else if (destination.current) {
        destination.current = null;
        setTarget(null);
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    const down = (e: KeyboardEvent) => {
      const key = e.key.toLowerCase();
      if (
        !movementKeys.has(key) ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        (e.target as HTMLElement)?.closest('input, textarea, select, [contenteditable], dialog')
      ) {
        return;
      }
      e.preventDefault();
      keys.current.add(key);
    };
    const up = (e: KeyboardEvent) => keys.current.delete(e.key.toLowerCase());
    const blur = () => keys.current.clear();
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('dialog[open]')) setShowChat(false);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    window.addEventListener('keydown', escape);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      window.removeEventListener('keydown', escape);
    };
  }, []);

  const walkToPerson = useCallback(
    (person: Avatar) => {
      if (person.floor !== floor) {
        onChangeFloor(person.floor);
      }
      move(person.x, person.y);
    },
    [floor, move, onChangeFloor]
  );

  const inviteUrl = buildInviteUrl(
    {
      id: activeRoom.id,
      title: activeRoom.title,
      hostName: activeRoom.hostName || profile.name,
      floor,
    },
    window.location.origin
  );

  const FloorIcon = floorIcons[floor];
  const hostSubtitle = activeRoom.hostName
    ? `Hosted by ${activeRoom.hostName} · ${floors[floor].name}`
    : `${floors[floor].name} — ${floors[floor].description}`;

  const upcomingEvents = useMemo(
    () => room.events.filter((e) => e.endTime >= nowTick).sort((a, b) => a.startTime - b.startTime),
    [room.events, nowTick]
  );
  const liveOrSoonEvent = useMemo(
    () => upcomingEvents.find((e) => e.startTime <= nowTick + 30 * 60_000) ?? null,
    [upcomingEvents, nowTick]
  );
  const isEventLive = Boolean(
    liveOrSoonEvent && liveOrSoonEvent.startTime <= nowTick && liveOrSoonEvent.endTime >= nowTick
  );

  return (
    <main className="workspace">
      <div className="workspace-heading">
        <div>
          <div className="eyebrow">
            <span />
            <FloorIcon size={13} /> {activeRoom.isMine ? 'YOUR ROOM' : 'IN ROOM'} · {floors[floor].name.toUpperCase()}
          </div>
          <h1>{activeRoom.title}</h1>
          <p>{hostSubtitle}</p>
        </div>
        <div className="workspace-heading-actions">
          <button
            type="button"
            className={`calendar-pill ${isEventLive ? 'live' : ''}`}
            onClick={() => setShowCalendar(true)}
            title="Open shared room calendar"
          >
            <Calendar size={13} />
            <span>
              {isEventLive
                ? 'Live event'
                : upcomingEvents.length > 0
                  ? `Calendar · ${upcomingEvents.length}`
                  : 'Calendar'}
            </span>
          </button>
          <button type="button" className="exit-room-pill" onClick={onExitLobby} title="Exit back to the lobby">
            <ArrowLeft size={13} />
            <span>Exit to lobby</span>
          </button>
          <span className={`mode-pill ${room.mode === 'live' ? 'live' : ''}`}>
            <span className="mode-dot" />
            {room.mode === 'live' ? 'Live room' : room.mode === 'connecting' ? 'Connecting…' : 'Preview mode'}
          </span>
        </div>
      </div>

      {liveOrSoonEvent && (() => {
        const minsUntil = Math.max(1, Math.round((liveOrSoonEvent.startTime - nowTick) / 60_000));
        return (
          <div className={`event-live-strip ${isEventLive ? 'live' : ''}`} role="status">
            <div className="event-strip-left">
              <Calendar size={15} />
              <strong>{liveOrSoonEvent.title}</strong>
              <small>
                {isEventLive ? 'Happening now' : `Starts in ${minsUntil} min`} · {floors[liveOrSoonEvent.floor]?.name}
                {liveOrSoonEvent.location ? ` (${liveOrSoonEvent.location})` : ''}
              </small>
            </div>
            <div className="event-strip-actions">
              {liveOrSoonEvent.floor !== floor && (
                <button
                  type="button"
                  className="cal-btn"
                  onClick={() => onChangeFloor(liveOrSoonEvent.floor)}
                >
                  Go to {floors[liveOrSoonEvent.floor]?.name}
                </button>
              )}
              <button type="button" className="cal-btn" onClick={() => setShowCalendar(true)}>
                Calendar
              </button>
            </div>
          </div>
        );
      })()}

      {room.call && (() => {
        const call = room.call;
        const isIncoming = call.status === 'ringing' && call.calleeId === local.id;
        const isOutgoing = call.status === 'ringing' && call.callerId === local.id;
        const peerId = call.callerId === local.id ? call.calleeId : call.callerId;
        const peerAvatar = room.peers.find((p) => p.id === peerId);
        const peerName = peerAvatar?.name || (call.callerId === local.id ? call.calleeName : call.callerName);
        const mm = String(Math.floor(callElapsedSec / 60)).padStart(2, '0');
        const ss = String(callElapsedSec % 60).padStart(2, '0');
        return (
          <div className={`call-banner ${call.status}${isIncoming ? ' incoming' : ''}`} role="status" aria-live="polite">
            <div className="call-banner-left">
              {peerAvatar ? <AvatarIcon person={peerAvatar} status /> : <span className="call-banner-icon"><PhoneCall size={18} /></span>}
              <div>
                <strong>
                  {isIncoming
                    ? `${peerName} is calling you`
                    : isOutgoing
                      ? `Calling ${peerName}…`
                      : `In direct call with ${peerName}`}
                </strong>
                <small>
                  {isIncoming
                    ? 'Private 1:1 audio & video anywhere in this room'
                    : isOutgoing
                      ? call.calleeOffline
                        ? call.calleePushEnabled
                          ? 'App closed — ringing via push notification…'
                          : 'Offline (push notifications off) — waiting if they open the room…'
                        : 'Waiting for answer…'
                      : `${mm}:${ss} · ${media.peerStates[peerId] === 'connected' ? 'Connected' : 'Connecting audio…'}`}
                </small>
              </div>
            </div>
            <div className="call-banner-actions">
              {isIncoming && (
                <>
                  <button type="button" className="call-action-btn accept" onClick={() => handleAcceptCall(call.id)}>
                    <Phone size={15} /> Accept
                  </button>
                  <button type="button" className="call-action-btn decline" onClick={() => room.declineCall(call.id)}>
                    <PhoneOff size={15} /> Decline
                  </button>
                </>
              )}
              {isOutgoing && (
                <button type="button" className="call-action-btn decline" onClick={() => room.cancelCall(call.id)}>
                  <PhoneOff size={15} /> Cancel
                </button>
              )}
              {call.status === 'active' && (
                <>
                  <button type="button" className="call-action-btn mute" onClick={media.toggleMic}>
                    {media.mic ? <Mic size={15} /> : <MicOff size={15} />}
                    {media.mic ? 'Mute' : 'Unmute'}
                  </button>
                  <button type="button" className="call-action-btn decline" onClick={() => room.hangupCall(call.id)}>
                    <PhoneOff size={15} /> Hang up
                  </button>
                </>
              )}
            </div>
          </div>
        );
      })()}

      <div className="workspace-grid">
        <div className="left-column">
          <OfficeMap
            key={`${activeRoom.id}-${floor}`}
            local={local}
            peers={peers}
            allRoomPeers={room.peers}
            activeCallPeerId={activeCallPeerId}
            streams={media.streams}
            reactions={room.reactions}
            move={move}
            target={target}
          />
          <Dock
            {...media}
            onReact={(emoji) => room.react(emoji)}
            chat={showChat}
            onChat={() => setShowChat((s) => !s)}
            onProfile={onOpenProfile}
            onInvite={() => onOpenInvite(inviteUrl, activeRoom.title)}
          />
          {showChat && (
            <Chat
              messages={room.messages.filter((m) => m.floor === floor).sort((a, b) => a.time - b.time)}
              send={(text, scope) => room.chat(text, scope)}
              close={() => setShowChat(false)}
              localId={clientId}
            />
          )}
        </div>
        <People
          local={local}
          peers={peers}
          allRoomPeers={room.peers}
          members={room.members}
          onMove={move}
          onWalkTo={walkToPerson}
          streams={media.streams}
          localStream={media.localStream}
          peerStates={media.peerStates}
          hasTurn={media.hasTurn}
          call={room.call}
          onCall={handleStartCall}
          onHangup={room.hangupCall}
        />
      </div>

      <footer className="workspace-footer">
        <span>
          <MapPin size={13} /> {activeRoom.title} <b>·</b> {floors[floor].name}
        </span>
        <span className="footer-meta">
          {pwaCanInstall && (
            <>
              <button type="button" className="footer-install-link" onClick={onOpenInstall}>
                <Download size={12} /> Install app
              </button>
              <b>·</b>
            </>
          )}
          <span>
            {room.mode === 'live' ? <Wifi size={13} /> : <Zap size={13} />}{' '}
            {room.mode === 'live' ? 'Connected to Cloudflare' : 'Running in local preview'}
          </span>
        </span>
      </footer>

      {showCalendar && (
        <CalendarModal
          room={activeRoom}
          events={room.events}
          localId={local.id}
          currentFloor={floor}
          onCreate={room.createEvent}
          onRsvp={room.rsvpEvent}
          onDelete={room.deleteEvent}
          onGoToFloor={(f) => {
            onChangeFloor(f);
            setShowCalendar(false);
          }}
          close={() => setShowCalendar(false)}
        />
      )}
    </main>
  );
}

function App() {
  const initialInvite = useMemo(() => parseInitialInvite(), []);
  const initialSavedProfile = useMemo(() => loadSavedProfile(), []);

  const [profile, setProfile] = useState<Profile>(() => initialSavedProfile ?? createBlankProfile());
  const [hasProfile, setHasProfile] = useState<boolean>(() => initialSavedProfile !== null);
  const [invitedRoom] = useState<RoomInfo | null>(() => initialInvite.invitedRoom);
  const [savedRooms, setSavedRooms] = useState<RoomInfo[]>(() => loadSavedRooms());
  const [activeRoom, setActiveRoom] = useState<RoomInfo | null>(() =>
    initialInvite.autoEnter && initialInvite.invitedRoom && initialSavedProfile ? initialInvite.invitedRoom : null
  );
  const [floor, setFloor] = useState<Floor>(initialInvite.defaultFloor);
  const [roomMode, setRoomMode] = useState<'preview' | 'connecting' | 'live'>('preview');

  const [liveStatuses, setLiveStatuses] = useState<Record<string, LiveRoomStatus>>({});
  const [refreshing, setRefreshing] = useState(false);

  const [toast, setToast] = useState('');
  const [modal, setModal] = useState<'profile' | 'invite' | 'install' | 'notifications' | 'spotify' | null>(null);
  const [inviteDialog, setInviteDialog] = useState<{ url: string; title: string }>({ url: '', title: '' });
  const [floorMenu, setFloorMenu] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const toastTimer = useRef(0);

  const notify = useCallback((text: string) => {
    setToast(text);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 3300);
  }, []);

  const pwa = useInstall(notify);
  const push = usePush(notify);
  const spotify = useSpotify(notify);
  const [soundOn, setSoundOn] = useState<boolean>(isSoundEnabled);

  useEffect(() => subscribeSoundEnabled(() => setSoundOn(isSoundEnabled())), []);

  const toggleSound = useCallback(() => {
    const next = !isSoundEnabled();
    setSoundEnabled(next);
    if (next) playSound('notify', true);
  }, []);

  const notifiableRooms = useMemo(() => {
    const map = new Map<string, RoomInfo>();
    if (activeRoom) map.set(activeRoom.id, activeRoom);
    if (invitedRoom && !map.has(invitedRoom.id)) {
      const live = liveStatuses[invitedRoom.id];
      map.set(invitedRoom.id, {
        ...invitedRoom,
        title: live?.title || invitedRoom.title,
        hostName: live?.hostName || invitedRoom.hostName,
      });
    }
    for (const r of savedRooms) {
      if (!map.has(r.id)) {
        const live = liveStatuses[r.id];
        map.set(r.id, {
          ...r,
          title: live?.title || r.title,
          hostName: live?.hostName || r.hostName,
        });
      }
    }
    return Array.from(map.values());
  }, [activeRoom, invitedRoom, liveStatuses, savedRooms]);

  const lobbyRoomIds = useMemo(() => {
    const ids = new Set<string>();
    if (invitedRoom) ids.add(invitedRoom.id);
    for (const r of savedRooms) ids.add(r.id);
    return Array.from(ids);
  }, [invitedRoom, savedRooms]);

  const refreshLobbyStatuses = useCallback(async (signal?: AbortSignal) => {
    if (lobbyRoomIds.length === 0) return;
    setRefreshing(true);
    try {
      const results = await Promise.all(lobbyRoomIds.map((id) => fetchRoomInfo(id, signal)));
      if (signal?.aborted) return;
      setLiveStatuses((prev) => {
        const next = { ...prev };
        for (const info of results) {
          next[info.room] = info;
        }
        return next;
      });
    } finally {
      if (!signal?.aborted) setRefreshing(false);
    }
  }, [lobbyRoomIds]);

  useEffect(() => {
    if (activeRoom !== null || lobbyRoomIds.length === 0) return;
    const controller = new AbortController();
    void refreshLobbyStatuses(controller.signal);

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void refreshLobbyStatuses();
      }
    }, 5000);

    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshLobbyStatuses();
    };
    document.addEventListener('visibilitychange', onVisible);

    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [activeRoom, refreshLobbyStatuses]);

  useEffect(() => {
    const close = (e: PointerEvent) => {
      if (!menuRef.current?.contains(e.target as Node)) setFloorMenu(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFloorMenu(false);
    };
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', escape);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', escape);
    };
  }, []);

  useEffect(() => () => window.clearTimeout(toastTimer.current), []);

  const enterRoom = useCallback(
    (room: RoomInfo) => {
      setFloorMenu(false);
      setFloor(room.floor);
      setActiveRoom(room);
      setSavedRooms((prev) => {
        const next = upsertRoom(prev, room);
        persistRooms(next);
        return next;
      });
      if (room.isMine) {
        void registerRoomMeta(room);
      }
      const nextUrl = `${buildInviteUrl(
        {
          id: room.id,
          title: room.title,
          hostName: room.hostName || (room.isMine ? profile.name : ''),
          floor: room.floor,
        },
        window.location.origin
      )}#in`;
      try {
        window.history.replaceState(null, '', nextUrl);
      } catch {}
    },
    [profile.name]
  );

  const exitToLobby = useCallback(() => {
    setFloorMenu(false);
    setActiveRoom(null);
    setRoomMode('preview');
    if (invitedRoom) {
      const lobbyUrl = buildInviteUrl(invitedRoom, window.location.origin);
      try {
        window.history.replaceState(null, '', lobbyUrl);
      } catch {}
    } else {
      try {
        window.history.replaceState(null, '', '/');
      } catch {}
    }
  }, [invitedRoom]);

  const copyInviteForRoom = useCallback(
    async (room: RoomInfo, customToast?: string) => {
      const url = buildInviteUrl(
        {
          id: room.id,
          title: room.title,
          hostName: room.hostName || (room.isMine ? profile.name : ''),
          floor: room.floor,
        },
        window.location.origin
      );
      try {
        await navigator.clipboard.writeText(url);
        notify(customToast || 'Invite link copied');
      } catch {
        setInviteDialog({ url, title: room.title });
        setModal('invite');
      }
    },
    [notify, profile.name]
  );

  const createOwnRoom = useCallback(
    (title: string, startingFloor: Floor, action: 'enter' | 'copy') => {
      const slug = createRoomSlug(title);
      const room: RoomInfo = {
        id: slug,
        title,
        hostName: profile.name.trim(),
        floor: startingFloor,
        isMine: true,
      };
      setSavedRooms((prev) => {
        const next = upsertRoom(prev, room);
        persistRooms(next);
        return next;
      });
      void registerRoomMeta(room);

      if (action === 'enter') {
        enterRoom(room);
        notify(`Created ${title}`);
      } else {
        void copyInviteForRoom(room, `Created ${title} — invite link copied`);
      }
    },
    [copyInviteForRoom, enterRoom, notify, profile.name]
  );

  const removeSavedRoom = useCallback((roomId: string) => {
    setSavedRooms((prev) => {
      const next = prev.filter((item) => item.id !== roomId);
      persistRooms(next);
      return next;
    });
  }, []);

  const chooseFloor = (next: Floor) => {
    setFloorMenu(false);
    if (next === floor) return;
    setFloor(next);
    if (activeRoom) {
      const updated = { ...activeRoom, floor: next };
      setActiveRoom(updated);
      try {
        window.history.replaceState(
          null,
          '',
          `${buildInviteUrl(
            {
              id: updated.id,
              title: updated.title,
              hostName: updated.hostName || (updated.isMine ? profile.name : ''),
              floor: next,
            },
            window.location.origin
          )}#in`
        );
      } catch {}
    }
  };

  const saveProfile = (next: Profile, isJoining: boolean) => {
    setProfile(next);
    try {
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(next));
    } catch {}
    if (isJoining) {
      setHasProfile(true);
      notify(`Welcome, ${next.name}`);
    } else {
      setModal(null);
      notify('Profile updated');
    }
  };

  const copyModalInvite = async () => {
    try {
      await navigator.clipboard.writeText(inviteDialog.url);
      notify('Invite link copied');
      setModal(null);
    } catch {
      notify('Select the link to copy it manually');
    }
  };

  const openInstall = async () => {
    if (pwa.canPrompt) {
      const outcome = await pwa.install();
      if (outcome === 'unavailable') setModal('install');
      return;
    }
    setModal('install');
  };

  const invitedLive = invitedRoom ? liveStatuses[invitedRoom.id] : undefined;

  return (
    <>
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <img src="/olympia.svg" width="38" height="38" alt="" />
            <div>
              <strong>
                olympia<span>.</span>
              </strong>
              <small>ACADEMY</small>
            </div>
          </div>
          <div className="header-divider" />
          {activeRoom ? (
            <>
              <button
                type="button"
                className="lobby-back-button"
                onClick={exitToLobby}
                title="Exit back to the lobby"
              >
                <ArrowLeft size={15} />
                <span>Lobby</span>
              </button>
              <div className="floor-control" ref={menuRef}>
                <button
                  className="floor-button"
                  aria-haspopup="menu"
                  aria-expanded={floorMenu}
                  onClick={() => setFloorMenu(!floorMenu)}
                >
                  <Layers3 size={17} />
                  <span>{floors[floor].name}</span>
                  <ChevronDown size={14} />
                </button>
                {floorMenu && (
                  <div className="floor-menu" role="menu">
                    <div>SWITCH FLOOR</div>
                    {(Object.keys(floors) as Floor[]).map((f) => {
                      const Icon = floorIcons[f];
                      return (
                        <button key={f} role="menuitem" onClick={() => chooseFloor(f)}>
                          <Icon size={16} />
                          <span>{floors[f].name}</span>
                          {f === floor && <Check size={15} />}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            </>
          ) : (
            <div className="lobby-nav-pill">
              <DoorOpen size={15} />
              <span>Lobby</span>
            </div>
          )}
          <div className="header-spacer" />
          <button
            type="button"
            className={`spotify-nav-btn ${spotify.nowPlaying ? 'playing' : ''}`}
            aria-label="Spotify listening status"
            title={
              spotify.nowPlaying
                ? `Listening to ${spotify.nowPlaying.title}${spotify.nowPlaying.artist ? ` — ${spotify.nowPlaying.artist}` : ''}`
                : 'Share what you are listening to on Spotify'
            }
            onClick={() => setModal('spotify')}
          >
            <Music size={15} />
            <span>{spotify.nowPlaying ? spotify.nowPlaying.title : 'Spotify'}</span>
          </button>
          <button
            type="button"
            className={`sound-button ${soundOn ? 'on' : ''}`}
            aria-label={soundOn ? 'Mute audio chimes' : 'Unmute audio chimes'}
            aria-pressed={soundOn}
            title={soundOn ? 'Audio chimes on (click to mute)' : 'Audio chimes muted (click to unmute)'}
            onClick={toggleSound}
          >
            {soundOn ? <Volume2 size={16} /> : <VolumeX size={16} />}
          </button>
          <button
            type="button"
            className={`notify-button ${(activeRoom ? push.isSubscribed(activeRoom.id) : push.permission === 'granted' && push.subscribedRooms.length > 0) ? 'on' : ''}`}
            aria-label="Desktop alerts and audio"
            title="Manage desktop notifications and audio"
            onClick={() => setModal('notifications')}
          >
            {(activeRoom ? push.isSubscribed(activeRoom.id) : push.permission === 'granted' && push.subscribedRooms.length > 0) ? (
              <BellRing size={16} />
            ) : (
              <Bell size={16} />
            )}
            <span>
              {(activeRoom ? push.isSubscribed(activeRoom.id) : push.permission === 'granted' && push.subscribedRooms.length > 0)
                ? 'Alerts on'
                : 'Alerts'}
            </span>
          </button>
          {pwa.canInstall && (
            <button
              className="install-button"
              onClick={() => void openInstall()}
              title="Install Olympia Academy as an app"
            >
              <Download size={16} />
              <span>Install app</span>
            </button>
          )}
          <div className="header-divider right" />
          <button
            className="header-profile"
            aria-label="Open profile settings"
            onClick={() => setModal('profile')}
          >
            <AvatarIcon person={profile} status />
            <ChevronDown size={14} />
          </button>
        </div>
      </header>

      {activeRoom ? (
        <RoomWorkspace
          key={activeRoom.id}
          activeRoom={activeRoom}
          profile={profile}
          floor={floor}
          nowPlaying={spotify.nowPlaying}
          onChangeFloor={chooseFloor}
          onModeChange={setRoomMode}
          onOpenProfile={() => setModal('profile')}
          onOpenInvite={(url, title) => {
            setInviteDialog({ url, title });
            setModal('invite');
          }}
          onExitLobby={exitToLobby}
          notify={notify}
          pwaCanInstall={pwa.canInstall}
          onOpenInstall={() => void openInstall()}
        />
      ) : (
        <>
          <Lobby
            profile={profile}
            invitedRoom={invitedRoom}
            defaultFloor={initialInvite.defaultFloor}
            savedRooms={savedRooms}
            liveStatuses={liveStatuses}
            refreshing={refreshing}
            onRefresh={() => void refreshLobbyStatuses()}
            onEnterRoom={enterRoom}
            onCreateRoom={createOwnRoom}
            onCopyInvite={(room) => void copyInviteForRoom(room)}
            onRemoveRoom={removeSavedRoom}
            isPushSubscribed={push.isSubscribed}
            pushBusyRoomId={push.busyRoomId}
            onTogglePush={(room) => void push.toggleRoom(room, profile.name)}
          />
          <footer className="workspace-footer lobby-footer">
            <span>
              <DoorOpen size={13} /> Olympia Academy Lobby <b>·</b> {invitedRoom ? 'Join the invited room or create your own' : 'Create a room to get started'}
            </span>
            <span className="footer-meta">
              {pwa.canInstall && (
                <>
                  <button
                    type="button"
                    className="footer-install-link"
                    onClick={() => void openInstall()}
                  >
                    <Download size={12} /> Install app
                  </button>
                  <b>·</b>
                </>
              )}
              <span>
                <Wifi size={13} /> Live presence
              </span>
            </span>
          </footer>
        </>
      )}

      {!hasProfile && (
        <ProfileModal
          value={profile}
          joining
          inviteHost={invitedLive?.hostName || invitedRoom?.hostName}
          inviteRoomTitle={invitedLive?.title || invitedRoom?.title}
          close={() => {}}
          save={(next) => saveProfile(next, true)}
        />
      )}
      {hasProfile && modal === 'profile' && (
        <ProfileModal
          value={profile}
          close={() => setModal(null)}
          save={(next) => saveProfile(next, false)}
        />
      )}
      {hasProfile && modal === 'invite' && (
        <InviteModal
          url={inviteDialog.url}
          roomTitle={inviteDialog.title}
          copy={() => void copyModalInvite()}
          close={() => setModal(null)}
        />
      )}
      {hasProfile && modal === 'install' && (
        <InstallModal
          canPrompt={pwa.canPrompt}
          platform={pwa.platform}
          onInstall={() =>
            void pwa.install().then((outcome) => {
              if (outcome === 'accepted' || outcome === 'dismissed') setModal(null);
            })
          }
          close={() => setModal(null)}
        />
      )}
      {hasProfile && modal === 'notifications' && (
        <NotificationsModal
          supported={push.supported}
          needsIosInstall={push.needsIosInstall}
          permission={push.permission}
          swVersion={push.swVersion}
          rooms={notifiableRooms}
          isSubscribed={push.isSubscribed}
          busyRoomId={push.busyRoomId}
          testingRoomId={push.testingRoomId}
          delayCountdown={push.delayCountdown}
          testDiagnostic={push.testDiagnostic}
          soundOn={soundOn}
          onToggleSound={toggleSound}
          onPreviewSound={() => playSound('notify', true)}
          onDirectOsTest={() => push.sendDirectOsTest()}
          onToggle={(room) => void push.toggleRoom(room, profile.name)}
          onTest={(room, delaySeconds) => void push.sendTest(room, delaySeconds)}
          close={() => setModal(null)}
        />
      )}
      {hasProfile && modal === 'spotify' && (
        <SpotifyModal
          nowPlaying={spotify.nowPlaying}
          connected={spotify.connected}
          hasClientId={spotify.hasClientId}
          serverConfigured={spotify.serverConfigured}
          customClientId={spotify.customClientId}
          onSetCustomClientId={spotify.setCustomClientId}
          lastfmUser={spotify.lastfmUser}
          lastfmConfigured={spotify.lastfmConfigured}
          lastfmServerEnabled={spotify.lastfmServerEnabled}
          customLastfmKey={spotify.customLastfmKey}
          onSetCustomLastfmKey={spotify.setCustomLastfmKey}
          onConnectLastfm={spotify.connectLastfm}
          onDisconnectLastfm={spotify.disconnectLastfm}
          busy={spotify.busy}
          error={spotify.error}
          onConnectSpotify={(override) => void spotify.connectSpotify(override)}
          onDisconnectSpotify={spotify.disconnectSpotify}
          onRefresh={() => void spotify.refreshNowPlaying()}
          onPasteLink={spotify.setFromSpotifyLink}
          onSetManual={spotify.setManualNowPlaying}
          onClear={spotify.clearNowPlaying}
          close={() => setModal(null)}
        />
      )}
      {toast && (
        <div className="toast" role="status">
          <span />
          <div>{toast}</div>
        </div>
      )}
    </>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
