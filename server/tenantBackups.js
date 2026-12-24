import { all, get, now, run, uid } from './db.js';
import { collectTenantData, encodeTenantArchive } from './tenantData.js';
import { deliverBackupAttachment, renderEmail } from './mailer.js';
import { tenantFeatureEnabled } from './tenant-features.js';
import { DEMO_TENANT_IDS } from './demo.js';

/**
 * Sauvegarde quotidienne envoyée par e-mail à la direction de chaque établissement.
 *
 * Aucune copie des données n'est conservée sur le serveur : la pièce jointe est
 * générée, envoyée, puis oubliée. Seul un journal (jour, condensat, taille,
 * statut, nombre de destinataires) reste dans `tenant_backup_deliveries`.
 *
 * - Les démonstrations (non validées) et les établissements de démonstration ne
 *   reçoivent jamais de sauvegarde : aucun e-mail réel ne leur est envoyé.
 * - La super-administration ne reçoit pas les sauvegardes des établissements.
 * - Le contrôle e-mail par établissement est respecté.
 * - Un verrou atomique (passage de « en_attente » à « en_cours ») empêche deux
 *   déclenchements simultanés de renvoyer la même sauvegarde.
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

/** Établissements éligibles : ni démonstration en attente, ni jeu de démonstration. */
function eligibleTenants() {
  const demoIds = [...DEMO_TENANT_IDS];
  const placeholders = demoIds.map(() => '?').join(', ');
  return all(
    `SELECT id, name, email FROM tenants
      WHERE sandbox_expires_at IS NULL
        ${demoIds.length ? `AND id NOT IN (${placeholders})` : ''}
      ORDER BY id`,
    ...demoIds,
  );
}

/** Direction de l'établissement : administrateurs actifs, sinon l'adresse de l'établissement. */
export function backupRecipients(tenant) {
  const admins = all(
    `SELECT DISTINCT lower(email) AS email FROM users
      WHERE tenant_id = ? AND role = 'admin' AND platform_role IS NULL
        AND COALESCE(status, 'actif') = 'actif' AND deleted_at IS NULL`,
    tenant.id,
  ).map((row) => row.email).filter((email) => String(email).includes('@'));
  if (!admins.length && String(tenant.email ?? '').includes('@')) admins.push(String(tenant.email).toLowerCase());
  return [...new Set(admins)];
}

function backupFilename(tenant, day) {
  const slug = String(tenant.name ?? 'etablissement')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'etablissement';
  return `sauvegarde-${slug}-${day}.json.gz`;
}

function backupEmailHtml(tenant, day, counts) {
  return renderEmail({
    title: 'Sauvegarde quotidienne',
    preheader: `Sauvegarde du ${day} — ${tenant.name}`,
    intro: `Voici la sauvegarde complète de ${tenant.name} du ${day}. Le fichier joint contient des données personnelles : conservez-le dans un lieu sûr et ne le transmettez à personne.`,
    blocks: [{ list: [
      `${counts.students ?? 0} élève(s)`,
      `${counts.payments ?? 0} paiement(s)`,
      `${counts.attendance ?? 0} ligne(s) de présence`,
    ] }],
    footnote: 'Ce message est automatique. Les mots de passe ne figurent pas dans la sauvegarde.',
  });
}

/**
 * Envoi désactivé tant que BACKUP_EMAIL_ENABLED n'est pas à « 1 » ou « true » sur
 * l'environnement de déploiement. Dans ce cas, aucune archive n'est construite.
 */
export function backupEmailEnabled() {
  return ['1', 'true'].includes(String(process.env.BACKUP_EMAIL_ENABLED ?? '').trim().toLowerCase());
}

function recordDelivery(tenant, day, status, error) {
  const timestamp = now();
  const existing = deliveryFor(tenant.id, day);
  if (existing) {
    run('UPDATE tenant_backup_deliveries SET status = ?, error = ?, updated_at = ? WHERE id = ?', status, error, timestamp, existing.id);
  } else {
    run(`INSERT INTO tenant_backup_deliveries (id, tenant_id, backup_day, created_at, updated_at, checksum, status, error)
         VALUES (?, ?, ?, ?, ?, '', ?, ?)`, uid('bkp'), tenant.id, day, timestamp, timestamp, status, error);
  }
}

function deliveryFor(tenantId, day) {
  return get('SELECT * FROM tenant_backup_deliveries WHERE tenant_id = ? AND backup_day = ?', tenantId, day);
}

/**
 * Sauvegarde du jour pour un établissement. Renvoie le statut final :
 * 'envoyee', 'exists' (déjà envoyée), 'echec', 'sans_transport', 'desactive', 'sans_destinataire'.
 */
export async function backupTenantForDay(tenant, date = new Date(), deliver = deliverBackupAttachment) {
  const day = dayKey(date);
  const timestamp = now();
  const existing = deliveryFor(tenant.id, day);
  if (existing?.status === 'envoyee') return 'exists';

  if (!backupEmailEnabled()) {
    recordDelivery(tenant, day, 'sans_transport', 'Envoi des sauvegardes par e-mail désactivé (BACKUP_EMAIL_ENABLED non défini).');
    return 'desactive';
  }

  if (!tenantFeatureEnabled(tenant.id, 'email')) {
    const error = 'Les e-mails sont désactivés par la super-administration pour cet établissement.';
    if (existing) run('UPDATE tenant_backup_deliveries SET status = ?, error = ?, updated_at = ? WHERE id = ?', 'echec', error, timestamp, existing.id);
    else run(`INSERT INTO tenant_backup_deliveries (id, tenant_id, backup_day, created_at, updated_at, checksum, status, error)
              VALUES (?, ?, ?, ?, ?, '', 'echec', ?)`, uid('bkp'), tenant.id, day, timestamp, timestamp, error);
    return 'desactive';
  }

  const recipients = backupRecipients(tenant);
  if (!recipients.length) {
    const error = 'Aucune adresse e-mail pour la direction de cet établissement.';
    if (existing) run('UPDATE tenant_backup_deliveries SET status = ?, error = ?, updated_at = ? WHERE id = ?', 'echec', error, timestamp, existing.id);
    else run(`INSERT INTO tenant_backup_deliveries (id, tenant_id, backup_day, created_at, updated_at, checksum, status, error)
              VALUES (?, ?, ?, ?, ?, '', 'echec', ?)`, uid('bkp'), tenant.id, day, timestamp, timestamp, error);
    return 'sans_destinataire';
  }

  // Verrou : une seule exécution peut passer la ligne en « en_cours ».
  const id = existing?.id ?? uid('bkp');
  if (!existing) {
    run(`INSERT INTO tenant_backup_deliveries (id, tenant_id, backup_day, created_at, updated_at, checksum, status, recipients)
         VALUES (?, ?, ?, ?, ?, '', 'en_attente', ?)`, id, tenant.id, day, timestamp, timestamp, recipients.length);
  }
  // Un envoi resté « en_cours » plus de 30 minutes (interruption) peut être repris.
  const staleBefore = new Date(Date.now() - 30 * 60_000).toISOString();
  const claimed = run(
    `UPDATE tenant_backup_deliveries SET status = 'en_cours', updated_at = ?, attempts = attempts + 1
      WHERE id = ? AND (status IN ('en_attente','echec','sans_transport') OR (status = 'en_cours' AND updated_at < ?))`,
    timestamp, id, staleBefore,
  );
  if (Number(claimed.changes ?? 0) !== 1) return 'exists';

  let encoded;
  let counts;
  try {
    const snapshot = collectTenantData(tenant.id, { exportedAt: date.toISOString() });
    counts = Object.fromEntries(Object.entries(snapshot.tables).map(([name, rows]) => [name, rows.length]));
    encoded = encodeTenantArchive(snapshot);
  } catch (error) {
    run(`UPDATE tenant_backup_deliveries SET status = 'echec', error = ?, updated_at = ? WHERE id = ?`,
      String(error?.message ?? error).slice(0, 300), now(), id);
    throw error;
  }

  const subject = `Sauvegarde ${tenant.name} — ${day}`;
  const html = backupEmailHtml(tenant, day, {
    students: counts.students ?? 0,
    payments: counts.payments ?? 0,
    attendance: counts.attendance ?? 0,
  });
  let delivered = 0;
  const errors = [];
  let withoutTransport = false;
  for (const to of recipients) {
    const result = await deliver({
      to, subject, html, filename: backupFilename(tenant, day), contentBase64: encoded.payloadGzip,
    });
    if (result.status === 'envoye') delivered += 1;
    else {
      if (result.status === 'sans_transport') withoutTransport = true;
      errors.push(result.error);
    }
  }
  // Le contenu n'est pas conservé : seul le journal reste.
  const status = delivered === recipients.length ? 'envoyee' : withoutTransport && !delivered ? 'sans_transport' : 'echec';
  run(`UPDATE tenant_backup_deliveries
          SET status = ?, delivered = ?, recipients = ?, error = ?, checksum = ?, size_bytes = ?,
              row_counts_json = ?, updated_at = ?
        WHERE id = ?`,
  status, delivered, recipients.length, errors.length ? errors.join(' | ').slice(0, 400) : null,
  encoded.checksum, encoded.bytes, JSON.stringify(counts), now(), id);
  return status;
}

/** Sauvegarde quotidienne de tous les établissements éligibles. */
export async function runDailyTenantBackups(date = new Date(), deliver = deliverBackupAttachment) {
  const summary = { day: dayKey(date), envoyees: 0, echecs: 0, sansTransport: 0, dejaEnvoyees: 0, ignorees: 0 };
  for (const tenant of eligibleTenants()) {
    try {
      const outcome = await backupTenantForDay(tenant, date, deliver);
      if (outcome === 'envoyee') summary.envoyees += 1;
      else if (outcome === 'exists') summary.dejaEnvoyees += 1;
      else if (outcome === 'sans_transport') summary.sansTransport += 1;
      else if (outcome === 'echec') summary.echecs += 1;
      else summary.ignorees += 1;
    } catch (error) {
      summary.echecs += 1;
      console.error('[sauvegarde] établissement', tenant.id, error?.message ?? error);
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
    lastBackupDay: get(
      "SELECT backup_day d FROM tenant_backup_deliveries WHERE tenant_id = ? AND status = 'envoyee' ORDER BY backup_day DESC LIMIT 1",
      tenantId,
    )?.d ?? null,
  };
}

/** Bilan hebdomadaire de la semaine précédente, un enregistrement par établissement et par semaine. */
export function runWeeklyTenantReports(date = new Date()) {
  const weekStart = previousWeekStart(date);
  const summary = { weekStart, created: 0, existing: 0 };
  for (const tenant of eligibleTenants()) {
    if (get('SELECT id FROM tenant_reports WHERE tenant_id = ? AND period_start = ?', tenant.id, weekStart)) {
      summary.existing += 1;
      continue;
    }
    const metrics = weeklyMetrics(tenant.id, weekStart);
    const start = new Date(`${weekStart}T00:00:00Z`);
    const periodEnd = new Date(start.getTime() + 6 * DAY_MS).toISOString().slice(0, 10);
    const result = run(
      `INSERT OR IGNORE INTO tenant_reports (id, tenant_id, period_start, period_end, metrics_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      uid('rpt'), tenant.id, weekStart, periodEnd, JSON.stringify(metrics), now(),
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

/** Journal des sauvegardes envoyées (sans contenu). */
export function listTenantBackups(tenantId, limit = 60) {
  return all(
    `SELECT id, backup_day, created_at, updated_at, row_counts_json, checksum, size_bytes, recipients, delivered, status, error
       FROM tenant_backup_deliveries WHERE tenant_id = ? ORDER BY backup_day DESC LIMIT ?`,
    tenantId, limit,
  ).map((row) => {
    let rowCounts = {};
    try { rowCounts = JSON.parse(row.row_counts_json); } catch { /* ignoré */ }
    return {
      id: row.id, day: row.backup_day, createdAt: row.created_at, updatedAt: row.updated_at,
      rowCounts, checksum: row.checksum, sizeBytes: row.size_bytes,
      recipients: row.recipients, delivered: row.delivered, status: row.status, error: row.error ?? null,
    };
  });
}
