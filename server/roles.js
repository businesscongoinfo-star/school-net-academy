/**
 * Rôles du personnel d'un établissement.
 *
 * Les rôles d'école et ceux d'université sont catalogués séparément. Les
 * modules contrôlent la lecture des domaines (également dans `requireAuth`),
 * tandis que les permissions décrivent les opérations d'écriture que l'API
 * peut déléguer à certains postes. La direction conserve le compte `admin`.
 */

const role = (label, description, modules, scope, options = {}) => ({
  label,
  description,
  modules,
  scope,
  accountRole: options.accountRole ?? 'staff',
  permissions: options.permissions ?? [],
});

const ALL = ['*'];

export const STAFF_ROLES = {
  // Direction d'école (code conservé pour les comptes existants).
  direction: role(
    'Directeur / Directrice',
    "Accès complet à l'établissement, création de l'équipe et des accès.",
    ALL, 'Direction', { accountRole: 'admin', permissions: ['*'] },
  ),
  censeur: role(
    'Censeur / Préfet des études',
    'Scolarité, classes, présences, notes et emplois du temps; dérogations temporaires de frais avec motif et échéance.',
    ['students', 'classes', 'attendance', 'grades', 'timetable', 'announcements', 'cards', 'analytics'],
    'Pédagogie',
    { permissions: ['students.manage', 'attendance.manage', 'attendance.access_override', 'grades.manage', 'grades.publish', 'timetable.manage'] },
  ),
  surveillant: role(
    'Surveillant général',
    'Présences, retards, absences et discipline; dérogations temporaires de frais avec motif et échéance.',
    ['students', 'classes', 'attendance', 'announcements'], 'Vie scolaire',
    { permissions: ['attendance.manage', 'attendance.access_override'] },
  ),
  secretaire: role(
    'Secrétaire / Scolarité',
    'Inscriptions, dossiers élèves, cartes et annonces.',
    ['students', 'admissions', 'classes', 'cards', 'announcements'], 'Scolarité',
    { permissions: ['students.manage', 'admissions.manage'] },
  ),
  comptable: role(
    'Comptable',
    'Frais, factures, échéanciers, caisse et rapports financiers.',
    ['payments', 'finance', 'students', 'analytics'], 'Finance',
    { permissions: ['payments.manage', 'finance.manage'] },
  ),
  caissier: role(
    'Caissier / Caissière',
    'Encaissements, reçus et caisse journalière.',
    ['payments', 'finance', 'students'], 'Finance',
    { permissions: ['payments.manage'] },
  ),
  enseignant: role(
    'Enseignant',
    'Ses classes, ses notes, ses présences et ses cours.',
    ['students', 'classes', 'attendance', 'grades', 'courses', 'timetable', 'library', 'announcements'],
    'Pédagogie', { accountRole: 'teacher', permissions: ['grades.manage', 'attendance.manage', 'courses.manage', 'timetable.manage'] },
  ),
  bibliothecaire: role(
    'Bibliothécaire',
    'Catalogue, prêts, retours et retards.',
    ['library', 'students'], 'Bibliothèque',
    { permissions: ['library.manage'] },
  ),
  cantinier: role(
    'Responsable de la cantine',
    'Menus, abonnés aux repas, pointage des repas et recettes.',
    ['canteen', 'students'], 'Cantine',
    { permissions: ['canteen.manage'] },
  ),
  infirmier: role(
    'Infirmier / Infirmière',
    'Fiches de santé, visites et incidents sanitaires.',
    ['students', 'attendance'], 'Santé scolaire',
  ),
  logistique: role(
    'Responsable logistique & stocks',
    'Stocks, fournitures, cantine et résidences.',
    ['canteen', 'residences', 'students'], 'Logistique',
    { permissions: ['canteen.manage', 'residences.manage'] },
  ),
  accueil: role(
    'Accueil / Sécurité',
    'Contrôle des entrées, vérification des cartes scolaires.',
    ['attendance', 'cards'], 'Accueil',
  ),
  examens: role(
    'Responsable des examens',
    'Notes, délibérations, relevés et bulletins.',
    ['grades', 'students', 'classes', 'analytics'], 'Évaluation',
    { permissions: ['grades.manage', 'grades.publish'] },
  ),

  // Rôles universitaires — ils ne figurent pas dans le catalogue scolaire.
  recteur: role(
    'Recteur / Rectrice',
    'Direction de l’université : pilotage du campus, gestion de l’équipe et accès complet.',
    ALL, 'Direction universitaire', { accountRole: 'admin', permissions: ['*'] },
  ),
  vice_recteur: role(
    'Vice-recteur / Vice-rectrice',
    'Coordonne les services académiques, les admissions, les examens et les opérations du campus.',
    ['university', 'students', 'teachers', 'admissions', 'classes', 'attendance', 'grades', 'courses', 'timetable', 'payments', 'finance', 'analytics', 'announcements', 'residences', 'library'],
    'Gouvernance universitaire',
    { permissions: ['university.manage', 'students.manage', 'admissions.manage', 'grades.manage', 'grades.publish', 'courses.manage', 'attendance.manage', 'timetable.manage', 'library.manage', 'residences.manage', 'payments.manage', 'finance.manage'] },
  ),
  doyen: role(
    'Doyen / Doyenne de faculté',
    'Suit les facultés, les programmes, les équipes pédagogiques et les résultats académiques.',
    ['university', 'students', 'teachers', 'grades', 'courses', 'timetable', 'analytics', 'announcements'],
    'Faculté', { permissions: ['university.manage', 'grades.manage', 'grades.publish', 'courses.manage', 'timetable.manage'] },
  ),
  secretaire_academique: role(
    'Secrétaire académique',
    'Suit les inscriptions, les dossiers étudiants et les actes de scolarité universitaire.',
    ['students', 'admissions', 'classes', 'university', 'announcements'],
    'Scolarité universitaire', { permissions: ['students.manage', 'admissions.manage'] },
  ),
  responsable_scolarite: role(
    'Responsable de la scolarité',
    'Gère les dossiers d’admission, les inscriptions et le suivi administratif des étudiants.',
    ['students', 'admissions', 'classes', 'university', 'announcements'],
    'Scolarité universitaire', { permissions: ['students.manage', 'admissions.manage'] },
  ),
  responsable_examens_universitaires: role(
    'Responsable des examens et jurys',
    'Prépare les évaluations, les délibérations, les relevés et les publications de résultats.',
    ['grades', 'students', 'university', 'analytics', 'announcements'],
    'Examens & délibérations', { permissions: ['grades.manage', 'grades.publish'] },
  ),
  gestionnaire_programmes: role(
    'Responsable des programmes et filières',
    'Administre les facultés, filières, unités d’enseignement, crédits et calendriers académiques.',
    ['university', 'students', 'courses', 'timetable', 'analytics'],
    'Programmes académiques', { permissions: ['university.manage', 'courses.manage', 'timetable.manage'] },
  ),
  enseignant_chercheur: role(
    'Enseignant-chercheur',
    'Suit ses enseignements, les évaluations, les étudiants et les unités académiques autorisées.',
    ['university', 'students', 'grades', 'courses', 'timetable', 'announcements'],
    'Enseignement & recherche', { accountRole: 'teacher', permissions: ['grades.manage', 'courses.manage'] },
  ),
  comptable_universitaire: role(
    'Comptable universitaire',
    'Suit les frais académiques, les échéances, les encaissements et les rapports financiers.',
    ['payments', 'finance', 'students', 'analytics'], 'Finances universitaires',
    { permissions: ['payments.manage', 'finance.manage'] },
  ),
  bibliothecaire_universitaire: role(
    'Bibliothécaire universitaire',
    'Gère le catalogue, les emprunts, les retours et les étudiants emprunteurs.',
    ['library', 'students'], 'Bibliothèque universitaire',
    { permissions: ['library.manage'] },
  ),
  gestionnaire_residences: role(
    'Gestionnaire des résidences universitaires',
    'Suit les bâtiments, chambres, affectations, occupations et résidents du campus, sans accès aux tarifs.',
    ['residences', 'students'], 'Résidences universitaires',
    { permissions: ['residences.manage'] },
  ),

  // Fonctions universitaires courantes. Chaque nouveau rôle reste un compte
  // personnel : il ne reçoit ni accès financier ni privilège de direction par
  // défaut. Les permissions portent sur les seules opérations nécessaires.
  secretaire_general: role(
    'Secrétaire général / Secrétaire générale',
    'Coordonne la scolarité, les admissions et les communications administratives, sans accès à la caisse ni à l’équipe.',
    ['university', 'students', 'classes', 'admissions', 'announcements'], 'Administration universitaire',
    { permissions: ['students.manage', 'admissions.manage', 'announcements.manage'] },
  ),
  responsable_admissions: role(
    'Responsable des admissions',
    'Instruit les candidatures, convoque les candidats et finalise leur inscription; les frais restent réservés à la finance.',
    ['admissions', 'university', 'classes'], 'Admissions',
    { permissions: ['admissions.manage'] },
  ),
  responsable_rh: role(
    'Responsable des ressources humaines',
    'Gère les fiches et informations RH autorisées. Rémunérations, coordonnées bancaires, pièces d’identité et cartes restent masquées.',
    ['teachers'], 'Ressources humaines',
    { permissions: ['teachers.hr_view', 'teachers.hr_manage'] },
  ),
  responsable_informatique: role(
    'Responsable informatique / DSI',
    'Ouvre et suit ses demandes d’assistance technique; aucun accès aux comptes, paramètres système ou données métier.',
    ['support'], 'Assistance technique',
  ),
  chef_departement: role(
    'Chef / Cheffe de département',
    'Consulte les étudiants et la structure académique; gère les unités d’enseignement et les emplois du temps, sans publier les résultats.',
    ['university', 'students', 'classes', 'grades', 'timetable'], 'Pédagogie universitaire',
    { permissions: ['university.units.manage', 'timetable.manage'] },
  ),
  responsable_vie_etudiante: role(
    'Responsable de la vie étudiante',
    'Suit les étudiants et les résidences en lecture seule, et publie les informations de vie étudiante sans accès aux frais.',
    ['students', 'residences', 'announcements'], 'Vie étudiante',
    { permissions: ['announcements.manage'] },
  ),
  responsable_laboratoires: role(
    'Responsable des laboratoires',
    'Gère les unités d’enseignement et les séances de travaux pratiques dans les emplois du temps; l’inventaire du matériel n’est pas couvert par ce volet.',
    ['university', 'timetable'], 'Laboratoires & travaux pratiques',
    { permissions: ['university.units.manage', 'timetable.manage'] },
  ),
};

export const STAFF_ROLE_CODES = Object.keys(STAFF_ROLES);

const SCHOOL_ROLE_CODES = [
  'direction', 'censeur', 'surveillant', 'secretaire', 'comptable', 'caissier', 'enseignant',
  'bibliothecaire', 'cantinier', 'infirmier', 'logistique', 'accueil', 'examens',
];
const UNIVERSITY_ROLE_CODES = [
  // Conserver d’abord les onze codes historiques : ils restent disponibles et
  // leurs comptes existants ne changent pas de rôle.
  'recteur', 'vice_recteur', 'doyen', 'secretaire_academique', 'responsable_scolarite',
  'responsable_examens_universitaires', 'gestionnaire_programmes', 'enseignant_chercheur',
  'comptable_universitaire', 'bibliothecaire_universitaire', 'gestionnaire_residences',
  // Fonctions universitaires courantes également proposées aux groupes mixtes.
  'secretaire_general', 'responsable_admissions', 'responsable_rh', 'responsable_informatique',
  'chef_departement', 'responsable_vie_etudiante', 'responsable_laboratoires',
];

function institutionRoleCodes(institution = null) {
  const type = String(institution?.institutionType ?? institution?.institution_type ?? '').trim();
  const kind = String(institution?.kind ?? '').trim();
  // Le `kind` technique fait foi pour les anciennes lignes dont le champ
  // institution_type a été ajouté plus tard avec une valeur par défaut.
  if (type === 'universite' || kind === 'universite') return UNIVERSITY_ROLE_CODES;
  if (type === 'groupe_mixte' || kind === 'mixte') {
    // Un groupe mixte garde sa direction commune et ajoute ses fonctions
    // académiques : les codes universitaires restent distincts des scolaires.
    return [...SCHOOL_ROLE_CODES, ...UNIVERSITY_ROLE_CODES.filter((code) => code !== 'recteur')];
  }
  return SCHOOL_ROLE_CODES;
}

/** Le rôle lisible par un humain, y compris pour les comptes historiques. */
export const staffRoleLabel = (code) => STAFF_ROLES[code]?.label ?? null;

/** Domaines accessibles à un rôle ; `['*']` signifie « tout ». */
export function staffModulesOf(code) {
  return STAFF_ROLES[code]?.modules ?? [];
}

/** Permissions d'écriture déléguées à un rôle. */
export function staffPermissionsOf(code) {
  return STAFF_ROLES[code]?.permissions ?? [];
}

/** Type de compte créé par un rôle (direction, enseignant ou personnel). */
export function staffAccountRoleOf(code) {
  return STAFF_ROLES[code]?.accountRole ?? 'staff';
}

/** Le compte possède-t-il un droit métier explicite ? */
export function userHasStaffPermission(user, permission) {
  if (user?.role === 'admin') return true;
  // Un compte enseignant créé depuis l'équipe conserve son type historique,
  // mais peut porter un rôle spécialisé et ses permissions explicites.
  if (!['staff', 'teacher'].includes(user?.role)) return false;
  const permissions = staffPermissionsOf(user.staffRole);
  return permissions.includes('*') || permissions.includes(permission);
}

/**
 * Domaines dont l'accès dépend d'un service activé par la plateforme.
 * Les autres domaines (élèves, classes, enseignants, admissions, équipe) sont
 * des fonctions de base et restent pilotés par le rôle.
 */
const DOMAIN_SERVICE = {
  attendance: 'presences', cards: 'presences',
  grades: 'notes',
  courses: 'cours_en_ligne',
  timetable: 'emploi_du_temps',
  library: 'bibliotheque',
  payments: 'paiements', finance: 'paiements',
  announcements: 'communication', messages: 'communication',
  canteen: 'cantine',
  residences: 'residences',
  analytics: 'analytique', export: 'analytique',
  university: 'universite',
};

/** Modules effectifs du personnel après intersection avec les services actifs. */
export function staffModulesForServices(staffRole, enabledServices) {
  const modules = staffModulesOf(staffRole);
  if (modules.includes('*')) return modules;
  return modules.filter((domain) => !DOMAIN_SERVICE[domain] || enabledServices.has(DOMAIN_SERVICE[domain]));
}

/** Ce compte de personnel a-t-il accès à ce domaine ? */
export function staffCanAccess(staffRole, module) {
  const modules = staffModulesOf(staffRole);
  return modules.includes('*') || modules.includes(module);
}

const LEGACY_TEACHER_MODULES = [
  'students', 'classes', 'attendance', 'grades', 'courses', 'timetable', 'library', 'announcements',
];

/** Domaine accessible à un compte; conserve le périmètre historique des enseignants sans fiche de poste. */
export function userCanAccessStaffModule(user, module) {
  if (user?.role === 'admin') return true;
  if (user?.role === 'staff') return staffCanAccess(user.staffRole, module);
  if (user?.role === 'teacher') {
    return user.staffRole
      ? staffCanAccess(user.staffRole, module)
      : LEGACY_TEACHER_MODULES.includes(module);
  }
  return false;
}

/** Catalogue de rôles adapté au type d'établissement. */
export function staffRoleCatalog(institution = null) {
  return institutionRoleCodes(institution).map((id) => {
    const meta = STAFF_ROLES[id];
    return {
      id,
      label: meta.label,
      description: meta.description,
      scope: meta.scope,
      modules: meta.modules,
      permissions: meta.permissions,
      accountRole: meta.accountRole,
    };
  });
}

/**
 * Préfixes d'API et domaine correspondant. `requireAuth` utilise ce tableau :
 * l'autorisation serveur reste effective même si l'interface est contournée.
 */
const MODULE_PREFIXES = {
  students: 'students',
  classes: 'classes',
  teachers: 'teachers',
  attendance: 'attendance',
  grades: 'grades',
  results: 'grades',
  // Signature des bulletins : même domaine que les notes qui les composent.
  'report-signatures': 'grades',
  courses: 'courses',
  learning: 'courses',
  schedules: 'timetable',
  library: 'library',
  payments: 'payments',
  finance: 'finance',
  admissions: 'admissions',
  announcements: 'announcements',
  messages: 'announcements',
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

/** Ressources accessibles à tout compte connecté; les données restent filtrées dans leurs routes. */
const ALWAYS_ALLOWED = new Set([
  'auth', 'dashboard', 'activity', 'meta', 'school', 'notifications', 'push', 'search', 'ai', 'modules',
  'support', 'public', 'health', 'diagnostics', 'subjects', 'menu', 'integrations',
  // Calendrier de l'établissement : le routeur limite la lecture à admin, enseignant, parent et personnel.
  'calendar',
  // Espace ministère : son garde (requireMinistry) contrôle chaque route.
  'ministry',
  // Carte du personnel : chaque route vérifie elle-même le compte (sa carte, ou direction/super-administration).
  'staff-cards',
]);

/** Module exigé pour un chemin d'API, ou null si la ressource est libre. */
export function moduleForPath(path) {
  const clean = String(path || '').replace(/^\/api\/?/, '').split(/[?#]/)[0].replace(/\/+$/, '');
  // Le portail équipe donne accès aux demandes de congé personnelles et au
  // calendrier, même aux rôles sans module Présences. Ses routes filtrent
  // explicitement les données personnelles et réservent le pointage aux rôles
  // autorisés ; les autres routes de présence restent soumises au module.
  if (clean === 'attendance/team' || clean.startsWith('attendance/team/')) return null;
  // Les scans/signatures de carte font partie du module Présences. Les routes
  // de dérogation imposent leur propre permission financière ou de pointage.
  if (clean === 'cards/scan' || /^cards\/[^/]+\/sign$/.test(clean)) return 'attendance';
  if (/^cards\/[^/]+\/access-override$/.test(clean)) return null;
  const [first] = clean.split('/');
  if (!first) return null;
  if (ALWAYS_ALLOWED.has(first)) return null;
  return MODULE_PREFIXES[first] ?? 'inconnu';
}
