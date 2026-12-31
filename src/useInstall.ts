import { useCallback, useEffect, useState } from 'react';

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export type InstallPlatform =
  | 'ios-safari'
  | 'ios-other'
  | 'macos-safari'
  | 'chromium-android'
  | 'chromium-desktop'
  | 'firefox-android'
  | 'firefox-desktop'
  | 'other';

export type InstallOutcome = 'accepted' | 'dismissed' | 'unavailable';

declare global {
  interface Window {
    __orbitInstallPrompt?: BeforeInstallPromptEvent | null;
  }
}

function isStandaloneMode(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches ||
    (window.navigator as Navigator & { standalone?: boolean }).standalone === true
  );
}

export function getInstallPlatform(): InstallPlatform {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent;
  const isIOS =
    /iPad|iPhone|iPod/.test(ua) ||
    (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (isIOS) {
    const isIOSSafari =
      /Safari/i.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i.test(ua);
    return isIOSSafari ? 'ios-safari' : 'ios-other';
  }
  const isAndroid = /Android/i.test(ua);
  const isFirefox = /Firefox|FxiOS/i.test(ua);
  if (isFirefox) return isAndroid ? 'firefox-android' : 'firefox-desktop';

  const isSafari =
    /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|Android/i.test(ua);
  if (isSafari && /Macintosh|Mac OS X/i.test(ua)) return 'macos-safari';

  const isChromium = /Chrome|Chromium|Edg|OPR/i.test(ua);
  if (isChromium) return isAndroid ? 'chromium-android' : 'chromium-desktop';

  return 'other';
}

let deferredPrompt: BeforeInstallPromptEvent | null =
  typeof window !== 'undefined' ? (window.__orbitInstallPrompt ?? null) : null;
let installedFlag = isStandaloneMode();
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function setDeferredPrompt(next: BeforeInstallPromptEvent | null): void {
  deferredPrompt = next;
  if (typeof window !== 'undefined') {
    window.__orbitInstallPrompt = next;
  }
  emit();
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event: Event) => {
    event.preventDefault();
    setDeferredPrompt(event as BeforeInstallPromptEvent);
  });

  window.addEventListener('appinstalled', () => {
    installedFlag = true;
    setDeferredPrompt(null);
  });
}

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
  navigator.serviceWorker
    .register('/sw.js', { scope: '/' })
    .then((reg) => {
      if (reg.waiting) reg.waiting.postMessage({ type: 'SKIP_WAITING' });
      return reg.update();
    })
    .catch(() => {});
}

export function useInstall(notify?: (text: string) => void) {
  const [deferred, setDeferred] = useState<BeforeInstallPromptEvent | null>(
    () => deferredPrompt ?? (typeof window !== 'undefined' ? window.__orbitInstallPrompt ?? null : null)
  );
  const [installed, setInstalled] = useState<boolean>(() => installedFlag || isStandaloneMode());
  const [platform] = useState<InstallPlatform>(getInstallPlatform);

  useEffect(() => {
    const sync = () => {
      const current = deferredPrompt ?? (typeof window !== 'undefined' ? window.__orbitInstallPrompt ?? null : null);
      if (current && !deferredPrompt) deferredPrompt = current;
      setDeferred(current);
      setInstalled(installedFlag || isStandaloneMode());
    };
    listeners.add(sync);
    sync();

    const mqStandalone = window.matchMedia('(display-mode: standalone)');
    const mqOverlay = window.matchMedia('(display-mode: window-controls-overlay)');
    const onDisplayChange = () => setInstalled(installedFlag || isStandaloneMode());
    const onInstalled = () => {
      installedFlag = true;
      setInstalled(true);
      notify?.('Olympia Academy installed as an app');
    };

    mqStandalone.addEventListener('change', onDisplayChange);
    mqOverlay.addEventListener('change', onDisplayChange);
    window.addEventListener('appinstalled', onInstalled);

    return () => {
      listeners.delete(sync);
      mqStandalone.removeEventListener('change', onDisplayChange);
      mqOverlay.removeEventListener('change', onDisplayChange);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, [notify]);

  const install = useCallback(async (): Promise<InstallOutcome> => {
    const promptEvent =
      deferredPrompt ?? (typeof window !== 'undefined' ? window.__orbitInstallPrompt ?? null : null);
    if (!promptEvent) return 'unavailable';
    setDeferredPrompt(null);
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      return outcome;
    } catch {
      return 'unavailable';
    }
  }, []);

  return {
    canPrompt: !installed && deferred !== null,
    canInstall: !installed,
    installed,
    platform,
    install,
  };
}
