import { all, get } from './db.js';

/**
 * Services hors de l'offre de base.
 *  - plan_service_extras : service ajouté à une offre (standard ou personnalisée). Il
 *    s'applique à tous les abonnés de l'offre, sans changer son prix.
 *  - tenant_service_addons : complément acheté par un établissement, avec montant, motif
 *    et date de fin éventuelle. Passée la date, le service n'est plus inclus.
 */

export const todayIso = (date = new Date()) => date.toISOString().slice(0, 10);

export function offerServiceExtras(planId) {
  if (!planId) return [];
  return all('SELECT module FROM plan_service_extras WHERE plan_id = ? ORDER BY module', planId)
    .map((row) => row.module);
}

/** Canaux retirés de l'offre (ex. 'sms'). */
export function offerRemovedChannels(planId) {
  if (!planId) return [];
  return all('SELECT channel FROM plan_channel_removals WHERE plan_id = ? ORDER BY channel', planId)
    .map((row) => row.channel);
}

export function offerChannelRemoved(planId, channel) {
  return offerRemovedChannels(planId).includes(channel);
}

export function activeAddonRows(tenantId, today = todayIso()) {
  if (!tenantId) return [];
  return all(`SELECT * FROM tenant_service_addons
    WHERE tenant_id = ? AND status = 'actif' AND (period_end IS NULL OR period_end >= ?)
    ORDER BY created_at`, tenantId, today);
}

export function activeAddonModules(tenantId, today = todayIso()) {
  return activeAddonRows(tenantId, today).map((row) => row.module);
}

export function tenantServiceAddons(tenantId) {
  return all('SELECT * FROM tenant_service_addons WHERE tenant_id = ? ORDER BY created_at DESC', tenantId);
}

export function addonView(row, today = todayIso()) {
  if (!row) return null;
  return {
    id: row.id,
    module: row.module,
    amount: Number(row.amount),
    currency: row.currency,
    method: row.method,
    periodStart: row.period_start,
    periodEnd: row.period_end ?? null,
    status: row.status,
    active: row.status === 'actif' && (!row.period_end || row.period_end >= today),
    reason: row.reason,
    createdAt: row.created_at,
    createdBy: row.created_by ?? null,
    removedAt: row.removed_at ?? null,
    removalReason: row.removal_reason ?? null,
  };
}

export function addonById(id) {
  return get('SELECT * FROM tenant_service_addons WHERE id = ?', id);
}
