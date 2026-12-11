/**
 * Rôles du personnel d'un établissement.
 *
 * Un même compte peut être « direction », « censeur », « comptable »,
 * « bibliothécaire », « cantinier »… Chaque rôle ouvre un espace de travail
 * précis et rien de plus : la direction garde le contrôle de la création, de
 * la suspension et du mot de passe de chaque membre de son équipe.
 *
 * `modules` liste les domaines accessibles. `*` signifie « tout » et n'est
 * accordé qu'à la direction, qui reste la seule à pouvoir créer des comptes.
 */

export const STAFF_ROLES = {
  direction: {
    label: 'Directeur / Directrice',
    description: "Accès complet à l'établissement, création de l'équipe et des accès.",
    modules: ['*'],
    scope: 'Direction',
  },
  censeur: {
    label: 'Censeur / Préfet des études',
    description: 'Scolarité, classes, présences, notes et emplois du temps.',
    modules: ['students', 'classes', 'attendance', 'grades', 'timetable', 'announcements', 'cards', 'analytics'],
    scope: 'Pédagogie',
  },
  surveillant: {
    label: 'Surveillant général',
    description: 'Présences, retards, absences et discipline au quotidien.',
    modules: ['students', 'classes', 'attendance', 'announcements'],
    scope: 'Vie scolaire',
  },
  secretaire: {
    label: 'Secrétaire / Scolarité',
    description: 'Inscriptions, dossiers élèves, cartes et annonces.',
    modules: ['students', 'admissions', 'classes', 'cards', 'announcements'],
    scope: 'Scolarité',
  },
  comptable: {
    label: 'Comptable',
    description: 'Frais, factures, échéanciers, caisse et rapports financiers.',
    modules: ['payments', 'finance', 'students', 'analytics'],
    scope: 'Finance',
  },
  caissier: {
    label: 'Caissier / Caissière',
    description: 'Encaissements, reçus et caisse journalière.',
    modules: ['payments', 'finance', 'students'],
    scope: 'Finance',
  },
  enseignant: {
    label: 'Enseignant',
    description: 'Ses classes, ses notes, ses présences et ses cours.',
    modules: ['students', 'classes', 'attendance', 'grades', 'courses', 'timetable', 'library', 'announcements'],
    scope: 'Pédagogie',
  },
  bibliothecaire: {
    label: 'Bibliothécaire',
    description: 'Catalogue, prêts, retours et retards.',
    modules: ['library', 'students'],
    scope: 'Bibliothèque',
  },
  cantinier: {
    label: 'Responsable de la cantine',
    description: 'Menus, abonnés aux repas, pointage des repas et recettes.',
    modules: ['canteen', 'students'],
    scope: 'Cantine',
  },
  infirmier: {
    label: 'Infirmier / Infirmière',
    description: 'Fiches de santé, visites et incidents sanitaires.',
    modules: ['students', 'attendance'],
    scope: 'Santé scolaire',
  },
  logistique: {
    label: 'Responsable logistique & stocks',
    description: 'Stocks, fournitures, cantine et résidences.',
    modules: ['canteen', 'residences', 'students'],
    scope: 'Logistique',
  },
  accueil: {
    label: 'Accueil / Sécurité',
    description: 'Contrôle des entrées, vérification des cartes scolaires.',
    modules: ['attendance', 'cards'],
    scope: 'Accueil',
  },
  doyen: {
    label: 'Doyen / Chef de département',
    description: 'Facultés, filières, unités et délibérations (université).',
    modules: ['university', 'students', 'grades', 'courses', 'timetable'],
    scope: 'Enseignement supérieur',
  },
  examens: {
    label: 'Responsable des examens',
    description: 'Notes, délibérations, relevés et bulletins.',
    modules: ['grades', 'students', 'classes', 'analytics'],
    scope: 'Évaluation',
  },
};

export const STAFF_ROLE_CODES = Object.keys(STAFF_ROLES);

/** Le rôle lisible par un humain. */
export const staffRoleLabel = (code) => STAFF_ROLES[code]?.label ?? null;

/** Domaines accessibles à un rôle ; `['*']` pour la direction. */
export function staffModulesOf(code) {
  return STAFF_ROLES[code]?.modules ?? [];
}

/** Ce compte de direction a-t-il accès à ce domaine ? */
export function staffCanAccess(staffRole, module) {
  const modules = staffModulesOf(staffRole);
  return modules.includes('*') || modules.includes(module);
}

/** Catalogue prêt à afficher (création / modification d'un membre). */
export function staffRoleCatalog() {
  return Object.entries(STAFF_ROLES).map(([id, meta]) => ({
    id,
    label: meta.label,
    description: meta.description,
    scope: meta.scope,
    modules: meta.modules,
    // Un compte « direction » garde les droits d'administration complets.
    accountRole: id === 'direction' ? 'admin' : (id === 'enseignant' ? 'teacher' : 'staff'),
  }));
}

/**
 * Préfixes d'API et domaine correspondant. Un membre du personnel (hors
 * direction) n'accède qu'aux domaines de son rôle, même en appelant l'API
 * directement : le menu masqué ne suffit pas, le serveur contrôle aussi.
 */
const MODULE_PREFIXES = {
  students: 'students',
  classes: 'classes',
  teachers: 'teachers',
  attendance: 'attendance',
  grades: 'grades',
  results: 'grades',
  courses: 'courses',
  schedules: 'timetable',
  library: 'library',
  payments: 'payments',
  finance: 'finance',
  admissions: 'admissions',
  announcements: 'announcements',
  residences: 'residences',
  cards: 'cards',
  analytics: 'analytics',
  reports: 'analytics',
  team: 'team',
  canteen: 'canteen',
  faculties: 'university',
  programs: 'university',
  'course-units': 'university',
  export: 'export',
};

/** Ressources toujours accessibles à un compte connecté (session, profil…). */
const ALWAYS_ALLOWED = new Set([
  'auth', 'dashboard', 'meta', 'school', 'notifications', 'search', 'ai', 'modules',
  'support', 'public', 'health', 'diagnostics', 'subjects', 'menu', 'integrations',
]);

/** Module exigé pour un chemin d'API, ou null si la ressource est libre. */
export function moduleForPath(path) {
  const clean = String(path || '').replace(/^\/api\/?/, '');
  const [first] = clean.split(/[/?#]/);
  if (!first) return null;
  if (ALWAYS_ALLOWED.has(first)) return null;
  return MODULE_PREFIXES[first] ?? 'inconnu';
}
