/**
 * Rappels avant l'échéance d'un abonnement d'établissement.
 *
 * Trois seuils : 15, 10 et 5 jours restants. Un seul message par seuil et par
 * cycle d'abonnement : le marqueur contient la date de fin, donc un
 * renouvellement ouvre un nouveau cycle. Si l'établissement franchit plusieurs
 * seuils d'un coup (job arrêté), seul le seuil le plus proche est envoyé.
 *
 * Les destinataires sont la direction (rôle admin) par e-mail et notification ;
 * la bannière « abonnement bientôt terminé » s'affiche ensuite à toute l'équipe.
 * Les familles ne sont jamais concernées par ces rappels.
 */
import { all, run, now } from './db.js';
import { notifyStaff } from './notify.js';
import { deleteSetting } from './settings.js';

export const SUBSCRIPTION_REMINDER_DAYS = Object.freeze([15, 10, 5]);
const DAY_MS = 86_400_000;
const DEFAULT_TIME_ZONE = 'Africa/Brazzaville';
const WINDOW_DAYS = Math.max(...SUBSCRIPTION_REMINDER_DAYS);

/**
 * Seuil à notifier pour un établissement, ou null.
 * Renvoie le plus petit seuil qui couvre encore les jours restants (5, 10 ou 15).
 */
export function dueSubscriptionReminder(tenant, at = new Date()) {
  if (!tenant || tenant.status !== 'actif' || !tenant.paid_until) return null;
  const instant = at instanceof Date ? at.getTime() : Date.parse(at);
  const ends = Date.parse(tenant.paid_until);
  if (!Number.isFinite(instant) || !Number.isFinite(ends) || ends <= instant) return null;
  const daysLeft = Math.ceil((ends - instant) / DAY_MS);
  const threshold = [...SUBSCRIPTION_REMINDER_DAYS].sort((a, b) => a - b).find((days) => daysLeft <= days);
  if (!threshold) return null;
  return { threshold, daysLeft, paidUntil: tenant.paid_until };
}

function formatEndDate(value, timeZone = DEFAULT_TIME_ZONE) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return String(value ?? '');
  return date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone });
}

/** Envoie les rappels dus. Idempotent : un marqueur par établissement, seuil et date de fin. */
export async function runSubscriptionReminders({ at = new Date() } = {}) {
  const instant = at instanceof Date ? at : new Date(at);
  if (!Number.isFinite(instant.getTime())) throw new Error('Date de vérification invalide.');
  const from = instant.toISOString();
  const until = new Date(instant.getTime() + WINDOW_DAYS * DAY_MS).toISOString();
  const candidates = all(`SELECT id, name, status, paid_until FROM tenants
    WHERE status = 'actif' AND paid_until IS NOT NULL
      AND julianday(paid_until) > julianday(?) AND julianday(paid_until) <= julianday(?)
    ORDER BY id`, from, until);
  const summary = { checked: candidates.length, sent: 0, skipped: 0, failed: 0 };

  for (const tenant of candidates) {
    const due = dueSubscriptionReminder(tenant, instant);
    if (!due) { summary.skipped += 1; continue; }
    const marker = `subscription_reminder:${tenant.id}:${due.paidUntil}:${due.threshold}`;
    const claim = run(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, 'true', ?)
      ON CONFLICT(key) DO NOTHING`, marker, now());
    if (!claim.changes) { summary.skipped += 1; continue; }

    const endDate = formatEndDate(due.paidUntil);
    const title = `Votre abonnement se termine dans ${due.threshold} jours`;
    const body = `L’abonnement de ${tenant.name} arrive à échéance le ${endDate}. `
      + 'Renouvelez-le avant cette date : à l’échéance, l’équipe et la direction n’auront plus accès à l’espace '
      + '(les familles gardent leur espace de suivi).';
    try {
      const recipients = await notifyStaff({
        schoolId: tenant.id,
        title,
        body,
        kind: 'info',
        link: '/app/abonnement',
        roles: ['admin'],
        email: true,
        ctaLabel: 'Voir mon abonnement',
      });
      if (recipients > 0) summary.sent += 1;
      else {
        // Aucun destinataire actif : on ne consomme pas le rappel, il sera repris.
        deleteSetting(marker);
        summary.skipped += 1;
      }
    } catch {
      deleteSetting(marker);
      summary.failed += 1;
    }
  }
  return summary;
}
