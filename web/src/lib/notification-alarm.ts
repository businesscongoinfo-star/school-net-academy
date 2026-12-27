/**
 * Sonnerie d'alarme des notifications.
 *
 * Le son est généré par le navigateur (Web Audio) : aucun fichier à charger,
 * donc rien à héberger et rien à télécharger. Les navigateurs n'autorisent un
 * son qu'après une interaction de la personne : le contexte audio est donc
 * déverrouillé au premier geste (clic, toucher, touche). Avant ce geste, la
 * notification s'affiche quand même (cloche, titre de l'onglet, vibration).
 */

const STORAGE_KEY = 'sna.notificationSound';
const TONE_KEY = 'sna.notificationTone';
const VOLUME_KEY = 'sna.notificationVolume';
const VIBRATE_KEY = 'sna.notificationVibrate';

export type AlarmTone = 'classique' | 'carillon' | 'sirene' | 'bip';
export type AlarmVolume = 'faible' | 'normal' | 'fort';

/** Sons proposés : fréquences (Hz), type d'onde, écart entre notes (s) et durée d'une note (s). */
export const ALARM_TONES: Record<AlarmTone, { label: string; wave: OscillatorType; notes: number[]; step: number; length: number }> = {
  classique: { label: 'Classique', wave: 'square', notes: [880, 1174, 880, 1174, 880, 1174], step: 0.22, length: 0.2 },
  carillon: { label: 'Carillon', wave: 'sine', notes: [659, 784, 988, 784, 659, 784, 988, 784], step: 0.38, length: 0.55 },
  sirene: { label: 'Sirène', wave: 'triangle', notes: [600, 1000, 600, 1000, 600, 1000], step: 0.45, length: 0.44 },
  bip: { label: 'Bip simple', wave: 'sine', notes: [1000, 1000, 1000, 1000], step: 0.3, length: 0.16 },
};

/** Multiplicateur du niveau sonore (1 = normal). */
const VOLUME_FACTOR: Record<AlarmVolume, number> = { faible: 0.45, normal: 1, fort: 1.8 };

export function isAlarmEnabled(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setAlarmEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(STORAGE_KEY, enabled ? 'on' : 'off');
  } catch {
    /* stockage indisponible : le réglage reste pour la session */
  }
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writeStorage(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* stockage indisponible */
  }
}

export function getAlarmTone(): AlarmTone {
  const value = readStorage(TONE_KEY);
  return value && value in ALARM_TONES ? (value as AlarmTone) : 'classique';
}

export function setAlarmTone(tone: AlarmTone): void {
  writeStorage(TONE_KEY, tone);
}

export function getAlarmVolume(): AlarmVolume {
  const value = readStorage(VOLUME_KEY);
  return value === 'faible' || value === 'fort' ? value : 'normal';
}

export function setAlarmVolume(volume: AlarmVolume): void {
  writeStorage(VOLUME_KEY, volume);
}

export function isVibrationEnabled(): boolean {
  return readStorage(VIBRATE_KEY) !== 'off';
}

export function setVibrationEnabled(enabled: boolean): void {
  writeStorage(VIBRATE_KEY, enabled ? 'on' : 'off');
}

let context: AudioContext | null = null;
let unlocked = false;

function ensureContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  if (!context) context = new Ctor();
  return context;
}

function unlock() {
  const ctx = ensureContext();
  if (!ctx) return;
  void ctx.resume().then(() => { unlocked = true; }).catch(() => undefined);
}

if (typeof window !== 'undefined') {
  const options: AddEventListenerOptions = { once: false, passive: true };
  window.addEventListener('pointerdown', unlock, options);
  window.addEventListener('keydown', unlock, options);
  window.addEventListener('touchstart', unlock, options);
}

/** Joue la sonnerie choisie, au volume choisi, puis vibre si l'appareil le permet. */
export function playAlarm(): void {
  if (!isAlarmEnabled()) return;
  const ctx = ensureContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }
  const pattern = ALARM_TONES[getAlarmTone()];
  const peak = 0.18 * VOLUME_FACTOR[getAlarmVolume()];
  const start = ctx.currentTime + 0.05;
  pattern.notes.forEach((frequency, index) => {
    const at = start + index * pattern.step;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = pattern.wave;
    oscillator.frequency.setValueAtTime(frequency, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(peak, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + pattern.length);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + pattern.length + 0.02);
  });
  if (isVibrationEnabled() && typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate([250, 120, 250, 120, 250]); } catch { /* vibration non prise en charge */ }
  }
}

export function isAudioUnlocked(): boolean {
  return unlocked;
}

const BASE_TITLE = typeof document !== 'undefined' ? document.title : '';
let flashTimer: number | null = null;

/** Fait clignoter le titre de l'onglet tant que la personne n'est pas revenue. */
export function flashTitle(count: number): void {
  if (typeof document === 'undefined') return;
  if (flashTimer !== null) window.clearInterval(flashTimer);
  const label = `(${count}) ${BASE_TITLE}`;
  let on = true;
  flashTimer = window.setInterval(() => {
    document.title = on ? label : BASE_TITLE;
    on = !on;
    if (!document.hidden && document.hasFocus()) stopFlash();
  }, 1000);
  const stopOnReturn = () => {
    if (!document.hidden) {
      stopFlash();
      document.removeEventListener('visibilitychange', stopOnReturn);
    }
  };
  document.addEventListener('visibilitychange', stopOnReturn);
}

export function stopFlash(): void {
  if (flashTimer !== null) window.clearInterval(flashTimer);
  flashTimer = null;
  if (typeof document !== 'undefined') document.title = BASE_TITLE;
}
