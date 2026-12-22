import { get } from './db.js';
import { conflict, forbidden } from './helpers.js';

const TEAM_ACCOUNT_ROLES = "role IN ('admin', 'staff', 'teacher') AND platform_role IS NULL";

/** Nombre de comptes d'équipe actifs qui occupent actuellement une place. */
export function activeTeamSeatCount(tenantId) {
  const row = get(
    `SELECT COUNT(*) AS count FROM users
      WHERE tenant_id = ? AND ${TEAM_ACCOUNT_ROLES} AND deleted_at IS NULL
        AND COALESCE(status, 'actif') = 'actif'`,
    tenantId,
  );
  return Number(row?.count ?? 0);
}

/** Limite de comptes configurée par établissement; 999 représente l'illimité. */
export function teamSeatLimit(tenantId) {
  const tenant = get('SELECT seats FROM tenants WHERE id = ?', tenantId);
  return tenant ? Number(tenant.seats ?? 0) : null;
}

/** Garde serveur commun à la création et à la réactivation d'un compte d'équipe. */
export function assertTeamSeatAvailable(tenantId) {
  const limit = teamSeatLimit(tenantId);
  if (limit === null) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const used = activeTeamSeatCount(tenantId);
  if (limit < 999 && used >= limit) {
    throw conflict(`La limite de ${limit} comptes d’équipe actifs est atteinte. Demandez au super-administrateur d’augmenter le nombre de comptes autorisés.`);
  }
  return { limit, used };
}
