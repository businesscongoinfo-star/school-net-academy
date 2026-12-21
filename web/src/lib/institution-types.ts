export const INSTITUTION_TYPE_OPTIONS = [
  { id: 'creche', label: 'Crèche' },
  { id: 'garderie', label: 'Garderie' },
  { id: 'ecole', label: 'École' },
  { id: 'college', label: 'Collège' },
  { id: 'lycee', label: 'Lycée' },
  { id: 'universite', label: 'Université' },
  { id: 'institut', label: 'Institut' },
  { id: 'centre_formation', label: 'Centre de formation' },
  { id: 'groupe_mixte', label: 'Groupe mixte' },
] as const;

export type InstitutionType = typeof INSTITUTION_TYPE_OPTIONS[number]['id'];
export type InstitutionKind = 'ecole' | 'universite' | 'mixte';
export type InstitutionDashboardMode = 'early_childhood' | 'school' | 'university' | 'institute' | 'training' | 'mixed';

export const HIGHER_EDUCATION_INSTITUTION_TYPES = Object.freeze([
  'universite', 'institut', 'centre_formation',
] as const);

export function isHigherEducationInstitutionType(value?: string | null): boolean {
  return HIGHER_EDUCATION_INSTITUTION_TYPES.includes(value as typeof HIGHER_EDUCATION_INSTITUTION_TYPES[number]);
}

export const DEFAULT_INSTITUTION_TYPE_BY_KIND: Record<InstitutionKind, InstitutionType> = {
  ecole: 'ecole',
  universite: 'universite',
  mixte: 'groupe_mixte',
};

export function institutionTypeLabel(value?: string | null): string {
  return INSTITUTION_TYPE_OPTIONS.find((option) => option.id === value)?.label ?? 'École';
}

/**
 * Le type descriptif pilote la vue métier. `kind` reste le drapeau technique
 * historique et ne remplace jamais la catégorie choisie par l'établissement.
 */
export function institutionDashboardMode(
  institutionType?: string | null,
  kind?: string | null,
): InstitutionDashboardMode {
  const value = String(institutionType ?? '').trim();
  if (value === 'creche' || value === 'garderie') return 'early_childhood';
  if (value === 'universite') return 'university';
  if (value === 'institut') return 'institute';
  if (value === 'centre_formation') return 'training';
  if (value === 'groupe_mixte') return 'mixed';
  if (['ecole', 'college', 'lycee'].includes(value)) return 'school';

  // Compatibilité avec les sessions anciennes qui n'avaient pas institutionType.
  if (kind === 'universite') return 'university';
  if (kind === 'mixte') return 'mixed';
  return 'school';
}

export function isAcademicDashboardMode(mode: InstitutionDashboardMode): boolean {
  return mode === 'university' || mode === 'institute' || mode === 'training';
}

export function isHigherEducationMode(mode: InstitutionDashboardMode): boolean {
  return mode === 'university' || mode === 'institute';
}

const HIGHER_EDUCATION_ROUTES = new Set([
  '/app/facultes', '/app/filieres', '/app/unites', '/app/bibliotheque', '/app/residences',
]);
const EARLY_CHILDHOOD_HIDDEN_ROUTES = new Set([
  ...HIGHER_EDUCATION_ROUTES, '/app/resultats', '/app/tuteur',
]);
const TRAINING_HIDDEN_ROUTES = new Set([
  '/app/facultes', '/app/bibliotheque', '/app/residences', '/app/cartes',
]);

/** Les éléments masqués du menu ne sont pas des permissions serveur. */
export function institutionRouteVisible(mode: InstitutionDashboardMode, href: string): boolean {
  const pathname = href.split(/[?#]/, 1)[0].replace(/\/$/, '') || '/';
  if (mode === 'mixed') return true;
  if (['school', 'early_childhood'].includes(mode) && HIGHER_EDUCATION_ROUTES.has(pathname)) return false;
  if (mode === 'early_childhood' && EARLY_CHILDHOOD_HIDDEN_ROUTES.has(pathname)) return false;
  if (mode === 'training' && TRAINING_HIDDEN_ROUTES.has(pathname)) return false;
  return true;
}

/** Vocabulaire d'interface selon les personnes et activités de l'établissement. */
export function institutionNavigationLabel(mode: InstitutionDashboardMode, source: string): string {
  const common: Record<string, string> = {
    'Tableau de bord': 'Tableau de bord',
  };
  const labels: Partial<Record<InstitutionDashboardMode, Record<string, string>>> = {
    early_childhood: {
      Scolarité: 'Accueil & enfants', Élèves: 'Enfants', 'Élèves actifs': 'Enfants accueillis',
      Classes: "Groupes d'accueil", Présences: 'Présences & départs', Inscriptions: 'Demandes des familles',
      Enseignants: 'Éducateurs', Résultats: 'Développement', Notes: 'Observations',
      'Mes enfants': 'Mes enfants', Enfants: 'Enfants', 'Paiements avancés': 'Frais & cantine',
      Paiements: 'Frais & cantine', Cantine: 'Repas & cantine', Pédagogie: 'Activités',
    },
    university: {
      Scolarité: 'Vie académique', Élèves: 'Étudiants', 'Élèves actifs': 'Étudiants actifs',
      Classes: 'Groupes', 'Cartes scolaires': 'Cartes étudiantes', Filières: 'Filières & diplômes',
      Résultats: 'Résultats académiques', Notes: 'Notes académiques', 'Mes enfants': 'Mes étudiants', Enfants: 'Étudiants',
      'Paiements avancés': 'Frais académiques', Paiements: 'Frais académiques', Université: 'Université', Pédagogie: 'Enseignement',
    },
    institute: {
      Scolarité: 'Vie académique', Élèves: 'Étudiants', 'Élèves actifs': 'Étudiants actifs',
      Classes: 'Groupes', 'Cartes scolaires': 'Cartes étudiantes', Filières: 'Programmes',
      Résultats: 'Évaluations & résultats', Notes: 'Résultats académiques', 'Mes enfants': 'Mes étudiants', Enfants: 'Étudiants',
      'Paiements avancés': 'Frais de formation', Paiements: 'Frais de formation', Université: 'Institut', Pédagogie: 'Enseignement',
    },
    training: {
      Scolarité: 'Formation', Élèves: 'Apprenants', 'Élèves actifs': 'Apprenants actifs',
      Classes: 'Groupes', Filières: 'Programmes de formation', Résultats: 'Évaluations', Notes: 'Évaluations',
      'Mes enfants': 'Mes apprenants', Enfants: 'Apprenants',
      'Paiements avancés': 'Frais de formation', Paiements: 'Frais de formation',
      Université: 'Programmes & parcours', Pédagogie: 'Formation en ligne',
    },
    mixed: {
      Scolarité: 'Scolarité & campus', Élèves: 'Élèves & étudiants',
      'Élèves actifs': 'Élèves & étudiants actifs', Classes: 'Classes & cohortes',
      Filières: 'Filières & programmes', 'Mes enfants': 'Mes enfants & étudiants', Enfants: 'Enfants & étudiants',
      Notes: 'Résultats scolaires & universitaires', Université: 'Université',
    },
  };
  return labels[mode]?.[source] ?? common[source] ?? source;
}

export function institutionSectionLabel(mode: InstitutionDashboardMode, source: string): string {
  if (source === 'Université') return institutionNavigationLabel(mode, source);
  if (source === 'Scolarité') return institutionNavigationLabel(mode, source);
  if (source === 'Pédagogie') return institutionNavigationLabel(mode, source);
  return source;
}
