import { all, get, now } from './db.js';
import { staffCanAccess } from './roles.js';

export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

export const badRequest = (message, details) => new HttpError(400, message, details);
export const notFound = (message = 'Ressource introuvable.') => new HttpError(404, message);
export const conflict = (message) => new HttpError(409, message);
export const forbidden = (message = "Action non autorisée pour votre profil.") => new HttpError(403, message);

export const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

export function parseBody(schema, body) {
  const result = schema.safeParse(body ?? {});
  if (!result.success) {
    const issue = result.error.issues[0];
    const field = issue?.path?.join('.');
    let message = issue?.message || 'Données invalides.';
    if (/^Invalid input/i.test(message)) {
      message = /undefined/i.test(message) ? 'Champ obligatoire manquant.' : 'Valeur invalide.';
    }
    throw badRequest(field ? `${field} : ${message}` : message, result.error.issues);
  }
  return result.data;
}

export const todayISO = () => new Date().toISOString().slice(0, 10);

export function termNow(date = new Date()) {
  const month = date.getMonth();
  if (month >= 8) return 'Trimestre 1';
  if (month <= 2) return 'Trimestre 2';
  return 'Trimestre 3';
}

/** École de rattachement de l'utilisateur (null pour un agent plateforme). */
export const schoolIdOf = (user) => user?.schoolId ?? user?.tenantId ?? null;

/**
 * Clause SQL de cloisonnement par établissement.
 *
 * - agent de la plateforme (super administration) : accès support explicite (`1 = 1`) ;
 * - utilisateur rattaché à une école : `alias.school_id = ?` ;
 * - utilisateur sans école : aucune ligne (`1 = 0`), par sécurité.
 *
 * Les lignes historiques sans `school_id` restent visibles pour l'école par défaut
 * uniquement, via la migration `backfillSchools` qui les rattache au démarrage.
 */
export function schoolScope(user, alias = 's') {
  const id = schoolIdOf(user);
  if (id) return { sql: `${alias}.school_id = ?`, params: [id] };
  if (user?.platformRole) return { sql: '1 = 1', params: [] };
  return { sql: '1 = 0', params: [] };
}

/** Exige un utilisateur rattaché à une école (hors agents plateforme). */
export function requireSchool(user) {
  const id = schoolIdOf(user);
  if (id) return id;
  if (user?.platformRole) return null;
  throw forbidden("Votre compte n'est rattaché à aucun établissement.");
}

export function parentScope(user, alias = 's') {
  if (user?.role === 'parent' && user.id) return { sql: `${alias}.guardian_user_id = ?`, params: [user.id] };
  // Un nouveau rôle ne doit jamais hériter implicitement de la visibilité
  // direction. Son périmètre doit être conçu et validé explicitement.
  if (['admin', 'teacher', 'staff'].includes(user?.role)) return { sql: '1 = 1', params: [] };
  return { sql: '1 = 0', params: [] };
}

export function ensureStudentAccess(user, studentId) {
  const scope = parentScope(user);
  const row = get(`SELECT s.id FROM students s WHERE s.id = ? AND ${scope.sql}`, studentId, ...scope.params);
  if (!row) throw notFound('Élève introuvable.');
  return row;
}

/** Crée une référence lisible et unique pour une ressource. */
export function makeReference(prefix, table, column = 'reference') {
  const year = new Date().getFullYear();
  const row = get(`SELECT COUNT(*) AS c FROM ${table}`);
  let n = (row?.c ?? 0) + 1;
  let ref = `${prefix}-${year}-${String(n).padStart(3, '0')}`;
  while (get(`SELECT 1 AS x FROM ${table} WHERE ${column} = ?`, ref)) {
    n += 1;
    ref = `${prefix}-${year}-${String(n).padStart(3, '0')}`;
  }
  return ref;
}

function teacherIdForActivity(user) {
  const school = schoolScope(user, 't');
  return get(`SELECT t.id FROM teachers t WHERE t.user_id = ? AND ${school.sql} LIMIT 1`,
    user.id, ...school.params)?.id
    ?? get(`SELECT t.id FROM teachers t WHERE lower(t.email) = lower(?) AND ${school.sql}
             ORDER BY CASE WHEN t.status = 'actif' THEN 0 ELSE 1 END, t.created_at LIMIT 1`,
    user.email, ...school.params)?.id
    ?? get(`SELECT t.id FROM teachers t WHERE lower(trim(t.first_name || ' ' || t.last_name)) = lower(trim(?))
             AND ${school.sql} ORDER BY CASE WHEN t.status = 'actif' THEN 0 ELSE 1 END, t.created_at LIMIT 1`,
    user.name ?? '', ...school.params)?.id
    ?? null;
}

/** Fil d'activité récent, limité aux rôles et services réellement accessibles. */
export function recentActivity(limit = 8, user = null, enabledModules = null) {
  if (!user || (user.platformRole && !schoolIdOf(user))) return [];
  const isParent = user.role === 'parent';
  const isAdmin = user.role === 'admin';
  const isStaff = user.role === 'staff';
  const isTeacher = user.role === 'teacher';
  const hasService = (code) => !enabledModules || enabledModules.has(code);
  const staffRole = user.staffRole ?? (isTeacher ? 'enseignant' : null);
  const staffHas = (domain) => Boolean(staffRole && staffCanAccess(staffRole, domain));
  const canSeePayments = hasService('paiements')
    && (isAdmin || isParent || (isStaff && (staffHas('payments') || staffHas('finance'))));
  const canSeeAdmissions = isAdmin || (isStaff && staffHas('admissions'));
  const canSeeStudents = isAdmin || (isStaff && staffHas('students'));
  const canSeeCourses = hasService('cours_en_ligne')
    && (isAdmin || (isStaff && staffHas('courses')) || (isTeacher && staffHas('courses')));
  const teacherId = isTeacher && canSeeCourses ? teacherIdForActivity(user) : null;
  const parts = [];
  const params = [];

  if (canSeePayments) {
    const pay = schoolScope(user, 's');
    parts.push(`SELECT 'payment' AS kind, p.id AS id, p.created_at AS created_at, p.created_at AS occurred_at,
            s.first_name || ' ' || s.last_name AS subject,
            'Paiement de ' || printf('%,d', p.amount) || ' FCFA — ' || p.type AS detail,
            p.status AS status, p.amount AS amount, p.type AS detail_type, NULL AS detail_level
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE ${pay.sql}${isParent ? ' AND s.guardian_user_id = ?' : ''}`);
    params.push(...pay.params, ...(isParent ? [user.id] : []));
  }

  if (!isParent && canSeeAdmissions) {
    const adm = schoolScope(user, 'a');
    parts.push(`SELECT 'admission' AS kind, a.id AS id, a.created_at AS created_at, a.submitted_at AS occurred_at,
            a.student_name AS subject, 'Demande d''inscription en ' || a.level AS detail, a.status AS status,
            NULL AS amount, NULL AS detail_type, a.level AS detail_level
       FROM admissions a
      WHERE ${adm.sql}`);
    params.push(...adm.params);
  }

  if (!isParent && canSeeStudents) {
    const stu = schoolScope(user, 's');
    parts.push(`SELECT 'student' AS kind, s.id AS id, s.created_at AS created_at, s.enrolled_at AS occurred_at,
            s.first_name || ' ' || s.last_name AS subject, 'Nouvelle inscription élève' AS detail, s.status AS status,
            NULL AS amount, NULL AS detail_type, NULL AS detail_level
       FROM students s
      WHERE ${stu.sql}`);
    params.push(...stu.params);
  }

  if (!isParent && canSeeCourses && (!isTeacher || teacherId)) {
    const crs = schoolScope(user, 'c');
    parts.push(`SELECT 'course' AS kind, c.id AS id, c.created_at AS created_at, c.updated_at AS occurred_at,
            c.title AS subject, 'Cours ' || CASE c.status WHEN 'publie' THEN 'publié' ELSE c.status END AS detail,
            c.status AS status, NULL AS amount, NULL AS detail_type, NULL AS detail_level
       FROM courses c
      WHERE ${crs.sql}${isTeacher ? ' AND c.teacher_id = ?' : ''}`);
    params.push(...crs.params, ...(isTeacher ? [teacherId] : []));
  }

  if (!parts.length) return [];
  const rows = all(`${parts.join(' UNION ALL ')} ORDER BY created_at DESC LIMIT ?`, ...params, limit);
  return rows.map((r) => ({ ...r, occurred_at: r.occurred_at || r.created_at, at: r.occurred_at || r.created_at }));
}

export function stamp() {
  const ts = now();
  return { createdAt: ts, updatedAt: ts };
}
