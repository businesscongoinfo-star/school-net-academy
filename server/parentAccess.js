import crypto from 'node:crypto';
import { get, now, run, uid } from './db.js';
import { hashPassword, revokeAllSessions } from './auth.js';
import { issueAccessLink, deliverAccessLink } from './access-links.js';
import { publicAppUrl } from './env.js';

/**
 * Accès des familles à l'espace parent.
 *
 * Un nouveau parent reçoit un lien personnel à usage unique et valable 72 h,
 * jamais un mot de passe provisoire. La famille choisit elle-même son secret.
 */
const LOGIN_PATH = '/connexion';
const AVATAR_COLORS = ['#0f766e', '#1d4ed8', '#b45309', '#7e22ce', '#be123c', '#0369a1', '#4d7c0f'];

export const loginUrl = () => `${publicAppUrl()}${LOGIN_PATH}`;

function deliveryStatus(result) {
  return result?.status ? {
    status: result.status,
    provider: result.provider ?? null,
    error: result.error ?? null,
  } : null;
}

/**
 * Crée ou retrouve le compte parent d'un élève, puis le rattache à la fiche.
 * Un nouveau compte et une réinitialisation reçoivent un nouveau lien sécurisé.
 */
export function ensureParentAccess(studentId, { resetPassword = false, actorId = null } = {}) {
  const student = get(
    `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName,
            s.guardian_name AS guardianName, s.guardian_email AS guardianEmail,
            s.guardian_phone AS guardianPhone, s.guardian_user_id AS guardianUserId,
            COALESCE(s.school_id, s.tenant_id) AS schoolId,
            t.name AS schoolName
       FROM students s
       LEFT JOIN tenants t ON t.id = COALESCE(s.school_id, s.tenant_id)
      WHERE s.id = ?`,
    studentId,
  );
  if (!student || !student.schoolId || !get('SELECT id FROM tenants WHERE id = ?', student.schoolId)) return null;

  const email = String(student.guardianEmail ?? '').trim().toLowerCase();
  const valid = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email);
  if (!valid) return { status: 'no-email', student };

  const name = (student.guardianName || `${student.firstName} parent`).trim();
  let user = student.guardianUserId ? get('SELECT * FROM users WHERE id = ?', student.guardianUserId) : null;
  if (!user) user = get('SELECT * FROM users WHERE lower(email) = ?', email);

  if (user && user.role !== 'parent') return { status: 'other-role', user, student };
  if (user && String(user.tenant_id ?? '') !== String(student.schoolId ?? '')) return { status: 'other-school', student };
  if (user && String(user.email ?? '').trim().toLowerCase() !== email) return { status: 'other-role', student };
  if (resetPassword && user && user.status === 'suspendu') {
    return { status: 'suspended', user, student, message: 'Réactivez le compte parent avant de générer un nouveau lien.' };
  }

  let created = false;
  let reset = false;
  if (!user) {
    const id = uid('usr');
    const ts = now();
    // Le secret n'est jamais communiqué ni persisté en clair. Seul le lien
    // délivré à la famille peut le remplacer.
    const inaccessiblePassword = crypto.randomBytes(48).toString('hex');
    run(
      `INSERT INTO users (id, email, password_hash, name, role, phone, avatar_color,
                          tenant_id, created_at, updated_at, status, created_by, must_change_password)
       VALUES (?, ?, ?, ?, 'parent', ?, ?, ?, ?, ?, 'actif', ?, 1)`,
      id, email, hashPassword(inaccessiblePassword), name, student.guardianPhone || null,
      AVATAR_COLORS[crypto.randomInt(AVATAR_COLORS.length)],
      student.schoolId ?? null, ts, ts, actorId,
    );
    user = get('SELECT * FROM users WHERE id = ?', id);
    created = true;
  } else if (resetPassword) {
    const inaccessiblePassword = crypto.randomBytes(48).toString('hex');
    run('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?',
      hashPassword(inaccessiblePassword), now(), user.id);
    revokeAllSessions(user.id);
    user = get('SELECT * FROM users WHERE id = ?', user.id);
    reset = true;
  }

  if (student.guardianUserId !== user.id) {
    run('UPDATE students SET guardian_user_id = ?, updated_at = ? WHERE id = ?', user.id, now(), student.id);
  }
  run(
    `UPDATE students SET guardian_user_id = ?, updated_at = ?
      WHERE lower(trim(guardian_email)) = ?
        AND COALESCE(school_id, tenant_id) = ?
        AND (guardian_user_id IS NULL OR guardian_user_id = '' OR guardian_user_id = ?)`,
    user.id, now(), email, student.schoolId ?? null, user.id,
  );

  const accessLink = created || reset
    ? issueAccessLink({ userId: user.id, tenantId: student.schoolId, createdBy: actorId, kind: 'parent' })
    : null;
  return {
    status: created ? 'created' : reset ? 'reset' : 'existing',
    user: { id: user.id, email: user.email, name: user.name, phone: user.phone ?? null, role: user.role },
    student,
    accessLink,
    credentials: null,
  };
}

/** E-mail d'accès parent contenant uniquement le lien de choix de mot de passe. */
export async function emailParentCredentials(access, studentName) {
  if (!access?.accessLink || !access?.user?.email) return null;
  const result = await deliverAccessLink({
    accessLink: access.accessLink,
    toEmail: access.user.email,
    tenantId: access.student?.schoolId ?? null,
    studentId: access.student?.id ?? null,
    name: access.user.name,
    schoolName: access.student?.schoolName ?? 'votre établissement',
    roleLabel: `parent${studentName ? ` de ${studentName}` : ''}`,
    loginIdentifier: access.user.email,
    recipientType: 'parent',
    kind: 'acces-parent',
  });
  return deliveryStatus(result.emailDelivery);
}

/** SMS d'accès parent contenant le lien, jamais un mot de passe. */
export async function smsParentCredentials(access) {
  if (!access?.accessLink) return null;
  const phone = String(access.student?.guardianPhone || access.user?.phone || '').trim();
  if (!phone) return { status: 'non_envoye', provider: null, error: 'Aucun numéro de téléphone parent n’est renseigné.' };
  const result = await deliverAccessLink({
    accessLink: access.accessLink,
    toPhone: phone,
    tenantId: access.student?.schoolId ?? null,
    studentId: access.student?.id ?? null,
    name: access.user?.name,
    schoolName: access.student?.schoolName ?? 'votre établissement',
    roleLabel: 'parent',
    loginIdentifier: access.user?.email,
    recipientType: 'parent',
  });
  return deliveryStatus(result.smsDelivery);
}

/** Résumé sans mot de passe, destiné à l'interface de la direction. */
export function parentAccessSummary(access, emailDelivery = null, smsDelivery = null) {
  if (!access) return null;
  return {
    status: access.status,
    email: access.user?.email ?? access.student?.guardianEmail ?? null,
    name: access.user?.name ?? access.student?.guardianName ?? null,
    accessLink: access.accessLink ? { ...access.accessLink } : null,
    credentials: null,
    loginUrl: loginUrl(),
    emailDelivery: emailDelivery ? {
      status: emailDelivery.status,
      provider: emailDelivery.provider ?? null,
      error: emailDelivery.error ?? null,
    } : null,
    smsDelivery: smsDelivery ? {
      status: smsDelivery.status,
      provider: smsDelivery.provider ?? null,
      error: smsDelivery.error ?? null,
    } : null,
    message: access.message ?? (access.status === 'created'
      ? 'Le compte parent a été créé. La famille choisit son mot de passe depuis le lien sécurisé.'
      : access.status === 'reset'
        ? 'Un nouveau lien a été créé. Le mot de passe précédent ne permet plus de se connecter.'
        : access.status === 'existing'
          ? 'Le compte parent existant a été conservé. Son mot de passe n’a pas été modifié.'
          : access.status === 'no-email'
            ? 'Aucun e-mail valide n’est renseigné pour le tuteur.'
            : access.status === 'other-role'
              ? 'Cette adresse appartient déjà à un autre rôle.'
              : access.status === 'other-school'
                ? 'Cette adresse est déjà rattachée à un autre établissement.'
                : null),
  };
}
