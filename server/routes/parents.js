import { Router } from 'express';
import crypto from 'node:crypto';
import { z } from 'zod';
import { all, db, get, now, run, uid } from '../db.js';
import { hashPassword, revokeAllSessions } from '../auth.js';
import { asyncHandler, badRequest, conflict, forbidden, notFound, parseBody, schoolIdOf } from '../helpers.js';
import {
  emailParentCredentials, loginUrl, parentAccessSummary, smsParentCredentials,
} from '../parentAccess.js';
import { issueAccessLink } from '../access-links.js';
import { deferUserSuspensionAlert } from '../superadmin-alerts.js';
import { anonymizeLoginJournal } from '../loginStore.js';
import { recordAudit } from '../audit.js';
import { renderEmail, sendMail } from '../mailer.js';
import { publicAppUrl } from '../env.js';
import { schoolJoinRequestsFor } from '../schoolJoin.js';

const router = Router();
const AVATAR_COLORS = ['#0f766e', '#1d4ed8', '#b45309', '#7e22ce', '#be123c', '#0369a1', '#4d7c0f'];

router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.use((req, _res, next) => {
  if (req.user?.role !== 'admin') throw forbidden('Seule la direction peut gérer les comptes parents.');
  if (!schoolIdOf(req.user)) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  next();
});

function schoolId(req) {
  return schoolIdOf(req.user);
}

function childrenOf(parentId, tenantId) {
  return all(
    `SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName,
            s.guardian_name AS guardianName, s.guardian_email AS guardianEmail,
            s.guardian_phone AS guardianPhone, s.status, c.name AS className, c.level
       FROM students s LEFT JOIN classes c ON c.id = s.class_id
      WHERE s.school_id = ? AND s.guardian_user_id = ? AND s.student_type = 'eleve'
      ORDER BY s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`,
    tenantId, parentId,
  );
}

function parentRecord(parentId, tenantId) {
  const row = get(
    `SELECT u.id, u.name, u.email,
            COALESCE(NULLIF(u.phone, ''), (SELECT NULLIF(trim(s.guardian_phone), '') FROM students s
              WHERE s.school_id = u.tenant_id AND s.guardian_user_id = u.id
                AND s.student_type = 'eleve' ORDER BY s.created_at LIMIT 1)) AS phone,
            u.status, u.last_login_at AS lastLoginAt,
            u.created_at AS createdAt,
            (SELECT e.status FROM email_outbox e
              WHERE e.kind IN ('acces-parent','rattachement-parent') AND e.tenant_id = u.tenant_id
                AND lower(e.to_email) = lower(u.email)
              ORDER BY e.created_at DESC LIMIT 1) AS emailDeliveryStatus,
            (SELECT e.provider FROM email_outbox e
              WHERE e.kind IN ('acces-parent','rattachement-parent') AND e.tenant_id = u.tenant_id
                AND lower(e.to_email) = lower(u.email)
              ORDER BY e.created_at DESC LIMIT 1) AS emailDeliveryProvider,
            (SELECT e.error FROM email_outbox e
              WHERE e.kind IN ('acces-parent','rattachement-parent') AND e.tenant_id = u.tenant_id
                AND lower(e.to_email) = lower(u.email)
              ORDER BY e.created_at DESC LIMIT 1) AS emailDeliveryError
       FROM users u WHERE u.id = ? AND u.tenant_id = ? AND u.role = 'parent'`,
    parentId, tenantId,
  );
  if (!row) return null;
  const children = childrenOf(parentId, tenantId);
  return {
    ...row,
    status: row.status === 'suspendu' ? 'suspendu' : 'actif',
    children,
    childCount: children.length,
    emailDelivery: row.emailDeliveryStatus ? {
      status: row.emailDeliveryStatus,
      provider: row.emailDeliveryProvider ?? null,
      error: row.emailDeliveryError ?? null,
    } : null,
  };
}

function contactsWithoutAccount(tenantId) {
  const rows = all(
    `SELECT lower(trim(s.guardian_email)) AS email,
            COALESCE(MAX(NULLIF(trim(s.guardian_name), '')), lower(trim(s.guardian_email))) AS name,
            MAX(NULLIF(trim(s.guardian_phone), '')) AS phone,
            COUNT(*) AS childCount,
            MAX(CASE WHEN u.id IS NOT NULL
                  AND (u.role <> 'parent' OR COALESCE(u.tenant_id, '') <> ?)
                THEN 1 ELSE 0 END) AS accountConflict
       FROM students s
       LEFT JOIN users u ON lower(u.email) = lower(trim(s.guardian_email))
      WHERE s.school_id = ? AND s.student_type = 'eleve'
        AND s.guardian_email IS NOT NULL AND trim(s.guardian_email) <> ''
      GROUP BY lower(trim(s.guardian_email))
     HAVING SUM(CASE WHEN u.role = 'parent' AND u.tenant_id = ? THEN 1 ELSE 0 END) = 0
      ORDER BY name COLLATE NOCASE`,
    tenantId, tenantId, tenantId,
  );
  if (!rows.length) return [];
  const emails = rows.map((row) => row.email);
  const children = all(
    `SELECT s.id, lower(trim(s.guardian_email)) AS email,
            s.matricule, s.first_name AS firstName, s.last_name AS lastName,
            s.guardian_name AS guardianName, s.guardian_phone AS guardianPhone,
            s.status, c.name AS className, c.level
       FROM students s LEFT JOIN classes c ON c.id = s.class_id
      WHERE s.school_id = ? AND s.student_type = 'eleve'
        AND lower(trim(s.guardian_email)) IN (${emails.map(() => '?').join(', ')})
      ORDER BY s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`,
    tenantId, ...emails,
  );
  const byEmail = new Map();
  for (const child of children) {
    const list = byEmail.get(child.email) ?? [];
    list.push(child);
    byEmail.set(child.email, list);
  }
  return rows.map((row) => ({
    ...row,
    accountConflict: Number(row.accountConflict) > 0,
    children: byEmail.get(row.email) ?? [],
  }));
}

function assertSelectedChildren(tenantId, studentIds) {
  const rows = [];
  for (const studentId of studentIds) {
    const student = get(
      `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName,
              s.guardian_name AS guardianName, s.guardian_email AS guardianEmail,
              s.guardian_phone AS guardianPhone, s.guardian_user_id AS guardianUserId,
              s.student_type AS studentType, c.name AS className
         FROM students s LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
        WHERE s.id = ? AND s.school_id = ?`,
      studentId, tenantId,
    );
    if (!student) throw badRequest('Un ou plusieurs enfants ne sont pas inscrits dans votre établissement.');
    if (student.studentType !== 'eleve') throw badRequest('Seuls les élèves de l’établissement peuvent être rattachés à un compte parent.');
    rows.push(student);
  }
  return rows;
}

function linkChildren({ tenantId, parent, studentIds, name, phone, transferExisting = false }) {
  const students = assertSelectedChildren(tenantId, studentIds);
  for (const student of students) {
    const currentEmail = String(student.guardianEmail ?? '').trim().toLowerCase();
    const hasDifferentContact = (student.guardianUserId && student.guardianUserId !== parent.id)
      || (currentEmail && currentEmail !== parent.email);
    if (hasDifferentContact && !transferExisting) {
      throw conflict(`L’élève ${student.firstName} ${student.lastName} est déjà rattaché à un autre tuteur. Confirmez explicitement le transfert si nécessaire.`);
    }
  }

  const displayName = parent.name || name;
  const contactPhone = phone?.trim() || parent.phone || null;
  const normalizedEmail = String(parent.email ?? '').trim().toLowerCase();
  const changed = students.filter((student) =>
    student.guardianUserId !== parent.id
    || String(student.guardianEmail ?? '').trim().toLowerCase() !== normalizedEmail
    || String(student.guardianName ?? '').trim() !== String(displayName ?? '').trim()
    || (contactPhone && String(student.guardianPhone ?? '').trim() !== String(contactPhone).trim()));
  for (const student of students) {
    run(
      `UPDATE students SET guardian_user_id = ?, guardian_name = ?, guardian_email = ?,
         guardian_phone = COALESCE(?, guardian_phone), updated_at = ? WHERE id = ? AND school_id = ?`,
      parent.id, displayName, parent.email, contactPhone, now(), student.id, tenantId,
    );
  }
  return { students, changed };
}

async function emailParentLinkedChildren({ parent, tenantId, students, subject = null }) {
  const email = String(parent?.email ?? '').trim();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || !students?.length) return null;
  const school = get('SELECT name FROM tenants WHERE id = ?', tenantId)?.name ?? 'votre établissement';
  const children = students.map((student) =>
    `${student.firstName} ${student.lastName}${student.className ? ` — ${student.className}` : ''}`.trim());
  const result = await sendMail({
    to: email,
    kind: 'rattachement-parent',
    tenantId,
    subject: subject ?? `Un enfant a été rattaché à votre espace parent — ${school}`,
    html: renderEmail({
      title: 'Un enfant est maintenant rattaché à votre espace parent',
      preheader: `${school} a mis à jour votre espace famille.`,
      intro: `Bonjour ${String(parent.name ?? '').trim().split(/\s+/)[0] || 'cher parent'},`,
      blocks: [
        { text: `Identifiant de connexion : ${email}` },
        { text: 'Votre mot de passe habituel reste inchangé. Si vous l’avez oublié, utilisez « Mot de passe oublié » sur la page de connexion.' },
        { text: `Élève(s) rattaché(s) à votre espace de ${school} :` },
        { list: children },
      ],
      cta: { label: 'Se connecter à School Net Academy', url: loginUrl() },
      footnote: 'Message automatique de l’établissement. Aucun mot de passe n’est inclus dans cet e-mail.',
    }),
  }).catch(() => ({ status: 'echec', error: 'Échec de livraison de la notification parent.' }));
  return { status: result?.status ?? 'echec', provider: result?.provider ?? null, error: result?.error ?? null };
}

router.get('/', asyncHandler(async (req, res) => {
  const tenantId = schoolId(req);
  const tenant = get('SELECT id, name FROM tenants WHERE id = ?', tenantId);
  const rows = all(
    `SELECT u.id, u.name, u.email, u.phone, u.status, u.last_login_at AS lastLoginAt,
            u.created_at AS createdAt
       FROM users u WHERE u.tenant_id = ? AND u.role = 'parent'
         AND COALESCE(u.status,'actif') IN ('actif','suspendu')
      ORDER BY CASE WHEN u.status = 'suspendu' THEN 1 ELSE 0 END, u.name COLLATE NOCASE`,
    tenantId,
  );
  const items = rows.map((row) => parentRecord(row.id, tenantId));
  const contacts = contactsWithoutAccount(tenantId);
  res.json({
    school: tenant ? { id: tenant.id, name: tenant.name } : null,
    items,
    contacts,
    joinRequests: schoolJoinRequestsFor(tenantId, ['parent']),
    summary: {
      total: items.length,
      active: items.filter((item) => item.status === 'actif').length,
      suspended: items.filter((item) => item.status === 'suspendu').length,
      children: items.reduce((sum, item) => sum + item.childCount, 0),
      withoutAccount: contacts.length,
    },
    loginUrl: loginUrl(),
  });
}));

const approveParentJoinSchema = z.object({
  studentIds: z.array(z.string().trim().min(1)).min(1, 'Choisissez au moins un élève.').max(100),
  transferExisting: z.boolean().default(false),
});

router.post('/join-requests/:id/approve', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const tenantId = schoolId(req);
  const data = parseBody(approveParentJoinSchema, req.body);
  const studentIds = [...new Set(data.studentIds)];
  if (studentIds.length !== data.studentIds.length) throw badRequest('Un élève ne peut être sélectionné qu’une fois.');
  let user;
  let linked;
  let schoolName = '';

  db.exec('BEGIN IMMEDIATE');
  try {
    const request = get(`SELECT r.*,u.id AS account_id,u.email AS account_email,u.name AS account_name,
        u.phone AS account_phone,u.status AS account_status,u.role AS account_role,u.tenant_id AS account_tenant
      FROM school_join_requests r JOIN users u ON u.id=r.user_id
      WHERE r.id=? AND r.school_id=? AND r.requested_role='parent'
        AND r.status='en_attente' AND r.verified_at IS NOT NULL`, req.params.id, tenantId);
    if (!request || request.account_status !== 'en_attente'
        || request.account_role !== 'parent' || request.account_tenant !== tenantId) {
      throw notFound('Demande parent vérifiée introuvable ou déjà traitée.');
    }
    user = { id: request.account_id, email: request.account_email, name: request.account_name,
      phone: request.account_phone, status: request.account_status };
    const tenant = get('SELECT name FROM tenants WHERE id=?', tenantId);
    schoolName = tenant?.name ?? 'votre établissement';
    linked = linkChildren({
      tenantId, parent: user, studentIds, name: user.name, phone: user.phone,
      transferExisting: data.transferExisting,
    });
    const timestamp = now();
    run("UPDATE users SET status='actif',updated_at=? WHERE id=? AND status='en_attente'", timestamp, user.id);
    run(`UPDATE school_join_requests SET status='approuve',reviewed_by=?,reviewed_at=?,
        review_note='Rattachement confirmé par la direction.',updated_at=?
      WHERE id=? AND school_id=? AND status='en_attente'`, req.user.id,
    timestamp, timestamp, req.params.id, tenantId);
    recordAudit({
      req, action: 'parent.rattachement_demande.approuve', entity: 'school_join_request',
      entityId: req.params.id,
      after: { userId: user.id, studentIds: linked.students.map((student) => student.id), transferExisting: data.transferExisting },
    });
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }

  const emailDelivery = await emailParentLinkedChildren({
    parent: user, tenantId, students: linked.students,
    subject: `Votre accès parent est confirmé — ${schoolName}`,
  });
  res.json({
    parent: parentRecord(user.id, tenantId), linkedChildren: linked.students.length,
    emailDelivery,
  });
}));

router.post('/join-requests/:id/reject', asyncHandler(async (req, res) => {
  const tenantId = schoolId(req);
  const data = parseBody(z.object({ note: z.string().trim().max(400).nullable().optional() }), req.body);
  const request = get(`SELECT r.*,u.id AS account_id,u.email AS account_email,u.status AS account_status
    FROM school_join_requests r JOIN users u ON u.id=r.user_id
    WHERE r.id=? AND r.school_id=? AND r.requested_role='parent'
      AND r.status='en_attente' AND r.verified_at IS NOT NULL`, req.params.id, tenantId);
  if (!request || request.account_status !== 'en_attente') {
    throw notFound('Demande parent vérifiée introuvable ou déjà traitée.');
  }
  const timestamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    run("UPDATE users SET status='suspendu',updated_at=? WHERE id=? AND status='en_attente'", timestamp, request.account_id);
    run(`UPDATE school_join_requests SET status='refuse',reviewed_by=?,reviewed_at=?,review_note=?,updated_at=?
      WHERE id=? AND school_id=? AND status='en_attente'`,
    req.user.id, timestamp, data.note?.trim() || null, timestamp, req.params.id, tenantId);
    recordAudit({ req, action: 'parent.rattachement_demande.refuse', entity: 'school_join_request',
      entityId: req.params.id, after: { userId: request.account_id, note: data.note ?? null } });
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
  await sendMail({
    to: request.account_email,
    kind: 'acces-parent',
    tenantId,
    subject: 'Demande de rattachement — décision de l’établissement',
    html: renderEmail({
      title: 'Votre demande de rattachement n’a pas été validée',
      intro: 'Bonjour,',
      blocks: [{ text: data.note?.trim() || 'Contactez directement le secrétariat de l’établissement pour vérifier les renseignements fournis.' }],
      footnote: 'Votre compte ne peut pas accéder aux données scolaires tant que le rattachement n’est pas validé.',
    }),
  }).catch(() => null);
  res.json({ ok: true });
}));

const parentCreateSchema = z.object({
  name: z.string().trim().min(2, 'Nom du parent requis.').max(120),
  email: z.string().trim().email('Adresse e-mail invalide.').max(160),
  phone: z.string().trim().max(40).nullable().optional(),
  studentIds: z.array(z.string().trim().min(1)).min(1, 'Choisissez au moins un élève.').max(100),
  transferExisting: z.boolean().default(false),
});

router.post('/', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const tenantId = schoolId(req);
  const data = parseBody(parentCreateSchema, req.body);
  const studentIds = [...new Set(data.studentIds)];
  if (studentIds.length !== data.studentIds.length) throw badRequest('Un élève ne peut être sélectionné qu’une fois.');
  const email = data.email.toLowerCase();
  const ts = now();
  const inaccessiblePassword = crypto.randomBytes(48).toString('hex');
  let parent;
  let created = false;
  let selectedStudents = [];

  db.exec('BEGIN IMMEDIATE');
  try {
    const existing = get('SELECT * FROM users WHERE lower(email) = ?', email);
    if (existing && existing.role !== 'parent') {
      throw conflict('Cette adresse appartient déjà à un autre profil. Utilisez l’adresse personnelle du parent.');
    }
    if (existing && String(existing.tenant_id ?? '') !== String(tenantId)) {
      throw conflict('Cette adresse parent est déjà rattachée à un autre établissement. Contactez la direction concernée.');
    }
    if (existing && !['actif','suspendu'].includes(String(existing.status ?? 'actif'))) {
      throw conflict('Cette adresse a une demande d’accès en attente. Traitez-la dans « Demandes de rattachement » avant de créer un accès.');
    }
    if (existing) {
      parent = { id: existing.id, name: existing.name, email: existing.email, phone: existing.phone, status: existing.status };
    } else {
      const id = uid('usr');
      run(
        `INSERT INTO users (id, email, password_hash, name, role, phone, avatar_color,
                            tenant_id, created_at, updated_at, status, created_by, must_change_password)
         VALUES (?, ?, ?, ?, 'parent', ?, ?, ?, ?, ?, 'actif', ?, 1)`,
        id, email, hashPassword(inaccessiblePassword), data.name, data.phone ?? null,
        AVATAR_COLORS[crypto.randomInt(AVATAR_COLORS.length)], tenantId, ts, ts, req.user.id,
      );
      parent = { id, name: data.name, email, phone: data.phone ?? null, status: 'actif' };
      created = true;
    }

    selectedStudents = linkChildren({
      tenantId, parent, studentIds, name: data.name, phone: data.phone,
      transferExisting: data.transferExisting,
    });
    if (existing && data.phone && !existing.phone) {
      run('UPDATE users SET phone = ?, updated_at = ? WHERE id = ?', data.phone, now(), parent.id);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  let parentAccess = null;
  if (created) {
    const tenant = get('SELECT name FROM tenants WHERE id = ?', tenantId);
    const access = {
      status: 'created',
      user: { ...parent, role: 'parent' },
      student: {
        id: selectedStudents.students[0].id, schoolId: tenantId, schoolName: tenant?.name ?? null,
        guardianEmail: email, guardianName: data.name,
        guardianPhone: selectedStudents.students[0].guardianPhone || data.phone || null,
      },
      accessLink: issueAccessLink({ userId: parent.id, tenantId, createdBy: req.user.id, kind: 'parent' }),
      credentials: null,
    };
    const childrenLabel = selectedStudents.students.map((student) => `${student.firstName} ${student.lastName}`).join(', ');
    const [emailDelivery, smsDelivery] = await Promise.all([
      emailParentCredentials(access, childrenLabel),
      smsParentCredentials(access),
    ]);
    parentAccess = parentAccessSummary(access, emailDelivery, smsDelivery);
  } else {
    const access = {
      status: 'existing', user: { ...parent, role: 'parent' },
      student: { schoolId: tenantId, guardianEmail: email, guardianName: parent.name },
      credentials: null,
    };
    const emailDelivery = selectedStudents.changed.length
      ? await emailParentLinkedChildren({ parent, tenantId, students: selectedStudents.changed })
      : null;
    parentAccess = parentAccessSummary(access, emailDelivery);
  }

  res.status(created ? 201 : 200).json({
    parent: parentRecord(parent.id, tenantId),
    parentAccess,
    created,
    linkedChildren: selectedStudents.students.length,
  });
}));

const patchParentSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  status: z.enum(['actif', 'suspendu']).optional(),
});

router.patch('/:id', asyncHandler(async (req, res) => {
  const tenantId = schoolId(req);
  const parent = get("SELECT * FROM users WHERE id = ? AND tenant_id = ? AND role = 'parent'", req.params.id, tenantId);
  if (!parent) throw notFound('Compte parent introuvable dans votre établissement.');
  const data = parseBody(patchParentSchema, req.body);
  const fields = [];
  const params = [];
  if (data.name !== undefined) { fields.push('name = ?'); params.push(data.name); }
  if (data.phone !== undefined) { fields.push('phone = ?'); params.push(data.phone || null); }
  if (data.status !== undefined) { fields.push('status = ?'); params.push(data.status); }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), parent.id);
  run(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, ...params);
  if (data.name !== undefined || data.phone !== undefined) {
    run(
      `UPDATE students SET guardian_name = ?, guardian_phone = ?, updated_at = ?
        WHERE school_id = ? AND guardian_user_id = ? AND student_type = 'eleve'`,
      data.name ?? parent.name, data.phone === undefined ? parent.phone : data.phone || null,
      now(), tenantId, parent.id,
    );
  }
  if (data.status === 'suspendu') {
    revokeAllSessions(parent.id);
    if (parent.status !== 'suspendu') deferUserSuspensionAlert({
      user: parent, tenantId, reason: 'suspension par la direction de l’établissement', response: res,
    });
  }
  res.json({ parent: parentRecord(parent.id, tenantId) });
}));

/**
 * Retrait définitif d'un compte parent par la direction. Le compte est neutralisé
 * (e-mail libéré, mot de passe remplacé, sessions et liens révoqués), mais le
 * dossier reste : le nom, les coordonnées de la famille, les messages, factures
 * et reçus restent consultables. Les élèves ne sont plus rattachés à ce compte,
 * ce qui permet de rattacher la famille à un nouveau compte.
 */
router.delete('/:id', asyncHandler(async (req, res) => {
  const tenantId = schoolId(req);
  let transactionStarted = false;
  let removed = null;
  let detachedChildren = 0;
  try {
    db.exec('BEGIN IMMEDIATE');
    transactionStarted = true;
    const parent = get(
      "SELECT * FROM users WHERE id = ? AND tenant_id = ? AND role = 'parent' AND deleted_at IS NULL",
      req.params.id, tenantId,
    );
    if (!parent) throw notFound('Compte parent introuvable dans votre établissement.');
    removed = parent;
    detachedChildren = Number(get(
      'SELECT COUNT(*) AS count FROM students WHERE school_id = ? AND guardian_user_id = ?',
      tenantId, parent.id,
    )?.count ?? 0);

    const timestamp = now();
    const tombstoneEmail = `deleted+${parent.id}@deleted.invalid`;
    // Le rôle passe à « staff » : toutes les listes de parents l'excluent sans filtre supplémentaire.
    run(`UPDATE users SET email = ?, password_hash = ?, role = 'staff', phone = NULL, title = NULL,
      avatar_color = NULL, profile_photo = NULL, staff_role = NULL, status = 'suspendu',
      must_change_password = 1, last_login_at = NULL, mfa_secret = NULL,
      mfa_enabled = 0, mfa_recovery = NULL, mfa_enabled_at = NULL, deleted_at = ?, updated_at = ?
      WHERE id = ?`,
    tombstoneEmail, hashPassword(crypto.randomBytes(32).toString('base64url')),
    timestamp, timestamp, parent.id);

    // Le dossier élève garde les coordonnées de la famille (nom, téléphone, e-mail) ;
    // seul le lien vers le compte est retiré.
    run('UPDATE students SET guardian_user_id = NULL, updated_at = ? WHERE school_id = ? AND guardian_user_id = ?',
      timestamp, tenantId, parent.id);

    run('DELETE FROM access_links WHERE user_id = ?', parent.id);
    run('DELETE FROM password_resets WHERE user_id = ?', parent.id);
    run('DELETE FROM email_code_challenges WHERE user_id = ?', parent.id);
    run('DELETE FROM impersonation_tokens WHERE user_id = ?', parent.id);
    run('DELETE FROM google_identities WHERE user_id = ?', parent.id);
    run('DELETE FROM notifications WHERE user_id = ?', parent.id);
    revokeAllSessions(parent.id);

    recordAudit({
      req,
      action: 'parents.compte_supprime',
      entity: 'parent_account',
      entityId: parent.id,
      before: { name: parent.name, status: parent.status ?? 'actif', children: detachedChildren },
      after: { access: 'retire', dossier: 'conserve', eleves: 'non rattaches' },
      schoolId: tenantId,
      tenantId,
    });
    db.exec('COMMIT');
    transactionStarted = false;
  } catch (error) {
    if (transactionStarted) db.exec('ROLLBACK');
    throw error;
  }

  // Journal de connexion partagé : anonymisé après validation locale (jamais dans la transaction).
  if (removed && !(await anonymizeLoginJournal([removed.id]))) {
    console.error(`[parents] e-mail du journal de connexion non effacé pour ${removed.id} : à reprendre`);
  }
  if (removed) deferUserSuspensionAlert({
    user: removed, tenantId, reason: 'retrait définitif du compte parent par la direction', response: res,
  });
  res.json({ ok: true, historyRetained: true, detachedChildren });
}));

const childrenSchema = z.object({
  studentIds: z.array(z.string().trim().min(1)).min(1, 'Choisissez au moins un élève.').max(100),
  transferExisting: z.boolean().default(false),
});

router.post('/:id/children', asyncHandler(async (req, res) => {
  const tenantId = schoolId(req);
  const parentRow = get("SELECT * FROM users WHERE id = ? AND tenant_id = ? AND role = 'parent'", req.params.id, tenantId);
  if (!parentRow) throw notFound('Compte parent introuvable dans votre établissement.');
  const data = parseBody(childrenSchema, req.body);
  const studentIds = [...new Set(data.studentIds)];
  if (studentIds.length !== data.studentIds.length) throw badRequest('Un élève ne peut être sélectionné qu’une fois.');
  db.exec('BEGIN IMMEDIATE');
  let linked;
  try {
    linked = linkChildren({
      tenantId, parent: { id: parentRow.id, name: parentRow.name, email: parentRow.email, phone: parentRow.phone },
      studentIds, name: parentRow.name, phone: parentRow.phone, transferExisting: data.transferExisting,
    });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const emailDelivery = linked.changed.length
    ? await emailParentLinkedChildren({ parent: parentRow, tenantId, students: linked.changed })
    : null;
  res.json({
    parent: parentRecord(parentRow.id, tenantId),
    linkedChildren: linked.students.length,
    emailDelivery,
  });
}));

router.post('/:id/reset-password', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const tenantId = schoolId(req);
  const parent = get("SELECT * FROM users WHERE id = ? AND tenant_id = ? AND role = 'parent'", req.params.id, tenantId);
  if (!parent) throw notFound('Compte parent introuvable dans votre établissement.');
  if (parent.status === 'suspendu') throw badRequest('Réactivez le compte parent avant de générer un nouvel accès.');
  const inaccessiblePassword = crypto.randomBytes(48).toString('hex');
  run('UPDATE users SET password_hash = ?, must_change_password = 1, updated_at = ? WHERE id = ?', hashPassword(inaccessiblePassword), now(), parent.id);
  revokeAllSessions(parent.id);
  const tenant = get('SELECT name FROM tenants WHERE id = ?', tenantId);
  const student = get(
    `SELECT id, first_name AS firstName, last_name AS lastName,
            guardian_phone AS guardianPhone FROM students
      WHERE school_id = ? AND guardian_user_id = ? AND student_type = 'eleve'
      ORDER BY last_name, first_name LIMIT 1`,
    tenantId, parent.id,
  );
  const access = {
    status: 'reset',
    user: { id: parent.id, email: parent.email, name: parent.name, phone: parent.phone ?? null, role: 'parent' },
    student: {
      id: student?.id ?? null, schoolId: tenantId, schoolName: tenant?.name ?? null,
      guardianPhone: student?.guardianPhone ?? parent.phone ?? null,
    },
    accessLink: issueAccessLink({ userId: parent.id, tenantId, createdBy: req.user.id, kind: 'parent' }),
    credentials: null,
  };
  const studentLabel = student ? `${student.firstName} ${student.lastName}` : 'votre espace parent';
  const [emailDelivery, smsDelivery] = await Promise.all([
    emailParentCredentials(access, studentLabel),
    smsParentCredentials(access),
  ]);
  res.json({ parent: parentRecord(parent.id, tenantId), parentAccess: parentAccessSummary(access, emailDelivery, smsDelivery) });
}));

export default router;
