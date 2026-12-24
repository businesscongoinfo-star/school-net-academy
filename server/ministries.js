import { all, get, now, run, uid } from './db.js';
import { badRequest, conflict, forbidden, notFound, todayISO } from './helpers.js';
import { AFRICAN_COUNTRY_BY_CODE } from './africanCountries.js';
import { DEMO_TENANT_IDS } from './demo.js';
import { recordAudit } from './audit.js';
import { revokeAllSessions } from './auth.js';
import { issueAccessLink, deliverAccessLink } from './access-links.js';

/**
 * Espaces ministères.
 *
 * Un espace couvre un pays. Son périmètre est lu en base à chaque requête :
 * - espace pays (`unitId` vide) : tous les établissements du pays, création des
 *   ministères (unités), liaison des établissements, rôles et membres ;
 * - ministère (unité) : seulement les établissements liés à cette unité, et la
 *   création de rôles et de membres pour cette unité.
 * La super-administration agit comme un espace pays, sur tous les espaces.
 * Les démonstrations et les établissements non validés n'entrent jamais dans un périmètre.
 */

export const MINISTRY_CONTROL_STATUSES = Object.freeze(['a_verifier', 'conforme', 'anomalie']);
const MINISTRY_ACCESS_KIND = 'ministere';

/** Permissions d'un rôle ministère. « voir » est accordée à tout membre actif. */
export const MINISTRY_PERMISSIONS = Object.freeze([
  { key: 'voir', label: 'Consulter le tableau de bord, les dossiers des établissements, les élèves, les enseignants et les membres' },
  { key: 'controler', label: 'Enregistrer des contrôles d’établissement' },
  { key: 'gerer_etablissements', label: 'Enregistrer, modifier et suspendre les établissements ; distribuer les numéros d’arrêté' },
  { key: 'gerer_ministeres', label: 'Créer et archiver des ministères' },
  { key: 'gerer_roles', label: 'Créer et modifier des rôles' },
  { key: 'gerer_membres', label: 'Inviter et modifier des membres' },
  { key: 'examens_nationaux', label: 'Programmer et publier les examens nationaux' },
  { key: 'annonces_pays', label: 'Rédiger et publier les annonces du pays' },
  { key: 'gerer_inscriptions', label: 'Inscrire les élèves et étudiants, gérer leurs dossiers et émettre les cartes des membres' },
]);
const ALL_PERMISSIONS = MINISTRY_PERMISSIONS.map((item) => item.key);
export const HEAD_ROLE_LABEL = 'Responsable du ministère';
export const headRoleId = (ministryId) => `mrl_head_${ministryId}`;

const parsePermissions = (raw) => {
  try {
    const value = JSON.parse(raw ?? '[]');
    return Array.isArray(value) ? value.filter((key) => ALL_PERMISSIONS.includes(key)) : [];
  } catch {
    return [];
  }
};

/** Vérifie qu'une permission demandée existe ; l'acteur ne peut accorder que ce qu'il possède. */
function grantablePermissions(scope, requested) {
  const list = [...new Set(['voir', ...(requested ?? [])])];
  const unknown = list.filter((key) => !ALL_PERMISSIONS.includes(key));
  if (unknown.length) throw badRequest('Permission inconnue.');
  if (!scope.platform && list.some((key) => !scope.permissions.includes(key))) {
    throw forbidden('Vous ne pouvez pas accorder une permission que vous n’avez pas.');
  }
  return list;
}

/** Un rôle ne se donne pas au-delà des permissions de l'acteur. */
function assertRoleGrantable(scope, role) {
  if (!role || scope.platform) return;
  const missing = parsePermissions(role.permissions).filter((key) => !scope.permissions.includes(key));
  if (missing.length) throw forbidden('Ce rôle dépasse vos permissions.');
}

export function can(scope, key) {
  return Boolean(scope?.platform || scope?.permissions?.includes(key));
}

export function requirePermission(scope, key, message = 'Votre rôle ne permet pas cette action.') {
  if (!can(scope, key)) throw forbidden(message);
}

export const ministryRow = (id) => (id ? get('SELECT * FROM ministries WHERE id = ?', String(id)) : null);

export function ministryPublic(row) {
  if (!row) return null;
  return {
    id: row.id,
    countryCode: row.country_code,
    countryName: row.country_name,
    name: row.name,
    contactEmail: row.contact_email ?? null,
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Périmètre d'un utilisateur ministère, ou null si le compte n'en a pas (ou s'il est suspendu). */
export function scopeOf(user) {
  if (!user?.id || !user.ministryId) return null;
  const ministry = ministryRow(user.ministryId);
  if (!ministry || ministry.status !== 'actif') return null;
  const member = get('SELECT status, ministry_unit_id, ministry_role_id FROM users WHERE id = ? AND deleted_at IS NULL', user.id);
  if (!member || member.status !== 'actif') return null;
  const unitId = member.ministry_unit_id ?? null;
  const role = member.ministry_role_id
    ? get('SELECT permissions, status FROM ministry_roles WHERE id = ?', member.ministry_role_id)
    : null;
  const granted = role && role.status === 'actif' ? parsePermissions(role.permissions) : [];
  return {
    ministry,
    unitId,
    roleId: member.ministry_role_id ?? null,
    isSpace: !unitId,
    platform: false,
    permissions: [...new Set(['voir', ...granted])],
  };
}

/** Périmètre plateforme : la super-administration agit comme un espace pays sur l'espace demandé. */
export function platformScope(ministryId) {
  const ministry = ministryRow(ministryId);
  if (!ministry) throw notFound('Espace ministère introuvable.');
  return { ministry, unitId: null, roleId: null, isSpace: true, platform: true, permissions: ALL_PERMISSIONS };
}

const EXCLUDED_TENANTS = [...DEMO_TENANT_IDS];
const EXCLUDED_SQL = `t.sandbox_expires_at IS NULL AND t.id NOT IN (${EXCLUDED_TENANTS.map(() => '?').join(', ')})`;

function schoolRowPublic(row) {
  return {
    id: row.id,
    name: row.name,
    country: row.country,
    countryCode: row.country_code,
    status: row.status,
    plan: row.plan ?? null,
    city: row.city ?? null,
    email: row.email ?? null,
    phone: row.phone ?? null,
    createdAt: row.created_at,
    units: row.units ? String(row.units).split('|').filter(Boolean) : [],
  };
}

/** Établissements visibles pour ce périmètre (filtre pays, filtre unité si nécessaire). */
export function schoolsInScope(scope) {
  const country = scope.ministry.country_code;
  if (scope.isSpace) {
    return all(
      `SELECT t.id, t.name, t.country, t.country_code, t.status, t.plan, t.email, t.phone, t.created_at,
              (SELECT GROUP_CONCAT(u.name, '|') FROM ministry_unit_schools l JOIN ministry_units u ON u.id = l.unit_id
                WHERE l.tenant_id = t.id AND u.ministry_id = ?) AS units
         FROM tenants t
        WHERE t.country_code = ? AND ${EXCLUDED_SQL}
        ORDER BY t.name`,
      scope.ministry.id, country, ...EXCLUDED_TENANTS,
    ).map(schoolRowPublic);
  }
  return all(
    `SELECT t.id, t.name, t.country, t.country_code, t.status, t.plan, t.email, t.phone, t.created_at, u.name AS units
       FROM ministry_unit_schools l
       JOIN tenants t ON t.id = l.tenant_id
       JOIN ministry_units u ON u.id = l.unit_id
      WHERE l.unit_id = ? AND u.ministry_id = ? AND t.country_code = ? AND ${EXCLUDED_SQL}
      ORDER BY t.name`,
    scope.unitId, scope.ministry.id, country, ...EXCLUDED_TENANTS,
  ).map(schoolRowPublic);
}

/** Un établissement précis, s'il est dans le périmètre ; sinon 404 (on ne révèle pas son existence). */
export function schoolInScope(scope, tenantId) {
  const school = schoolsInScope(scope).find((item) => item.id === String(tenantId));
  if (!school) throw notFound('Établissement introuvable dans votre périmètre.');
  return school;
}

export function unitRow(ministryId, unitId) {
  return unitId ? get('SELECT * FROM ministry_units WHERE id = ? AND ministry_id = ?', String(unitId), ministryId) : null;
}

function unitPublic(row) {
  const schools = get('SELECT COUNT(*) AS n FROM ministry_unit_schools WHERE unit_id = ?', row.id)?.n ?? 0;
  const roles = get("SELECT COUNT(*) AS n FROM ministry_roles WHERE unit_id = ? AND status = 'actif'", row.id)?.n ?? 0;
  const members = get("SELECT COUNT(*) AS n FROM users WHERE ministry_unit_id = ? AND deleted_at IS NULL", row.id)?.n ?? 0;
  return { id: row.id, name: row.name, status: row.status, schools, roles, members, createdAt: row.created_at };
}

/** Ministères visibles : l'espace pays voit toutes les unités, un ministère ne voit que la sienne. */
export function unitsInScope(scope) {
  const rows = scope.isSpace
    ? all('SELECT * FROM ministry_units WHERE ministry_id = ? ORDER BY name', scope.ministry.id)
    : all('SELECT * FROM ministry_units WHERE ministry_id = ? AND id = ? ORDER BY name', scope.ministry.id, scope.unitId);
  return rows.map(unitPublic);
}

function roleRow(ministryId, roleId) {
  return get('SELECT * FROM ministry_roles WHERE id = ? AND ministry_id = ?', String(roleId), ministryId);
}

function rolePublic(row) {
  return {
    id: row.id, label: row.label, scope: row.scope ?? '', unitId: row.unit_id ?? null,
    status: row.status, createdAt: row.created_at,
    permissions: parsePermissions(row.permissions), builtin: Boolean(row.builtin),
  };
}

/** Rôles visibles : rôles de l'espace pays (sans unité) et rôles de l'unité. */
export function rolesInScope(scope) {
  const rows = scope.isSpace
    ? all('SELECT * FROM ministry_roles WHERE ministry_id = ? ORDER BY label', scope.ministry.id)
    : all('SELECT * FROM ministry_roles WHERE ministry_id = ? AND (unit_id IS NULL OR unit_id = ?) ORDER BY label',
      scope.ministry.id, scope.unitId);
  return rows.map(rolePublic);
}

function memberPublic(row) {
  return {
    id: row.id, name: row.name, email: row.email, phone: row.phone ?? null, status: row.status,
    unitId: row.ministry_unit_id ?? null, roleId: row.ministry_role_id ?? null,
    unitName: row.unit_name ?? null, roleLabel: row.role_label ?? null, lastLoginAt: row.last_login_at ?? null,
    createdAt: row.created_at,
  };
}

const MEMBER_COLUMNS = `u.id, u.name, u.email, u.phone, COALESCE(u.status, 'actif') AS status, u.ministry_unit_id,
  u.ministry_role_id, u.last_login_at, u.created_at, mu.name AS unit_name, mr.label AS role_label`;

/** Membres visibles : l'espace pays voit tout le ministère ; une unité ne voit que ses membres. */
export function membersInScope(scope) {
  const base = `SELECT ${MEMBER_COLUMNS} FROM users u
    LEFT JOIN ministry_units mu ON mu.id = u.ministry_unit_id
    LEFT JOIN ministry_roles mr ON mr.id = u.ministry_role_id
    WHERE u.ministry_id = ? AND u.deleted_at IS NULL`;
  const rows = scope.isSpace
    ? all(`${base} ORDER BY u.name`, scope.ministry.id)
    : all(`${base} AND u.ministry_unit_id = ? ORDER BY u.name`, scope.ministry.id, scope.unitId);
  return rows.map(memberPublic);
}

/* ------------------------------------------------------------------ actions */

/** Unité visée par une action : l'espace pays choisit ; un ministère ne peut viser que la sienne. */
const targetUnitFor = (scope, requestedUnitId) => {
  if (scope.isSpace) return requestedUnitId || null;
  if (requestedUnitId && String(requestedUnitId) !== scope.unitId) {
    throw forbidden('Vous ne pouvez agir que pour votre ministère.');
  }
  return scope.unitId;
};

export function requireSpace(scope, message = 'Cette action est réservée à l’espace pays du ministère.') {
  if (!scope.isSpace) throw forbidden(message);
}

export function createMinistry({ countryCode, name, contactEmail, actorId, req }) {
  const country = AFRICAN_COUNTRY_BY_CODE.get(String(countryCode).toUpperCase());
  if (!country) throw badRequest('Pays inconnu.');
  if (get('SELECT id FROM ministries WHERE country_code = ?', country.code)) {
    throw conflict('Ce pays a déjà un espace ministère.');
  }
  const id = uid('min');
  const ts = now();
  run(`INSERT INTO ministries (id, country_code, country_name, name, contact_email, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'actif', ?, ?, ?)`,
  id, country.code, country.name, name.trim(), contactEmail ? contactEmail.toLowerCase().trim() : null, actorId ?? null, ts, ts);
  run(`INSERT INTO ministry_roles (id, ministry_id, unit_id, label, scope, status, permissions, builtin, created_by, created_at, updated_at)
       VALUES (?, ?, NULL, ?, 'Accès complet à l’espace', 'actif', ?, 1, ?, ?, ?)`,
  headRoleId(id), id, HEAD_ROLE_LABEL, JSON.stringify(ALL_PERMISSIONS), actorId ?? null, ts, ts);
  recordAudit({ req, action: 'ministere.cree', entity: 'ministry', entityId: id, after: { pays: country.name, nom: name.trim() } });
  return ministryPublic(ministryRow(id));
}

export function updateMinistry(ministryId, patch, { req }) {
  const current = ministryRow(ministryId);
  if (!current) throw notFound('Espace ministère introuvable.');
  const next = {
    name: patch.name?.trim() ?? current.name,
    contactEmail: patch.contactEmail !== undefined ? (patch.contactEmail ? patch.contactEmail.toLowerCase().trim() : null) : current.contact_email,
    status: patch.status ?? current.status,
  };
  run('UPDATE ministries SET name = ?, contact_email = ?, status = ?, updated_at = ? WHERE id = ?',
    next.name, next.contactEmail, next.status, now(), ministryId);
  recordAudit({
    req, action: 'ministere.modifie', entity: 'ministry', entityId: ministryId,
    before: { nom: current.name, statut: current.status }, after: { nom: next.name, statut: next.status },
  });
  return ministryPublic(ministryRow(ministryId));
}

export function createUnit(scope, { name }, { req }) {
  requireSpace(scope);
  requirePermission(scope, 'gerer_ministeres');
  const label = name.trim();
  if (get('SELECT id FROM ministry_units WHERE ministry_id = ? AND lower(name) = lower(?)', scope.ministry.id, label)) {
    throw conflict('Un ministère porte déjà ce nom.');
  }
  const id = uid('unt');
  const ts = now();
  run(`INSERT INTO ministry_units (id, ministry_id, name, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, 'actif', ?, ?, ?)`, id, scope.ministry.id, label, req?.user?.id ?? null, ts, ts);
  recordAudit({ req, action: 'ministere.unite_creee', entity: 'ministry_unit', entityId: id, after: { nom: label } });
  return unitPublic(unitRow(scope.ministry.id, id));
}

export function updateUnit(scope, unitId, patch, { req }) {
  requireSpace(scope);
  requirePermission(scope, 'gerer_ministeres');
  const current = unitRow(scope.ministry.id, unitId);
  if (!current) throw notFound('Ministère introuvable.');
  const next = { name: patch.name?.trim() ?? current.name, status: patch.status ?? current.status };
  if (next.name.toLowerCase() !== current.name.toLowerCase()
      && get('SELECT id FROM ministry_units WHERE ministry_id = ? AND lower(name) = lower(?) AND id <> ?', scope.ministry.id, next.name, current.id)) {
    throw conflict('Un ministère porte déjà ce nom.');
  }
  run('UPDATE ministry_units SET name = ?, status = ?, updated_at = ? WHERE id = ?', next.name, next.status, now(), current.id);
  recordAudit({
    req, action: 'ministere.unite_modifiee', entity: 'ministry_unit', entityId: current.id,
    before: { nom: current.name, statut: current.status }, after: { nom: next.name, statut: next.status },
  });
  return unitPublic(unitRow(scope.ministry.id, current.id));
}

/** Liaison d'un établissement à un ministère : il doit être dans le pays de l'espace et validé. */
export function linkSchool(scope, unitId, tenantId, { req }) {
  requireSpace(scope);
  requirePermission(scope, 'gerer_etablissements');
  const unit = unitRow(scope.ministry.id, unitId);
  if (!unit) throw notFound('Ministère introuvable.');
  const tenant = get(`SELECT id, name, country_code FROM tenants t WHERE t.id = ? AND ${EXCLUDED_SQL}`,
    String(tenantId), ...EXCLUDED_TENANTS);
  if (!tenant) throw notFound('Établissement introuvable.');
  if (tenant.country_code !== scope.ministry.country_code) {
    throw badRequest('Cet établissement n’est pas dans le pays de l’espace ministère.');
  }
  run('INSERT OR IGNORE INTO ministry_unit_schools (unit_id, tenant_id, linked_by, linked_at) VALUES (?, ?, ?, ?)',
    unit.id, tenant.id, req?.user?.id ?? null, now());
  recordAudit({ req, action: 'ministere.ecole_liee', entity: 'ministry_unit', entityId: unit.id, after: { ministere: unit.name, etablissement: tenant.name } });
  return { ok: true };
}

export function unlinkSchool(scope, unitId, tenantId, { req }) {
  requireSpace(scope);
  requirePermission(scope, 'gerer_etablissements');
  const unit = unitRow(scope.ministry.id, unitId);
  if (!unit) throw notFound('Ministère introuvable.');
  const removed = run('DELETE FROM ministry_unit_schools WHERE unit_id = ? AND tenant_id = ?', unit.id, String(tenantId));
  if (!removed.changes) throw notFound('Cet établissement n’est pas lié à ce ministère.');
  recordAudit({ req, action: 'ministere.ecole_retiree', entity: 'ministry_unit', entityId: unit.id, after: { etablissement: String(tenantId) } });
  return { ok: true };
}

export function createRole(scope, { label, scopeText, unitId, permissions }, { req }) {
  requirePermission(scope, 'gerer_roles');
  const granted = grantablePermissions(scope, permissions ?? ['voir']);
  // Un ministère ne crée des rôles que pour lui-même ; l'espace pays peut viser une unité ou tout le pays.
  const targetUnit = targetUnitFor(scope, unitId);
  if (targetUnit && !unitRow(scope.ministry.id, targetUnit)) throw notFound('Ministère introuvable.');
  const name = label.trim();
  if (get('SELECT id FROM ministry_roles WHERE ministry_id = ? AND ifnull(unit_id, \'\') = ifnull(?, \'\') AND lower(label) = lower(?)',
    scope.ministry.id, targetUnit, name)) {
    throw conflict('Ce rôle existe déjà ici.');
  }
  const id = uid('mrl');
  const ts = now();
  run(`INSERT INTO ministry_roles (id, ministry_id, unit_id, label, scope, status, permissions, builtin, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'actif', ?, 0, ?, ?, ?)`,
  id, scope.ministry.id, targetUnit, name, (scopeText ?? '').trim(), JSON.stringify(granted), req?.user?.id ?? null, ts, ts);
  recordAudit({ req, action: 'ministere.role_cree', entity: 'ministry_role', entityId: id, after: { role: name, unite: targetUnit, permissions: granted } });
  return rolePublic(roleRow(scope.ministry.id, id));
}

export function updateRole(scope, roleId, patch, { req }) {
  requirePermission(scope, 'gerer_roles');
  const current = roleRow(scope.ministry.id, roleId);
  if (!current) throw notFound('Rôle introuvable.');
  if (!scope.isSpace) {
    if (current.unit_id !== scope.unitId) throw forbidden('Ce rôle n’appartient pas à votre ministère.');
  }
  if (current.builtin && (patch.status === 'archive' || patch.permissions)) {
    throw forbidden('Le rôle Responsable du ministère ne peut pas être archivé ni réduit.');
  }
  const nextPermissions = patch.permissions ? grantablePermissions(scope, patch.permissions) : parsePermissions(current.permissions);
  const next = { label: patch.label?.trim() ?? current.label, status: patch.status ?? current.status };
  run('UPDATE ministry_roles SET label = ?, status = ?, permissions = ?, updated_at = ? WHERE id = ?',
    next.label, next.status, JSON.stringify(nextPermissions), now(), current.id);
  recordAudit({
    req, action: 'ministere.role_modifie', entity: 'ministry_role', entityId: current.id,
    before: { role: current.label, statut: current.status, permissions: parsePermissions(current.permissions) },
    after: { role: next.label, statut: next.status, permissions: nextPermissions },
  });
  return rolePublic(roleRow(scope.ministry.id, current.id));
}

/** Contrôle d'un établissement du périmètre ; chaque contrôle est conservé et tracé. */
/**
 * Tableau de bord du ministère : une ligne par établissement lié, agrégats lus dans les tables
 * de l'établissement. Le périmètre vient de `scopeOf` (base), jamais du client.
 */
export function dashboard(scope) {
  const today = todayISO();
  // Périmètre identique à la liste des établissements : tout le pays, ou les établissements liés du ministère.
  const schools = schoolsInScope(scope).map((school) => {
    const t = school.id;
    const count = (sql) => get(sql, t)?.n ?? 0;
    const students = count(`SELECT COUNT(*) AS n FROM students WHERE school_id = ? AND status = 'actif'`);
    const teachers = count(`SELECT COUNT(*) AS n FROM teachers WHERE school_id = ? AND status = 'actif'`);
    const classes = count(`SELECT COUNT(*) AS n FROM classes WHERE school_id = ?`);
    // La présence n'a pas de school_id : elle se rattache à l'établissement par l'élève.
    const attendance = get(
      `SELECT COUNT(*) AS recorded,
              SUM(CASE WHEN a.status IN ('present','retard') THEN 1 ELSE 0 END) AS present
       FROM attendance a JOIN students s ON s.id = a.student_id
       WHERE s.school_id = ? AND a.date = ?`, t, today) ?? {};
    const control = get(
      `SELECT status, note, created_at FROM ministry_controls WHERE ministry_id = ? AND tenant_id = ?
       ORDER BY created_at DESC LIMIT 1`, scope.ministry.id, t);
    return {
      tenantId: t,
      name: school.name,
      status: school.status,
      units: school.units ?? null,
      students,
      teachers,
      classes,
      attendanceDate: today,
      attendanceRecorded: Number(attendance.recorded ?? 0),
      attendancePresent: Number(attendance.present ?? 0),
      lastControl: control ? { status: control.status, note: control.note ?? '', at: control.created_at } : null,
    };
  });
  const totals = schools.reduce((acc, row) => ({
    schools: acc.schools + 1,
    students: acc.students + row.students,
    teachers: acc.teachers + row.teachers,
    classes: acc.classes + row.classes,
  }), { schools: 0, students: 0, teachers: 0, classes: 0 });
  // Tous les membres visibles dans le périmètre (le pays voit tout, une unité ses propres membres).
  const members = membersInScope(scope);
  const users = {
    totals: {
      total: members.length,
      active: members.filter((member) => member.status === 'actif').length,
      suspended: members.filter((member) => member.status !== 'actif').length,
      neverConnected: members.filter((member) => !member.lastLoginAt).length,
    },
    items: members,
  };
  return { country: scope.ministry.country_name, schools, totals, users, permissions: scope.permissions };
}

export function recordControl(scope, tenantId, { status, note }, { req }) {
  requirePermission(scope, 'controler');
  const school = schoolInScope(scope, tenantId);
  if (!MINISTRY_CONTROL_STATUSES.includes(status)) throw badRequest('Statut de contrôle inconnu.');
  const id = uid('mct');
  run(`INSERT INTO ministry_controls (id, ministry_id, tenant_id, status, note, author_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`, id, scope.ministry.id, school.id, status, (note ?? '').trim() || null, req?.user?.id ?? null, now());
  recordAudit({ req, action: 'ministere.controle', entity: 'tenant', entityId: school.id, after: { statut: status, ministere: scope.ministry.country_name } });
  return { id };
}

export function controlsFor(scope, tenantId) {
  schoolInScope(scope, tenantId);
  return all(
    `SELECT c.id, c.status, c.note, c.created_at, u.name AS author
       FROM ministry_controls c LEFT JOIN users u ON u.id = c.author_id
      WHERE c.ministry_id = ? AND c.tenant_id = ? ORDER BY c.created_at DESC LIMIT 30`,
    scope.ministry.id, String(tenantId),
  ).map((row) => ({ id: row.id, status: row.status, note: row.note ?? null, createdAt: row.created_at, author: row.author ?? null }));
}

/** Documents officiels contrôlables : cartes émises et leur validité, pour un établissement du périmètre. */
export function documentsFor(scope, tenantId) {
  schoolInScope(scope, tenantId);
  const cards = get(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN card_issued_at IS NOT NULL THEN 1 ELSE 0 END) AS issued
       FROM students WHERE school_id = ?`, String(tenantId),
  ) ?? { total: 0, issued: 0 };
  const teachers = get(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN card_issued_at IS NOT NULL THEN 1 ELSE 0 END) AS issued
       FROM teachers WHERE school_id = ?`, String(tenantId),
  ) ?? { total: 0, issued: 0 };
  return {
    studentCards: { total: Number(cards.total ?? 0), issued: Number(cards.issued ?? 0) },
    teacherCards: { total: Number(teachers.total ?? 0), issued: Number(teachers.issued ?? 0) },
  };
}

/** Invitation d'un membre : lien sécurisé à usage unique (72 h), jamais de mot de passe envoyé. */
export async function inviteMember(scope, { name, email, phone, unitId, roleId }, { req }) {
  requirePermission(scope, 'gerer_membres');
  const targetUnit = targetUnitFor(scope, unitId);
  if (targetUnit && !unitRow(scope.ministry.id, targetUnit)) throw notFound('Ministère introuvable.');
  const role = roleId ? roleRow(scope.ministry.id, roleId) : null;
  if (roleId && (!role || role.status !== 'actif')) throw badRequest('Ce rôle n’est pas disponible.');
  if (role && role.unit_id && role.unit_id !== targetUnit) throw badRequest('Ce rôle appartient à un autre ministère.');
  assertRoleGrantable(scope, role);
  const address = email.toLowerCase().trim();
  if (get('SELECT id FROM users WHERE lower(email) = ?', address)) throw badRequest('Cette adresse est déjà utilisée.');
  const id = uid('usr');
  const ts = now();
  const title = role?.label ?? 'Membre du ministère';
  run(
    `INSERT INTO users (id, email, password_hash, name, role, phone, title, avatar_color, platform_role,
       platform_custom_role_id, tenant_id, created_at, updated_at, status, must_change_password,
       ministry_id, ministry_unit_id, ministry_role_id)
     VALUES (?, ?, '!invitation', ?, 'staff', ?, ?, '#0f766e', NULL, NULL, NULL, ?, ?, 'actif', 0, ?, ?, ?)`,
    id, address, name.trim(), phone ?? null, title, ts, ts, scope.ministry.id, targetUnit, role?.id ?? null,
  );
  recordAudit({ req, action: 'ministere.membre_invite', entity: 'user', entityId: id, after: { membre: name.trim(), unite: targetUnit, role: role?.label ?? null } });
  const accessLink = issueAccessLink({ userId: id, tenantId: null, createdBy: req?.user?.id ?? null, kind: MINISTRY_ACCESS_KIND });
  const delivery = await deliverAccessLink({
    accessLink, toEmail: address, toPhone: phone ?? null, tenantId: null,
    name: name.trim(), schoolName: scope.ministry.country_name, roleLabel: title,
    loginIdentifier: address, recipientType: 'staff',
  }).catch(() => ({ emailDelivery: { status: 'echec' }, smsDelivery: null }));
  return {
    member: memberPublic(get(`SELECT ${MEMBER_COLUMNS} FROM users u
      LEFT JOIN ministry_units mu ON mu.id = u.ministry_unit_id
      LEFT JOIN ministry_roles mr ON mr.id = u.ministry_role_id WHERE u.id = ?`, id)),
    accessLink,
    emailStatus: delivery.emailDelivery?.status ?? 'echec',
    smsStatus: delivery.smsDelivery?.status ?? null,
  };
}

export function updateMember(scope, userId, patch, { req }) {
  requirePermission(scope, 'gerer_membres');
  const current = get(
    `SELECT r.permissions FROM users u LEFT JOIN ministry_roles r ON r.id = u.ministry_role_id WHERE u.id = ?`, userId);
  if (current) assertRoleGrantable(scope, { permissions: current.permissions });
  const member = get('SELECT * FROM users WHERE id = ? AND ministry_id = ? AND deleted_at IS NULL', String(userId), scope.ministry.id);
  if (!member) throw notFound('Membre introuvable.');
  if (!scope.isSpace) {
    if (member.ministry_unit_id !== scope.unitId) throw forbidden('Ce membre n’appartient pas à votre ministère.');
  }
  const fields = [];
  const params = [];
  if (patch.name) { fields.push('name = ?'); params.push(patch.name.trim()); }
  if (patch.phone !== undefined) { fields.push('phone = ?'); params.push(patch.phone || null); }
  if (patch.email) {
    const address = patch.email.toLowerCase().trim();
    if (get('SELECT id FROM users WHERE lower(email) = ? AND id <> ?', address, member.id)) throw badRequest('Cette adresse est déjà utilisée.');
    fields.push('email = ?'); params.push(address);
  }
  if (patch.unitId !== undefined) {
    const targetUnit = patch.unitId || null;
    if (!scope.isSpace && targetUnit !== scope.unitId) throw forbidden('Vous ne pouvez agir que pour votre ministère.');
    if (targetUnit && !unitRow(scope.ministry.id, targetUnit)) throw notFound('Ministère introuvable.');
    fields.push('ministry_unit_id = ?', 'ministry_role_id = ?'); params.push(targetUnit, null);
  }
  if (patch.roleId !== undefined) {
    if (patch.roleId) {
      const role = roleRow(scope.ministry.id, patch.roleId);
      if (!role || role.status !== 'actif') throw badRequest('Ce rôle n’est pas disponible.');
      const unitNow = patch.unitId !== undefined ? (patch.unitId || null) : member.ministry_unit_id;
      if (role.unit_id && role.unit_id !== unitNow) throw badRequest('Ce rôle appartient à un autre ministère.');
      if (!scope.isSpace && role.unit_id && role.unit_id !== scope.unitId) throw forbidden('Ce rôle n’appartient pas à votre ministère.');
      assertRoleGrantable(scope, role);
      fields.push('ministry_role_id = ?', 'title = ?'); params.push(role.id, role.label);
    } else {
      fields.push('ministry_role_id = ?'); params.push(null);
    }
  }
  if (patch.status) {
    fields.push('status = ?'); params.push(patch.status);
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), member.id);
  run(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, ...params);
  if (patch.status === 'suspendu') revokeAllSessions(member.id);
  recordAudit({
    req, action: 'ministere.membre_modifie', entity: 'user', entityId: member.id,
    before: { membre: member.name, statut: member.status ?? 'actif', unite: member.ministry_unit_id },
    after: { membre: patch.name ?? member.name, statut: patch.status ?? member.status ?? 'actif' },
  });
  return memberPublic(get(`SELECT ${MEMBER_COLUMNS} FROM users u
    LEFT JOIN ministry_units mu ON mu.id = u.ministry_unit_id
    LEFT JOIN ministry_roles mr ON mr.id = u.ministry_role_id WHERE u.id = ?`, member.id));
}

/** Vue d'ensemble d'un espace, pour la super-administration. */
export function ministryOverview(ministryId) {
  const ministry = ministryRow(ministryId);
  if (!ministry) throw notFound('Espace ministère introuvable.');
  const scope = platformScope(ministry.id);
  return {
    ministry: ministryPublic(ministry),
    units: unitsInScope(scope),
    roles: rolesInScope(scope),
    members: membersInScope(scope),
    schools: schoolsInScope(scope),
  };
}

export function ministrySummaryList() {
  return all(
    `SELECT m.*,
       (SELECT COUNT(*) FROM ministry_units u WHERE u.ministry_id = m.id AND u.status = 'actif') AS units,
       (SELECT COUNT(*) FROM users x WHERE x.ministry_id = m.id AND x.deleted_at IS NULL) AS members,
       (SELECT COUNT(*) FROM tenants t WHERE t.country_code = m.country_code AND t.sandbox_expires_at IS NULL) AS schools
     FROM ministries m ORDER BY m.country_name`,
  ).map((row) => ({ ...ministryPublic(row), units: row.units, members: row.members, schools: row.schools }));
}

export { now, uid };
