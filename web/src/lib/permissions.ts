import { useMemo } from 'react';
import { useAuth } from './auth';
import type { Role, User } from './types';

/**
 * Cloisonnement des données par profil.
 *
 * Chaque information de la fiche élève appartient à une famille de données
 * (`DataScope`). La matrice ci-dessous dit, pour chaque profil, ce qui est
 * visible. Tout ce qui n'est pas explicitement autorisé est masqué — c'est un
 * cloisonnement « par défaut fermé » : une nouvelle donnée sensible reste
 * invisible tant qu'elle n'a pas été ouverte volontairement.
 */

export type DataScope =
  | 'identity'   // nom, prénom, photo, matricule, classe, filière
  | 'personal'   // date de naissance, genre, adresse
  | 'contact'    // téléphone et e-mail du tuteur
  | 'guardian'   // nom du tuteur et lien de parenté
  | 'finance'    // frais de scolarité, paiements, solde
  | 'academics'  // notes, moyennes, appréciations
  | 'health'     // observations internes, suivi particulier
  | 'badge';     // code de carte, badge NFC, historique de pointage

export const ALL_SCOPES: DataScope[] = [
  'identity', 'personal', 'contact', 'guardian', 'finance', 'academics', 'health', 'badge',
];

const MATRIX: Record<Role, DataScope[]> = {
  /** Direction : accès complet, c'est le profil qui administre l'établissement. */
  admin: ALL_SCOPES,
  /** Enseignant : pédagogie et identification. Ni argent, ni coordonnées de famille. */
  teacher: ['identity', 'academics', 'badge'],
  /** Parent : tout sur son enfant (le serveur limite déjà la liste à ses enfants). */
  parent: ALL_SCOPES,
  // Le portail étudiant a son propre périmètre ; aucune fiche scolaire générale.
  student: [],
  /**
   * Personnel : identité et carte par défaut. Les montants ne sont visibles que
   * par les rôles financiers (le serveur filtre déjà les domaines autorisés).
   */
  staff: ['identity', 'badge'],
};

export const SCOPE_LABEL: Record<DataScope, string> = {
  identity: 'identité',
  personal: 'état civil',
  contact: 'coordonnées',
  guardian: 'tuteur',
  finance: 'finances',
  academics: 'résultats',
  health: 'observations internes',
  badge: 'carte scolaire',
};

export function canSeeScope(role: Role | null | undefined, scope: DataScope): boolean {
  if (!role) return false;
  return (MATRIX[role] ?? []).includes(scope);
}

export function scopesFor(role: Role | null | undefined): DataScope[] {
  if (!role) return [];
  return MATRIX[role] ?? [];
}

export interface Permissions {
  role: Role;
  isAdmin: boolean;
  isTeacher: boolean;
  isParent: boolean;
  isStaff: boolean;
  /** Le profil peut-il voir cette famille de données ? */
  can: (scope: DataScope) => boolean;
  visible: DataScope[];
  hidden: DataScope[];
  /** Renvoie la valeur si elle est autorisée, sinon `null` (à remplacer par un masque). */
  redact: (scope: DataScope, value: unknown) => unknown;
}

export const MASK = '•••';

/** Version synchrone, utilisable dans les helpers et les tests. */
export function permissionsFor(role: Role | null | undefined, user?: User | null): Permissions {
  const safeRole: Role = role ?? 'parent';
  const visibleSet = new Set(scopesFor(safeRole));
  if ((safeRole === 'staff' || safeRole === 'teacher') && user) {
    const staffPermissions = new Set(user.staffPermissions ?? []);
    const staffModules = new Set(user.staffModules ?? []);
    if (staffPermissions.has('*') || staffPermissions.has('students.manage')) {
      visibleSet.add('personal');
      visibleSet.add('contact');
      visibleSet.add('guardian');
    }
    if (staffPermissions.has('*') || staffPermissions.has('finance.manage') || staffModules.has('finance')) {
      visibleSet.add('finance');
    }
    if (staffModules.has('*') || staffModules.has('grades')) visibleSet.add('academics');
  }
  const visible = ALL_SCOPES.filter((scope) => visibleSet.has(scope));
  const can = (scope: DataScope) => visibleSet.has(scope);
  return {
    role: safeRole,
    isAdmin: safeRole === 'admin',
    isTeacher: safeRole === 'teacher',
    isParent: safeRole === 'parent',
    isStaff: safeRole !== 'parent',
    can,
    visible,
    hidden: ALL_SCOPES.filter((scope) => !can(scope)),
    redact(scope: DataScope, value: unknown) {
      return can(scope) ? value : null;
    },
  };
}

/** Profil de l'utilisateur connecté + helpers de masquage. */
export function usePermissions(): Permissions {
  const { user } = useAuth();
  const role = user?.role;
  return useMemo(() => permissionsFor(role, user), [role, user]);
}
