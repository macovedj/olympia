import { useCallback, useEffect, useRef, useState } from 'react';
import type { RoomInfo } from './model';
import { playSound } from './sound';

const DEVICE_ID_KEY = 'olympia-device-id';
const SUBSCRIBED_ROOMS_KEY = 'olympia-push-rooms-v1';

export type PushPermissionState = NotificationPermission | 'unsupported';

export function getDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && existing.trim()) return existing;
    const created = globalThis.crypto?.randomUUID?.() ?? `dev-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(DEVICE_ID_KEY, created);
    return created;
  } catch {
    return globalThis.crypto?.randomUUID?.() ?? `dev-${Math.random().toString(36).slice(2)}`;
  }
}

function loadSubscribedRooms(): string[] {
  try {
    const raw = localStorage.getItem(SUBSCRIBED_ROOMS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((id): id is string => typeof id === 'string' && id.length > 0);
    }
  } catch {
    // ignore
  }
  return [];
}

function persistSubscribedRooms(ids: string[]): void {
  try {
    localStorage.setItem(SUBSCRIBED_ROOMS_KEY, JSON.stringify(ids));
  } catch {
    // ignore
  }
}

function base64UrlToUint8Array(base64Url: string): Uint8Array<ArrayBuffer> {
  const padded = base64Url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (base64Url.length % 4)) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function isIosBrowserNotStandalone(): boolean {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return false;
  const ua = navigator.userAgent;
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (!isIOS) return false;
  const standalone =
    window.matchMedia('(display-mode: standalone)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true;
  return !standalone;
}

function readPermission(): PushPermissionState {
  if (
    typeof window === 'undefined' ||
    !('Notification' in window) ||
    !('serviceWorker' in navigator) ||
    !('PushManager' in window)
  ) {
    return 'unsupported';
  }
  return Notification.permission;
}

async function getReadyRegistration(): Promise<ServiceWorkerRegistration> {
  let reg = await navigator.serviceWorker.getRegistration('/');
  if (!reg) {
    reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
  } else {
    void reg.update().catch(() => {});
  }
  if (reg.waiting) {
    reg.waiting.postMessage({ type: 'SKIP_WAITING' });
  }
  return navigator.serviceWorker.ready;
}

export interface DesktopNotificationOptions {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export interface DesktopNotificationResult {
  ok: boolean;
  via: 'sw' | 'window' | 'none';
  error?: string;
}

export async function showDesktopNotification(
  options: DesktopNotificationOptions
): Promise<DesktopNotificationResult> {
  if (typeof window === 'undefined' || !('Notification' in window)) {
    return { ok: false, via: 'none', error: 'Notification API unavailable' };
  }
  if (Notification.permission !== 'granted') {
    return { ok: false, via: 'none', error: `Permission is "${Notification.permission}"` };
  }

  const title = options.title || 'Olympia Academy';
  const uniqueTag = options.tag || `olympia-${Date.now()}`;
  const isCall = uniqueTag.startsWith('call-');
  const notificationOptions: NotificationOptions & {
    vibrate?: number[];
    renotify?: boolean;
  } = {
    body: options.body,
    icon: '/icons/icon-192.png',
    tag: uniqueTag,
    requireInteraction: isCall,
    renotify: isCall,
    vibrate: isCall ? [650, 150, 650, 150, 650] : undefined,
    data: { url: options.url || '/' },
  };

  if ('serviceWorker' in navigator) {
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      if (reg && reg.active) {
        await reg.showNotification(title, notificationOptions);
        return { ok: true, via: 'sw' };
      }
    } catch {
      // Fall back to Notification constructor below
    }
  }

  try {
    const n = new Notification(title, notificationOptions);
    n.onclick = () => {
      try {
        window.focus();
      } catch {
        // ignore
      }
      n.close();
    };
    return { ok: true, via: 'window' };
  } catch (err) {
    return {
      ok: false,
      via: 'none',
      error: err instanceof Error ? err.message : 'Notification blocked',
    };
  }
}

function getOsChecklistHint(): string {
  if (typeof navigator === 'undefined') return '';
  const ua = navigator.userAgent;
  const isMac = /Macintosh|Mac OS X/i.test(ua);
  const isSafari = /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|Android/i.test(ua);
  const isStandalone =
    typeof window !== 'undefined' &&
    (window.matchMedia('(display-mode: standalone)').matches ||
      (window.navigator as Navigator & { standalone?: boolean }).standalone === true);

  if (isMac && isSafari) {
    return isStandalone
      ? 'On macOS, open System Settings → Notifications → Olympia Academy, turn Allow Notifications ON, set style to Banners or Alerts, and make sure Focus / Do Not Disturb is off.'
      : 'On macOS, open System Settings → Notifications → Safari, turn Allow Notifications ON, set style to Banners or Alerts, and make sure Focus / Do Not Disturb is off.';
  }
  if (isMac) {
    return isStandalone
      ? 'On macOS, open System Settings → Notifications and allow Banners/Alerts for BOTH "Olympia Academy" AND "Google Chrome Helper (Alerts)" (or your browser), and make sure Focus / Do Not Disturb and Screen Sharing suppression are off.'
      : 'On macOS, open System Settings → Notifications and allow Banners/Alerts for BOTH your browser (e.g. Google Chrome / Brave / Arc) AND "Google Chrome Helper (Alerts)", and make sure Focus / Do Not Disturb is off.';
  }
  return 'Check your OS notification settings and Focus / Do Not Disturb mode.';
}

async function querySwVersion(): Promise<string | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/');
    const sw = reg?.active;
    if (!sw) return null;
    return await new Promise<string | null>((resolve) => {
      const channel = new MessageChannel();
      const timer = window.setTimeout(() => resolve(null), 800);
      channel.port1.onmessage = (event) => {
        window.clearTimeout(timer);
        const version = (event.data as { version?: string } | null)?.version;
        resolve(typeof version === 'string' ? version : null);
      };
      sw.postMessage({ type: 'GET_VERSION' }, [channel.port2]);
    });
  } catch {
    return null;
  }
}

async function fetchVapidPublicKey(): Promise<string> {
  const res = await fetch('/push/public-key', { cache: 'no-store' });
  const contentType = res.headers.get('content-type') ?? '';
  if (!res.ok || !contentType.includes('application/json')) {
    throw new Error('Push server is unavailable. Run via Wrangler or deploy to Cloudflare.');
  }
  const data = (await res.json()) as { ok?: boolean; publicKey?: string };
  if (!data.ok || !data.publicKey) {
    throw new Error('Push public key unavailable.');
  }
  return data.publicKey;
}

function arrayBuffersEqual(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) return false;
  const viewA = new Uint8Array(a);
  for (let i = 0; i < b.byteLength; i++) {
    if (viewA[i] !== b[i]) return false;
  }
  return true;
}

async function ensureBrowserSubscription(): Promise<PushSubscription> {
  const reg = await getReadyRegistration();
  const publicKey = await fetchVapidPublicKey();
  const applicationServerKey = base64UrlToUint8Array(publicKey);

  const existing = await reg.pushManager.getSubscription();
  if (existing) {
    const existingKey = existing.options?.applicationServerKey ?? null;
    if (!existingKey || arrayBuffersEqual(existingKey, applicationServerKey)) {
      return existing;
    }
    try {
      await existing.unsubscribe();
    } catch {
      // continue and attempt re-subscribe
    }
  }

  return reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey,
  });
}

type SwPushReceipt = {
  received: boolean;
  shown?: boolean;
  error?: string;
  swVersion?: string;
};

export function usePush(notify?: (text: string) => void) {
  const [permission, setPermission] = useState<PushPermissionState>(readPermission);
  const [subscribedRooms, setSubscribedRooms] = useState<string[]>(loadSubscribedRooms);
  const [busyRoomId, setBusyRoomId] = useState<string | null>(null);
  const [testingRoomId, setTestingRoomId] = useState<string | null>(null);
  const [delayCountdown, setDelayCountdown] = useState<number>(0);
  const [testDiagnostic, setTestDiagnostic] = useState<string | null>(null);
  const [swVersion, setSwVersion] = useState<string | null>(null);
  const [needsIosInstall] = useState<boolean>(isIosBrowserNotStandalone);
  const testPushResolverRef = useRef<((receipt: SwPushReceipt) => void) | null>(null);
  const countdownTimerRef = useRef<number | null>(null);

  const supported = permission !== 'unsupported';

  useEffect(() => {
    if (!supported) return;
    let cancelled = false;
    navigator.serviceWorker
      .getRegistration('/')
      .then((reg) => {
        if (reg) void reg.update().catch(() => {});
        return reg?.pushManager.getSubscription();
      })
      .then((sub) => {
        if (cancelled) return;
        setPermission(readPermission());
        if (!sub) {
          setSubscribedRooms([]);
          persistSubscribedRooms([]);
        }
        return querySwVersion();
      })
      .then((ver) => {
        if (!cancelled && ver) setSwVersion(ver);
      })
      .catch(() => {});

    const onSwMessage = (event: MessageEvent) => {
      const data = event.data as {
        type?: string;
        shown?: boolean;
        error?: string;
        swVersion?: string;
      } | null;
      if (data?.type !== 'olympia-push') return;
      if (data.swVersion) setSwVersion(data.swVersion);
      playSound('notify');
      if (testPushResolverRef.current) {
        const resolve = testPushResolverRef.current;
        testPushResolverRef.current = null;
        resolve({
          received: true,
          shown: data.shown !== false,
          error: data.error,
          swVersion: data.swVersion,
        });
      }
    };
    navigator.serviceWorker.addEventListener('message', onSwMessage);

    return () => {
      cancelled = true;
      navigator.serviceWorker.removeEventListener('message', onSwMessage);
      if (countdownTimerRef.current !== null) {
        window.clearInterval(countdownTimerRef.current);
      }
    };
  }, [supported]);

  const isSubscribed = useCallback(
    (roomId: string) => permission === 'granted' && subscribedRooms.includes(roomId),
    [permission, subscribedRooms]
  );

  const subscribeRoom = useCallback(
    async (room: Pick<RoomInfo, 'id' | 'title' | 'hostName'>, subscriberName?: string): Promise<boolean> => {
      if (!supported) {
        notify?.(
          needsIosInstall
            ? 'Add Olympia Academy to your Home Screen first to enable iOS push notifications.'
            : 'Push notifications are not supported in this browser.'
        );
        return false;
      }

      setBusyRoomId(room.id);
      try {
        let perm = Notification.permission;
        if (perm === 'default') {
          perm = await Notification.requestPermission();
          setPermission(perm);
        } else {
          setPermission(perm);
        }

        if (perm !== 'granted') {
          setTestDiagnostic(
            perm === 'denied'
              ? 'Browser notification permission is denied. Allow notifications for this site in your browser settings and reload.'
              : 'Notification permission was dismissed. Click Notify me again and choose Allow.'
          );
          return false;
        }

        const subscription = await ensureBrowserSubscription();
        const subJson = subscription.toJSON();
        const res = await fetch(`/room/${encodeURIComponent(room.id)}/push/subscribe`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            subscription: subJson,
            deviceId: getDeviceId(),
            name: subscriberName?.trim() || undefined,
            title: room.title,
            hostName: room.hostName,
          }),
        });

        if (!res.ok) {
          throw new Error('Could not save push subscription on the server.');
        }

        setSubscribedRooms((prev) => {
          const next = prev.includes(room.id) ? prev : [...prev, room.id];
          persistSubscribedRooms(next);
          return next;
        });
        playSound('notify');
        setTestDiagnostic(null);
        void showDesktopNotification({
          title: room.title,
          body: 'Desktop notifications are on. You will be alerted here when someone joins or posts.',
          url: `/?room=${encodeURIComponent(room.id)}`,
          tag: `enabled-${room.id}`,
        });
        return true;
      } catch (err) {
        setTestDiagnostic(err instanceof Error ? err.message : 'Could not enable push notifications.');
        return false;
      } finally {
        setBusyRoomId(null);
      }
    },
    [needsIosInstall, notify, supported]
  );

  const unsubscribeRoom = useCallback(
    async (room: Pick<RoomInfo, 'id' | 'title'>): Promise<boolean> => {
      setBusyRoomId(room.id);
      try {
        if ('serviceWorker' in navigator) {
          const reg = await navigator.serviceWorker.getRegistration('/');
          const sub = await reg?.pushManager.getSubscription();
          if (sub) {
            await fetch(`/room/${encodeURIComponent(room.id)}/push/unsubscribe`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({ endpoint: sub.endpoint }),
            }).catch(() => {});
          }
        }
        setSubscribedRooms((prev) => {
          const next = prev.filter((id) => id !== room.id);
          persistSubscribedRooms(next);
          return next;
        });
        setTestDiagnostic(null);
        return true;
      } finally {
        setBusyRoomId(null);
      }
    },
    []
  );

  const toggleRoom = useCallback(
    async (room: Pick<RoomInfo, 'id' | 'title' | 'hostName'>, subscriberName?: string) => {
      if (isSubscribed(room.id)) {
        return unsubscribeRoom(room);
      }
      return subscribeRoom(room, subscriberName);
    },
    [isSubscribed, subscribeRoom, unsubscribeRoom]
  );

  const sendDirectOsTest = useCallback(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) {
      setTestDiagnostic('This browser does not expose the Notification API.');
      return;
    }
    const perm = Notification.permission;
    setPermission(perm);
    if (perm === 'default') {
      void Notification.requestPermission().then((nextPerm) => {
        setPermission(nextPerm);
        if (nextPerm === 'granted') {
          sendDirectOsTest();
        } else {
          setTestDiagnostic(`Permission is "${nextPerm}". Allow notifications when prompted.`);
        }
      });
      return;
    }
    if (perm !== 'granted') {
      setTestDiagnostic('Notifications are blocked in browser site settings.');
      return;
    }

    playSound('notify');
    const osHint = getOsChecklistHint();

    // Call new Notification synchronously inside the click gesture so Safari/macOS honors user activation.
    try {
      const n = new Notification('Olympia Academy · Desktop test', {
        body: 'If you see this banner outside the app, OS desktop notifications are working.',
        icon: '/icons/icon-192.png',
        tag: `os-test-${Date.now()}`,
      });
      n.onshow = () => {
        setTestDiagnostic(`OS accepted direct Notification (onshow fired). ${osHint}`);
      };
      n.onerror = () => {
        setTestDiagnostic(`OS/browser rejected direct Notification (onerror). ${osHint}`);
      };
      n.onclick = () => {
        try {
          window.focus();
        } catch {
          // ignore
        }
        n.close();
      };
      setTestDiagnostic(`Sent direct OS Notification. ${osHint}`);
      return;
    } catch {
      // Mobile / iOS requires ServiceWorkerRegistration.showNotification
    }

    void showDesktopNotification({
      title: 'Olympia Academy · Desktop test',
      body: 'If you see this banner outside the app, OS desktop notifications are working.',
      url: '/',
      tag: 'os-test',
    }).then((res) => {
      if (res.ok) {
        setTestDiagnostic(`Sent OS Notification via ${res.via}. ${osHint}`);
      } else {
        setTestDiagnostic(`Could not display OS Notification (${res.error || 'unknown error'}). ${osHint}`);
      }
    });
  }, []);

  const executePushTest = useCallback(
    async (room: Pick<RoomInfo, 'id' | 'title' | 'hostName'>) => {
      if (!supported || Notification.permission !== 'granted') {
        setTestDiagnostic('Enable notifications for this room first.');
        return false;
      }
      setTestingRoomId(room.id);
      setTestDiagnostic(null);
      playSound('notify');

      const waitForSwPush = new Promise<SwPushReceipt>((resolve) => {
        testPushResolverRef.current = resolve;
        window.setTimeout(() => {
          if (testPushResolverRef.current === resolve) {
            testPushResolverRef.current = null;
            resolve({ received: false });
          }
        }, 3500);
      });

      let pushAccepted = false;
      let httpStatus = 0;
      let endpointHost = '';
      let serverError = '';

      try {
        const subscription = await ensureBrowserSubscription();
        try {
          endpointHost = new URL(subscription.endpoint).host;
        } catch {
          endpointHost = 'push service';
        }
        const res = await fetch(`/room/${encodeURIComponent(room.id)}/push/test`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ subscription: subscription.toJSON() }),
        });
        const data = (await res.json().catch(() => null)) as {
          ok?: boolean;
          status?: number;
          error?: string;
        } | null;
        httpStatus = data?.status ?? res.status;
        if (res.ok && data?.ok) {
          pushAccepted = true;
        } else {
          serverError = data?.error || `HTTP ${httpStatus}`;
        }
      } catch (err) {
        serverError = err instanceof Error ? err.message : 'Push request failed';
      }

      const receipt = pushAccepted ? await waitForSwPush : { received: false };
      const osHint = getOsChecklistHint();

      if (receipt.received && receipt.shown) {
        setTestDiagnostic(
          `Web Push delivered via ${endpointHost} (HTTP ${httpStatus}) and Service Worker (${receipt.swVersion || swVersion || 'active'}) called showNotification(). ${osHint}`
        );
        setTestingRoomId(null);
        return true;
      }

      if (receipt.received && !receipt.shown) {
        setTestDiagnostic(
          `Web Push reached Service Worker, but showNotification() failed: ${receipt.error || 'unknown error'}. ${osHint}`
        );
        setTestingRoomId(null);
        return false;
      }

      // Fallback: trigger a direct OS desktop notification via Service Worker / Notification API
      const localRes = await showDesktopNotification({
        title: room.title || 'Olympia Academy',
        body: 'Desktop notifications are active! You will be alerted when someone enters or posts.',
        url: `/?room=${encodeURIComponent(room.id)}`,
        tag: `test-${room.id}`,
      });

      if (localRes.ok) {
        setTestDiagnostic(
          pushAccepted
            ? `Relay ${endpointHost} accepted push (HTTP ${httpStatus}), and a fallback OS notification was sent via ${localRes.via}. ${osHint}`
            : `Web Push relay failed (${serverError || 'unavailable'}), so a fallback OS notification was sent via ${localRes.via}. ${osHint}`
        );
        setTestingRoomId(null);
        return true;
      }

      setTestDiagnostic(
        `Could not show a desktop notification (${localRes.error || serverError || 'blocked'}). ${osHint}`
      );
      setTestingRoomId(null);
      return false;
    },
    [supported, swVersion]
  );

  const sendTest = useCallback(
    async (room: Pick<RoomInfo, 'id' | 'title' | 'hostName'>, delaySeconds = 0) => {
      if (countdownTimerRef.current !== null) {
        window.clearInterval(countdownTimerRef.current);
        countdownTimerRef.current = null;
      }
      if (delaySeconds <= 0) {
        setDelayCountdown(0);
        return executePushTest(room);
      }

      setTestingRoomId(room.id);
      setDelayCountdown(delaySeconds);
      setTestDiagnostic(
        `Sending desktop push in ${delaySeconds}s — switch to Finder or another app now to see the banner outside Olympia Academy.`
      );

      return new Promise<boolean>((resolve) => {
        let remaining = delaySeconds;
        countdownTimerRef.current = window.setInterval(() => {
          remaining -= 1;
          setDelayCountdown(Math.max(0, remaining));
          if (remaining <= 0) {
            if (countdownTimerRef.current !== null) {
              window.clearInterval(countdownTimerRef.current);
              countdownTimerRef.current = null;
            }
            void executePushTest(room).then(resolve);
          }
        }, 1000);
      });
    },
    [executePushTest]
  );

  return {
    supported,
    needsIosInstall,
    permission,
    subscribedRooms,
    busyRoomId,
    testingRoomId,
    delayCountdown,
    testDiagnostic,
    swVersion,
    isSubscribed,
    subscribeRoom,
    unsubscribeRoom,
    toggleRoom,
    sendTest,
    sendDirectOsTest,
  };
}
