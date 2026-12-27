/**
 * Alertes hors application (Web Push) : abonnement de cet appareil pour la personne
 * connectée. Le système affiche l'alerte même quand l'application est fermée.
 */
import { get, post } from './api';

export type PushState = 'checking' | 'unsupported' | 'ios-install' | 'unconfigured' | 'denied' | 'off' | 'on';

type PushConfig = { enabled: boolean; publicKey: string | null };

function isIos(): boolean {
  return /iphone|ipad|ipod/i.test(navigator.userAgent);
}

function isInstalledApp(): boolean {
  return window.matchMedia?.('(display-mode: standalone)').matches
    || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64.length % 4)) % 4);
  const normalized = (base64 + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(normalized);
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let index = 0; index < raw.length; index += 1) output[index] = raw.charCodeAt(index);
  return output;
}

function supportState(): PushState | null {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    // iPhone et iPad : les alertes ne fonctionnent qu'après ajout à l'écran d'accueil.
    return isIos() && !isInstalledApp() ? 'ios-install' : 'unsupported';
  }
  return null;
}

export async function getPushState(): Promise<PushState> {
  const unsupported = supportState();
  if (unsupported) return unsupported;
  const config = await get<PushConfig>('/push/config').catch(() => null);
  if (!config?.enabled) return 'unconfigured';
  if (Notification.permission === 'denied') return 'denied';
  const registration = await navigator.serviceWorker.getRegistration();
  const subscription = registration ? await registration.pushManager.getSubscription() : null;
  return subscription ? 'on' : 'off';
}

/** Demande l'autorisation, abonne l'appareil et enregistre l'abonnement sur le serveur. */
export async function enablePush(): Promise<PushState> {
  const unsupported = supportState();
  if (unsupported) return unsupported;
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') return permission === 'denied' ? 'denied' : 'off';
  const config = await get<PushConfig>('/push/config');
  if (!config.enabled || !config.publicKey) return 'unconfigured';
  const registration = await navigator.serviceWorker.getRegistration();
  if (!registration) throw new Error('service-worker-missing');
  await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(config.publicKey),
  });
  try {
    const json = subscription.toJSON();
    await post('/push/subscribe', { endpoint: json.endpoint, keys: json.keys });
  } catch (error) {
    await subscription.unsubscribe().catch(() => undefined);
    throw error;
  }
  return 'on';
}

/** Retire l'abonnement de cet appareil (serveur puis navigateur). Ne lève jamais d'erreur. */
export async function disablePush(): Promise<void> {
  if (supportState()) return;
  try {
    const registration = await navigator.serviceWorker.getRegistration();
    const subscription = registration ? await registration.pushManager.getSubscription() : null;
    if (!subscription) return;
    await post('/push/unsubscribe', { endpoint: subscription.endpoint }).catch(() => undefined);
    await subscription.unsubscribe().catch(() => undefined);
  } catch {
    /* navigateur sans service worker : rien à retirer */
  }
}
