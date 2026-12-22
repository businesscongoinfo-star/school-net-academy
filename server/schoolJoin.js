import { all, db, get, now, run } from './db.js';
import { assertTeamSeatAvailable } from './teamSeats.js';

/** Un compte en attente ne peut recevoir de session ni avant la confirmation du courriel ni avant l'approbation. */
export function isSchoolJoinEmailPending(user) {
  if (!user?.id || user.status !== 'a_confirmer') return false;
  return Boolean(get(`SELECT id FROM school_join_requests
    WHERE user_id=? AND status='en_attente' AND verified_at IS NULL`, user.id));
}

function attachParentByVerifiedEmail(user, request) {
  const matches = all(`SELECT id, guardian_user_id FROM students
    WHERE COALESCE(school_id,tenant_id)=? AND student_type='eleve' AND status='actif'
      AND lower(trim(COALESCE(guardian_email,'')))=lower(?)`, request.school_id, user.email);
  if (!matches.length || matches.some((student) => student.guardian_user_id && student.guardian_user_id !== user.id)) {
    return false;
  }
  const timestamp = now();
  run(`UPDATE students SET guardian_user_id=?,
      guardian_name=CASE WHEN trim(COALESCE(guardian_name,''))='' THEN ? ELSE guardian_name END,
      guardian_phone=CASE WHEN trim(COALESCE(guardian_phone,''))='' THEN ? ELSE guardian_phone END,
      updated_at=?
    WHERE id IN (${matches.map(() => '?').join(',')}) AND COALESCE(school_id,tenant_id)=?
      AND (guardian_user_id IS NULL OR guardian_user_id=?)`,
  user.id, user.name, user.phone ?? null, timestamp, ...matches.map((student) => student.id), request.school_id, user.id);
  return true;
}

function attachTeacherByVerifiedEmail(user, request) {
  const teacher = get(`SELECT id,user_id FROM teachers
    WHERE school_id=? AND lower(trim(email))=lower(?) AND status='actif'
    ORDER BY created_at LIMIT 1`, request.school_id, user.email);
  if (!teacher || (teacher.user_id && teacher.user_id !== user.id)) return false;
  try { assertTeamSeatAvailable(request.school_id); }
  catch { return false; }
  run('UPDATE teachers SET user_id=?,updated_at=? WHERE id=? AND (user_id IS NULL OR user_id=?)',
    user.id, now(), teacher.id, user.id);
  return true;
}

/**
 * Valide une demande de rattachement après consommation du code e-mail.
 * Une correspondance parentale repose uniquement sur l'adresse vérifiée et
 * la même école; un transfert déjà revendiqué n'est jamais fait automatiquement.
 */
export function confirmSchoolJoinEmail(userId) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const request = get(`SELECT r.*,t.name AS school_name FROM school_join_requests r
      JOIN tenants t ON t.id=r.school_id WHERE r.user_id=?`, userId);
    const user = get('SELECT id,email,name,phone,role,status,tenant_id,staff_role FROM users WHERE id=?', userId);
    if (!request || !user || request.status !== 'en_attente' || user.status !== 'a_confirmer') {
      db.exec('COMMIT');
      return null;
    }

    const timestamp = now();
    run('UPDATE school_join_requests SET verified_at=COALESCE(verified_at,?),updated_at=? WHERE id=?',
      timestamp, timestamp, request.id);
    const linked = request.requested_role === 'parent'
      ? attachParentByVerifiedEmail(user, request)
      : request.requested_role === 'teacher'
        ? attachTeacherByVerifiedEmail(user, request)
        : false;

    if (linked) {
      run(`UPDATE users SET status='actif',updated_at=?
        WHERE id=? AND tenant_id=? AND role=? AND status='a_confirmer'`,
      timestamp, user.id, request.school_id, request.requested_role);
      run(`UPDATE school_join_requests SET status='approuve',reviewed_by='auto-email',reviewed_at=?,
          review_note='Adresse confirmée et profil scolaire correspondant trouvé.',updated_at=?
        WHERE id=? AND status='en_attente'`, timestamp, timestamp, request.id);
    } else {
      run("UPDATE users SET status='en_attente',updated_at=? WHERE id=? AND status='a_confirmer'", timestamp, user.id);
    }
    db.exec('COMMIT');
    return {
      approved: linked,
      requestId: request.id,
      schoolId: request.school_id,
      schoolName: request.school_name,
      requestedRole: request.requested_role,
      userId: user.id,
    };
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
}

/** Détails privés d'une demande vérifiée, destinés uniquement à sa direction. */
export function schoolJoinRequestsFor(schoolId, requestedRoles) {
  if (!schoolId || !requestedRoles.length) return [];
  const placeholders = requestedRoles.map(() => '?').join(',');
  return all(`SELECT r.id,r.school_id AS schoolId,r.user_id AS userId,
      r.requested_role AS requestedRole,r.child_name AS childName,
      r.student_code AS studentCode,r.subject,r.requested_title AS requestedTitle,
      r.verified_at AS verifiedAt,r.created_at AS createdAt,
      u.name,u.email,u.phone
    FROM school_join_requests r JOIN users u ON u.id=r.user_id AND u.tenant_id=r.school_id
    WHERE r.school_id=? AND r.requested_role IN (${placeholders})
      AND r.status='en_attente' AND r.verified_at IS NOT NULL AND u.status='en_attente'
    ORDER BY r.created_at ASC`, schoolId, ...requestedRoles);
}
