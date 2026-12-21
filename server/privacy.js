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

export function redactStudent(user, student, permissions = {}) {
  if (!student) return student;
  const out = { ...student };
  const isAdmin = user?.role === 'admin';
  const isParent = user?.role === 'parent';
  const canViewPersonal = permissions.canViewPersonal ?? (isAdmin || isParent);
  const canViewContacts = permissions.canViewContacts ?? (isAdmin || isParent);
  const canViewHealth = permissions.canViewHealth ?? (isAdmin || isParent);
  const canViewFinance = permissions.canViewFinance ?? (isAdmin || isParent);
  const canViewGrades = permissions.canViewGrades ?? (isAdmin || isParent || isTeacher(user));
  const restrictedFields = new Set();
  const redact = (fields) => {
    for (const field of fields) {
      if (field in out) {
        out[field] = null;
        restrictedFields.add(field);
      }
    }
  };

  if (!canViewPersonal) redact(['gender', 'birthDate', 'birth_date', 'address']);
  if (!canViewContacts) redact([
    'guardianName', 'guardianPhone', 'guardianEmail', 'guardianUserId',
    'guardian_name', 'guardian_phone', 'guardian_email', 'guardian_user_id',
  ]);
  if (!canViewHealth) redact(['notes']);
  if (!canViewFinance) redact(['tuitionFee', 'programFee', 'paidTotal', 'outstanding', 'annualFee']);
  if (!canViewGrades) redact(['average']);

  // L'adresse personnelle de l'étudiant n'est jamais une donnée familiale.
  if (!isAdmin) {
    delete out.studentEmail;
    delete out.student_email;
  }
  if (isTeacher(user)) {
    for (const field of TEACHER_HIDDEN_STUDENT) {
      if (field in out) {
        out[field] = null;
        restrictedFields.add(field);
      }
    }
    out.restrictedFields = TEACHER_HIDDEN_STUDENT;
  }
  if (restrictedFields.size) {
    out.restrictedScopes = [...new Set([
      ...(!canViewPersonal ? ['personal'] : []),
      ...(!canViewContacts ? ['contact', 'guardian'] : []),
      ...(!canViewHealth ? ['health'] : []),
      ...(!canViewFinance ? ['finance'] : []),
      ...(!canViewGrades ? ['academics'] : []),
    ])];
  }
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
