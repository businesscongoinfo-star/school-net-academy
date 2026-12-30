// Quotas mensuels de messages par établissement et alertes de dépassement.
//
// La super-administration fixe, pour chaque établissement, un plafond mensuel de
// messages (SMS + e-mails, échecs exclus). Lorsqu'un établissement atteint ou
// dépasse son quota, les propriétaires de la plateforme reçoivent une
// notification (in-app + push), une seule fois par établissement et par mois.
import { all, get, run, now } from './db.js';
import { notify } from './platform.js';

/** Clé de mois UTC (YYYY-MM) à partir d'une date. */
export function monthKeyOf(at = new Date()) {
  const d = at instanceof Date ? at : new Date(at);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Messages envoyés (hors échec) ce mois pour un établissement : SMS + e-mails. */
export function monthlyUsage(tenantId, monthKey) {
  const sms = get(
    "SELECT COUNT(*) AS c FROM sms_outbox WHERE tenant_id = ? AND status != 'echec' AND substr(created_at, 1, 7) = ?",
    tenantId, monthKey,
  )?.c ?? 0;
  const email = get(
    "SELECT COUNT(*) AS c FROM email_outbox WHERE tenant_id = ? AND status != 'echec' AND substr(created_at, 1, 7) = ?",
    tenantId, monthKey,
  )?.c ?? 0;
  return Number(sms) + Number(email);
}

/**
 * Vérifie les quotas et notifie les propriétaires pour chaque établissement qui
 * a atteint ou dépassé son plafond du mois. Idempotent : un marqueur par
 * établissement et par mois évite les doublons.
 */
export async function runMessageQuotaAlerts({ at = new Date() } = {}) {
  const monthKey = monthKeyOf(at);
  const tenants = all(
    'SELECT id, name, message_quota_monthly AS quota FROM tenants WHERE message_quota_monthly IS NOT NULL AND message_quota_monthly > 0',
  );
  const owners = all(
    "SELECT id FROM users WHERE platform_role = 'owner' AND COALESCE(status, 'actif') = 'actif' AND deleted_at IS NULL",
  );
  const summary = { checked: tenants.length, alerted: 0, skipped: 0 };
  if (!owners.length) return { ...summary, skipped: tenants.length };

  for (const tenant of tenants) {
    const used = monthlyUsage(tenant.id, monthKey);
    if (used < tenant.quota) continue;

    const marker = `message_quota_alert:${tenant.id}:${monthKey}`;
    const claim = run(
      "INSERT INTO app_settings (key, value, updated_at) VALUES (?, 'true', ?) ON CONFLICT(key) DO NOTHING",
      marker, now(),
    );
    if (!claim.changes) { summary.skipped += 1; continue; }

    for (const owner of owners) {
      notify({
        userId: owner.id,
        tenantId: tenant.id,
        kind: 'quota_messages',
        title: `Quota de messages atteint — ${tenant.name}`,
        body: `${tenant.name} a atteint son quota mensuel de ${tenant.quota} messages (${used} envoyés ce mois-ci).`,
        link: '/plateforme?tab=usage',
      });
    }
    summary.alerted += 1;
  }
  return summary;
}
