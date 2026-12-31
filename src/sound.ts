const SOUND_STORAGE_KEY = 'olympia-sound-enabled';

export type SoundKind = 'join' | 'leave' | 'chat' | 'react' | 'notify' | 'ring' | 'ringback';

let audioCtx: AudioContext | null = null;
let soundEnabled = loadSoundEnabled();
const listeners = new Set<() => void>();

function loadSoundEnabled(): boolean {
  try {
    const raw = localStorage.getItem(SOUND_STORAGE_KEY);
    if (raw === 'false') return false;
  } catch {
    // storage unavailable
  }
  return true;
}

export function isSoundEnabled(): boolean {
  return soundEnabled;
}

export function setSoundEnabled(next: boolean): void {
  soundEnabled = next;
  try {
    localStorage.setItem(SOUND_STORAGE_KEY, String(next));
  } catch {
    // storage unavailable
  }
  for (const listener of listeners) listener();
}

export function subscribeSoundEnabled(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor =
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!audioCtx) {
    try {
      audioCtx = new Ctor();
    } catch {
      return null;
    }
  }
  return audioCtx;
}

export function unlockSound(): void {
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => {});
  }
}

if (typeof window !== 'undefined') {
  const onGesture = () => unlockSound();
  window.addEventListener('pointerdown', onGesture, { passive: true });
  window.addEventListener('keydown', onGesture, { passive: true });
}

type NoteSpec = {
  freq: number;
  start: number;
  duration: number;
  gain: number;
  type?: OscillatorType;
};

const PATTERNS: Record<SoundKind, NoteSpec[]> = {
  // Warm ascending fifth
  join: [
    { freq: 523.25, start: 0, duration: 0.16, gain: 0.12, type: 'sine' },
    { freq: 783.99, start: 0.09, duration: 0.24, gain: 0.13, type: 'sine' },
    { freq: 1046.5, start: 0.16, duration: 0.26, gain: 0.06, type: 'triangle' },
  ],
  // Soft descending step
  leave: [
    { freq: 587.33, start: 0, duration: 0.14, gain: 0.09, type: 'sine' },
    { freq: 440.0, start: 0.08, duration: 0.2, gain: 0.08, type: 'sine' },
  ],
  // Crisp marimba-like double tap
  chat: [
    { freq: 698.46, start: 0, duration: 0.1, gain: 0.11, type: 'triangle' },
    { freq: 880.0, start: 0.075, duration: 0.16, gain: 0.11, type: 'sine' },
  ],
  // Subtle sparkle pop
  react: [
    { freq: 880.0, start: 0, duration: 0.08, gain: 0.07, type: 'sine' },
    { freq: 1174.66, start: 0.05, duration: 0.12, gain: 0.06, type: 'sine' },
  ],
  // Bright desktop notification bell
  notify: [
    { freq: 783.99, start: 0, duration: 0.15, gain: 0.14, type: 'sine' },
    { freq: 1174.66, start: 0.1, duration: 0.3, gain: 0.14, type: 'sine' },
    { freq: 1567.98, start: 0.1, duration: 0.22, gain: 0.05, type: 'triangle' },
  ],
  // Melodic phone ringtone tune for incoming calls
  ring: [
    { freq: 659.25, start: 0.0, duration: 0.16, gain: 0.16, type: 'sine' },
    { freq: 1318.51, start: 0.0, duration: 0.14, gain: 0.06, type: 'triangle' },
    { freq: 783.99, start: 0.15, duration: 0.16, gain: 0.16, type: 'sine' },
    { freq: 987.77, start: 0.3, duration: 0.18, gain: 0.17, type: 'sine' },
    { freq: 1318.51, start: 0.46, duration: 0.28, gain: 0.15, type: 'sine' },
    { freq: 987.77, start: 0.78, duration: 0.15, gain: 0.15, type: 'sine' },
    { freq: 1174.66, start: 0.93, duration: 0.32, gain: 0.16, type: 'sine' },
    { freq: 1567.98, start: 0.93, duration: 0.26, gain: 0.06, type: 'triangle' },
  ],
  // Classic gentle dual-tone outgoing ringback pulse (440 Hz + 480 Hz)
  ringback: [
    { freq: 440.0, start: 0.0, duration: 0.95, gain: 0.055, type: 'sine' },
    { freq: 480.0, start: 0.0, duration: 0.95, gain: 0.055, type: 'sine' },
  ],
};

function schedulePattern(ctx: AudioContext, kind: SoundKind): void {
  const now = ctx.currentTime + 0.01;
  const notes = PATTERNS[kind];

  for (const note of notes) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = note.type ?? 'sine';
    osc.frequency.setValueAtTime(note.freq, now + note.start);

    const t0 = now + note.start;
    const tAttack = t0 + 0.012;
    const tEnd = t0 + note.duration;

    amp.gain.setValueAtTime(0.0001, t0);
    amp.gain.linearRampToValueAtTime(note.gain, tAttack);
    amp.gain.exponentialRampToValueAtTime(0.0001, tEnd);

    osc.connect(amp);
    amp.connect(ctx.destination);
    osc.start(t0);
    osc.stop(tEnd + 0.02);
  }
}

export function playSound(kind: SoundKind, force = false): void {
  if (!force && !soundEnabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;

  if (ctx.state === 'suspended') {
    void ctx
      .resume()
      .then(() => {
        if (ctx.state === 'running') schedulePattern(ctx, kind);
      })
      .catch(() => {});
    return;
  }

  schedulePattern(ctx, kind);
}

export function vibrateCall(): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate([650, 150, 650, 150, 650]);
  } catch {
    // ignore on unsupported browsers
  }
}

export function stopVibration(): void {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return;
  try {
    navigator.vibrate(0);
  } catch {
    // ignore
  }
}
