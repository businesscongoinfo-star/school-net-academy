import { all, get, now, run, uid } from './db.js';
import { collectTenantData, encodeTenantArchive } from './tenantData.js';

/**
 * Sauvegarde quotidienne par établissement et bilan hebdomadaire consultable dans
 * l'application. Aucun e-mail n'est envoyé. Chaque tâche est idempotente : un
 * index unique (établissement + jour, établissement + semaine) empêche le doublon
 * même si le minuteur et le cron appellent la tâche en même temps.
 */

const DAY_MS = 86400000;

/** Jour civil UTC (AAAA-MM-JJ). */
export function dayKey(date = new Date()) {
  return date.toISOString().slice(0, 10);
}

/** Lundi de la semaine précédant `date` (période du bilan hebdomadaire, AAAA-MM-JJ). */
export function previousWeekStart(date = new Date()) {
  const utc = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const weekday = (utc.getUTCDay() + 6) % 7; // lundi = 0
  const thisMonday = utc.getTime() - weekday * DAY_MS;
  return new Date(thisMonday - 7 * DAY_MS).toISOString().slice(0, 10);
}

/** Tous les établissements présents, y compris suspendus ou en essai : une suspension ne doit jamais faire perdre de données. */
function activeTenantIds() {
  return all('SELECT id FROM tenants ORDER BY id').map((row) => row.id);
}

/** Sauvegarde du jour pour un établissement. Retourne 'created' ou 'exists'. */
export function backupTenantForDay(tenantId, date = new Date()) {
  const day = dayKey(date);
  if (get('SELECT id FROM tenant_backups WHERE tenant_id = ? AND backup_day = ?', tenantId, day)) return 'exists';
  const snapshot = collectTenantData(tenantId, { exportedAt: date.toISOString() });
  const counts = Object.fromEntries(Object.entries(snapshot.tables).map(([name, rows]) => [name, rows.length]));
  const encoded = encodeTenantArchive(snapshot);
  const result = run(
    `INSERT OR IGNORE INTO tenant_backups (id, tenant_id, backup_day, created_at, row_counts_json, payload_gzip, checksum)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    uid('bkp'), tenantId, day, now(), JSON.stringify(counts), encoded.payloadGzip, encoded.checksum,
  );
  return Number(result.changes ?? 0) === 1 ? 'created' : 'exists';
}

/** Sauvegarde quotidienne de tous les établissements actifs. */
export function runDailyTenantBackups(date = new Date()) {
  const summary = { day: dayKey(date), created: 0, existing: 0, failed: 0 };
  for (const tenantId of activeTenantIds()) {
    try {
      const outcome = backupTenantForDay(tenantId, date);
      if (outcome === 'created') summary.created += 1;
      else summary.existing += 1;
    } catch (error) {
      summary.failed += 1;
      console.error('[sauvegarde] établissement', tenantId, error?.message ?? error);
    }
  }
  return summary;
}

/** Métriques d'une semaine pour un établissement, lues dans les données réelles. */
export function weeklyMetrics(tenantId, weekStart) {
  const start = new Date(`${weekStart}T00:00:00Z`);
  const end = new Date(start.getTime() + 7 * DAY_MS);
  const from = start.toISOString().slice(0, 10);
  const to = end.toISOString().slice(0, 10);
  const count = (sql, ...params) => Number(get(sql, ...params)?.n ?? 0);
  return {
    students: count('SELECT COUNT(*) n FROM students WHERE school_id = ?', tenantId),
    newStudents: count('SELECT COUNT(*) n FROM students WHERE school_id = ? AND created_at >= ? AND created_at < ?', tenantId, start.toISOString(), end.toISOString()),
    attendanceMarks: count(
      `SELECT COUNT(*) n FROM attendance a JOIN students s ON s.id = a.student_id
       WHERE s.school_id = ? AND a.date >= ? AND a.date < ?`, tenantId, from, to,
    ),
    absences: count(
      `SELECT COUNT(*) n FROM attendance a JOIN students s ON s.id = a.student_id
       WHERE s.school_id = ? AND a.date >= ? AND a.date < ? AND a.status = 'absent'`, tenantId, from, to,
    ),
    paymentsReceived: count(
      `SELECT COUNT(*) n FROM payments p JOIN students s ON s.id = p.student_id
       WHERE s.school_id = ? AND p.status = 'paye' AND p.paid_at >= ? AND p.paid_at < ?`, tenantId, start.toISOString(), end.toISOString(),
    ),
    amountReceived: count(
      `SELECT COALESCE(SUM(p.amount), 0) n FROM payments p JOIN students s ON s.id = p.student_id
       WHERE s.school_id = ? AND p.status = 'paye' AND p.paid_at >= ? AND p.paid_at < ?`, tenantId, start.toISOString(), end.toISOString(),
    ),
    lastBackupDay: get('SELECT backup_day d FROM tenant_backups WHERE tenant_id = ? ORDER BY backup_day DESC LIMIT 1', tenantId)?.d ?? null,
  };
}

/** Bilan hebdomadaire de la semaine précédente, un enregistrement par établissement et par semaine. */
export function runWeeklyTenantReports(date = new Date()) {
  const weekStart = previousWeekStart(date);
  const summary = { weekStart, created: 0, existing: 0 };
  for (const tenantId of activeTenantIds()) {
    if (get('SELECT id FROM tenant_reports WHERE tenant_id = ? AND period_start = ?', tenantId, weekStart)) {
      summary.existing += 1;
      continue;
    }
    const metrics = weeklyMetrics(tenantId, weekStart);
    const start = new Date(`${weekStart}T00:00:00Z`);
    const periodEnd = new Date(start.getTime() + 6 * DAY_MS).toISOString().slice(0, 10);
    const result = run(
      `INSERT OR IGNORE INTO tenant_reports (id, tenant_id, period_start, period_end, metrics_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      uid('rpt'), tenantId, weekStart, periodEnd, JSON.stringify(metrics), now(),
    );
    if (Number(result.changes ?? 0) === 1) summary.created += 1;
    else summary.existing += 1;
  }
  return summary;
}

/** Bilans consultables d'un établissement, les plus récents d'abord. */
export function listTenantReports(tenantId, limit = 26) {
  return all(
    'SELECT id, period_start, period_end, metrics_json, created_at FROM tenant_reports WHERE tenant_id = ? ORDER BY period_start DESC LIMIT ?',
    tenantId, limit,
  ).map((row) => {
    let metrics = {};
    try { metrics = JSON.parse(row.metrics_json); } catch { /* bilan illisible : métriques vides */ }
    return { id: row.id, periodStart: row.period_start, periodEnd: row.period_end, metrics, createdAt: row.created_at };
  });
}

/** Sauvegardes disponibles d'un établissement (sans le contenu, pour la liste). */
export function listTenantBackups(tenantId, limit = 60) {
  return all(
    'SELECT id, backup_day, created_at, row_counts_json, checksum FROM tenant_backups WHERE tenant_id = ? ORDER BY backup_day DESC LIMIT ?',
    tenantId, limit,
  ).map((row) => {
    let rowCounts = {};
    try { rowCounts = JSON.parse(row.row_counts_json); } catch { /* ignoré */ }
    return { id: row.id, day: row.backup_day, createdAt: row.created_at, rowCounts, checksum: row.checksum };
  });
}
