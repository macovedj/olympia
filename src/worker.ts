import {
  floors,
  formatRoomTitle,
  signal,
  type Avatar,
  type CalendarEvent,
  type CallInfo,
  type CallStateReason,
  type ChatMessage,
  type NowPlaying,
  type RoomMember,
} from './model';
import {
  generateVapidKeys,
  parseVapidKeysFromEnv,
  sendWebPush,
  type PushNotificationPayload,
  type PushSubscriptionData,
  type VapidKeyPair,
} from './webpush';

type Scope = 'room' | 'nearby';

type Reaction = { emoji: string; time: number };

type ClientAttachment = {
  sessionId: string;
  deviceId?: string;
  avatar?: Avatar;
};

type ClientSession = {
  sessionId: string;
  deviceId?: string;
  avatar?: Avatar;
};

type RoomMeta = {
  roomSlug?: string;
  title?: string;
  hostName?: string;
  origin?: string;
  createdAt?: number;
};

type StoredPushSubscription = {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  deviceId: string;
  name?: string;
  createdAt: number;
};

type StoredRoomMember = {
  id: string;
  name: string;
  role: string;
  color: string;
  emoji: string;
  deviceId?: string;
  lastSeenAt: number;
};

type RingJob = {
  callId: string;
  targetDeviceId: string;
  callerDeviceId?: string;
  pulsesSent: number;
};

const MAX_RING_PULSES = 10;
const RING_PULSE_INTERVAL_MS = 2500;

type IceServer = {
  urls: string | string[];
  username?: string;
  credential?: string;
};

type IncomingEvent =
  | { type: 'hello'; avatar: unknown; deviceId?: unknown }
  | { type: 'avatar'; avatar: unknown }
  | { type: 'chat'; text: unknown; scope: unknown }
  | { type: 'react'; emoji: unknown }
  | { type: 'signal'; target: unknown; data: unknown }
  | { type: 'call_invite'; target: unknown }
  | { type: 'call_accept'; callId: unknown }
  | { type: 'call_decline'; callId: unknown }
  | { type: 'call_cancel'; callId: unknown }
  | { type: 'call_hangup'; callId: unknown }
  | { type: 'calendar_create'; event: unknown }
  | { type: 'calendar_rsvp'; eventId: unknown; status: unknown }
  | { type: 'calendar_delete'; eventId: unknown }
  | { type: 'ping' };

export interface Env {
  OFFICE_ROOM: DurableObjectNamespace;
  ASSETS: Fetcher;
  CF_TURN_KEY_ID?: string;
  CF_TURN_API_TOKEN?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
  SPOTIFY_CLIENT_ID?: string;
  LASTFM_API_KEY?: string;
}

const VAPID_DO_NAME = '__olympia_vapid__';

function validatePushSubscription(value: unknown): PushSubscriptionData | null {
  if (!isRecord(value)) return null;
  const endpoint = asSafeString(value.endpoint, 2000);
  if (!endpoint) return null;
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:') return null;
  } catch {
    return null;
  }
  if (!isRecord(value.keys)) return null;
  const p256dh = asSafeString(value.keys.p256dh, 256);
  const auth = asSafeString(value.keys.auth, 128);
  if (!p256dh || !auth) return null;
  return { endpoint, keys: { p256dh, auth } };
}

async function resolveVapidKeys(env: Env): Promise<VapidKeyPair> {
  const fromEnv = parseVapidKeysFromEnv(env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  if (fromEnv) return fromEnv;

  const id = env.OFFICE_ROOM.idFromName(VAPID_DO_NAME);
  const stub = env.OFFICE_ROOM.get(id);
  const res = await stub.fetch(new Request('https://room.internal/vapid-keys', { method: 'GET' }));
  if (!res.ok) {
    throw new Error('Failed to load VAPID keys');
  }
  const data = (await res.json()) as { ok?: boolean; publicKey?: string; privateJwk?: JsonWebKey };
  if (!data.publicKey || !data.privateJwk) {
    throw new Error('Invalid VAPID keys response');
  }
  return { publicKey: data.publicKey, privateJwk: data.privateJwk };
}

function resolveVapidSubject(env: Env, _origin?: string): string {
  const fromEnv = env.VAPID_SUBJECT?.trim();
  if (fromEnv && (fromEnv.startsWith('mailto:') || fromEnv.startsWith('https://'))) {
    return fromEnv;
  }
  return 'mailto:notifications@olympia.academy';
}

const DEFAULT_STUN: IceServer[] = [
  {
    urls: [
      'stun:stun.cloudflare.com:3478',
      'stun:stun.l.google.com:19302',
      'stun:stun1.l.google.com:19302',
    ],
  },
];

function json(data: unknown, init?: ResponseInit): Response {
  return new Response(JSON.stringify(data), {
    ...init,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      ...(init?.headers ?? {}),
    },
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function asSafeString(value: unknown, max = 120): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > max) return null;
  return trimmed;
}

function isFloor(value: unknown): value is Avatar['floor'] {
  return value === 'office' || value === 'rooftop' || value === 'hall';
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function asSafeHttpsUrl(value: unknown, max = 400): string | undefined {
  const s = asSafeString(value, max);
  if (!s) return undefined;
  try {
    const u = new URL(s);
    if (u.protocol === 'https:') return u.href;
  } catch {
    // ignore invalid URL
  }
  return undefined;
}

function validateNowPlaying(value: unknown): NowPlaying | null {
  if (value === null || value === undefined) return null;
  if (!isRecord(value)) return null;
  const title = asSafeString(value.title, 120);
  const artist = typeof value.artist === 'string' && value.artist.trim().length <= 120 ? value.artist.trim() : '';
  if (!title) return null;
  const source: NowPlaying['source'] =
    value.source === 'spotify' ? 'spotify' : value.source === 'lastfm' ? 'lastfm' : 'link';
  const isPlaying = typeof value.isPlaying === 'boolean' ? value.isPlaying : true;
  const updatedAt = isFiniteNumber(value.updatedAt) ? value.updatedAt : Date.now();
  return {
    title,
    artist,
    url: asSafeHttpsUrl(value.url, 320),
    albumArt: asSafeHttpsUrl(value.albumArt, 400),
    source,
    isPlaying,
    updatedAt,
  };
}

function validateAvatar(value: unknown): Avatar | null {
  if (!isRecord(value)) return null;

  const id = asSafeString(value.id, 64);
  const name = asSafeString(value.name, 80);
  const role = typeof value.role === 'string' && value.role.trim().length <= 80 ? value.role.trim() : null;
  const color = asSafeString(value.color, 40);
  const emoji = asSafeString(value.emoji, 24);
  const status = asSafeString(value.status, 120);

  if (!id || !name || role === null || !color || !emoji || !status) return null;
  if (!isFiniteNumber(value.x) || !isFiniteNumber(value.y)) return null;
  if (!isFloor(value.floor)) return null;
  if (typeof value.mic !== 'boolean') return null;
  if (typeof value.camera !== 'boolean') return null;
  if (typeof value.sharing !== 'boolean') return null;

  const nowPlaying = validateNowPlaying(value.nowPlaying);

  const avatar: Avatar = {
    id,
    name,
    role,
    color,
    emoji,
    status,
    x: value.x,
    y: value.y,
    floor: value.floor,
    mic: value.mic,
    camera: value.camera,
    sharing: value.sharing,
    ...(nowPlaying ? { nowPlaying } : {}),
  };

  return avatar;
}

async function getRtcConfig(env: Env): Promise<{ iceServers: IceServer[]; hasTurn: boolean }> {
  const keyId = env.CF_TURN_KEY_ID?.trim();
  const apiToken = env.CF_TURN_API_TOKEN?.trim();
  if (!keyId || !apiToken) {
    return { iceServers: DEFAULT_STUN, hasTurn: false };
  }

  try {
    const res = await fetch(
      `https://rtc.live.cloudflare.com/v1/turn/keys/${encodeURIComponent(keyId)}/credentials/generate-ice-servers`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ ttl: 3600 }),
      }
    );

    if (!res.ok) {
      return { iceServers: DEFAULT_STUN, hasTurn: false };
    }

    const data = (await res.json()) as { iceServers?: IceServer | IceServer[] };
    const rawExtra = data.iceServers
      ? Array.isArray(data.iceServers)
        ? data.iceServers
        : [data.iceServers]
      : [];

    const extra: IceServer[] = [];
    for (const server of rawExtra) {
      if (!server || typeof server !== 'object') continue;
      const rawUrls = Array.isArray(server.urls) ? server.urls : [server.urls];
      const filteredUrls = rawUrls.filter(
        (u): u is string => typeof u === 'string' && !/:53(?:$|\?)/i.test(u),
      );
      if (filteredUrls.length === 0) continue;
      extra.push({ ...server, urls: filteredUrls });
    }

    const hasTurn = extra.some((server) => {
      const list = Array.isArray(server.urls) ? server.urls : [server.urls];
      return list.some((u) => u.startsWith('turn:') || u.startsWith('turns:'));
    });

    if (!hasTurn) {
      return { iceServers: DEFAULT_STUN, hasTurn: false };
    }

    return {
      iceServers: [...DEFAULT_STUN, ...extra],
      hasTurn: true,
    };
  } catch {
    return { iceServers: DEFAULT_STUN, hasTurn: false };
  }
}

export class OfficeRoom {
  private readonly state: DurableObjectState;
  private readonly env: Env;
  private readonly sessions = new Map<WebSocket, ClientSession>();
  private readonly peersById = new Map<string, WebSocket>();
  private readonly calls = new Map<string, CallInfo>();
  private readonly reactions: Record<string, Reaction> = {};
  private readonly messages: ChatMessage[] = [];
  private meta: RoomMeta = {};
  private metaLoaded = false;
  private pushSubs: Record<string, StoredPushSubscription> = {};
  private pushSubsLoaded = false;
  private members: Record<string, StoredRoomMember> = {};
  private membersLoaded = false;
  private callsLoaded = false;
  private ringJobs = new Map<string, RingJob>();
  private events: CalendarEvent[] = [];
  private eventsLoaded = false;

  constructor(state: DurableObjectState, env: Env) {
    this.state = state;
    this.env = env;
    for (const ws of this.state.getWebSockets()) {
      const attachment = ws.deserializeAttachment() as ClientAttachment | null;
      const session: ClientSession = {
        sessionId: attachment?.sessionId ?? crypto.randomUUID(),
        deviceId: attachment?.deviceId,
        avatar: attachment?.avatar,
      };
      this.sessions.set(ws, session);
      if (session.avatar) {
        this.peersById.set(session.avatar.id, ws);
      }
    }
  }

  private async loadMeta(): Promise<RoomMeta> {
    if (this.metaLoaded) return this.meta;
    this.metaLoaded = true;
    try {
      const stored = await this.state.storage.get<RoomMeta>('meta');
      if (stored && isRecord(stored)) {
        this.meta = stored;
      }
    } catch {
      // storage unavailable
    }
    return this.meta;
  }

  private async saveMeta(patch: RoomMeta): Promise<RoomMeta> {
    await this.loadMeta();
    const next: RoomMeta = { ...this.meta };
    if (typeof patch.roomSlug === 'string') {
      const roomSlug = asSafeString(patch.roomSlug, 64);
      if (roomSlug) next.roomSlug = roomSlug;
    }
    if (typeof patch.title === 'string') {
      const title = asSafeString(patch.title, 80);
      if (title) next.title = title;
    }
    if (typeof patch.hostName === 'string') {
      const hostName = asSafeString(patch.hostName, 80);
      if (hostName) next.hostName = hostName;
    }
    if (typeof patch.origin === 'string') {
      const origin = asSafeString(patch.origin, 200);
      if (origin && (origin.startsWith('https://') || origin.startsWith('http://'))) {
        next.origin = origin;
      }
    }
    if (!next.createdAt) {
      next.createdAt = Date.now();
    }
    this.meta = next;
    try {
      await this.state.storage.put('meta', next);
    } catch {
      // storage unavailable
    }
    return next;
  }

  private async loadPushSubs(): Promise<Record<string, StoredPushSubscription>> {
    if (this.pushSubsLoaded) return this.pushSubs;
    this.pushSubsLoaded = true;
    try {
      const stored = await this.state.storage.get<Record<string, StoredPushSubscription>>('push_subs');
      if (stored && isRecord(stored)) {
        this.pushSubs = stored;
      }
    } catch {
      // storage unavailable
    }
    return this.pushSubs;
  }

  private async savePushSubs(subs: Record<string, StoredPushSubscription>): Promise<void> {
    this.pushSubs = subs;
    this.pushSubsLoaded = true;
    try {
      await this.state.storage.put('push_subs', subs);
    } catch {
      // storage unavailable
    }
  }

  private async loadMembers(): Promise<Record<string, StoredRoomMember>> {
    if (this.membersLoaded) return this.members;
    this.membersLoaded = true;
    try {
      const stored = await this.state.storage.get<Record<string, StoredRoomMember>>('members');
      if (stored && isRecord(stored)) {
        this.members = stored;
      }
    } catch {
      // storage unavailable
    }
    return this.members;
  }

  private async saveMembers(members: Record<string, StoredRoomMember>): Promise<void> {
    this.members = members;
    this.membersLoaded = true;
    try {
      await this.state.storage.put('members', members);
    } catch {
      // storage unavailable
    }
  }

  private async loadEvents(): Promise<CalendarEvent[]> {
    if (this.eventsLoaded) return this.events;
    this.eventsLoaded = true;
    try {
      const stored = await this.state.storage.get<CalendarEvent[]>('events');
      if (Array.isArray(stored)) {
        const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
        this.events = stored
          .filter((ev) => ev && typeof ev.id === 'string' && ev.endTime >= cutoff)
          .sort((a, b) => a.startTime - b.startTime)
          .slice(0, 100);
      }
    } catch {
      // storage unavailable
    }
    return this.events;
  }

  private persistEvents(): void {
    this.events.sort((a, b) => a.startTime - b.startTime);
    if (this.events.length > 100) {
      this.events = this.events.slice(-100);
    }
    this.state.waitUntil(
      this.state.storage.put('events', this.events).catch(() => {
        // storage unavailable
      })
    );
  }

  private async loadCalls(): Promise<Map<string, CallInfo>> {
    if (this.callsLoaded) return this.calls;
    this.callsLoaded = true;
    try {
      const [stored, storedRings] = await Promise.all([
        this.state.storage.get<Record<string, CallInfo>>('calls'),
        this.state.storage.get<Record<string, RingJob>>('ring_jobs'),
      ]);
      if (stored && isRecord(stored)) {
        const now = Date.now();
        let pruned = false;
        for (const [id, call] of Object.entries(stored)) {
          if (!call || typeof call.id !== 'string') continue;
          if (
            (call.status === 'ringing' && now - call.startedAt > 120_000) ||
            !this.peersById.has(call.callerId)
          ) {
            pruned = true;
            continue;
          }
          this.calls.set(id, call);
        }
        if (storedRings && isRecord(storedRings)) {
          for (const [id, job] of Object.entries(storedRings)) {
            if (this.calls.has(id) && job && typeof job.targetDeviceId === 'string') {
              this.ringJobs.set(id, job);
            }
          }
        }
        if (pruned) {
          this.persistCalls();
        }
      }
    } catch {
      // storage unavailable
    }
    return this.calls;
  }

  private persistCalls(): void {
    const obj: Record<string, CallInfo> = {};
    for (const [id, call] of this.calls.entries()) {
      obj[id] = call;
    }
    const rings: Record<string, RingJob> = {};
    for (const [id, job] of this.ringJobs.entries()) {
      if (this.calls.has(id)) {
        rings[id] = job;
      } else {
        this.ringJobs.delete(id);
      }
    }
    this.state.waitUntil(
      Promise.all([
        this.state.storage.put('calls', obj),
        this.state.storage.put('ring_jobs', rings),
      ]).catch(() => {
        // storage unavailable
      })
    );
  }

  private scheduleNextRingAlarm(): void {
    const hasPending = Array.from(this.ringJobs.values()).some(
      (job) => job.pulsesSent < MAX_RING_PULSES && this.calls.get(job.callId)?.status === 'ringing'
    );
    if (!hasPending) return;
    if (typeof this.state.storage.setAlarm === 'function') {
      this.state.waitUntil(
        this.state.storage.setAlarm(Date.now() + RING_PULSE_INTERVAL_MS).catch(() => {})
      );
    }
  }

  private clearRingJob(callId: string): void {
    this.ringJobs.delete(callId);
  }

  async alarm(): Promise<void> {
    await Promise.all([this.loadMembers(), this.loadPushSubs(), this.loadCalls()]);
    let anyMore = false;
    let changed = false;

    for (const [callId, job] of Array.from(this.ringJobs.entries())) {
      const call = this.calls.get(callId);
      if (
        !call ||
        call.status !== 'ringing' ||
        !this.peersById.has(call.callerId) ||
        job.pulsesSent >= MAX_RING_PULSES
      ) {
        this.ringJobs.delete(callId);
        changed = true;
        continue;
      }

      job.pulsesSent += 1;
      changed = true;
      await this.notifyRoomSubscribers(
        (meta, roomTitle) => ({
          title: `${call.callerName} is calling you`,
          body: `Ringing… Tap to answer in ${roomTitle}.`,
          url: this.buildNotificationUrl(meta, call.id),
          tag: `call-${call.id}`,
          roomId: meta.roomSlug,
          force: true,
          kind: 'call',
          callId: call.id,
        }),
        job.callerDeviceId,
        job.targetDeviceId
      );

      if (job.pulsesSent < MAX_RING_PULSES) {
        anyMore = true;
      } else {
        this.ringJobs.delete(callId);
      }
    }

    if (changed) {
      this.persistCalls();
    }
    if (anyMore && typeof this.state.storage.setAlarm === 'function') {
      await this.state.storage.setAlarm(Date.now() + RING_PULSE_INTERVAL_MS).catch(() => {});
    }
  }

  private currentMembers(): RoomMember[] {
    const pushDeviceIds = new Set(Object.values(this.pushSubs).map((s) => s.deviceId));
    return Object.values(this.members)
      .map((m) => ({
        id: m.id,
        name: m.name,
        role: m.role,
        color: m.color,
        emoji: m.emoji,
        pushEnabled: Boolean(m.deviceId && pushDeviceIds.has(m.deviceId)),
        lastSeenAt: m.lastSeenAt,
      }))
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }

  private recordMember(avatar: Avatar, deviceId?: string): void {
    const next: Record<string, StoredRoomMember> = { ...this.members };
    if (deviceId) {
      for (const [id, entry] of Object.entries(next)) {
        if (id !== avatar.id && entry.deviceId === deviceId && !this.peersById.has(id)) {
          delete next[id];
        }
      }
    }
    const prev = next[avatar.id];
    next[avatar.id] = {
      id: avatar.id,
      name: avatar.name || prev?.name || 'Guest',
      role: avatar.role || prev?.role || '',
      color: avatar.color || prev?.color || '#aa8cf4',
      emoji: avatar.emoji || prev?.emoji || '🧑‍🚀',
      deviceId: deviceId || prev?.deviceId,
      lastSeenAt: Date.now(),
    };
    const keys = Object.keys(next);
    if (keys.length > 100) {
      keys
        .sort((a, b) => next[a].lastSeenAt - next[b].lastSeenAt)
        .slice(0, keys.length - 100)
        .forEach((k) => delete next[k]);
    }
    this.members = next;
    this.membersLoaded = true;
    this.state.waitUntil(this.saveMembers(next));
    this.broadcast(null, { type: 'members_updated', members: this.currentMembers() });
  }

  private buildNotificationUrl(meta: RoomMeta, callId?: string): string {
    const slug = meta.roomSlug;
    if (!slug) return '/';
    const params = new URLSearchParams();
    params.set('room', slug);
    if (meta.hostName) params.set('host', meta.hostName);
    if (meta.title) params.set('title', meta.title);
    if (callId) params.set('call', callId);
    return callId ? `/?${params.toString()}#in` : `/?${params.toString()}`;
  }

  private async notifyRoomSubscribers(
    buildPayload: (meta: RoomMeta, roomTitle: string) => PushNotificationPayload,
    excludeDeviceId?: string,
    onlyDeviceId?: string
  ): Promise<void> {
    const subs = await this.loadPushSubs();
    const entries = Object.values(subs).filter((sub) => {
      if (excludeDeviceId && sub.deviceId === excludeDeviceId) return false;
      if (onlyDeviceId && sub.deviceId !== onlyDeviceId) return false;
      return true;
    });
    if (entries.length === 0) return;

    const meta = await this.loadMeta();
    const roomTitle =
      meta.title || (meta.roomSlug ? formatRoomTitle(meta.roomSlug, meta.hostName) : 'Olympia Academy');
    const payload = buildPayload(meta, roomTitle);

    let vapid: VapidKeyPair;
    try {
      vapid = await resolveVapidKeys(this.env);
    } catch {
      return;
    }

    const subject = resolveVapidSubject(this.env, meta.origin);
    const deadEndpoints: string[] = [];

    await Promise.all(
      entries.map(async (sub) => {
        const result = await sendWebPush(sub, payload, vapid, subject, 120);
        if (result.gone) {
          deadEndpoints.push(sub.endpoint);
        }
      })
    );

    if (deadEndpoints.length > 0) {
      const current = { ...(await this.loadPushSubs()) };
      let changed = false;
      for (const ep of deadEndpoints) {
        if (ep in current) {
          delete current[ep];
          changed = true;
        }
      }
      if (changed) {
        await this.savePushSubs(current);
      }
    }
  }

  private roomInfoPayload(room: string, meta: RoomMeta) {
    const peers = this.currentPeers().map((p) => ({
      id: p.id,
      name: p.name,
      role: p.role,
      color: p.color,
      emoji: p.emoji,
      status: p.status,
      floor: p.floor,
    }));
    return {
      ok: true,
      room,
      title: meta.title,
      hostName: meta.hostName ?? peers[0]?.name,
      count: peers.length,
      peers,
      time: Date.now(),
    };
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/vapid-keys') {
      let keys = await this.state.storage.get<VapidKeyPair>('vapid_keys');
      if (!keys || !keys.publicKey || !keys.privateJwk) {
        keys = await generateVapidKeys();
        await this.state.storage.put('vapid_keys', keys);
      }
      return json({ ok: true, publicKey: keys.publicKey, privateJwk: keys.privateJwk });
    }

    if (url.pathname.endsWith('/health')) {
      return json({
        ok: true,
        roomPeers: this.peersById.size,
        sockets: this.sessions.size,
        time: Date.now(),
      });
    }

    if (url.pathname.endsWith('/info')) {
      const room = url.searchParams.get('room') ?? '';
      const origin = url.searchParams.get('origin') ?? undefined;
      if (request.method === 'POST') {
        let body: unknown = null;
        try {
          body = await request.json();
        } catch {
          return json({ ok: false, error: 'invalid_json' }, { status: 400 });
        }
        const patch: RoomMeta = isRecord(body)
          ? {
              roomSlug: room || undefined,
              origin,
              title: typeof body.title === 'string' ? body.title : undefined,
              hostName: typeof body.hostName === 'string' ? body.hostName : undefined,
            }
          : { roomSlug: room || undefined, origin };
        const meta = await this.saveMeta(patch);
        return json(this.roomInfoPayload(room, meta), {
          headers: { 'cache-control': 'no-store' },
        });
      }

      const meta = await this.loadMeta();
      return json(this.roomInfoPayload(room, meta), {
        headers: { 'cache-control': 'no-store' },
      });
    }

    if (url.pathname.endsWith('/push/subscribe')) {
      if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }
      const room = url.searchParams.get('room') ?? '';
      const origin = url.searchParams.get('origin') ?? undefined;
      let body: unknown = null;
      try {
        body = await request.json();
      } catch {
        return json({ ok: false, error: 'invalid_json' }, { status: 400 });
      }
      if (!isRecord(body)) {
        return json({ ok: false, error: 'invalid_body' }, { status: 400 });
      }
      const sub = validatePushSubscription(body.subscription);
      const deviceId = asSafeString(body.deviceId, 80);
      if (!sub || !deviceId) {
        return json({ ok: false, error: 'invalid_subscription' }, { status: 400 });
      }
      const name = typeof body.name === 'string' ? asSafeString(body.name, 80) ?? undefined : undefined;
      await this.saveMeta({
        roomSlug: room || undefined,
        origin,
        title: typeof body.title === 'string' ? body.title : undefined,
        hostName: typeof body.hostName === 'string' ? body.hostName : undefined,
      });

      const subs = { ...(await this.loadPushSubs()) };
      subs[sub.endpoint] = {
        endpoint: sub.endpoint,
        keys: sub.keys,
        deviceId,
        name,
        createdAt: Date.now(),
      };
      // Cap stored subscriptions per room to 100 (evict oldest if needed).
      const keys = Object.keys(subs);
      if (keys.length > 100) {
        keys
          .sort((a, b) => subs[a].createdAt - subs[b].createdAt)
          .slice(0, keys.length - 100)
          .forEach((ep) => delete subs[ep]);
      }
      await this.savePushSubs(subs);
      await this.loadMembers();
      this.broadcast(null, { type: 'members_updated', members: this.currentMembers() });
      return json({ ok: true, count: Object.keys(subs).length }, { headers: { 'cache-control': 'no-store' } });
    }

    if (url.pathname.endsWith('/push/unsubscribe')) {
      if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }
      let body: unknown = null;
      try {
        body = await request.json();
      } catch {
        return json({ ok: false, error: 'invalid_json' }, { status: 400 });
      }
      const endpoint = isRecord(body) ? asSafeString(body.endpoint, 2000) : null;
      if (!endpoint) {
        return json({ ok: false, error: 'invalid_endpoint' }, { status: 400 });
      }
      const subs = { ...(await this.loadPushSubs()) };
      delete subs[endpoint];
      await this.savePushSubs(subs);
      await this.loadMembers();
      this.broadcast(null, { type: 'members_updated', members: this.currentMembers() });
      return json({ ok: true, count: Object.keys(subs).length }, { headers: { 'cache-control': 'no-store' } });
    }

    if (url.pathname.endsWith('/push/test')) {
      if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }
      const room = url.searchParams.get('room') ?? '';
      const origin = url.searchParams.get('origin') ?? undefined;
      let body: unknown = null;
      try {
        body = await request.json();
      } catch {
        return json({ ok: false, error: 'invalid_json' }, { status: 400 });
      }
      if (!isRecord(body)) {
        return json({ ok: false, error: 'invalid_body' }, { status: 400 });
      }
      const subs = await this.loadPushSubs();
      const directSub = validatePushSubscription(body.subscription);
      const endpoint = typeof body.endpoint === 'string' ? body.endpoint.trim() : directSub?.endpoint;
      const targetSub = directSub ?? (endpoint ? subs[endpoint] : undefined);
      if (!targetSub) {
        return json({ ok: false, error: 'not_subscribed' }, { status: 404 });
      }
      const meta = await this.saveMeta({ roomSlug: room || undefined, origin });
      const roomTitle =
        meta.title || (meta.roomSlug ? formatRoomTitle(meta.roomSlug, meta.hostName) : 'Olympia Academy');
      const vapid = await resolveVapidKeys(this.env);
      const subject = resolveVapidSubject(this.env, meta.origin);
      const result = await sendWebPush(
        targetSub,
        {
          title: `Olympia Academy · ${roomTitle}`,
          body: 'Push notifications are active for this room.',
          url: this.buildNotificationUrl(meta),
          tag: `test-${meta.roomSlug || 'room'}-${Date.now()}`,
          roomId: meta.roomSlug,
          force: true,
        },
        vapid,
        subject,
        60
      );
      if (result.gone) {
        const nextSubs = { ...subs };
        delete nextSubs[targetSub.endpoint];
        await this.savePushSubs(nextSubs);
      }
      return json(
        { ok: result.ok, status: result.status, gone: result.gone, error: result.error },
        { status: result.ok ? 200 : 502, headers: { 'cache-control': 'no-store' } }
      );
    }

    if (url.pathname.endsWith('/call/decline')) {
      if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }
      await this.loadCalls();
      let body: unknown = null;
      try {
        body = await request.json();
      } catch {
        return json({ ok: false, error: 'invalid_json' }, { status: 400 });
      }
      const callId = isRecord(body) ? asSafeString(body.callId, 80) : null;
      if (!callId) {
        return json({ ok: false, error: 'invalid_call_id' }, { status: 400 });
      }
      const call = this.calls.get(callId);
      if (call && call.status === 'ringing') {
        this.calls.delete(callId);
        this.clearRingJob(callId);
        this.persistCalls();
        this.sendCallState(call.callerId, null, 'declined');
        this.sendCallState(call.calleeId, null, 'declined');
      }
      return json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected websocket upgrade', { status: 426 });
    }

    const roomSlug = url.pathname.match(/^\/room\/([a-zA-Z0-9_-]{1,64})\/ws$/)?.[1] ?? url.searchParams.get('room') ?? undefined;
    if (roomSlug) {
      this.state.waitUntil(this.saveMeta({ roomSlug, origin: url.origin }));
    }

    await Promise.all([this.loadMembers(), this.loadPushSubs(), this.loadCalls(), this.loadEvents()]);

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];

    const session: ClientSession = { sessionId: crypto.randomUUID() };
    this.sessions.set(server, session);
    this.state.acceptWebSocket(server);
    server.serializeAttachment({ sessionId: session.sessionId } satisfies ClientAttachment);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    await Promise.all([this.loadMembers(), this.loadPushSubs(), this.loadCalls(), this.loadEvents()]);

    const text = typeof message === 'string' ? message : new TextDecoder().decode(message);
    let event: IncomingEvent;

    try {
      event = JSON.parse(text) as IncomingEvent;
    } catch {
      this.send(ws, { type: 'error', error: 'invalid_json' });
      return;
    }

    if (!isRecord(event) || typeof event.type !== 'string') {
      this.send(ws, { type: 'error', error: 'invalid_event' });
      return;
    }

    switch (event.type) {
      case 'hello': {
        const avatar = validateAvatar(event.avatar);
        if (!avatar) {
          this.send(ws, { type: 'error', error: 'invalid_avatar' });
          return;
        }
        const deviceId = typeof event.deviceId === 'string' ? asSafeString(event.deviceId, 80) ?? undefined : undefined;
        this.upsertAvatar(ws, avatar, deviceId);
        return;
      }

      case 'avatar': {
        const avatar = validateAvatar(event.avatar);
        if (!avatar) {
          this.send(ws, { type: 'error', error: 'invalid_avatar' });
          return;
        }
        this.updateAvatar(ws, avatar);
        return;
      }

      case 'chat': {
        this.handleChat(ws, event.text, event.scope);
        return;
      }

      case 'react': {
        this.handleReact(ws, event.emoji);
        return;
      }

      case 'signal': {
        this.handleSignal(ws, event.target, event.data);
        return;
      }

      case 'call_invite': {
        this.handleCallInvite(ws, event.target);
        return;
      }

      case 'call_accept': {
        this.handleCallAccept(ws, event.callId);
        return;
      }

      case 'call_decline': {
        this.handleCallDecline(ws, event.callId);
        return;
      }

      case 'call_cancel': {
        this.handleCallCancel(ws, event.callId);
        return;
      }

      case 'call_hangup': {
        this.handleCallHangup(ws, event.callId);
        return;
      }

      case 'calendar_create': {
        this.handleCalendarCreate(ws, event.event);
        return;
      }

      case 'calendar_rsvp': {
        this.handleCalendarRsvp(ws, event.eventId, event.status);
        return;
      }

      case 'calendar_delete': {
        this.handleCalendarDelete(ws, event.eventId);
        return;
      }

      case 'ping': {
        this.send(ws, { type: 'pong', time: Date.now() });
        return;
      }

      default: {
        this.send(ws, { type: 'error', error: 'unknown_event' });
      }
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.loadCalls();
    this.dropSession(ws);
    if (ws.readyState === WebSocket.CLOSING) ws.close(1000, 'Closed');
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.loadCalls();
    this.dropSession(ws);
  }

  private currentPeers(): Avatar[] {
    const peers: Avatar[] = [];
    for (const session of this.sessions.values()) {
      if (session.avatar) peers.push(session.avatar);
    }
    return peers;
  }

  private upsertAvatar(ws: WebSocket, avatar: Avatar, deviceId?: string): void {
    const session = this.sessions.get(ws);
    if (!session) return;

    if (session.avatar && session.avatar.id !== avatar.id) {
      this.peersById.delete(session.avatar.id);
    }

    const existingWs = this.peersById.get(avatar.id);
    const wasTakeover = Boolean(existingWs && existingWs !== ws);
    if (existingWs && existingWs !== ws) {
      this.dropSession(existingWs, { silent: true });
      existingWs.close(4001, 'duplicate_session');
    }

    const wasKnown = !!session.avatar || wasTakeover;
    session.avatar = avatar;
    if (deviceId) session.deviceId = deviceId;
    this.peersById.set(avatar.id, ws);
    ws.serializeAttachment({
      sessionId: session.sessionId,
      deviceId: session.deviceId,
      avatar,
    } satisfies ClientAttachment);

    this.recordMember(avatar, session.deviceId);

    const existingCall = this.findUserCall(avatar.id);
    if (existingCall && existingCall.status === 'ringing' && existingCall.calleeId === avatar.id) {
      this.clearRingJob(existingCall.id);
      if (existingCall.calleeOffline) {
        const updatedCall: CallInfo = { ...existingCall, calleeOffline: false };
        this.calls.set(updatedCall.id, updatedCall);
        this.sendCallState(updatedCall.callerId, updatedCall, 'ringing');
      }
      this.persistCalls();
    }

    this.send(ws, {
      type: 'snapshot',
      peers: this.currentPeers(),
      members: this.currentMembers(),
      events: this.events,
      messages: this.messages,
      reactions: this.reactions,
      call: this.findUserCall(avatar.id),
    });

    const joinTag = `join-${avatar.id}-${session.sessionId}`;

    this.broadcast(
      ws,
      wasKnown
        ? { type: 'peer_updated', avatar }
        : { type: 'peer_joined', avatar, eventTag: joinTag }
    );

    if (!wasKnown) {
      const floorName = floors[avatar.floor]?.name ?? 'Main Office';
      this.state.waitUntil(
        this.notifyRoomSubscribers(
          (meta, roomTitle) => ({
            title: `${avatar.name} entered ${roomTitle}`,
            body: `Step inside to meet them in ${floorName}.`,
            url: this.buildNotificationUrl(meta),
            tag: joinTag,
            roomId: meta.roomSlug,
          }),
          session.deviceId
        )
      );
    }
  }

  private updateAvatar(ws: WebSocket, avatar: Avatar): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) {
      this.send(ws, { type: 'error', error: 'hello_required' });
      return;
    }

    if (session.avatar.id !== avatar.id) {
      this.send(ws, { type: 'error', error: 'avatar_id_mismatch' });
      return;
    }

    session.avatar = avatar;
    ws.serializeAttachment({
      sessionId: session.sessionId,
      deviceId: session.deviceId,
      avatar,
    } satisfies ClientAttachment);
    this.broadcast(ws, { type: 'peer_updated', avatar });
  }

  private handleChat(ws: WebSocket, text: unknown, scope: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) {
      this.send(ws, { type: 'error', error: 'hello_required' });
      return;
    }

    const body = asSafeString(text, 500);
    if (!body) {
      this.send(ws, { type: 'error', error: 'invalid_chat' });
      return;
    }

    if (scope !== 'room' && scope !== 'nearby') {
      this.send(ws, { type: 'error', error: 'invalid_scope' });
      return;
    }

    const from = session.avatar;
    const message: ChatMessage = {
      id: crypto.randomUUID(),
      sender: from.id,
      name: from.name,
      text: body,
      scope,
      floor: from.floor,
      time: Date.now(),
    };

    if (scope === 'room') {
      this.messages.push(message);
      if (this.messages.length > 100) this.messages.shift();
      this.broadcast(null, { type: 'chat', message });
      this.state.waitUntil(
        this.notifyRoomSubscribers(
          (meta, roomTitle) => ({
            title: `${from.name} · ${roomTitle}`,
            body: body.length > 140 ? `${body.slice(0, 137)}…` : body,
            url: this.buildNotificationUrl(meta),
            tag: `chat-${message.id}`,
            roomId: meta.roomSlug,
          }),
          session.deviceId
        )
      );
      return;
    }

    this.send(ws, { type: 'chat', message });
    for (const [targetWs, targetSession] of Array.from(this.sessions.entries())) {
      if (targetWs === ws || !targetSession.avatar) continue;
      const strength = signal(from, targetSession.avatar);
      if (strength > 0) {
        this.send(targetWs, { type: 'chat', message });
      }
    }
  }

  private handleReact(ws: WebSocket, emoji: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) {
      this.send(ws, { type: 'error', error: 'hello_required' });
      return;
    }

    const value = asSafeString(emoji, 32);
    if (!value) {
      this.send(ws, { type: 'error', error: 'invalid_emoji' });
      return;
    }

    const reaction: Reaction = { emoji: value, time: Date.now() };
    this.reactions[session.avatar.id] = reaction;
    this.broadcast(null, { type: 'reaction', id: session.avatar.id, ...reaction });
  }

  private handleSignal(ws: WebSocket, target: unknown, data: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) {
      this.send(ws, { type: 'error', error: 'hello_required' });
      return;
    }

    const targetId = asSafeString(target, 64);
    if (!targetId) {
      this.send(ws, { type: 'error', error: 'invalid_target' });
      return;
    }

    const targetWs = this.peersById.get(targetId);
    if (!targetWs) return;

    this.send(targetWs, {
      type: 'signal',
      from: session.avatar.id,
      data,
    });
  }

  private findUserCall(userId: string): CallInfo | null {
    for (const call of this.calls.values()) {
      if (call.callerId === userId || call.calleeId === userId) {
        return call;
      }
    }
    return null;
  }

  private sendCallState(userId: string, call: CallInfo | null, reason?: CallStateReason): void {
    const targetWs = this.peersById.get(userId);
    if (!targetWs) return;
    this.send(targetWs, { type: 'call_state', call, reason });
  }

  private handleCallInvite(ws: WebSocket, targetRaw: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) {
      this.send(ws, { type: 'error', error: 'hello_required' });
      return;
    }

    const caller = session.avatar;
    const targetId = asSafeString(targetRaw, 64);
    if (!targetId || targetId === caller.id) {
      this.send(ws, { type: 'error', error: 'invalid_call_target' });
      return;
    }

    const targetWs = this.peersById.get(targetId);
    const targetSession = targetWs ? this.sessions.get(targetWs) : undefined;
    const targetOnline = Boolean(targetSession?.avatar);
    const targetMember = this.members[targetId];
    if (!targetOnline && !targetMember) {
      this.sendCallState(caller.id, this.findUserCall(caller.id), 'offline');
      return;
    }

    const callerCall = this.findUserCall(caller.id);
    // Glare auto-accept: if target is already ringing caller, connect them immediately.
    if (
      targetOnline &&
      callerCall &&
      callerCall.status === 'ringing' &&
      callerCall.callerId === targetId &&
      callerCall.calleeId === caller.id
    ) {
      const active: CallInfo = {
        ...callerCall,
        status: 'active',
        calleeOffline: false,
        startedAt: Date.now(),
      };
      this.calls.set(active.id, active);
      this.clearRingJob(active.id);
      this.persistCalls();
      this.sendCallState(active.callerId, active, 'accepted');
      this.sendCallState(active.calleeId, active, 'accepted');
      return;
    }

    if (callerCall || this.findUserCall(targetId)) {
      this.sendCallState(caller.id, callerCall, 'busy');
      return;
    }

    const targetDeviceId = targetSession?.deviceId || targetMember?.deviceId;
    const calleePushEnabled = Boolean(
      targetDeviceId && Object.values(this.pushSubs).some((s) => s.deviceId === targetDeviceId)
    );
    const call: CallInfo = {
      id: crypto.randomUUID(),
      callerId: caller.id,
      callerName: caller.name || 'Teammate',
      calleeId: targetId,
      calleeName: targetSession?.avatar?.name || targetMember?.name || 'Teammate',
      status: 'ringing',
      startedAt: Date.now(),
      calleeOffline: !targetOnline,
      calleePushEnabled,
    };
    this.calls.set(call.id, call);
    if (targetDeviceId && calleePushEnabled) {
      this.ringJobs.set(call.id, {
        callId: call.id,
        targetDeviceId,
        callerDeviceId: session.deviceId,
        pulsesSent: 1,
      });
    }
    this.persistCalls();
    this.sendCallState(call.callerId, call, 'ringing');
    if (targetOnline) {
      this.sendCallState(call.calleeId, call, 'ringing');
    }

    if (targetDeviceId) {
      this.state.waitUntil(
        this.notifyRoomSubscribers(
          (meta, roomTitle) => ({
            title: `${call.callerName} is calling you`,
            body: `Tap to answer in ${roomTitle}.`,
            url: this.buildNotificationUrl(meta, call.id),
            tag: `call-${call.id}`,
            roomId: meta.roomSlug,
            force: !targetOnline,
            kind: 'call',
            callId: call.id,
          }),
          session.deviceId,
          targetDeviceId
        )
      );
      if (calleePushEnabled) {
        this.scheduleNextRingAlarm();
      }
    }
  }

  private handleCallAccept(ws: WebSocket, callIdRaw: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) {
      this.send(ws, { type: 'error', error: 'hello_required' });
      return;
    }
    const uid = session.avatar.id;
    const callId = asSafeString(callIdRaw, 80);
    const call = (callId ? this.calls.get(callId) : null) ?? this.findUserCall(uid);
    if (!call || call.status !== 'ringing' || call.calleeId !== uid) {
      this.sendCallState(uid, this.findUserCall(uid), 'ended');
      return;
    }
    if (!this.peersById.has(call.callerId) || !this.peersById.has(call.calleeId)) {
      this.calls.delete(call.id);
      this.clearRingJob(call.id);
      this.persistCalls();
      this.sendCallState(uid, null, 'peer_left');
      return;
    }
    const active: CallInfo = { ...call, status: 'active', calleeOffline: false, startedAt: Date.now() };
    this.calls.set(active.id, active);
    this.clearRingJob(active.id);
    this.persistCalls();
    this.sendCallState(active.callerId, active, 'accepted');
    this.sendCallState(active.calleeId, active, 'accepted');
  }

  private handleCallDecline(ws: WebSocket, callIdRaw: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) return;
    const uid = session.avatar.id;
    const callId = asSafeString(callIdRaw, 80);
    const call = (callId ? this.calls.get(callId) : null) ?? this.findUserCall(uid);
    if (!call || call.status !== 'ringing' || call.calleeId !== uid) {
      this.sendCallState(uid, this.findUserCall(uid), 'declined');
      return;
    }
    this.calls.delete(call.id);
    this.clearRingJob(call.id);
    this.persistCalls();
    this.sendCallState(call.callerId, null, 'declined');
    this.sendCallState(call.calleeId, null, 'declined');
  }

  private handleCallCancel(ws: WebSocket, callIdRaw: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) return;
    const uid = session.avatar.id;
    const callId = asSafeString(callIdRaw, 80);
    const call = (callId ? this.calls.get(callId) : null) ?? this.findUserCall(uid);
    if (!call || call.status !== 'ringing' || call.callerId !== uid) {
      this.sendCallState(uid, this.findUserCall(uid), 'cancelled');
      return;
    }
    this.calls.delete(call.id);
    this.clearRingJob(call.id);
    this.persistCalls();
    this.sendCallState(call.callerId, null, 'cancelled');
    this.sendCallState(call.calleeId, null, 'cancelled');
  }

  private handleCallHangup(ws: WebSocket, callIdRaw: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) return;
    const uid = session.avatar.id;
    const callId = asSafeString(callIdRaw, 80);
    const call = (callId ? this.calls.get(callId) : null) ?? this.findUserCall(uid);
    if (!call || (call.callerId !== uid && call.calleeId !== uid)) {
      this.sendCallState(uid, this.findUserCall(uid), 'ended');
      return;
    }
    this.calls.delete(call.id);
    this.clearRingJob(call.id);
    this.persistCalls();
    this.sendCallState(call.callerId, null, 'ended');
    this.sendCallState(call.calleeId, null, 'ended');
  }

  private handleCalendarCreate(ws: WebSocket, raw: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) {
      this.send(ws, { type: 'error', error: 'hello_required' });
      return;
    }
    if (!isRecord(raw)) {
      this.send(ws, { type: 'error', error: 'invalid_event' });
      return;
    }
    const title = asSafeString(raw.title, 100);
    const startTime = isFiniteNumber(raw.startTime) ? raw.startTime : 0;
    const endTime = isFiniteNumber(raw.endTime) ? raw.endTime : 0;
    const floor: Avatar['floor'] = isFloor(raw.floor) ? raw.floor : session.avatar.floor;
    if (!title || startTime <= 0 || endTime <= startTime || endTime - startTime > 24 * 60 * 60 * 1000) {
      this.send(ws, { type: 'error', error: 'invalid_calendar_event' });
      return;
    }
    const description =
      typeof raw.description === 'string' && raw.description.trim()
        ? raw.description.trim().slice(0, 400)
        : undefined;
    const location =
      typeof raw.location === 'string' && raw.location.trim()
        ? raw.location.trim().slice(0, 80)
        : undefined;

    const ev: CalendarEvent = {
      id: crypto.randomUUID(),
      title,
      description,
      startTime,
      endTime,
      floor,
      location,
      createdById: session.avatar.id,
      createdByName: session.avatar.name || 'Teammate',
      rsvps: {
        [session.avatar.id]: {
          name: session.avatar.name || 'Teammate',
          emoji: session.avatar.emoji || '🧑‍🚀',
          status: 'yes',
        },
      },
      createdAt: Date.now(),
    };
    this.events.push(ev);
    this.persistEvents();
    this.broadcast(null, { type: 'calendar_updated', events: this.events });
  }

  private handleCalendarRsvp(ws: WebSocket, eventIdRaw: unknown, statusRaw: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) return;
    const eventId = asSafeString(eventIdRaw, 80);
    if (!eventId) return;
    const ev = this.events.find((e) => e.id === eventId);
    if (!ev) return;
    const uid = session.avatar.id;
    const nextRsvps = { ...(ev.rsvps || {}) };
    if (statusRaw === 'yes' || statusRaw === 'maybe') {
      nextRsvps[uid] = {
        name: session.avatar.name || 'Teammate',
        emoji: session.avatar.emoji || '🧑‍🚀',
        status: statusRaw,
      };
    } else {
      delete nextRsvps[uid];
    }
    ev.rsvps = nextRsvps;
    this.persistEvents();
    this.broadcast(null, { type: 'calendar_updated', events: this.events });
  }

  private handleCalendarDelete(ws: WebSocket, eventIdRaw: unknown): void {
    const session = this.sessions.get(ws);
    if (!session?.avatar) return;
    const eventId = asSafeString(eventIdRaw, 80);
    if (!eventId) return;
    const idx = this.events.findIndex((e) => e.id === eventId);
    if (idx === -1) return;
    if (this.events[idx].createdById !== session.avatar.id) return;
    this.events.splice(idx, 1);
    this.persistEvents();
    this.broadcast(null, { type: 'calendar_updated', events: this.events });
  }

  private dropSession(ws: WebSocket, options?: { silent?: boolean }): void {
    const session = this.sessions.get(ws);
    if (!session) return;
    this.sessions.delete(ws);

    if (session.avatar) {
      if (this.peersById.get(session.avatar.id) === ws) {
        this.peersById.delete(session.avatar.id);
      }
      if (!options?.silent) {
        const userCall = this.findUserCall(session.avatar.id);
        if (userCall) {
          this.calls.delete(userCall.id);
          this.clearRingJob(userCall.id);
          this.persistCalls();
          const otherId =
            userCall.callerId === session.avatar.id ? userCall.calleeId : userCall.callerId;
          this.sendCallState(otherId, null, 'peer_left');
        }
        delete this.reactions[session.avatar.id];
        this.broadcast(ws, { type: 'peer_left', id: session.avatar.id });
      }
    }
  }

  private send(ws: WebSocket, payload: unknown): void {
    try {
      ws.send(JSON.stringify(payload));
    } catch {
      this.dropSession(ws);
    }
  }

  private broadcast(exclude: WebSocket | null, payload: unknown): void {
    for (const ws of Array.from(this.sessions.keys())) {
      if (exclude && ws === exclude) continue;
      this.send(ws, payload);
    }
  }
}

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === '/health') {
      return json({ ok: true, service: 'orbit-office' });
    }

    if (request.method === 'GET' && url.pathname === '/rtc-config') {
      return json(await getRtcConfig(env), {
        headers: { 'cache-control': 'no-store' },
      });
    }

    if (request.method === 'GET' && url.pathname === '/spotify/config') {
      const clientId = env.SPOTIFY_CLIENT_ID?.trim() || null;
      return json(
        { ok: true, enabled: Boolean(clientId), clientId },
        { headers: { 'cache-control': 'no-store' } }
      );
    }

    if (request.method === 'GET' && url.pathname === '/spotify/oembed') {
      const rawUrl = url.searchParams.get('url')?.trim() ?? '';
      let parsedSpotify: URL;
      try {
        parsedSpotify = new URL(rawUrl);
        if (parsedSpotify.protocol !== 'https:' || parsedSpotify.hostname !== 'open.spotify.com') {
          return json({ ok: false, error: 'Please paste an open.spotify.com track link.' }, { status: 400 });
        }
      } catch {
        return json({ ok: false, error: 'Invalid Spotify URL.' }, { status: 400 });
      }
      try {
        const cleanUrl = `${parsedSpotify.origin}${parsedSpotify.pathname}`;
        const oembedRes = await fetch(
          `https://open.spotify.com/oembed?url=${encodeURIComponent(cleanUrl)}`,
          { headers: { 'user-agent': 'OlympiaAcademy/1.0' } }
        );
        if (!oembedRes.ok) {
          return json({ ok: false, error: 'Spotify could not resolve that link.' }, { status: 502 });
        }
        const oembed = (await oembedRes.json()) as {
          title?: string;
          thumbnail_url?: string;
          author_name?: string;
        };
        let title = typeof oembed.title === 'string' ? oembed.title.trim() : '';
        let artist = typeof oembed.author_name === 'string' ? oembed.author_name.trim() : '';
        // Try fetching og:description from the track page to pick up the artist name when oEmbed omits it
        if (!artist) {
          try {
            const pageRes = await fetch(cleanUrl, {
              headers: { 'user-agent': 'Mozilla/5.0 (compatible; OlympiaAcademy/1.0)' },
            });
            if (pageRes.ok) {
              const html = await pageRes.text();
              const ogDesc =
                html.match(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)["']/i)?.[1] ||
                html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:description["']/i)?.[1];
              if (ogDesc) {
                const decoded = ogDesc
                  .replace(/&amp;/g, '&')
                  .replace(/&#x27;|&#39;/g, "'")
                  .replace(/&quot;/g, '"');
                const parts = decoded.split(/\s*·\s*/);
                if (parts.length >= 2 && parts[0]) {
                  artist = parts[0].trim();
                }
              }
            }
          } catch {
            // optional artist enrichment
          }
        }
        if (!title) {
          return json({ ok: false, error: 'Could not read track title from Spotify.' }, { status: 502 });
        }
        return json(
          {
            ok: true,
            track: {
              title: title.slice(0, 120),
              artist: artist.slice(0, 120),
              url: cleanUrl,
              albumArt: typeof oembed.thumbnail_url === 'string' ? oembed.thumbnail_url : undefined,
            },
          },
          { headers: { 'cache-control': 'no-store' } }
        );
      } catch {
        return json({ ok: false, error: 'Failed to contact Spotify.' }, { status: 502 });
      }
    }

    if (request.method === 'GET' && url.pathname === '/lastfm/config') {
      const apiKey = env.LASTFM_API_KEY?.trim() || '';
      return json(
        { ok: true, enabled: Boolean(apiKey) },
        { headers: { 'cache-control': 'no-store' } }
      );
    }

    if (request.method === 'GET' && url.pathname === '/lastfm/now-playing') {
      const rawUser = (url.searchParams.get('user') || '').trim();
      if (!/^[a-zA-Z0-9_-]{2,32}$/.test(rawUser)) {
        return json({ ok: false, error: 'Please enter a valid Last.fm username.' }, { status: 400 });
      }
      const apiKey = env.LASTFM_API_KEY?.trim() || (url.searchParams.get('apiKey') || '').trim();
      if (!apiKey) {
        return json(
          { ok: false, error: 'LASTFM_API_KEY is not configured on the server yet.' },
          { status: 503 }
        );
      }
      try {
        const apiUrl =
          `https://ws.audioscrobbler.com/2.0/?method=user.getrecenttracks` +
          `&user=${encodeURIComponent(rawUser)}&api_key=${encodeURIComponent(apiKey)}&format=json&limit=1`;
        const res = await fetch(apiUrl, {
          headers: { 'user-agent': 'OlympiaAcademy/1.0' },
        });
        const data = (await res.json()) as {
          error?: number;
          message?: string;
          recenttracks?: {
            track?: Array<{
              name?: string;
              artist?: { '#text'?: string; name?: string };
              url?: string;
              image?: Array<{ '#text'?: string; size?: string }>;
              '@attr'?: { nowplaying?: string };
            }> | {
              name?: string;
              artist?: { '#text'?: string; name?: string };
              url?: string;
              image?: Array<{ '#text'?: string; size?: string }>;
              '@attr'?: { nowplaying?: string };
            };
          };
        };
        if (data.error) {
          const status = data.error === 6 ? 404 : data.error === 10 ? 401 : 502;
          return json(
            { ok: false, error: data.message || 'Last.fm returned an error.' },
            { status, headers: { 'cache-control': 'no-store' } }
          );
        }
        const rawTracks = data.recenttracks?.track;
        const first = Array.isArray(rawTracks) ? rawTracks[0] : rawTracks;
        if (!first || first['@attr']?.nowplaying !== 'true' || !first.name) {
          return json(
            { ok: true, nowPlaying: null },
            { headers: { 'cache-control': 'no-store' } }
          );
        }
        const title = first.name.trim().slice(0, 120);
        const artist = (first.artist?.['#text'] || first.artist?.name || '').trim().slice(0, 120);
        const trackUrl = asSafeHttpsUrl(first.url, 320);
        const images = Array.isArray(first.image) ? first.image : [];
        const preferred =
          images.find((i) => i.size === 'large' && i['#text']) ||
          images.find((i) => i.size === 'medium' && i['#text']) ||
          images.find((i) => i['#text']);
        const rawArt = preferred?.['#text']?.trim();
        const albumArt =
          rawArt && !rawArt.includes('2a96cbd8b46e442fc41c2b86b821562f')
            ? asSafeHttpsUrl(rawArt, 400)
            : undefined;
        return json(
          {
            ok: true,
            nowPlaying: {
              title,
              artist,
              url: trackUrl,
              albumArt,
              source: 'lastfm',
              isPlaying: true,
              updatedAt: Date.now(),
            } satisfies NowPlaying,
          },
          { headers: { 'cache-control': 'no-store' } }
        );
      } catch {
        return json(
          { ok: false, error: 'Failed to contact Last.fm.' },
          { status: 502, headers: { 'cache-control': 'no-store' } }
        );
      }
    }

    if (request.method === 'GET' && url.pathname === '/push/public-key') {
      try {
        const vapid = await resolveVapidKeys(env);
        return json(
          { ok: true, publicKey: vapid.publicKey },
          { headers: { 'cache-control': 'no-store' } }
        );
      } catch {
        return json({ ok: false, error: 'vapid_unavailable' }, { status: 500 });
      }
    }

    const match = url.pathname.match(
      /^\/room\/([a-zA-Z0-9_-]{1,64})\/(ws|health|info|push\/subscribe|push\/unsubscribe|push\/test|call\/decline)$/
    );
    if (!match) {
      const assetRes = await env.ASSETS.fetch(request);
      if (url.pathname === '/sw.js' || url.pathname === '/manifest.webmanifest') {
        const headers = new Headers(assetRes.headers);
        if (url.pathname === '/sw.js') {
          headers.set('cache-control', 'no-cache');
        } else {
          headers.set('content-type', 'application/manifest+json; charset=utf-8');
        }
        return new Response(assetRes.body, {
          status: assetRes.status,
          statusText: assetRes.statusText,
          headers,
        });
      }
      return assetRes;
    }

    const room = match[1];
    const endpoint = match[2];

    if (!room || room.length > 80 || room === VAPID_DO_NAME) {
      return json({ ok: false, error: 'invalid_room' }, { status: 400 });
    }

    const id = env.OFFICE_ROOM.idFromName(room);
    const stub = env.OFFICE_ROOM.get(id);

    if (endpoint === 'health') {
      return stub.fetch(new Request('https://room.internal/health', { method: 'GET' }));
    }

    if (endpoint === 'info') {
      if (request.method !== 'GET' && request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }
      return stub.fetch(
        new Request(
          `https://room.internal/info?room=${encodeURIComponent(room)}&origin=${encodeURIComponent(url.origin)}`,
          {
            method: request.method,
            headers: request.method === 'POST' ? { 'content-type': 'application/json' } : undefined,
            body: request.method === 'POST' ? request.body : undefined,
          }
        )
      );
    }

    if (
      endpoint === 'push/subscribe' ||
      endpoint === 'push/unsubscribe' ||
      endpoint === 'push/test' ||
      endpoint === 'call/decline'
    ) {
      if (request.method !== 'POST') {
        return new Response('Method not allowed', { status: 405 });
      }
      return stub.fetch(
        new Request(
          `https://room.internal/${endpoint}?room=${encodeURIComponent(room)}&origin=${encodeURIComponent(url.origin)}`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: request.body,
          }
        )
      );
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected websocket upgrade', { status: 426 });
    }

    return stub.fetch(request);
  },
} satisfies ExportedHandler<Env>;
