/** Alertes opérationnelles par e-mail destinées à la super-administration. */
import { all, get, run, now } from './db.js';
import { superAdminEmails } from './platform.js';
import { deferNotification, emailTo } from './notify.js';
import { deleteSetting } from './settings.js';

const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * Seules ces catégories sont envoyées par e-mail à la super-administration :
 * les paiements et les demandes. Toute autre alerte (présence, comptes,
 * établissements, échéances, sécurité) est bloquée, y compris si son appelant
 * n'indique pas de catégorie : le refus est la règle par défaut.
 */
export const SUPERADMIN_EMAIL_CATEGORIES = Object.freeze(['paiement', 'demande']);

export function superAdminCategoryEnabled(category) {
  return SUPERADMIN_EMAIL_CATEGORIES.includes(category);
}

function superAdminRecipients() {
  const configured = superAdminEmails();
  const owners = all(`SELECT email FROM users
    WHERE platform_role = 'owner' AND COALESCE(status, 'actif') = 'actif'
      AND deleted_at IS NULL AND email IS NOT NULL`)
    .map((row) => row.email);
  return [...new Set([...configured, ...owners]
    .map((value) => String(value ?? '').trim().toLowerCase())
    .filter((value) => EMAIL_RE.test(value)))];
}

/** Envoie une alerte e-mail aux adresses de super-administration configurées. */
export async function alertSuperAdmins({ title, body, tenantId = null, studentId = null, eventKey = null, category = null }) {
  if (!superAdminCategoryEnabled(category)) {
    return { sent: 0, queued: 0, failed: 0, skipped: true, reason: 'categorie_desactivee' };
  }
  const recipients = superAdminRecipients();
  if (!recipients.length) return { sent: 0, skipped: true, reason: 'no_recipient' };
  const results = await Promise.all(recipients.map((to) => emailTo({
    to,
    name: 'Super-administration',
    title,
    body,
    kind: 'alerte-superadmin',
    tenantId,
    studentId,
    ctaPath: '/plateforme',
    ctaLabel: 'Ouvrir la super-administration',
    footnote: eventKey
      ? `Alerte automatique School Net Academy · Référence ${eventKey}.`
      : 'Alerte automatique School Net Academy.',
  })));
  return {
    sent: results.filter((result) => result?.status === 'envoye').length,
    queued: results.filter((result) => result?.status === 'en_attente').length,
    failed: results.filter((result) => result?.status === 'echec' || !result).length,
    skipped: false,
  };
}

/** Envoie l'alerte après la réponse HTTP et conserve la tâche en environnement serverless. */
export function deferSuperAdminAlert(options, response = null) {
  return deferNotification(() => alertSuperAdmins(options), response);
}

function schoolName(tenantId) {
  if (!tenantId) return 'établissement non renseigné';
  return get('SELECT name FROM tenants WHERE id = ?', tenantId)?.name ?? String(tenantId);
}

/** Chaque événement individuel de présence est transmis à la super-administration. */
export async function alertAttendanceSuperAdmins({
  tenantId = null, studentId = null, studentName = '', title, body = '',
}) {
  const suppliedName = String(studentName ?? '').trim();
  const name = suppliedName || String(studentId ?? 'élève non identifié');
  const studentLabel = suppliedName && studentId ? `${suppliedName} (${studentId})` : name;
  const tenant = schoolName(tenantId);
  const details = [
    `Établissement : ${tenant}${tenantId ? ` (${tenantId})` : ''}`,
    `Élève : ${studentLabel}`,
    body,
  ].filter(Boolean).join('\n');
  return alertSuperAdmins({
    title: `${title || 'Alerte de présence'} — ${name}`,
    body: details,
    tenantId,
    studentId,
    category: 'presence',
  });
}

export function deferUserSuspensionAlert({ user, tenantId = null, reason = 'suspension de compte', response = null }) {
  if (!user) return;
  const name = String(user.name ?? '').trim();
  const account = String(user.email ?? user.id ?? '').trim();
  const school = schoolName(tenantId ?? user.tenant_id ?? user.tenantId ?? null);
  const details = [name, account && `Compte : ${account}`, `Établissement : ${school}`, `Motif : ${reason}`]
    .filter(Boolean).join('\n');
  deferSuperAdminAlert({
    eventKey: `user-suspended:${user.id ?? account}`,
    title: 'Suspension d’un compte utilisateur',
    body: details,
    category: 'compte',
    tenantId: tenantId ?? user.tenant_id ?? user.tenantId ?? null,
  }, response);
}

export function deferSchoolStatusAlert({ tenant, status, response = null }) {
  if (!tenant || !['suspendu', 'expire'].includes(status)) return;
  const label = status === 'suspendu' ? 'suspendu' : 'arrivé à échéance';
  deferSuperAdminAlert({
    eventKey: `school-status:${tenant.id}:${status}`,
    title: status === 'suspendu' ? 'Suspension d’un établissement' : 'Expiration d’un établissement',
    body: `L’établissement ${tenant.name} (${tenant.id}) est ${label}.`,
    category: 'etablissement',
    tenantId: tenant.id,
  }, response);
}

export function deferConfirmedFeePayment({
  tenantId, schoolName: suppliedSchoolName = null, reference = null, amount = null,
  currency = null, studentName = null, source = 'paiement confirmé', response = null,
}) {
  const school = suppliedSchoolName || schoolName(tenantId);
  const lines = [
    `Établissement : ${school}${tenantId ? ` (${tenantId})` : ''}`,
    studentName ? `Élève : ${studentName}` : null,
    reference ? `Référence : ${reference}` : null,
    amount !== null && amount !== undefined ? `Montant : ${amount}${currency ? ` ${currency}` : ''}` : null,
    `Événement : ${source}`,
  ].filter(Boolean);
  deferSuperAdminAlert({
    eventKey: `fee-payment:${tenantId ?? 'unknown'}:${reference ?? 'confirmed'}`,
    title: 'Paiement confirmé',
    body: lines.join('\n'),
    category: 'paiement',
    tenantId,
  }, response);
}

/**
 * Détecte une seule fois chaque échéance de période d'essai ou d'abonnement.
 * Le marqueur inclut la date de fin afin qu'un renouvellement crée un nouveau
 * cycle d'alerte sans renvoyer plusieurs fois le même événement.
 */
export async function runSchoolExpiryAlerts({ at = new Date() } = {}) {
  if (!superAdminCategoryEnabled('echeance')) return { checked: 0, alerted: 0, skipped: 0, disabled: true };
  const instant = at instanceof Date ? at : new Date(at);
  if (!Number.isFinite(instant.getTime())) throw new Error('Date de vérification invalide.');
  const cutoff = instant.toISOString();
  const expired = all(`SELECT id, name, status, trial_ends_at, paid_until FROM tenants
    WHERE (status = 'essai' AND trial_ends_at IS NOT NULL AND julianday(trial_ends_at) <= julianday(?))
       OR (status = 'actif' AND paid_until IS NOT NULL AND julianday(paid_until) <= julianday(?))
    ORDER BY id`, cutoff, cutoff);
  const summary = { checked: expired.length, alerted: 0, skipped: 0 };
  if (!superAdminRecipients().length) return { ...summary, skipped: expired.length };

  for (const tenant of expired) {
    const trial = tenant.status === 'essai';
    const expiresAt = trial ? tenant.trial_ends_at : tenant.paid_until;
    const kind = trial ? 'trial' : 'subscription';
    const marker = `superadmin_school_expiry:${tenant.id}:${kind}:${expiresAt}`;
    const claim = run(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, 'true', ?)
      ON CONFLICT(key) DO NOTHING`, marker, now());
    if (!claim.changes) {
      summary.skipped += 1;
      continue;
    }
    try {
      const result = await alertSuperAdmins({
        eventKey: `school-expiry:${tenant.id}:${kind}:${expiresAt}`,
        title: trial ? 'Fin de la période d’essai d’un établissement' : 'Échéance d’abonnement d’un établissement',
        body: `L’établissement ${tenant.name} (${tenant.id}) a atteint la fin de sa ${trial ? 'période d’essai' : 'période payée'} le ${expiresAt}.`,
        category: 'echeance',
        tenantId: tenant.id,
      });
      if (result.sent || result.queued) summary.alerted += 1;
      else {
        deleteSetting(marker);
        summary.skipped += 1;
      }
    } catch {
      deleteSetting(marker);
      summary.skipped += 1;
    }
  }
  return summary;
}
