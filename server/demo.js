/**
 * Données de démonstration.
 *
 * Le jeu de démonstration (établissement « School Net Academy », élèves,
 * professeurs, parents, établissements d'essai) sert au développement local et
 * à la démonstration statique. En production, il n'a rien à faire : les
 * établissements réels créent leur compte depuis `/inscription`, et un écran de
 * super administration permet de nettoyer ce qui aurait déjà été créé.
 *
 * `demoSeedAllowed()` répond à la question « peut-on semer la démo ici ? ».
 * `purgeDemoData()` supprime tout ce qui lui appartient, sans toucher aux
 * établissements réels ni aux comptes de la plateforme.
 */
import { all, get, run } from './db.js';

export const DEMO_TENANT_IDS = ['tnt_demo', 'tnt_essai', 'tnt_expire'];

/** La démo n'est semée qu'en local, ou sur demande explicite (SEED_DEMO=1). */
export function demoSeedAllowed() {
  if (process.env.SEED_DEMO === '1') return true;
  if (process.env.SEED_DEMO === '0') return false;
  return !process.env.VERCEL && process.env.NODE_ENV !== 'production';
}

const placeholders = (items) => items.map(() => '?').join(',');

const countOf = (table) => get(`SELECT COUNT(*) AS c FROM ${table}`)?.c ?? 0;

const tableNames = () => all(
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
).map((row) => row.name);

const columnsOf = (table) => all(`PRAGMA table_info(${table})`).map((row) => row.name);

/** État lisible des données de démonstration (super administration). */
export function demoState() {
  const ids = DEMO_TENANT_IDS;
  const list = all(
    `SELECT id, name, status, created_at AS createdAt FROM tenants WHERE id IN (${placeholders(ids)})`,
    ...ids,
  );
  const tenants = list.map((tenant) => ({
    ...tenant,
    students: get(
      'SELECT COUNT(*) AS c FROM students WHERE COALESCE(school_id, tenant_id) = ?',
      tenant.id,
    )?.c ?? 0,
    classes: get('SELECT COUNT(*) AS c FROM classes WHERE school_id = ?', tenant.id)?.c ?? 0,
    users: get(
      "SELECT COUNT(*) AS c FROM users WHERE tenant_id = ? AND COALESCE(platform_role, '') = ''",
      tenant.id,
    )?.c ?? 0,
  }));
  return {
    tenants,
    accounts: tenants.reduce((sum, tenant) => sum + tenant.users, 0),
    students: tenants.reduce((sum, tenant) => sum + tenant.students, 0),
    present: tenants.length > 0,
  };
}

/**
 * Supprime les établissements de démonstration et leurs dépendances.
 *
 * Méthode générique : toute table portant `school_id` ou `tenant_id` est
 * nettoyée pour ces identifiants, puis les comptes rattachés, puis les lignes
 * orphelines (sessions, éléments de facture, tickets…). Les autres
 * établissements et les comptes plateforme ne sont jamais touchés.
 */
export function purgeDemoData() {
  const ids = DEMO_TENANT_IDS;
  const ph = placeholders(ids);
  const removed = {};

  const scratch = (table, sql) => {
    const before = countOf(table);
    run(sql, ...ids);
    const after = countOf(table);
    if (before !== after) removed[table] = before - after;
  };

  const existing = all(
    `SELECT id FROM tenants WHERE id IN (${ph})`,
    ...ids,
  ).map((row) => row.id);
  if (!existing.length) return { removed, tenants: 0, users: 0, empty: true };

  for (const table of tableNames()) {
    if (table === 'tenants' || table === 'users') continue;
    const columns = columnsOf(table);
    // Certaines tables portent les deux colonnes (élèves rattachés à l'école
    // via `school_id` alors que `tenant_id` peut être nul) : on nettoie les deux.
    if (columns.includes('tenant_id')) {
      scratch(table, `DELETE FROM ${table} WHERE tenant_id IN (${ph})`);
    }
    if (columns.includes('school_id')) {
      scratch(table, `DELETE FROM ${table} WHERE school_id IN (${ph})`);
    }
  }

  // Comptes rattachés aux établissements de démonstration (jamais les agents
  // de la plateforme, qui n'ont pas d'établissement).
  const demoUsers = all(
    `SELECT id FROM users WHERE tenant_id IN (${ph}) AND COALESCE(platform_role, '') = ''`,
    ...ids,
  ).map((row) => row.id);
  if (demoUsers.length) {
    run(`DELETE FROM users WHERE id IN (${placeholders(demoUsers)})`, ...demoUsers);
    removed.users = demoUsers.length;
  }

  run(`DELETE FROM tenants WHERE id IN (${ph})`, ...ids);
  removed.tenants = existing.length;

  // Lignes orphelines : les dépendances sans school_id / tenant_id.
  const orphans = [
    ['sessions', 'user_id', 'users', 'id'],
    ['login_events', 'user_id', 'users', 'id'],
    ['password_resets', 'user_id', 'users', 'id'],
    ['fee_plan_items', 'fee_plan_id', 'fee_plans', 'id'],
    ['invoice_items', 'invoice_id', 'invoices', 'id'],
    ['payment_allocations', 'payment_id', 'payments', 'id'],
    ['payment_allocations', 'invoice_id', 'invoices', 'id'],
    ['support_messages', 'ticket_id', 'support_tickets', 'id'],
  ];
  for (const [table, column, parent, parentColumn] of orphans) {
    const columns = columnsOf(table);
    if (!columns.includes(column)) continue;
    const before = countOf(table);
    run(`DELETE FROM ${table} WHERE ${column} NOT IN (SELECT ${parentColumn} FROM ${parent})`);
    const after = countOf(table);
    if (before !== after) removed[table] = (removed[table] ?? 0) + (before - after);
  }

  return { removed, tenants: existing.length, users: demoUsers.length, empty: false };
}
