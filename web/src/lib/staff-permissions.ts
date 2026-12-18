import type { User } from './types';

/**
 * Permissions serveur exposées avec l'identité de session pour aligner les
 * commandes visibles avec les gardes API. Le serveur reste la source d'autorité.
 */
export function hasStaffPermission(user: User | null | undefined, permission: string): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'staff' && user.role !== 'teacher') return false;
  return Boolean(user.staffPermissions?.includes('*') || user.staffPermissions?.includes(permission));
}

const LEGACY_TEACHER_MODULES = [
  'students', 'classes', 'attendance', 'grades', 'courses', 'timetable', 'library', 'announcements',
];

/** Domaine de rôle effectif; la disponibilité du service est contrôlée séparément. */
export function hasStaffModule(user: User | null | undefined, module: string): boolean {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role !== 'staff' && user.role !== 'teacher') return false;
  const modules = user.staffModules;
  if (modules) return Boolean(modules.includes('*') || modules.includes(module));
  // Les anciens comptes enseignant sans fiche de poste gardent leur périmètre
  // pédagogique historique, sans hériter des domaines universitaires ou financiers.
  return user.role === 'teacher' && LEGACY_TEACHER_MODULES.includes(module);
}
