import crypto from 'node:crypto';
import { get, now, run, uid } from './db.js';
import { hashPassword, revokeAllSessions } from './auth.js';
import { sendMail, welcomeEmail } from './mailer.js';
import { sendSms } from './platform.js';
import { publicAppUrl } from './env.js';

/**
 * Accès des familles à l'espace parent.
 *
 * Une école qui inscrit un élève ne devrait jamais avoir à créer un compte « à
 * la main » pour les parents : la fiche élève contient déjà le nom, le
 * téléphone et l'e-mail du tuteur. À l'enregistrement, le compte parent est
 * donc créé automatiquement (ou rattaché s'il existe déjà), avec un mot de passe
 * provisoire communiqué à la direction et envoyé au tuteur par e-mail et SMS.
 *
 * Règles de sécurité :
 *   · un mot de passe existant n'est **jamais** écrasé sans demande explicite ;
 *   · une adresse déjà utilisée par un autre type de compte n'est pas détournée ;
 *   · le rattachement se limite à la famille : même école, même adresse.
 */

const LOGIN_PATH = '/connexion';
const AVATAR_COLORS = ['#0f766e', '#1d4ed8', '#b45309', '#7e22ce', '#be123c', '#0369a1', '#4d7c0f'];

export const loginUrl = () => {
  const base = publicAppUrl();
  return `${base}${LOGIN_PATH}`;
};

/** Mot de passe provisoire lisible par téléphone : « sna-3f9a2c7d ». */
export function temporaryParentPassword() {
  return `sna-${crypto.randomBytes(4).toString('hex')}`;
}

/**
 * Crée ou retrouve le compte parent d'un élève, puis le rattache à la fiche.
 *
 * @returns null si l'élève n'existe pas ; sinon
 *   { status: 'created' | 'linked' | 'existing' | 'no-email' | 'other-role',
 *     credentials?, user?, student? }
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

  // 1. Compte déjà rattaché à cette fiche.
  let user = student.guardianUserId ? get('SELECT * FROM users WHERE id = ?', student.guardianUserId) : null;

  // 2. Compte existant portant la même adresse (famille déjà inscrite).
  if (!user) user = get('SELECT * FROM users WHERE lower(email) = ?', email);

  if (user && user.role !== 'parent') {
    // Un enseignant ou un membre du personnel ne devient pas « parent » par
    // surprise : on signale le conflit à la direction.
    return { status: 'other-role', user, student };
  }

  // Une école ne peut jamais réinitialiser un compte d'une autre école.
  if (user && String(user.tenant_id ?? '') !== String(student.schoolId ?? '')) {
    return { status: 'other-school', student };
  }
  if (user && String(user.email ?? '').trim().toLowerCase() !== email) {
    return { status: 'other-role', student };
  }

  let credentials = null;
  let created = false;

  if (!user) {
    const password = temporaryParentPassword();
    const id = uid('usr');
    const ts = now();
    run(
      `INSERT INTO users (id, email, password_hash, name, role, phone, avatar_color,
                          tenant_id, created_at, updated_at, status, created_by, must_change_password)
       VALUES (?, ?, ?, ?, 'parent', ?, ?, ?, ?, ?, 'actif', ?, 1)`,
      id, email, hashPassword(password), name, student.guardianPhone || null,
      AVATAR_COLORS[crypto.randomInt(AVATAR_COLORS.length)],
      student.schoolId ?? null, ts, ts, actorId,
    );
    user = get('SELECT * FROM users WHERE id = ?', id);
    created = true;
    credentials = { email, password, name, mustChange: true, loginUrl: loginUrl() };
  } else if (resetPassword) {
    const password = temporaryParentPassword();
    run('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?', hashPassword(password), now(), user.id);
    revokeAllSessions(user.id);
    credentials = { email: user.email, password, name: user.name, mustChange: true, loginUrl: loginUrl() };
  }

  // Rattachement de la fiche élève (et des frères/sœurs déjà saisis avec la
  // même adresse dans la même école : un seul compte pour toute la famille).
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

  return {
    status: created ? 'created' : credentials ? 'reset' : 'existing',
    user: { id: user.id, email: user.email, name: user.name, phone: user.phone ?? null, role: user.role },
    student,
    credentials,
  };
}

/**
 * Envoie les identifiants au tuteur (jamais bloquant : une panne d'e-mail ne
 * doit pas faire échouer une inscription — les identifiants restent affichés
 * dans l'application).
 */
export async function emailParentCredentials(access, studentName) {
  if (!access?.credentials) return null;
  const { email, password, name } = access.credentials;
  const tenantName = access.student?.schoolName || 'votre établissement';
  const message = welcomeEmail({
    name,
    tenantName,
    email,
    temporaryPassword: password,
    loginUrl: LOGIN_PATH,
  });
  const subject = `${message.subject} — dossier de ${studentName}`;
  try {
    const result = await sendMail({
      to: email,
      kind: 'acces-parent',
      subject,
      html: message.html,
      tenantId: access.student?.schoolId ?? null,
      studentId: access.student?.id ?? null,
      // Le mot de passe provisoire ne doit jamais être gardé dans la boîte
      // d'envoi ou une sauvegarde. En cas d'échec, l'interface remet les
      // identifiants à l'administrateur une seule fois pour un partage manuel.
      sensitive: true,
    });
    return { status: result.status, provider: result.provider ?? null, error: result.error ?? null };
  } catch (error) {
    return { status: 'echec', provider: null, error: String(error?.message ?? error).slice(0, 300) };
  }
}

/** Envoie les identifiants par SMS sans les conserver en clair dans le journal. */
export async function smsParentCredentials(access) {
  if (!access?.credentials) return null;
  const phone = String(access.student?.guardianPhone || access.user?.phone || '').trim();
  if (!phone) {
    return { status: 'non_envoye', provider: null, error: 'Aucun numéro de téléphone parent n’est renseigné.' };
  }
  const { email, password } = access.credentials;
  const body = [
    'School Net Academy — Accès parent',
    `Identifiant : ${email}`,
    `Mot de passe provisoire : ${password}`,
    `Connexion : ${loginUrl()}`,
    'Le mot de passe provisoire doit être remplacé lors de la première connexion, avant l’accès au portail.',
  ].join('\n');
  try {
    const result = await sendSms({
      tenantId: access.student?.schoolId ?? null,
      to: phone,
      body,
      sensitive: true,
      recipientType: 'parent',
      notificationKind: 'parent_credentials',
    });
    return {
      status: result?.status ?? 'echec',
      provider: result?.provider ?? null,
      error: result?.error ?? null,
    };
  } catch {
    return {
      status: 'echec', provider: null,
      error: 'Échec de livraison du SMS confidentiel. Réinitialisez l’accès avant toute nouvelle tentative.',
    };
  }
}

/** Résumé destiné à l'interface : ce qui a été fait pour cette fiche. */
export function parentAccessSummary(access, emailDelivery = null, smsDelivery = null) {
  if (!access) return null;
  return {
    status: access.status,
    email: access.user?.email ?? access.student?.guardianEmail ?? null,
    name: access.user?.name ?? access.student?.guardianName ?? null,
    credentials: access.credentials ?? null,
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
    message: {
      created: 'Compte parent créé. Les résultats d’envoi par e-mail et SMS sont affichés ci-dessous.',
      reset: 'Nouveau mot de passe provisoire généré et envoyé par les canaux disponibles.',
      existing: 'La famille possède déjà un compte : aucune donnée modifiée.',
      'no-email': "Aucun e-mail sur cette fiche : renseignez l'adresse du tuteur pour créer son accès.",
      'other-role': "Cette adresse appartient déjà à un compte personnel de l'établissement : utilisez une autre adresse pour le parent.",
      'other-school': "Cette adresse est liée à un autre établissement. Contactez la plateforme pour un accès sécurisé.",
    }[access.status] ?? null,
  };
}
