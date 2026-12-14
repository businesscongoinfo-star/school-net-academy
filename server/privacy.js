/**
 * Cloisonnement des données côté serveur.
 *
 * Le masquage visuel ne suffit pas : une requête directe sur l'API ne doit pas
 * rapporter d'informations qu'un profil n'a pas le droit de consulter. On
 * applique donc la même matrice de droits que l'interface, côté serveur, sur
 * les enregistrements renvoyés.
 *
 * Référence : web/src/lib/permissions.ts (même découpage par familles de données).
 */

/** Champs retirés aux enseignants : état civil, coordonnées, finances, notes internes. */
export const TEACHER_HIDDEN_STUDENT = [
  'guardianName', 'guardianPhone', 'guardianEmail', 'guardianUserId', 'studentEmail',
  // La fiche individuelle utilise s.* et renvoie les noms SQL snake_case.
  'guardian_name', 'guardian_phone', 'guardian_email', 'guardian_user_id', 'student_email', 'birth_date',
  'address', 'birthDate', 'notes',
  'tuitionFee', 'programFee', 'paidTotal', 'outstanding', 'annualFee',
];

export const TEACHER_HIDDEN_CARD = [
  'guardianName', 'guardianPhone', 'birthDate', 'age',
];

/** Familles de données masquées, pour que l'interface puisse l'expliquer. */
export const TEACHER_RESTRICTED_SCOPES = ['personal', 'contact', 'guardian', 'finance', 'health'];

const isTeacher = (user) => user?.role === 'teacher';

export function redactStudent(user, student) {
  if (!student) return student;
  const out = { ...student };
  // L'adresse personnelle de l'étudiant n'est jamais une donnée familiale.
  if (user?.role !== 'admin' && !isTeacher(user)) {
    delete out.studentEmail;
    delete out.student_email;
  }
  if (!isTeacher(user)) return out;
  for (const field of TEACHER_HIDDEN_STUDENT) {
    if (field in out) out[field] = null;
  }
  out.restrictedFields = TEACHER_HIDDEN_STUDENT;
  out.restrictedScopes = TEACHER_RESTRICTED_SCOPES;
  return out;
}

export function redactCard(user, card) {
  if (!card || !isTeacher(user)) return card;
  const out = { ...card };
  for (const field of TEACHER_HIDDEN_CARD) {
    if (field in out) out[field] = null;
  }
  out.restrictedScopes = TEACHER_RESTRICTED_SCOPES;
  return out;
}

export function redactList(user, items, redactor) {
  if (!Array.isArray(items)) return items;
  return items.map((item) => redactor(user, item));
}
