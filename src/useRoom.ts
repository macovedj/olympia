import { useCallback, useEffect, useRef, useState } from 'react';
import type { Avatar, CalendarEvent, CallInfo, CallStateReason, ChatMessage, Floor, RoomMember } from './model';
import { playSound } from './sound';
import { getDeviceId, showDesktopNotification } from './usePush';

type Mode = 'preview' | 'connecting' | 'live';

type Scope = 'room' | 'nearby';
type Reaction = { emoji: string; time: number };

type RoomState = {
  mode: Mode;
  peers: Avatar[];
  members: RoomMember[];
  events: CalendarEvent[];
  messages: ChatMessage[];
  reactions: Record<string, Reaction>;
  call: CallInfo | null;
  chat: (text: string, scope: Scope) => void;
  react: (emoji: string) => void;
  sendSignal: (target: string, data: unknown) => void;
  subscribeSignal: (listener: (from: string, data: unknown) => void) => () => void;
  startCall: (targetId: string) => void;
  acceptCall: (callId: string) => void;
  declineCall: (callId: string) => void;
  cancelCall: (callId: string) => void;
  hangupCall: (callId: string) => void;
  createEvent: (input: {
    title: string;
    description?: string;
    startTime: number;
    endTime: number;
    floor: Floor;
    location?: string;
  }) => void;
  rsvpEvent: (eventId: string, status: 'yes' | 'maybe' | 'none') => void;
  deleteEvent: (eventId: string) => void;
};

type IncomingEvent =
  | { type: 'snapshot'; peers: Avatar[]; members?: RoomMember[]; events?: CalendarEvent[]; messages: ChatMessage[]; reactions: Record<string, Reaction>; call?: CallInfo | null }
  | { type: 'members_updated'; members: RoomMember[] }
  | { type: 'calendar_updated'; events: CalendarEvent[] }
  | { type: 'peer_joined'; avatar: Avatar; eventTag?: string }
  | { type: 'peer_updated'; avatar: Avatar }
  | { type: 'peer_left'; id: string }
  | { type: 'chat'; message: ChatMessage }
  | { type: 'reaction'; id: string; emoji: string; time: number }
  | { type: 'signal'; from: string; data: unknown }
  | { type: 'call_state'; call: CallInfo | null; reason?: CallStateReason }
  | { type: 'pong'; time: number }
  | { type: 'error'; error: string };

function wsEndpoint(room: string): string {
  const envBase = (import.meta as { env?: Record<string, string> }).env?.VITE_ROOM_ENDPOINT;
  const base = envBase && envBase.trim().length > 0 ? envBase : window.location.origin;
  const url = new URL(base);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  url.pathname = `/room/${encodeURIComponent(room)}/ws`;
  return url.toString();
}

function isScope(value: string): value is Scope {
  return value === 'room' || value === 'nearby';
}

function isAppBackgrounded(): boolean {
  if (typeof document === 'undefined') return false;
  return document.hidden || !document.hasFocus();
}

export function useRoom(
  room: string,
  local: Avatar,
  roomTitle?: string,
  onCallNotice?: (message: string) => void
): RoomState {
  const [mode, setMode] = useState<Mode>(room ? 'connecting' : 'preview');
  const [peers, setPeers] = useState<Avatar[]>([]);
  const [members, setMembers] = useState<RoomMember[]>([]);
  const [events, setEvents] = useState<CalendarEvent[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [reactions, setReactions] = useState<Record<string, Reaction>>({});
  const [call, setCall] = useState<CallInfo | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const roomRef = useRef(room);
  const roomTitleRef = useRef(roomTitle || 'Olympia Academy');
  const onCallNoticeRef = useRef(onCallNotice);
  onCallNoticeRef.current = onCallNotice;
  const localRef = useRef(local);
  const peerIdsRef = useRef<Set<string>>(new Set());
  const retriesRef = useRef(0);
  const reconnectTimerRef = useRef<number | null>(null);
  const heartbeatTimerRef = useRef<number | null>(null);
  const serviceVerifiedRef = useRef(false);
  const disposedRef = useRef(false);
  const listenersRef = useRef(new Set<(from: string, data: unknown) => void>());
  const connectRef = useRef<(nextRoom: string) => void>(() => {});
  const probeRef = useRef<(nextRoom: string) => void>(() => {});

  roomRef.current = room;
  roomTitleRef.current = roomTitle || 'Olympia Academy';
  localRef.current = local;

  const clearHeartbeat = useCallback(() => {
    if (heartbeatTimerRef.current !== null) {
      window.clearInterval(heartbeatTimerRef.current);
      heartbeatTimerRef.current = null;
    }
  }, []);

  const clearReconnect = useCallback(() => {
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  const sendRaw = useCallback((payload: unknown) => {
    const ws = wsRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }, []);

  const scheduleReconnect = useCallback(() => {
    if (disposedRef.current || !roomRef.current) return;
    clearReconnect();
    retriesRef.current += 1;
    const delay = Math.min(1000 * 2 ** Math.min(retriesRef.current, 5), 12000);
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      const currentRoom = roomRef.current;
      if (disposedRef.current || !currentRoom) return;
      if (serviceVerifiedRef.current) {
        connectRef.current(currentRoom);
      } else {
        probeRef.current(currentRoom);
      }
    }, delay);
  }, [clearReconnect]);

  const onIncoming = useCallback((event: IncomingEvent) => {
    switch (event.type) {
      case 'snapshot': {
        const nextPeers = (event.peers ?? []).filter((peer) => peer.id !== localRef.current.id);
        peerIdsRef.current = new Set(nextPeers.map((peer) => peer.id));
        setPeers(nextPeers);
        setMembers(Array.isArray(event.members) ? event.members : []);
        setEvents(Array.isArray(event.events) ? event.events : []);
        setMessages(Array.isArray(event.messages) ? event.messages.slice(-200) : []);
        setReactions(event.reactions ?? {});
        const snapCall = event.call ?? null;
        setCall(snapCall);
        if (snapCall && snapCall.status === 'ringing' && snapCall.calleeId === localRef.current.id) {
          playSound('ring');
        }
        setMode('live');
        return;
      }
      case 'members_updated': {
        if (Array.isArray(event.members)) {
          setMembers(event.members);
        }
        return;
      }
      case 'calendar_updated': {
        if (Array.isArray(event.events)) {
          setEvents(event.events);
        }
        return;
      }
      case 'peer_joined':
      case 'peer_updated': {
        if (event.avatar.id === localRef.current.id) return;
        const isNewJoin = event.type === 'peer_joined' && !peerIdsRef.current.has(event.avatar.id);
        peerIdsRef.current.add(event.avatar.id);
        setPeers((prev) => {
          const map = new Map(prev.map((item) => [item.id, item]));
          map.set(event.avatar.id, event.avatar);
          return [...map.values()];
        });
        if (isNewJoin) {
          playSound('join');
          if (isAppBackgrounded()) {
            const roomId = roomRef.current;
            void showDesktopNotification({
              title: roomTitleRef.current,
              body: `${event.avatar.name} entered the room`,
              url: roomId ? `/?room=${encodeURIComponent(roomId)}` : '/',
              tag: event.eventTag || `join-${event.avatar.id}-${Date.now()}`,
            });
          }
        }
        return;
      }
      case 'peer_left': {
        const existed = peerIdsRef.current.delete(event.id);
        setPeers((prev) => prev.filter((peer) => peer.id !== event.id));
        setReactions((prev) => {
          const next = { ...prev };
          delete next[event.id];
          return next;
        });
        if (existed && event.id !== localRef.current.id) {
          playSound('leave');
        }
        return;
      }
      case 'chat': {
        setMessages((prev) => [...prev.slice(-199), event.message]);
        if (event.message.sender !== localRef.current.id) {
          playSound('chat');
          if (isAppBackgrounded()) {
            const roomId = roomRef.current;
            const snippet =
              event.message.text.length > 140
                ? `${event.message.text.slice(0, 137)}…`
                : event.message.text;
            void showDesktopNotification({
              title: `${event.message.name} · ${roomTitleRef.current}`,
              body: snippet,
              url: roomId ? `/?room=${encodeURIComponent(roomId)}` : '/',
              tag: `chat-${event.message.id}`,
            });
          }
        }
        return;
      }
      case 'reaction': {
        setReactions((prev) => ({ ...prev, [event.id]: { emoji: event.emoji, time: event.time } }));
        if (event.id !== localRef.current.id) {
          playSound('react');
        }
        return;
      }
      case 'signal': {
        for (const listener of listenersRef.current) {
          listener(event.from, event.data);
        }
        return;
      }
      case 'call_state': {
        const nextCall = event.call ?? null;
        setCall(nextCall);
        if (nextCall && nextCall.status === 'ringing' && nextCall.calleeId === localRef.current.id) {
          playSound('ring');
          if (isAppBackgrounded()) {
            const roomId = roomRef.current;
            void showDesktopNotification({
              title: `${nextCall.callerName} is calling you`,
              body: `Open ${roomTitleRef.current} to answer.`,
              url: roomId ? `/?room=${encodeURIComponent(roomId)}` : '/',
              tag: `call-${nextCall.id}`,
            });
          }
        } else if (nextCall && nextCall.status === 'active' && event.reason === 'accepted') {
          playSound('join');
        } else if (!nextCall && event.reason) {
          const msgByReason: Partial<Record<CallStateReason, string>> = {
            declined: 'Call was declined.',
            cancelled: 'Call was cancelled.',
            ended: 'Call ended.',
            busy: 'That teammate is already on another call.',
            offline: 'That teammate is no longer online in this room.',
            peer_left: 'Call ended because the other teammate disconnected.',
          };
          const notice = msgByReason[event.reason];
          if (notice) onCallNoticeRef.current?.(notice);
        } else if (nextCall && event.reason === 'busy') {
          onCallNoticeRef.current?.('Already in a call.');
        }
        return;
      }
      default:
        return;
    }
  }, []);

  const connect = useCallback(
    (nextRoom: string) => {
      if (typeof window === 'undefined' || typeof WebSocket === 'undefined') {
        setMode('preview');
        return;
      }

      if (wsRef.current && (wsRef.current.readyState === WebSocket.OPEN || wsRef.current.readyState === WebSocket.CONNECTING)) {
        return;
      }

      try {
        const ws = new WebSocket(wsEndpoint(nextRoom));
        wsRef.current = ws;
        setMode('connecting');

        ws.onopen = () => {
          if (wsRef.current !== ws) {
            ws.close();
            return;
          }
          retriesRef.current = 0;
          clearHeartbeat();
          heartbeatTimerRef.current = window.setInterval(() => {
            sendRaw({ type: 'ping' });
          }, 25000);
          sendRaw({ type: 'hello', avatar: localRef.current, deviceId: getDeviceId() });
        };

        ws.onmessage = (event) => {
          try {
            const parsed = JSON.parse(String(event.data)) as IncomingEvent;
            onIncoming(parsed);
          } catch {
            // ignore malformed server frames
          }
        };

        ws.onclose = () => {
          if (wsRef.current !== ws) return;
          wsRef.current = null;
          clearHeartbeat();
          setPeers([]);
          setMode('preview');
          if (!disposedRef.current && roomRef.current) scheduleReconnect();
        };

        ws.onerror = () => {
          ws.close();
        };
      } catch {
        setMode('preview');
        scheduleReconnect();
      }
    },
    [clearHeartbeat, onIncoming, scheduleReconnect, sendRaw]
  );

  connectRef.current = connect;

  useEffect(() => {
    disposedRef.current = false;
    serviceVerifiedRef.current = false;
    retriesRef.current = 0;
    clearReconnect();
    clearHeartbeat();

    if (!room) {
      wsRef.current?.close();
      wsRef.current = null;
      setMode('preview');
      setPeers([]);
      setMessages([]);
      setReactions({});
      return;
    }

    let activeController: AbortController | null = null;
    let activeTimeout: number | null = null;

    const probe = async (targetRoom: string) => {
      if (disposedRef.current || !targetRoom) return;
      activeController?.abort();
      if (activeTimeout !== null) window.clearTimeout(activeTimeout);

      const controller = new AbortController();
      activeController = controller;
      const timeout = window.setTimeout(() => controller.abort(), 8000);
      activeTimeout = timeout;

      let isViteFallback = false;
      try {
        const health = new URL(wsEndpoint(targetRoom));
        health.protocol = health.protocol === 'wss:' ? 'https:' : 'http:';
        health.pathname = '/health';
        health.search = '';
        const response = await fetch(health, { signal: controller.signal, cache: 'no-store' });
        const contentType = response.headers.get('content-type') ?? '';
        if (response.ok && contentType.includes('application/json') && (await response.json()).service === 'orbit-office') {
          serviceVerifiedRef.current = true;
          retriesRef.current = 0;
          if (!disposedRef.current) connect(targetRoom);
          return;
        }
        if (contentType.includes('text/html') || response.status === 404) {
          isViteFallback = true;
        }
      } catch {
        // Transient network/timeout or static preview without Worker
      } finally {
        window.clearTimeout(timeout);
        if (activeTimeout === timeout) activeTimeout = null;
      }

      if (!disposedRef.current) {
        setMode('preview');
        if (!isViteFallback && retriesRef.current < 8) {
          scheduleReconnect();
        }
      }
    };

    probeRef.current = (targetRoom: string) => {
      void probe(targetRoom);
    };

    void probe(room);

    const handleResume = () => {
      if (disposedRef.current || !roomRef.current) return;
      const ready = wsRef.current?.readyState;
      if (ready === WebSocket.OPEN || ready === WebSocket.CONNECTING) return;
      retriesRef.current = 0;
      clearReconnect();
      if (serviceVerifiedRef.current) {
        connect(roomRef.current);
      } else {
        void probe(roomRef.current);
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        handleResume();
      }
    };

    window.addEventListener('online', handleResume);
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      disposedRef.current = true;
      activeController?.abort();
      if (activeTimeout !== null) window.clearTimeout(activeTimeout);
      clearReconnect();
      clearHeartbeat();
      window.removeEventListener('online', handleResume);
      document.removeEventListener('visibilitychange', handleVisibility);
      const ws = wsRef.current;
      wsRef.current = null;
      ws?.close();
    };
  }, [room, clearHeartbeat, clearReconnect, connect, scheduleReconnect]);

  const lastSent = useRef(0);
  const pendingAvatar = useRef<number | null>(null);
  useEffect(() => {
    if (mode !== 'live' || pendingAvatar.current !== null) return;
    const publish = () => {
      pendingAvatar.current = null;
      if (sendRaw({ type: 'avatar', avatar: localRef.current })) lastSent.current = performance.now();
    };
    const delay = Math.max(0, 65 - (performance.now() - lastSent.current));
    if (delay) pendingAvatar.current = window.setTimeout(publish, delay);
    else publish();
  }, [local, mode, sendRaw]);
  useEffect(() => () => {
    if (pendingAvatar.current !== null) window.clearTimeout(pendingAvatar.current);
    pendingAvatar.current = null;
  }, [room, mode]);

  const chat = useCallback(
    (text: string, scope: Scope) => {
      const body = text.trim();
      if (!body || !isScope(scope)) return;

      const sent = sendRaw({ type: 'chat', text: body, scope });
      if (sent) return;

      const fallback: ChatMessage = {
        id: `local-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        sender: localRef.current.id,
        name: localRef.current.name,
        text: body,
        scope,
        floor: localRef.current.floor,
        time: Date.now(),
      };
      setMessages((prev) => [...prev.slice(-199), fallback]);
    },
    [sendRaw]
  );

  const react = useCallback(
    (emoji: string) => {
      const value = emoji.trim();
      if (!value) return;

      const sent = sendRaw({ type: 'react', emoji: value });
      if (sent) return;

      setReactions((prev) => ({
        ...prev,
        [localRef.current.id]: { emoji: value, time: Date.now() },
      }));
    },
    [sendRaw]
  );

  const sendSignal = useCallback(
    (target: string, data: unknown) => {
      const targetId = target.trim();
      if (!targetId) return;
      sendRaw({ type: 'signal', target: targetId, data });
    },
    [sendRaw]
  );

  const subscribeSignal = useCallback((listener: (from: string, data: unknown) => void) => {
    listenersRef.current.add(listener);
    return () => {
      listenersRef.current.delete(listener);
    };
  }, []);

  const startCall = useCallback(
    (targetId: string) => {
      const id = targetId.trim();
      if (!id) return;
      if (!sendRaw({ type: 'call_invite', target: id })) {
        onCallNoticeRef.current?.('Connect to the live room to place a call.');
      }
    },
    [sendRaw]
  );

  const acceptCall = useCallback(
    (callId: string) => {
      if (!callId) return;
      sendRaw({ type: 'call_accept', callId });
    },
    [sendRaw]
  );

  const declineCall = useCallback(
    (callId: string) => {
      setCall(null);
      if (!callId) return;
      sendRaw({ type: 'call_decline', callId });
    },
    [sendRaw]
  );

  const cancelCall = useCallback(
    (callId: string) => {
      setCall(null);
      if (!callId) return;
      sendRaw({ type: 'call_cancel', callId });
    },
    [sendRaw]
  );

  const hangupCall = useCallback(
    (callId: string) => {
      setCall(null);
      if (!callId) return;
      sendRaw({ type: 'call_hangup', callId });
    },
    [sendRaw]
  );

  const createEvent = useCallback(
    (input: {
      title: string;
      description?: string;
      startTime: number;
      endTime: number;
      floor: Floor;
      location?: string;
    }) => {
      sendRaw({ type: 'calendar_create', event: input });
    },
    [sendRaw]
  );

  const rsvpEvent = useCallback(
    (eventId: string, status: 'yes' | 'maybe' | 'none') => {
      if (!eventId) return;
      sendRaw({ type: 'calendar_rsvp', eventId, status });
    },
    [sendRaw]
  );

  const deleteEvent = useCallback(
    (eventId: string) => {
      if (!eventId) return;
      sendRaw({ type: 'calendar_delete', eventId });
    },
    [sendRaw]
  );

  return {
    mode,
    peers,
    members,
    events,
    messages,
    reactions,
    call,
    chat,
    react,
    sendSignal,
    subscribeSignal,
    startCall,
    acceptCall,
    declineCall,
    cancelCall,
    hangupCall,
    createEvent,
    rsvpEvent,
    deleteEvent,
  };
}
