/**
 * Rôles personnalisés de l'équipe School Net Academy.
 *
 * Un rôle personnalisé porte un nom et une description, et hérite des droits
 * d'un rôle d'accès de base (manager, support, finance, marketing, closer,
 * technique). L'accès réel reste donc défini par le rôle de base : les routes
 * ne changent pas. Le propriétaire est unique et ne peut pas être créé ainsi.
 */
import { all, get } from './db.js';

export const CUSTOM_ROLE_BASES = Object.freeze(['manager', 'support', 'finance', 'marketing', 'closer', 'technique']);

export function customRoleFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    label: row.label,
    scope: row.scope ?? '',
    baseRole: row.base_role,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function customRoleById(id, { includeArchived = true } = {}) {
  if (!id) return null;
  const role = customRoleFromRow(get('SELECT * FROM platform_custom_roles WHERE id = ?', String(id)));
  if (!role) return null;
  return includeArchived || role.status === 'actif' ? role : null;
}

export function listCustomRoles({ includeArchived = true } = {}) {
  const rows = includeArchived
    ? all('SELECT * FROM platform_custom_roles ORDER BY created_at, id')
    : all("SELECT * FROM platform_custom_roles WHERE status = 'actif' ORDER BY created_at, id");
  return rows.map(customRoleFromRow);
}

/** Identifiant stable et court : « rol- » suivi d'un identifiant aléatoire. */
export function newCustomRoleId() {
  return `rol-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
}
