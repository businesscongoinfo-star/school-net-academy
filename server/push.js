/**
 * Notifications push (Web Push) : alerte affichée par le système même quand
 * l'application est fermée. Actif seulement si les clés VAPID sont définies :
 *   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (optionnel).
 * Sans ces variables, rien n'est envoyé et l'application le signale clairement.
 *
 * Confidentialité : le message poussé est volontairement générique (aucun nom
 * d'élève ni montant) car il peut s'afficher sur un écran verrouillé.
 */
import webpush from 'web-push';
import { all, run, now, uid } from './db.js';

const PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY || '';
const PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY || '';
const SUBJECT = process.env.VAPID_SUBJECT || 'https://school-net-academy.onrender.com';

let configured = false;
function ensureConfigured() {
  if (configured) return true;
  if (!PUBLIC_KEY || !PRIVATE_KEY) return false;
  try {
    webpush.setVapidDetails(SUBJECT, PUBLIC_KEY, PRIVATE_KEY);
    configured = true;
  } catch (error) {
    console.warn('[push] clés VAPID invalides :', error?.message ?? error);
    return false;
  }
  return true;
}

export function pushEnabled() {
  return ensureConfigured();
}

export function pushPublicConfig() {
  return { enabled: pushEnabled(), publicKey: pushEnabled() ? PUBLIC_KEY : null };
}

export function saveSubscription({ userId, tenantId = null, subscription, userAgent = null }) {
  const stamp = now();
  // Un même appareil peut changer de compte : l'abonnement suit le dernier utilisateur connecté.
  run(
    `INSERT INTO push_subscriptions (id, user_id, tenant_id, endpoint, p256dh, auth, user_agent, created_at, last_seen_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET
       user_id = excluded.user_id, tenant_id = excluded.tenant_id,
       p256dh = excluded.p256dh, auth = excluded.auth,
       user_agent = excluded.user_agent, last_seen_at = excluded.last_seen_at`,
    uid('psh'), userId, tenantId, subscription.endpoint,
    subscription.keys.p256dh, subscription.keys.auth, userAgent, stamp, stamp,
  );
}

export function removeSubscription({ userId, endpoint }) {
  run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', endpoint, userId);
}

const KIND_TITLES = {
  paiement: 'Nouveau paiement',
  inscription: 'Nouvelle inscription',
  annonce: 'Nouvelle annonce',
  message: 'Nouveau message',
  presence: 'Présence',
  systeme: 'Information',
  equipe: 'Message de l’équipe',
};

/** Envoie une alerte à tous les appareils abonnés de cet utilisateur. Ne bloque jamais l'appelant. */
export function sendPushToUser(userId, { kind, link }) {
  if (!userId || !ensureConfigured()) return;
  let rows = [];
  try {
    rows = all('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?', userId);
  } catch {
    return;
  }
  if (!rows.length) return;
  const payload = JSON.stringify({
    title: KIND_TITLES[kind] ?? 'Nouvelle notification',
    body: 'Ouvrez School Net Academy pour la lire.',
    url: typeof link === 'string' && link.startsWith('/') && !link.startsWith('//') ? link : '/app',
    tag: `sna-${kind ?? 'notif'}`,
  });
  for (const row of rows) {
    webpush.sendNotification(
      { endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
      payload,
      { TTL: 3600, urgency: 'high' },
    ).then(() => {
      run('UPDATE push_subscriptions SET last_seen_at = ? WHERE id = ?', now(), row.id);
    }).catch((error) => {
      // 404/410 : l'appareil a révoqué l'abonnement (désinstallation, navigateur réinitialisé).
      if (error?.statusCode === 404 || error?.statusCode === 410) {
        try { run('DELETE FROM push_subscriptions WHERE id = ?', row.id); } catch { /* déjà supprimé */ }
      }
    });
  }
}
