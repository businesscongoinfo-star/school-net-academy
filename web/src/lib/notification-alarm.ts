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
let context: AudioContext | null = null;
let unlocked = false;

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

/** Trois séquences de deux tons, plus aiguës que la voix ambiante. */
export function playAlarm(): void {
  if (!isAlarmEnabled()) return;
  const ctx = ensureContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }
  const start = ctx.currentTime + 0.05;
  const tones = [880, 1174, 880, 1174, 880, 1174];
  tones.forEach((frequency, index) => {
    const at = start + index * 0.22;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = 'square';
    oscillator.frequency.setValueAtTime(frequency, at);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.18, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.19);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + 0.2);
  });
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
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
