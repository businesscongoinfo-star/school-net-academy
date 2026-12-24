/**
 * Données propres à un établissement : export intégral, empreintes de contrôle
 * et suppression opérationnelle avec conservation d'une archive.
 *
 * Le périmètre est découvert depuis le schéma SQLite (`school_id` / `tenant_id`)
 * plutôt que depuis une liste de quelques écrans : les nouvelles tables
 * cloisonnées sont ainsi incluses automatiquement. Les tables enfants sans
 * identifiant d'école sont suivies par leurs clés étrangères ou par les liens
 * relationnels historiques déclarés ci-dessous.
 */
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { all, db, get, now, run } from './db.js';

const QUOTE = (name) => `"${String(name).replace(/"/g, '""')}"`;

/** Tables d'authentification ou de reprise contenant des secrets éphémères. */
const AUTH_EXPORT_EXCLUSIONS = new Set([
  'access_links', 'client_mutations', 'email_code_challenges', 'google_identities',
  'impersonation_tokens', 'login_events', 'password_resets', 'sessions',
]);
const INTERNAL_EXPORT_EXCLUSIONS = new Set(['tenant_archives', ...AUTH_EXPORT_EXCLUSIONS]);
const REDACTED_COLUMNS = {
  users: ['password_hash', 'mfa_secret', 'mfa_recovery', 'platform_role'],
  admissions: ['public_token'],
  email_outbox: ['html', 'text_body'],
  payment_intents: ['payload.*'],
  payroll_profiles: ['mobile_money_phone_encrypted', 'bank_account_encrypted'],
  payroll_items: ['destination_encrypted'],
  resource_download_tokens: ['token_hash'],
  sms_outbox: ['body', 'body_encrypted'],
  student_invitations: ['token_hash'],
};

const SENSITIVE_LINK_QUERY_KEY = /^(?:token|access_token|refresh_token|secret|key|authorization)$/i;

function isSensitivePayloadKey(key) {
  const normalized = String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
  return ['token', 'secret', 'authorization', 'credential', 'password', 'apikey', 'cookie', 'url', 'link', 'privatekey', 'sessionid']
    .some((sensitive) => normalized.includes(sensitive));
}

/**
 * Quelques tables historiques ne déclarent pas de FOREIGN KEY malgré leurs
 * colonnes de liaison. Ces relations garantissent que les échéanciers, les
 * messages d'assistance et les affectations financières suivent leurs parents.
 * `archiveOnly` indique une archive financière de plateforme qui reste en place
 * après la suppression opérationnelle de l'école.
 */
const EXTRA_RELATIONS = {
  fee_plan_items: [{ parent: 'fee_plans', childColumns: ['plan_id'], parentColumns: ['id'] }],
  invoice_items: [{ parent: 'invoices', childColumns: ['invoice_id'], parentColumns: ['id'] }],
  payment_allocations: [
    { parent: 'payments', childColumns: ['payment_id'], parentColumns: ['id'] },
    { parent: 'invoices', childColumns: ['invoice_id'], parentColumns: ['id'] },
    { parent: 'invoice_items', childColumns: ['item_id'], parentColumns: ['id'] },
  ],
  support_messages: [{ parent: 'support_tickets', childColumns: ['ticket_id'], parentColumns: ['id'] }],
  platform_financial_archives: [
    { parent: 'subscriptions', childColumns: ['record_id'], parentColumns: ['id'], predicate: "kind = 'subscription'", archiveOnly: true },
    { parent: 'payments', childColumns: ['record_id'], parentColumns: ['id'], predicate: "kind = 'school_payment'", archiveOnly: true },
  ],
  platform_financial_archive_events: [
    { parent: 'subscriptions', childColumns: ['record_id'], parentColumns: ['id'], predicate: "kind = 'subscription'", archiveOnly: true },
    { parent: 'payments', childColumns: ['record_id'], parentColumns: ['id'], predicate: "kind = 'school_payment'", archiveOnly: true },
  ],
};

/** Authentification non scopée (sans FK) : on efface les dépendances des comptes retirés. */
const DELETE_ONLY_RELATIONS = {
  login_events: [{ parent: 'users', childColumns: ['user_id'], parentColumns: ['id'] }],
  password_resets: [{ parent: 'users', childColumns: ['user_id'], parentColumns: ['id'] }],
};

function tableCatalog() {
  const names = all("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .map((row) => row.name);
  return new Map(names.map((name) => {
    const info = db.prepare(`PRAGMA table_info(${QUOTE(name)})`).all();
    const columns = new Set(info.map((column) => column.name));
    const primaryKey = info.filter((column) => Number(column.pk) > 0)
      .sort((a, b) => Number(a.pk) - Number(b.pk)).map((column) => column.name);
    return [name, {
      name,
      columns,
      primaryKey,
      scopeColumns: ['school_id', 'tenant_id'].filter((column) => columns.has(column)),
    }];
  }));
}

function orderedByPrimaryKey(table, rows) {
  const keys = table?.primaryKey ?? [];
  if (!keys.length) return rows;
  return [...rows].sort((left, right) => {
    const a = JSON.stringify(keys.map((key) => left[key] ?? null));
    const b = JSON.stringify(keys.map((key) => right[key] ?? null));
    return a.localeCompare(b);
  });
}

function readRows(table, where, params = []) {
  const order = table.primaryKey.length
    ? ` ORDER BY ${table.primaryKey.map(QUOTE).join(', ')}`
    : '';
  return all(`SELECT * FROM ${QUOTE(table.name)} WHERE ${where}${order}`, ...params);
}

function scopeWhere(table, tenantId) {
  const clauses = table.scopeColumns.map((column) => `${QUOTE(column)} = ?`);
  return { sql: clauses.length ? `(${clauses.join(' OR ')})` : '0 = 1', params: clauses.map(() => tenantId) };
}

function readScopeRows(table, tenantId, tenant) {
  if (table.name === 'users') {
    const clauses = [];
    const params = [];
    if (table.columns.has('tenant_id')) { clauses.push(`${QUOTE('tenant_id')} = ?`); params.push(tenantId); }
    if (table.columns.has('home_tenant_id')) { clauses.push(`${QUOTE('home_tenant_id')} = ?`); params.push(tenantId); }
    // Inclure le propriétaire même si une ancienne base n'a pas encore relié son compte.
    if (tenant?.owner_id) { clauses.push(`${QUOTE('id')} = ?`); params.push(tenant.owner_id); }
    return clauses.length ? readRows(table, clauses.join(' OR '), params) : [];
  }
  const scope = scopeWhere(table, tenantId);
  return readRows(table, scope.sql, scope.params);
}

function rowIdentity(table, row) {
  if (table.primaryKey.length) return JSON.stringify(table.primaryKey.map((column) => row[column] ?? null));
  return JSON.stringify(row);
}

function addRows(rowsByTable, table, rows) {
  let rowsByKey = rowsByTable.get(table.name);
  if (!rowsByKey) {
    rowsByKey = new Map();
    rowsByTable.set(table.name, rowsByKey);
  }
  let added = 0;
  for (const row of rows) {
    const key = rowIdentity(table, row);
    if (rowsByKey.has(key)) continue;
    rowsByKey.set(key, row);
    added += 1;
  }
  return added;
}

function relationSpecs(catalog, { deletion = false } = {}) {
  const specs = [];
  for (const child of catalog.values()) {
    const foreignKeys = db.prepare(`PRAGMA foreign_key_list(${QUOTE(child.name)})`).all();
    const grouped = new Map();
    for (const key of foreignKeys) {
      if (!catalog.has(key.table)) continue;
      const group = grouped.get(key.id) ?? [];
      group.push(key);
      grouped.set(key.id, group);
    }
    for (const group of grouped.values()) {
      group.sort((a, b) => Number(a.seq) - Number(b.seq));
      const parent = catalog.get(group[0].table);
      const childColumns = group.map((key) => key.from);
      const parentColumns = group.map((key, index) => key.to || parent.primaryKey[index] || parent.primaryKey[0]);
      if (childColumns.some((column) => !column) || parentColumns.some((column) => !column)) continue;
      specs.push({ child: child.name, parent: parent.name, childColumns, parentColumns, archiveOnly: false });
    }
  }
  for (const [childName, relations] of Object.entries(EXTRA_RELATIONS)) {
    if (!catalog.has(childName)) continue;
    for (const relation of relations) {
      if (!catalog.has(relation.parent)) continue;
      specs.push({ child: childName, ...relation });
    }
  }
  if (deletion) {
    for (const [childName, relations] of Object.entries(DELETE_ONLY_RELATIONS)) {
      if (!catalog.has(childName)) continue;
      for (const relation of relations) {
        if (!catalog.has(relation.parent)) continue;
        specs.push({ child: childName, ...relation, archiveOnly: false });
      }
    }
  }
  const seen = new Set();
  return specs.filter((spec) => {
    const key = `${spec.child}|${spec.parent}|${spec.childColumns.join(',')}|${spec.parentColumns.join(',')}|${spec.predicate ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function queryRelatedRows(spec, parentRows, catalog) {
  const child = catalog.get(spec.child);
  const parent = catalog.get(spec.parent);
  if (!child || !parent || !parentRows.length || !spec.childColumns.length) return [];
  const tuples = new Map();
  for (const row of parentRows) {
    const values = spec.parentColumns.map((column) => row[column]);
    if (values.some((value) => value === null || value === undefined)) continue;
    tuples.set(JSON.stringify(values), values);
  }
  const distinct = [...tuples.values()];
  if (!distinct.length) return [];
  const rows = [];
  // Stay below SQLite's parameter limit, including composite relationships.
  const perBatch = Math.max(1, Math.floor(700 / spec.childColumns.length));
  for (let start = 0; start < distinct.length; start += perBatch) {
    const batch = distinct.slice(start, start + perBatch);
    const clauses = batch.map(() => `(${spec.childColumns.map((column) => `${QUOTE(column)} = ?`).join(' AND ')})`);
    const where = [clauses.join(' OR '), spec.predicate ? `(${spec.predicate})` : null].filter(Boolean).join(' AND ');
    rows.push(...all(
      `SELECT * FROM ${QUOTE(child.name)} WHERE ${where}`,
      ...batch.flat(),
    ));
  }
  return orderedByPrimaryKey(child, rows);
}

function collectRows(tenantId, tenant, catalog, { deletion = false } = {}) {
  const rowsByTable = new Map();
  const scopeTables = [];
  const omittedTables = deletion
    ? []
    : [...AUTH_EXPORT_EXCLUSIONS].filter((name) => catalog.has(name));

  for (const table of catalog.values()) {
    if (table.name === 'tenant_archives') continue;
    if (table.name === 'tenants') {
      addRows(rowsByTable, table, [tenant]);
      scopeTables.push(table.name);
      continue;
    }
    if (table.scopeColumns.length) {
      scopeTables.push(table.name);
      if (!deletion && INTERNAL_EXPORT_EXCLUSIONS.has(table.name)) {
        omittedTables.push(table.name);
        continue;
      }
      addRows(rowsByTable, table, readScopeRows(table, tenantId, tenant));
    }
  }

  // Réglages par établissement : ces deux familles utilisent une clé préfixée,
  // pas une colonne school_id / tenant_id. Les réglages globaux ne sont jamais exportés.
  if (catalog.has('app_settings')) {
    const settingsTable = catalog.get('app_settings');
    const settingKeys = [`attendance_automation:${tenantId}`, `notifications:${tenantId}`];
    const rows = all(
      `SELECT * FROM ${QUOTE('app_settings')} WHERE key IN (?, ?) ORDER BY key`,
      ...settingKeys,
    );
    addRows(rowsByTable, settingsTable, rows);
    scopeTables.push('app_settings');
  }

  // Tables sans école explicite : inclure uniquement les lignes reliées aux
  // enregistrements déjà sélectionnés, sans ouvrir le périmètre d'une autre école.
  const specs = relationSpecs(catalog, { deletion });
  for (const spec of specs) {
    const child = catalog.get(spec.child);
    if (!child || child.scopeColumns.length || spec.child === 'tenants' || spec.child === 'tenant_archives') continue;
    if (!deletion && INTERNAL_EXPORT_EXCLUSIONS.has(spec.child)) {
      omittedTables.push(spec.child);
      continue;
    }
    if (deletion && spec.archiveOnly) continue;
    if (!rowsByTable.has(spec.child)) addRows(rowsByTable, child, []);
  }

  let changed = true;
  while (changed) {
    changed = false;
    for (const spec of specs) {
      const child = catalog.get(spec.child);
      const parent = catalog.get(spec.parent);
      if (!child || !parent || child.scopeColumns.length || spec.child === 'tenants' || spec.child === 'tenant_archives') continue;
      if (deletion && spec.archiveOnly) continue;
      if (!deletion && INTERNAL_EXPORT_EXCLUSIONS.has(spec.child)) continue;
      const parentRows = [...(rowsByTable.get(spec.parent)?.values() ?? [])];
      if (!parentRows.length) continue;
      const related = queryRelatedRows(spec, parentRows, catalog);
      if (addRows(rowsByTable, child, related)) changed = true;
    }
  }

  return { rowsByTable, scopeTables: [...new Set(scopeTables)].sort(), omittedTables: [...new Set(omittedTables)].sort() };
}

function scrubSensitivePayload(value) {
  if (Array.isArray(value)) return value.map(scrubSensitivePayload);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !isSensitivePayloadKey(key))
    .map(([key, item]) => [key, scrubSensitivePayload(item)]));
}

function linkContainsSecret(value) {
  if (typeof value !== 'string' || !value.trim()) return false;
  try {
    const parsed = new URL(value, 'https://school-net.invalid');
    if ([...parsed.searchParams.keys()].some((key) => SENSITIVE_LINK_QUERY_KEY.test(key))) return true;
    return /^\/(?:dossier\/[^/]+|api\/resource-shop\/email-download\/[^/]+)$/i.test(parsed.pathname);
  } catch {
    return /(?:^|\/)dossier\/[^/?#]+|(?:^|\/)email-download\/[^/?#]+|(?:[?&])(?:token|access_token|refresh_token|secret|authorization)=/i.test(value);
  }
}

function sanitizedRow(tableName, row, tenantId) {
  const copy = { ...row };
  if (tableName === 'users') {
    // Un compte partagé peut être exporté avec l'école concernée, sans révéler
    // les rattachements qui pointent vers d'autres établissements.
    if (copy.tenant_id !== tenantId) delete copy.tenant_id;
    if (copy.home_tenant_id !== tenantId) delete copy.home_tenant_id;
  }
  for (const path of REDACTED_COLUMNS[tableName] ?? []) {
    const [column, nested] = path.split('.', 2);
    if (!nested) {
      delete copy[column];
      continue;
    }
    if (nested === '*') {
      try {
        const value = JSON.parse(copy[column]);
        if (!value || typeof value !== 'object') {
          delete copy[column];
          continue;
        }
        copy[column] = JSON.stringify(scrubSensitivePayload(value));
      } catch {
        delete copy[column];
      }
      continue;
    }
    try {
      const value = JSON.parse(copy[column]);
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        delete copy[column];
        continue;
      }
      delete value[nested];
      copy[column] = JSON.stringify(value);
    } catch {
      delete copy[column];
    }
  }
  if (tableName === 'notifications' && linkContainsSecret(copy.link)) copy.link = null;
  return copy;
}

function snapshotFromRows(tenantId, tenant, collected, exportedAt = now()) {
  const tables = {};
  const catalog = tableCatalog();
  for (const [name, table] of catalog) {
    if (name === 'tenant_archives' || INTERNAL_EXPORT_EXCLUSIONS.has(name)) continue;
    if (!table.scopeColumns.length && name !== 'app_settings'
      && !collected.rowsByTable.has(name) && name !== 'tenants') continue;
    const rows = [...(collected.rowsByTable.get(name)?.values() ?? [])];
    tables[name] = orderedByPrimaryKey(table, rows).map((row) => sanitizedRow(name, row, tenantId));
  }
  // Tenant metadata is always available in its own top-level property and in
  // `tables.tenants`, matching the simple table-oriented export format.
  if (!tables.tenants) tables.tenants = [{ ...tenant }];
  const redactedColumns = Object.fromEntries(Object.entries(REDACTED_COLUMNS)
    .filter(([name]) => Boolean(tables[name]))
    .map(([name, columns]) => [name, columns.filter((column) => catalog.get(name)?.columns.has(column.split('.', 1)[0]))])
    .filter(([, columns]) => columns.length));
  const conditionalRedactions = {
    ...(tables.users ? { users: ['tenant_id et home_tenant_id s’ils pointent vers un autre établissement'] } : {}),
    ...(tables.notifications ? { notifications: ['link lorsqu’il contient un jeton d’accès'] } : {}),
  };
  const manifest = {
    scope: 'un seul établissement',
    includedTables: Object.keys(tables).sort(),
    excludedTables: collected.omittedTables,
    redactedColumns,
    conditionalRedactions,
    note: 'Les mots de passe, secrets MFA, rôles de plateforme, rattachements à d’autres établissements, sessions, codes de vérification, identifiants OAuth, jetons et URL de paiement actifs ainsi que les contenus bruts des messages sortants sont exclus ou masqués.',
  };
  return {
    application: 'School Net Academy',
    format: 'school-net-tenant-archive',
    version: 3,
    exportedAt,
    tenant: { ...tenant },
    manifest,
    tables,
  };
}

function withReadSnapshot(callback) {
  db.exec('BEGIN');
  try {
    const value = callback();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* rien à annuler */ }
    throw error;
  }
}

/** Export complet, cohérent et strictement limité à l'établissement indiqué. */
export function collectTenantData(tenantId, { exportedAt = now(), transaction = true } = {}) {
  if (!tenantId) throw new Error('Identifiant d’établissement manquant.');
  const collect = () => {
    const tenant = get('SELECT * FROM tenants WHERE id = ?', tenantId);
    if (!tenant) throw new Error('Établissement introuvable.');
    const catalog = tableCatalog();
    const collected = collectRows(tenantId, tenant, catalog);
    return snapshotFromRows(tenantId, tenant, collected, exportedAt);
  };
  // `transaction: false` est réservé aux appelants qui possèdent déjà la
  // transaction, par exemple la vérification atomique juste avant suppression.
  return transaction ? withReadSnapshot(collect) : collect();
}

/** Compteurs + empreintes de contenu ; les empreintes ne révèlent aucune donnée. */
export function fingerprintTenantData(tenantId) {
  const snapshot = collectTenantData(tenantId);
  const counts = {};
  const hashes = {};
  for (const [table, rows] of Object.entries(snapshot.tables)) {
    counts[table] = rows.length;
    hashes[table] = crypto.createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  }
  return { counts, hashes };
}

/** Compression et empreinte d'intégrité pour le champ privé de `tenant_archives`. */
export function encodeTenantArchive(snapshot) {
  const json = JSON.stringify(snapshot);
  return {
    payloadGzip: zlib.gzipSync(Buffer.from(json, 'utf8'), { level: 6 }).toString('base64'),
    checksum: crypto.createHash('sha256').update(json).digest('hex'),
    bytes: Buffer.byteLength(json),
  };
}

export function decodeTenantArchive(payloadGzip, checksum) {
  const json = zlib.gunzipSync(Buffer.from(String(payloadGzip ?? ''), 'base64')).toString('utf8');
  const actual = crypto.createHash('sha256').update(json).digest('hex');
  if (!checksum || actual !== checksum) throw new Error('L’archive a échoué au contrôle d’intégrité.');
  return JSON.parse(json);
}

function tenantAlternatives(tenantId) {
  return all('SELECT id, owner_id, created_at FROM tenants WHERE id <> ? ORDER BY created_at, id', tenantId);
}

function planAffectedUsers(tenant, otherTenants, users) {
  const validTenantIds = new Set(otherTenants.map((row) => row.id));
  const ownedByUser = new Map();
  for (const other of otherTenants) {
    if (!other.owner_id) continue;
    const list = ownedByUser.get(other.owner_id) ?? [];
    list.push(other.id);
    ownedByUser.set(other.owner_id, list);
  }

  const toDelete = [];
  const toRetain = [];
  const updates = [];
  for (const user of users) {
    const ownedElsewhere = ownedByUser.get(user.id) ?? [];
    const candidates = [user.tenant_id, user.home_tenant_id, ...ownedElsewhere]
      .filter((id, index, list) => id && id !== tenant.id && validTenantIds.has(id) && list.indexOf(id) === index);
    const alternate = candidates[0] ?? null;
    const keep = Boolean(user.platform_role || alternate);
    if (!keep) {
      toDelete.push(user);
      continue;
    }
    toRetain.push(user);
    const nextTenantId = user.tenant_id && user.tenant_id !== tenant.id && validTenantIds.has(user.tenant_id)
      ? user.tenant_id : alternate;
    const nextHomeTenantId = user.home_tenant_id && user.home_tenant_id !== tenant.id && validTenantIds.has(user.home_tenant_id)
      ? user.home_tenant_id : nextTenantId;
    if (nextTenantId !== user.tenant_id || nextHomeTenantId !== user.home_tenant_id) {
      updates.push({ id: user.id, tenantId: nextTenantId ?? null, homeTenantId: nextHomeTenantId ?? null });
    }
  }
  return { toDelete, toRetain, updates };
}

function readAffectedUsers(tenant) {
  const table = tableCatalog().get('users');
  if (!table) return [];
  const clauses = [];
  const params = [];
  if (table.columns.has('tenant_id')) { clauses.push('tenant_id = ?'); params.push(tenant.id); }
  if (table.columns.has('home_tenant_id')) { clauses.push('home_tenant_id = ?'); params.push(tenant.id); }
  if (tenant.owner_id) { clauses.push('id = ?'); params.push(tenant.owner_id); }
  return clauses.length ? all(`SELECT * FROM users WHERE ${clauses.join(' OR ')} ORDER BY id`, ...params) : [];
}

function addDirectDeletionRows(rowsByTable, catalog, tenant, userIdsToDelete) {
  for (const table of catalog.values()) {
    if (!table.scopeColumns.length || ['tenants', 'tenant_archives', 'audit_log'].includes(table.name)) continue;
    if (table.name === 'users') {
      const ids = [...userIdsToDelete];
      if (!ids.length) { addRows(rowsByTable, table, []); continue; }
      const chunks = [];
      for (let i = 0; i < ids.length; i += 700) {
        const batch = ids.slice(i, i + 700);
        chunks.push(...all(`SELECT * FROM users WHERE id IN (${batch.map(() => '?').join(',')})`, ...batch));
      }
      addRows(rowsByTable, table, chunks);
      continue;
    }
    const scope = scopeWhere(table, tenant.id);
    addRows(rowsByTable, table, readRows(table, scope.sql, scope.params));
  }
}

function deletionOrder(rowsByTable, specs) {
  const remaining = new Set(rowsByTable.keys());
  const childrenByParent = new Map([...remaining].map((name) => [name, new Set()]));
  for (const spec of specs) {
    if (spec.archiveOnly || !remaining.has(spec.child) || !remaining.has(spec.parent)) continue;
    if (spec.child === spec.parent) continue;
    childrenByParent.get(spec.parent).add(spec.child);
  }
  const result = [];
  while (remaining.size) {
    // Delete leaves first: every child that references a candidate parent must
    // already be removed before that parent row is touched.
    const ready = [...remaining].filter((name) => [...(childrenByParent.get(name) ?? [])].every((child) => !remaining.has(child))).sort();
    // A cycle is not expected in the school schema. This deterministic fallback
    // is still protected by the enclosing transaction and FK checks.
    const batch = ready.length ? ready : [...remaining].sort();
    for (const name of batch) {
      result.push(name);
      remaining.delete(name);
    }
  }
  return result;
}

function deleteRowsFromTable(table, rows) {
  if (!rows.length) return 0;
  if (!table.primaryKey.length) throw new Error(`Suppression protégée : la table ${table.name} n’a pas de clé primaire.`);
  const where = table.primaryKey.map((column) => `${QUOTE(column)} = ?`).join(' AND ');
  const statement = db.prepare(`DELETE FROM ${QUOTE(table.name)} WHERE ${where}`);
  let deleted = 0;
  for (const row of rows) {
    const result = statement.run(...table.primaryKey.map((column) => row[column]));
    deleted += Number(result.changes ?? 0);
  }
  return deleted;
}

/**
 * Efface les lignes opérationnelles de l'école dans la transaction de l'appelant.
 * Les comptes partagés avec un autre établissement ou la plateforme restent
 * actifs, avec leurs rattachements déplacés vers un espace encore existant.
 */
export function deleteTenantOperationalData(tenantId) {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', tenantId);
  if (!tenant) throw new Error('Établissement introuvable.');
  const catalog = tableCatalog();
  const affectedUsers = readAffectedUsers(tenant);
  const users = planAffectedUsers(tenant, tenantAlternatives(tenant.id), affectedUsers);
  const rowsByTable = new Map();

  for (const update of users.updates) {
    run('UPDATE users SET tenant_id = ?, home_tenant_id = ?, updated_at = ? WHERE id = ?',
      update.tenantId, update.homeTenantId, now(), update.id);
  }

  addDirectDeletionRows(rowsByTable, catalog, tenant, new Set(users.toDelete.map((user) => user.id)));
  const specs = relationSpecs(catalog, { deletion: true });
  let changed = true;
  while (changed) {
    changed = false;
    for (const spec of specs) {
      if (spec.archiveOnly) continue;
      const child = catalog.get(spec.child);
      const parent = catalog.get(spec.parent);
      if (!child || !parent || child.scopeColumns.length || ['tenants', 'tenant_archives', 'audit_log'].includes(spec.child)) continue;
      const parentRows = [...(rowsByTable.get(spec.parent)?.values() ?? [])];
      if (!parentRows.length) continue;
      const related = queryRelatedRows(spec, parentRows, catalog);
      if (addRows(rowsByTable, child, related)) changed = true;
    }
  }

  const deletedRows = {};
  for (const name of deletionOrder(rowsByTable, specs)) {
    const table = catalog.get(name);
    const rows = [...(rowsByTable.get(name)?.values() ?? [])];
    const deleted = deleteRowsFromTable(table, rows);
    if (deleted) deletedRows[name] = deleted;
  }

  // Réglages propres à l'école qui ne sont pas indexés par une colonne de scope.
  if (catalog.has('app_settings')) {
    for (const key of [`attendance_automation:${tenantId}`, `notifications:${tenantId}`]) {
      const result = run('DELETE FROM app_settings WHERE key = ?', key);
      if (Number(result.changes ?? 0)) deletedRows.app_settings = (deletedRows.app_settings ?? 0) + Number(result.changes);
    }
  }

  return {
    deletedRows,
    totalDeleted: Object.values(deletedRows).reduce((sum, count) => sum + count, 0),
    deletedUsers: users.toDelete.length,
    retainedUsers: users.toRetain.length,
  };
}

/** Mot de passe inutilisable : scryptSync ne le vérifie jamais (pas de séparateur « : »). */
export const RESTORED_PASSWORD_PLACEHOLDER = '!restaure';

/**
 * Réintègre un établissement à partir de son archive. Les mots de passe ne sont
 * jamais présents dans une archive : les comptes reviennent avec un mot de passe
 * inutilisable et doivent recevoir un lien d'accès sécurisé. Les lignes déjà
 * présentes (autre établissement, compte existant) sont conservées telles quelles.
 * Tout est annulé si l'intégrité référentielle n'est pas confirmée.
 */
export function restoreTenantSnapshot(snapshot) {
  const tenantId = snapshot?.tenant?.id;
  if (snapshot?.format !== 'school-net-tenant-archive' || !tenantId || !snapshot.tables?.tenants) {
    throw Object.assign(new Error('Archive illisible : ce fichier ne correspond pas à un établissement.'), { status: 400 });
  }
  if (get('SELECT id FROM tenants WHERE id = ?', tenantId)) {
    throw Object.assign(new Error('Cet établissement existe déjà. Aucune donnée n’a été modifiée.'), { status: 409 });
  }
  const catalog = tableCatalog();
  const inserted = {};
  const ignored = {};
  const unknownTables = [];
  const tableNames = Object.keys(snapshot.tables).sort((a, b) => (a === 'tenants' ? -1 : b === 'tenants' ? 1 : 0));

  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const name of tableNames) {
      const meta = catalog.get(name);
      if (!meta) { unknownTables.push(name); continue; }
      for (const source of snapshot.tables[name] ?? []) {
        const row = { ...source };
        if (name === 'users') {
          row.password_hash = RESTORED_PASSWORD_PLACEHOLDER;
          if (meta.columns.has('must_change_password')) row.must_change_password = 1;
          delete row.platform_role;
        }
        const columns = Object.keys(row).filter((column) => meta.columns.has(column));
        if (!columns.length) continue;
        const result = run(
          `INSERT OR IGNORE INTO ${QUOTE(name)} (${columns.map(QUOTE).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
          ...columns.map((column) => row[column] ?? null),
        );
        const changes = Number(result.changes ?? 0);
        inserted[name] = (inserted[name] ?? 0) + changes;
        if (!changes) ignored[name] = (ignored[name] ?? 0) + 1;
      }
    }
    const violations = all('PRAGMA foreign_key_check');
    if (violations.length) {
      throw Object.assign(new Error(`Intégrité référentielle non confirmée (${violations.length} lien(s) manquant(s)). Aucune donnée n’a été réintégrée.`), { status: 409 });
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.exec('PRAGMA foreign_keys = ON');
    throw error;
  }
  db.exec('PRAGMA foreign_keys = ON');
  return { tenantId, inserted, ignored, unknownTables };
}
