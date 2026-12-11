/**
 * Installation de l'application (PWA).
 *
 * Sur ordinateur, Chrome / Edge / Brave proposent « Installer School Net » :
 * l'application s'ouvre alors dans sa propre fenêtre, avec une icône sur le
 * bureau ou dans le Dock. Sur Android, c'est le même mécanisme que pour une
 * application du Play Store. Sur iPhone / iPad, Safari n'expose pas d'API :
 * il faut passer par « Partager → Sur l'écran d'accueil » — on l'explique.
 */

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

export type InstallState = {
  /** L'invite native est disponible (Chrome, Edge, Samsung Internet…). */
  canInstall: boolean;
  /** L'application tourne déjà en mode installé. */
  installed: boolean;
  platform: 'ios' | 'android' | 'desktop';
  /** iOS ne fournit aucune API : on affiche la procédure manuelle. */
  needsManualSteps: boolean;
};

let deferredPrompt: BeforeInstallPromptEvent | null = null;
const listeners = new Set<(state: InstallState) => void>();

function detectPlatform(): InstallState['platform'] {
  if (typeof navigator === 'undefined') return 'desktop';
  const ua = navigator.userAgent || '';
  const touch = (navigator.maxTouchPoints ?? 0) > 1;
  // iPad récent se présente comme un Mac : on s'appuie sur l'écran tactile.
  if (/iPad|iPhone|iPod/i.test(ua) || (/Macintosh/i.test(ua) && touch)) return 'ios';
  if (/Android/i.test(ua)) return 'android';
  return 'desktop';
}

export function isStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const iosStandalone = (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  return iosStandalone || window.matchMedia('(display-mode: standalone)').matches
    || window.matchMedia('(display-mode: window-controls-overlay)').matches;
}

function state(): InstallState {
  const installed = isStandalone();
  const platform = detectPlatform();
  return {
    canInstall: !installed && deferredPrompt !== null,
    installed,
    platform,
    needsManualSteps: !installed && platform === 'ios',
  };
}

function emit() {
  const next = state();
  listeners.forEach((listener) => listener(next));
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (event) => {
    // On empêche la bannière automatique du navigateur : l'invite est proposée
    // au bon moment, depuis nos propres boutons.
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    emit();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    emit();
  });
  window.matchMedia('(display-mode: standalone)').addEventListener?.('change', emit);
}

export function installState(): InstallState {
  return state();
}

export function onInstallStateChange(listener: (state: InstallState) => void): () => void {
  listeners.add(listener);
  listener(state());
  return () => { listeners.delete(listener); };
}

/** Ouvre l'invite native. Renvoie `true` si l'utilisateur a accepté. */
export async function promptInstall(): Promise<boolean> {
  if (!deferredPrompt) return false;
  const event = deferredPrompt;
  deferredPrompt = null;
  try {
    await event.prompt();
    const choice = await event.userChoice;
    emit();
    return choice.outcome === 'accepted';
  } catch {
    emit();
    return false;
  }
}
