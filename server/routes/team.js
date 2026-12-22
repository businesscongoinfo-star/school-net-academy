import { Router } from 'express';
import { publicAppUrl } from '../env.js';
import crypto from 'node:crypto';
import { z } from 'zod';
import { all, db, get, now, run, uid } from '../db.js';
import { asyncHandler, badRequest, conflict, forbidden, notFound, parseBody, schoolIdOf } from '../helpers.js';
import { hashPassword, revokeAllSessions } from '../auth.js';
import { temporaryPassword } from '../credentials.js';
import { activeTeamSeatCount, assertTeamSeatAvailable, teamSeatLimit } from '../teamSeats.js';
import {
  STAFF_ROLES, staffRoleCatalog, staffRoleLabel, staffModulesOf, staffPermissionsOf,
  staffAccountRoleOf,
} from '../roles.js';
import { mailDeliverySummary } from '../mailer.js';
import { recordAudit } from '../audit.js';
import { deferUserSuspensionAlert } from '../superadmin-alerts.js';

/**
 * Équipe de l'établissement.
 *
 * La direction peut suspendre un accès ou le retirer définitivement. Lors du
 * retrait, l’identité de connexion est neutralisée, mais les lignes de l’équipe
 * et les données métier liées restent en place pour préserver l’historique.
 *
 * Chaque membre se connecte avec sa propre adresse et arrive sur un espace
 * restreint aux domaines de son rôle (`server/roles.js`).
 */
const router = Router();
router.use((req, res, next) => {
  if (!['admin', 'staff', 'teacher'].includes(req.user?.role)) throw forbidden();
  next();
});

const AVATAR_COLORS = ['#0f766e', '#1d4ed8', '#b45309', '#7e22ce', '#be123c', '#0369a1', '#4d7c0f'];

const LOGIN_URL = `${publicAppUrl()}/connexion`;

const staffRow = (row) => ({
  id: row.id,
  name: row.name,
  email: row.email,
  phone: row.phone,
  title: row.title,
  role: row.role,
  staffRole: row.staff_role ?? null,
  staffRoleLabel: staffRoleLabel(row.staff_role) ?? (row.role === 'admin' ? 'Direction' : row.role === 'teacher' ? 'Enseignant' : 'Personnel'),
  modules: row.staff_role ? staffModulesOf(row.staff_role) : null,
  permissions: row.staff_role ? staffPermissionsOf(row.staff_role) : null,
  status: row.status ?? 'actif',
  avatarColor: row.avatar_color,
  lastLoginAt: row.last_login_at ?? null,
  createdAt: row.created_at,
  isOwner: Boolean(row.is_owner),
});

/** Équipe de l'école de l'utilisateur connecté. */
router.get('/', asyncHandler(async (req, res) => {
  const schoolId = schoolIdOf(req.user);
  if (!schoolId) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const tenant = get('SELECT id, name, owner_id, seats, kind, institution_type AS institutionType FROM tenants WHERE id = ?', schoolId);
  const rows = all(
    `SELECT id, name, email, phone, title, role, staff_role, status, avatar_color,
            last_login_at, created_at
       FROM users
      WHERE tenant_id = ? AND platform_role IS NULL AND role IN ('admin','staff','teacher')
        AND deleted_at IS NULL
      ORDER BY CASE role WHEN 'admin' THEN 0 ELSE 1 END, name COLLATE NOCASE`,
    schoolId,
  );
  const ownerId = tenant?.owner_id ?? null;
  res.json({
    school: tenant ? {
      id: tenant.id, name: tenant.name, kind: tenant.kind, institutionType: tenant.institutionType,
    } : null,
    ownerId,
    // Un membre créé depuis cet écran peut être suspendu ; le propriétaire non.
    items: rows.map((row) => staffRow({ ...row, is_owner: row.id === ownerId })),
    roles: staffRoleCatalog(tenant),
    summary: {
      total: rows.length,
      active: activeTeamSeatCount(schoolId),
      suspended: rows.filter((row) => (row.status ?? 'actif') !== 'actif').length,
      seatLimit: teamSeatLimit(schoolId) ?? 0,
    },
    // L'e-mail n'est pas un prérequis : si le canal ne fonctionne pas, l'écran
    // propose WhatsApp / copie plutôt que de laisser l'accès se perdre.
    mail: mailDeliverySummary(),
    loginUrl: LOGIN_URL,
  });
}));

/** Catalogue des rôles (utilisé aussi par le formulaire de création). */
router.get('/roles', (req, res) => {
  const schoolId = schoolIdOf(req.user);
  const tenant = schoolId
    ? get('SELECT kind, institution_type AS institutionType FROM tenants WHERE id = ?', schoolId)
    : null;
  const roles = staffRoleCatalog(tenant);
  res.json({ roles, labels: Object.fromEntries(roles.map(({ id, label }) => [id, label])) });
});

const createSchema = z.object({
  name: z.string().min(3, 'Nom complet requis.').max(90),
  email: z.string().email('Adresse e-mail invalide.').max(160),
  staffRole: z.enum(Object.keys(STAFF_ROLES)).or(z.string().min(2)),
  phone: z.string().max(40).nullable().optional(),
  title: z.string().max(90).nullable().optional(),
  password: z.string().min(8, 'Mot de passe : 8 caractères minimum.').max(120).optional(),
});

/** Création d'un membre : renvoie une seule fois les identifiants d'accès. */
router.post('/', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.user.role !== 'admin') throw forbidden("Seule la direction peut créer des accès.");
  const schoolId = schoolIdOf(req.user);
  if (!schoolId) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const data = parseBody(createSchema, req.body);
  const tenant = get('SELECT kind, institution_type AS institutionType FROM tenants WHERE id = ?', schoolId);
  const role = assertStaffRole(data.staffRole, tenant);
  const email = data.email.toLowerCase().trim();
  const ts = now();
  const password = data.password?.trim() || temporaryPassword();
  const mustChange = !data.password?.trim();
  const accountRole = staffAccountRoleOf(role);
  const id = uid('usr');
  let transactionStarted = false;
  try {
    // Sérialise le contrôle de capacité et l'insertion afin que deux créations
    // simultanées ne puissent pas dépasser le nombre de sièges autorisés.
    db.exec('BEGIN IMMEDIATE');
    transactionStarted = true;
    if (get('SELECT id FROM users WHERE lower(email) = ?', email)) {
      throw conflict('Cette adresse est déjà utilisée par un compte. Choisissez-en une autre ou modifiez le compte existant.');
    }
    assertTeamSeatAvailable(schoolId);
    run(
      `INSERT INTO users (id, email, password_hash, name, role, phone, title, avatar_color,
                          platform_role, tenant_id, created_at, updated_at,
                          staff_role, status, created_by, must_change_password)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, 'actif', ?, ?)`,
      id, email, hashPassword(password), data.name.trim(), accountRole,
      data.phone?.trim() || null, data.title?.trim() || staffRoleLabel(role),
      AVATAR_COLORS[crypto.randomInt(AVATAR_COLORS.length)],
      schoolId, ts, ts, role, req.user.id, Number(mustChange),
    );
    db.exec('COMMIT');
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) db.exec('ROLLBACK');
    throw error;
  }

  res.status(201).json({
    member: staffRow(get('SELECT * FROM users WHERE id = ?', id)),
    // Affiché une seule fois à la direction : à transmettre au membre.
    credentials: { email, password, name: data.name.trim(), mustChange, loginUrl: LOGIN_URL },
  });
}));

/** Conversion du rôle demandé en code connu (garde-fou). */
function assertStaffRole(value, tenant = null) {
  const code = String(value ?? '').trim();
  const allowed = tenant ? staffRoleCatalog(tenant).some((item) => item.id === code) : Boolean(STAFF_ROLES[code]);
  if (!STAFF_ROLES[code] || !allowed) {
    throw badRequest(`Le rôle « ${code || 'inconnu'} » n'est pas disponible pour cet établissement.`);
  }
  return code;
}

const patchSchema = z.object({
  name: z.string().min(3).max(90).optional(),
  phone: z.string().max(40).nullable().optional(),
  title: z.string().max(90).nullable().optional(),
  staffRole: z.string().min(2).optional(),
  status: z.enum(['actif', 'suspendu']).optional(),
});

/** Modification d'un membre : rôle, coordonnées, suspension. */
router.patch('/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden("Seule la direction peut modifier l'équipe.");
  const schoolId = schoolIdOf(req.user);
  const member = get(`SELECT * FROM users
    WHERE id = ? AND tenant_id = ? AND platform_role IS NULL AND role IN ('admin','staff','teacher')
      AND deleted_at IS NULL`,
  req.params.id, schoolId ?? '');
  if (!member) throw notFound('Membre introuvable dans votre établissement.');
  const tenant = get('SELECT owner_id, kind, institution_type AS institutionType FROM tenants WHERE id = ?', schoolId);
  if (member.id === tenant?.owner_id && req.user.id !== tenant?.owner_id) {
    throw forbidden('Seul le propriétaire peut modifier son propre accès.');
  }
  if (member.id === req.user.id && req.body?.status === 'suspendu') {
    throw badRequest('Vous ne pouvez pas suspendre votre propre accès.');
  }

  const data = parseBody(patchSchema, req.body);
  const fields = [];
  const params = [];
  if (data.name !== undefined) { fields.push('name = ?'); params.push(data.name.trim()); }
  if (data.phone !== undefined) { fields.push('phone = ?'); params.push(data.phone?.trim() || null); }
  if (data.title !== undefined) { fields.push('title = ?'); params.push(data.title?.trim() || null); }
  if (data.staffRole !== undefined) {
    const role = assertStaffRole(data.staffRole, tenant);
    // Le propriétaire garde le rôle de direction correspondant à son institution.
    if (member.id === tenant?.owner_id && staffAccountRoleOf(role) !== 'admin') {
      throw badRequest("Le propriétaire de l'établissement conserve obligatoirement un rôle de direction.");
    }
    fields.push('staff_role = ?');
    params.push(role);
    fields.push('role = ?');
    params.push(staffAccountRoleOf(role));
    if (!data.title) { fields.push('title = ?'); params.push(staffRoleLabel(role)); }
  }
  if (data.status !== undefined) { fields.push('status = ?'); params.push(data.status); }
  if (!fields.length) throw badRequest('Aucune modification fournie.');

  fields.push('updated_at = ?');
  params.push(now());
  let transactionStarted = false;
  let previousStatus = member.status ?? 'actif';
  try {
    db.exec('BEGIN IMMEDIATE');
    transactionStarted = true;
    const current = get('SELECT status FROM users WHERE id = ? AND tenant_id = ? AND deleted_at IS NULL', member.id, schoolId);
    if (!current) throw notFound('Membre introuvable dans votre établissement.');
    previousStatus = current.status ?? 'actif';
    if (data.status === 'actif' && previousStatus !== 'actif') {
      assertTeamSeatAvailable(schoolId);
    }
    run(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, ...params, member.id);
    db.exec('COMMIT');
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) db.exec('ROLLBACK');
    throw error;
  }
  // Une suspension coupe immédiatement les sessions ouvertes.
  if (data.status === 'suspendu') {
    revokeAllSessions(member.id);
    if (previousStatus !== 'suspendu') deferUserSuspensionAlert({
      user: member, tenantId: schoolId, reason: 'suspension manuelle par la direction', response: res,
    });
  }
  res.json({ member: staffRow(get('SELECT * FROM users WHERE id = ?', member.id)) });
}));

/** Nouveau mot de passe provisoire, affiché une seule fois. */
router.post('/:id/password', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.user.role !== 'admin') throw forbidden("Seule la direction peut régénérer un accès.");
  const schoolId = schoolIdOf(req.user);
  const member = get(`SELECT * FROM users WHERE id = ? AND tenant_id = ? AND platform_role IS NULL
    AND role IN ('admin','staff','teacher') AND deleted_at IS NULL`, req.params.id, schoolId ?? '');
  if (!member) throw notFound('Membre introuvable dans votre établissement.');
  const password = temporaryPassword();
  run('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?', hashPassword(password), now(), member.id);
  revokeAllSessions(member.id);
  res.json({
    member: staffRow(get('SELECT * FROM users WHERE id = ?', member.id)),
    credentials: { email: member.email, password, name: member.name, mustChange: true, loginUrl: LOGIN_URL },
  });
}));

/**
 * Lien d'accès à usage unique (72 h).
 *
 * Rien ne se perd : la direction peut en générer un nouveau à tout moment, et
 * le membre choisit lui-même son mot de passe depuis ce lien. C'est le canal
 * recommandé quand l'e-mail ne part pas — le lien se transmet par WhatsApp.
 */
router.post('/:id/access-link', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (req.user.role !== 'admin') throw forbidden("Seule la direction peut générer un lien d'accès.");
  const schoolId = schoolIdOf(req.user);
  if (!schoolId) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const member = get(`SELECT * FROM users WHERE id = ? AND tenant_id = ? AND platform_role IS NULL
    AND role IN ('admin','staff','teacher') AND deleted_at IS NULL`, req.params.id, schoolId);
  if (!member) throw notFound('Membre introuvable dans votre établissement.');
  if ((member.status ?? 'actif') !== 'actif') {
    throw badRequest("Cet accès est suspendu : réactivez-le avant de transmettre un lien.");
  }
  const token = crypto.randomBytes(24).toString('hex');
  const expiresAt = new Date(Date.now() + 72 * 60 * 60 * 1000).toISOString();
  run(
    `INSERT INTO access_links (token, user_id, tenant_id, created_by, kind, expires_at, used_at, created_at)
     VALUES (?, ?, ?, ?, 'acces', ?, NULL, ?)`,
    token, member.id, schoolId, req.user.id, expiresAt, now(),
  );
  const base = publicAppUrl();
  res.status(201).json({
    link: `${base}/invitation?token=${token}`,
    expiresAt,
    member: staffRow(member),
  });
}));


/**
 * Retrait définitif d'un accès d'équipe, sans supprimer les données historiques.
 * Le compte est converti en profil-témoin non connectable : ses coordonnées et
 * son rôle sont effacés, tandis que les références des journaux et dossiers
 * restent stables. Les jetons d'authentification sont révoqués dans la même
 * transaction.
 */
router.delete('/:id', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden("Seule la direction peut supprimer un membre de l'équipe.");
  const schoolId = schoolIdOf(req.user);
  if (!schoolId) throw forbidden("Votre compte n'est rattaché à aucun établissement.");

  let transactionStarted = false;
  let removedMember = null;
  try {
    db.exec('BEGIN IMMEDIATE');
    transactionStarted = true;
    const member = get(`SELECT * FROM users
      WHERE id = ? AND tenant_id = ? AND platform_role IS NULL
        AND role IN ('admin','staff','teacher') AND deleted_at IS NULL`,
    req.params.id, schoolId);
    if (!member) throw notFound('Membre introuvable dans votre établissement.');
    removedMember = member;
    if (member.id === req.user.id) throw badRequest('Vous ne pouvez pas supprimer votre propre accès.');

    const tenant = get('SELECT owner_id FROM tenants WHERE id = ?', schoolId);
    if (member.id === tenant?.owner_id) {
      throw forbidden("Le propriétaire de l'établissement ne peut pas être supprimé.");
    }
    if (member.role === 'admin' && !get(`SELECT id FROM users
      WHERE tenant_id = ? AND platform_role IS NULL AND role = 'admin' AND status = 'actif'
        AND deleted_at IS NULL AND id <> ? LIMIT 1`, schoolId, member.id)) {
      throw conflict('Conservez au moins un accès de direction actif avant de supprimer ce membre.');
    }

    const timestamp = now();
    const formerRole = staffRoleLabel(member.staff_role)
      ?? (member.role === 'admin' ? 'Direction' : member.role === 'teacher' ? 'Enseignant' : 'Personnel');
    const tombstoneEmail = `deleted+${member.id}@deleted.invalid`;

    run(`UPDATE users SET email = ?, password_hash = ?, role = 'staff', phone = NULL, title = NULL,
      avatar_color = NULL, profile_photo = NULL, staff_role = NULL, status = 'suspendu',
      must_change_password = 1, last_login_at = NULL, mfa_secret = NULL,
      mfa_enabled = 0, mfa_recovery = NULL, mfa_enabled_at = NULL, deleted_at = ?, updated_at = ?
      WHERE id = ?`,
    tombstoneEmail, hashPassword(crypto.randomBytes(32).toString('base64url')),
    timestamp, timestamp, member.id);

    // Une fiche enseignant liée devient « Parti », mais ses classes, évaluations
    // et présences restent attachées à son identifiant historique.
    run(`UPDATE teachers SET status = 'parti', updated_at = ?
      WHERE user_id = ? AND school_id = ? AND status <> 'parti'`, timestamp, member.id, schoolId);

    // Les preuves métier restent en place; seuls les moyens d'authentification
    // encore utilisables et les notifications privées du compte sont retirés.
    run('DELETE FROM access_links WHERE user_id = ?', member.id);
    run('DELETE FROM password_resets WHERE user_id = ?', member.id);
    run('DELETE FROM email_code_challenges WHERE user_id = ?', member.id);
    run('DELETE FROM impersonation_tokens WHERE user_id = ?', member.id);
    run('DELETE FROM google_identities WHERE user_id = ?', member.id);
    run('DELETE FROM notifications WHERE user_id = ?', member.id);
    run('UPDATE login_events SET email = NULL WHERE user_id = ?', member.id);
    revokeAllSessions(member.id);

    recordAudit({
      req,
      action: 'equipe.membre_supprime',
      entity: 'team_member',
      entityId: member.id,
      before: { name: member.name, role: formerRole, status: member.status ?? 'actif' },
      after: { access: 'retire', role: 'efface', historique: 'conserve' },
      schoolId,
      tenantId: schoolId,
    });
    db.exec('COMMIT');
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) db.exec('ROLLBACK');
    throw error;
  }

  if (removedMember) deferUserSuspensionAlert({
    user: removedMember, tenantId: schoolId, reason: 'retrait définitif de l’accès par la direction', response: res,
  });
  res.json({ ok: true, historyRetained: true });
}));

export default router;
