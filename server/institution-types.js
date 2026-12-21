/** Des catégories descriptives, séparées du `kind` technique (ecole/universite/mixte). */
export const INSTITUTION_TYPE_OPTIONS = Object.freeze([
  { id: 'creche', label: 'Crèche' },
  { id: 'garderie', label: 'Garderie' },
  { id: 'ecole', label: 'École' },
  { id: 'college', label: 'Collège' },
  { id: 'lycee', label: 'Lycée' },
  { id: 'universite', label: 'Université' },
  { id: 'institut', label: 'Institut' },
  { id: 'centre_formation', label: 'Centre de formation' },
  { id: 'groupe_mixte', label: 'Groupe mixte' },
]);

export const INSTITUTION_TYPE_IDS = Object.freeze(INSTITUTION_TYPE_OPTIONS.map(({ id }) => id));
export const INSTITUTION_TYPE_LABELS = Object.freeze(
  Object.fromEntries(INSTITUTION_TYPE_OPTIONS.map(({ id, label }) => [id, label])),
);

/** Types dont le parcours principal s'organise autour d'étudiants/apprenants. */
export const STUDENT_PROFILE_TYPE_IDS = Object.freeze([
  'universite', 'institut', 'centre_formation', 'groupe_mixte',
]);

export const HIGHER_EDUCATION_TYPE_IDS = Object.freeze([
  'universite', 'institut', 'centre_formation',
]);

/** Les établissements supérieurs définissent eux-mêmes leurs matières et niveaux. */
export function isHigherEducationInstitution(institution) {
  if (!institution) return false;
  const kind = String(institution.kind ?? '').trim();
  const type = normalizeInstitutionType(institution.institution_type ?? institution.institutionType, kind);
  return kind === 'universite' || HIGHER_EDUCATION_TYPE_IDS.includes(type);
}

/** Expression SQL commune aux portails et invitations d'étudiants. */
export const STUDENT_PROFILE_TENANT_SQL = "(t.kind IN ('universite','mixte') OR t.institution_type IN ('universite','institut','centre_formation','groupe_mixte'))";

const DEFAULT_BY_KIND = Object.freeze({
  ecole: 'ecole',
  universite: 'universite',
  mixte: 'groupe_mixte',
});
const validTypes = new Set(INSTITUTION_TYPE_IDS);

/** Compatibilité des clients antérieurs qui ne transmettaient que `kind`. */
export function normalizeInstitutionType(value, kind = 'ecole') {
  const candidate = String(value ?? '').trim();
  if (validTypes.has(candidate)) return candidate;
  return DEFAULT_BY_KIND[kind] ?? 'ecole';
}

export function institutionTypeLabel(value) {
  return INSTITUTION_TYPE_LABELS[normalizeInstitutionType(value)];
}

/** `kind` garde sa valeur technique; le type descriptif ouvre les parcours adaptés. */
export function supportsStudentProfiles(tenant) {
  if (!tenant) return false;
  const kind = String(tenant.kind ?? '').trim();
  const type = normalizeInstitutionType(tenant.institution_type ?? tenant.institutionType, kind);
  return ['universite', 'mixte'].includes(kind) || STUDENT_PROFILE_TYPE_IDS.includes(type);
}
