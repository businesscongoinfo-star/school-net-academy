import { all, get, run } from './db.js';
import { now } from './db.js';

/**
 * Supervision technique de la plateforme.
 *
 * Les requêtes sont agrégées en mémoire (aucune écriture SQLite par requête :
 * le budget de performance mobile reste intact), puis consolidées toutes les
 * minutes dans `platform_metrics`. On obtient ainsi :
 *   · disponibilité et temps de réponse par route ;
 *   · taux d'erreur 5xx sur les dernières 24 heures ;
 *   · les requêtes les plus lentes et les dernières erreurs.
 */

const pending = new Map();       // clé « bucket|method|route|status »
const samples = [];              // 500 derniers temps de réponse (ms)
const errors = [];               // 25 dernières erreurs 5xx
const startedAt = Date.now();
const slowThreshold = Number(process.env.SLOW_REQUEST_MS || 1200);

const bucketOf = (date = new Date()) => date.toISOString().slice(0, 16); // AAAA-MM-JJTHH:MM

function normalizeRoute(req) {
  const base = req.baseUrl || '';
  const path = (req.route && req.route.path) || req.path || '';
  const full = `${base}${path === '/' ? '' : path}` || req.originalUrl || '/';
  // Les identifiants variables sont neutralisés : /api/students/:id
  return full.replace(/\/[a-z]{2,4}_[0-9a-z]{6,}/gi, '/:id').slice(0, 120);
}

export function recordRequest(req, res, durationMs) {
  const route = normalizeRoute(req);
  const status = res.statusCode || 0;
  const key = `${bucketOf()}|${req.method}|${route}|${status}`;
  const entry = pending.get(key) ?? { bucket: bucketOf(), method: req.method, route, status, count: 0, totalMs: 0, maxMs: 0 };
  entry.count += 1;
  entry.totalMs += durationMs;
  entry.maxMs = Math.max(entry.maxMs, durationMs);
  pending.set(key, entry);

  samples.push(durationMs);
  if (samples.length > 500) samples.shift();

  if (status >= 500) {
    errors.push({
      at: now(), method: req.method, route, status, ms: Math.round(durationMs),
    });
    if (errors.length > 25) errors.shift();
  }
}

/** Consolide les compteurs en mémoire dans la base (appelé toutes les minutes). */
export function flushMetrics() {
  if (!pending.size) return 0;
  let written = 0;
  const ts = now();
  for (const entry of pending.values()) {
    try {
      run(
        `INSERT INTO platform_metrics (id, bucket, method, route, status, count, total_ms, max_ms, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(bucket, method, route, status) DO UPDATE SET
           count = count + excluded.count,
           total_ms = total_ms + excluded.total_ms,
           max_ms = MAX(max_ms, excluded.max_ms),
           updated_at = excluded.updated_at`,
        `met_${entry.bucket.replace(/\W/g, '')}_${entry.status}_${Math.random().toString(36).slice(2, 10)}`,
        entry.bucket, entry.method, entry.route, entry.status,
        entry.count, Math.round(entry.totalMs), Math.round(entry.maxMs), ts,
      );
      written += 1;
    } catch {
      // la supervision ne doit jamais casser une requête
    }
  }
  pending.clear();
  return written;
}

const percentile = (values, ratio) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.floor(sorted.length * ratio));
  return Math.round(sorted[index]);
};

/**
 * Instantané pour le tableau de bord de supervision : fenêtre glissante de
 * 24 h (base) augmentée des requêtes en mémoire non encore consolidées.
 */
export function metricsSnapshot({ hours = 24 } = {}) {
  const since = new Date(Date.now() - hours * 3600000).toISOString().slice(0, 16);
  const rows = all('SELECT * FROM platform_metrics WHERE bucket >= ?', since);

  const byRoute = new Map();
  let requests = 0;
  let totalMs = 0;
  let serverErrors = 0;
  let clientErrors = 0;

  const add = (method, route, status, count, sum, max) => {
    requests += count;
    totalMs += sum;
    if (status >= 500) serverErrors += count;
    else if (status >= 400) clientErrors += count;
    const key = `${method} ${route}`;
    const item = byRoute.get(key) ?? { method, route, count: 0, totalMs: 0, maxMs: 0, errors: 0 };
    item.count += count;
    item.totalMs += sum;
    item.maxMs = Math.max(item.maxMs, max);
    if (status >= 500) item.errors += count;
    byRoute.set(key, item);
  };

  for (const row of rows) add(row.method, row.route, row.status, row.count, row.total_ms, row.max_ms);

  // requêtes encore en mémoire (dernière minute)
  let liveRequests = 0;
  let liveMs = 0;
  for (const entry of pending.values()) {
    add(entry.method, entry.route, entry.status, entry.count, entry.totalMs, entry.maxMs);
    liveRequests += entry.count;
    liveMs += entry.totalMs;
  }

  const routes = [...byRoute.values()]
    .map((item) => ({
      method: item.method,
      route: item.route,
      count: item.count,
      avgMs: item.count ? Math.round(item.totalMs / item.count) : 0,
      maxMs: Math.round(item.maxMs),
      errors: item.errors,
    }))
    .sort((a, b) => b.count - a.count);

  const timeline = all(
    `SELECT substr(bucket, 12, 2) AS hour, SUM(count) AS count, SUM(total_ms) AS total,
            SUM(CASE WHEN status >= 500 THEN count ELSE 0 END) AS errors
       FROM platform_metrics WHERE bucket >= ?
      GROUP BY hour ORDER BY hour`,
    new Date(Date.now() - 24 * 3600000).toISOString().slice(0, 16),
  ).map((row) => ({
    hour: row.hour,
    count: row.count,
    avgMs: row.count ? Math.round(row.total / row.count) : 0,
    errors: row.errors,
  }));

  const uptimeSeconds = Math.round((Date.now() - startedAt) / 1000);

  return {
    window: `${hours} h`,
    generatedAt: now(),
    uptimeSeconds,
    uptime: formatUptime(uptimeSeconds),
    startedAt: new Date(startedAt).toISOString(),
    totals: {
      requests,
      liveRequests,
      avgMs: requests ? Math.round(totalMs / requests) : 0,
      p95Ms: percentile(samples, 0.95),
      slowestMs: routes.reduce((max, item) => Math.max(max, item.maxMs), 0),
      serverErrors,
      clientErrors,
      errorRate: requests ? Math.round((serverErrors / requests) * 10000) / 100 : 0,
      slowRequests: samples.filter((value) => value > slowThreshold).length,
      slowThreshold,
      routes: routes.length,
    },
    routes: routes.slice(0, 15),
    slowest: [...routes].sort((a, b) => b.maxMs - a.maxMs).slice(0, 8),
    timeline,
    errors: [...errors].reverse(),
    persistedBuckets: rows.length,
  };
}

function formatUptime(seconds) {
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days) return `${days} j ${hours} h`;
  if (hours) return `${hours} h ${minutes} min`;
  return `${minutes} min`;
}

/** Sonde de disponibilité : base, persistance, messagerie, configuration. */
export async function healthProbe({ persistenceStatus } = {}) {
  const checks = [];
  const started = Date.now();

  try {
    const row = get('SELECT 1 AS ok');
    const dbMs = Date.now() - started;
    const tables = get("SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table'")?.c ?? 0;
    checks.push({ key: 'database', label: 'Base de données', status: row?.ok === 1 ? 'ok' : 'ko', detail: `${tables} tables · ${dbMs} ms`, latencyMs: dbMs });
  } catch (error) {
    checks.push({ key: 'database', label: 'Base de données', status: 'ko', detail: String(error?.message ?? error).slice(0, 120) });
  }

  if (typeof persistenceStatus === 'function') {
    try {
      const info = persistenceStatus();
      const mode = info?.mode ?? 'local';
      checks.push({
        key: 'persistence',
        label: 'Sauvegarde',
        status: mode === 'local' ? 'attention' : 'ok',
        detail: mode === 'local' ? 'stockage local (pas de copie distante)' : `persistance ${mode}`,
      });
    } catch {
      checks.push({ key: 'persistence', label: 'Sauvegarde', status: 'attention', detail: 'état indisponible' });
    }
  }

  // Réglages enregistrés dans l'administration prioritaires sur l'environnement.
  const { mailReady: mailConfigured, mailConfig, smsReady: smsConfigured, smsConfig } = await import('./settings.js');
  const pendingMails = get("SELECT COUNT(*) AS c FROM email_outbox WHERE status IN ('en_attente', 'echec')")?.c ?? 0;
  const mail = mailConfigured();
  checks.push({
    key: 'email',
    label: 'Messagerie',
    status: mail ? 'ok' : 'attention',
    detail: mail
      ? `${mailConfig().provider === 'smtp' ? 'SMTP' : 'Resend'} · ${pendingMails} en attente`
      : 'aucun fournisseur e-mail configuré',
  });

  const sms = smsConfigured();
  const failedSms = get("SELECT COUNT(*) AS c FROM sms_outbox WHERE status = 'echec'")?.c ?? 0;
  checks.push({
    key: 'sms',
    label: 'SMS',
    status: sms ? 'ok' : 'attention',
    detail: sms
      ? `passerelle ${smsConfig().provider || 'configurée'} · ${failedSms} échec(s)`
      : 'mode journal (aucune passerelle)',
  });

  const stored = get('SELECT MAX(updated_at) AS last FROM platform_metrics');
  checks.push({
    key: 'metrics',
    label: 'Supervision',
    status: 'ok',
    detail: stored?.last ? `dernier relevé ${stored.last}` : 'en attente du premier relevé',
  });

  const worst = checks.some((check) => check.status === 'ko') ? 'ko'
    : checks.some((check) => check.status === 'attention') ? 'attention' : 'ok';

  return {
    status: worst,
    checkedAt: now(),
    checks,
    memory: {
      rssMb: Math.round((process.memoryUsage().rss / 1048576) * 10) / 10,
      heapUsedMb: Math.round((process.memoryUsage().heapUsed / 1048576) * 10) / 10,
    },
    runtime: {
      node: process.version,
      platform: process.platform,
      pid: process.pid,
      env: process.env.VERCEL ? 'vercel' : 'local',
    },
  };
}

/** Purge des relevés de supervision de plus de N jours (jamais les données d'école). */
export function pruneMetrics(days = 365) {
  const limit = new Date(Date.now() - days * 86400000).toISOString().slice(0, 16);
  try {
    run('DELETE FROM platform_metrics WHERE bucket < ?', limit);
  } catch {
    // sans conséquence
  }
}
