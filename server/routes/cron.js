import { timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import { runAutomaticAbsenceJob } from '../attendanceAutomation.js';
import { runAutomaticDunningJob } from '../financeDunning.js';
import { flushMailQueue } from '../mailer.js';
import { mailReady } from '../settings.js';
import { runScheduledEducationNews } from '../newsAutomation.js';
import { syncGmailInbox } from '../gmailInbox.js';
import { runDailyTenantBackups, runWeeklyTenantReports } from '../tenantBackups.js';
import { persistNow } from '../persist.js';
import { runSubscriptionReminders } from '../subscriptionReminders.js';
import { runCalendarNotices } from '../calendar.js';
import { runYearEndPromotionJob } from '../yearEndPromotion.js';

const router = Router();

function isAuthorized(req) {
  const secret = String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim();
  if (!secret) return false;
  const expected = Buffer.from(`Bearer ${secret}`);
  const supplied = Buffer.from(String(req.get('authorization') ?? ''));
  return expected.length === supplied.length && timingSafeEqual(expected, supplied);
}

/** Appelé par Vercel Cron; la tâche Node persistante reste active sur Render. */
/** Calendrier : avis aux établissements (jour férié demain, changement de trimestre). Idempotent par avis. */
router.get('/calendar', async (req, res) => {
  if (!isAuthorized(req)) {
    const configured = Boolean(String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({ error: 'Tâche planifiée indisponible.' });
  }
  try {
    const result = await runCalendarNotices();
    return res.json({ ok: true, ...result });
  } catch (error) {
    return res.status(503).json({ error: String(error?.message ?? error).slice(0, 240) });
  }
});

/** Fin d'année : clôture automatique des établissements en mode automatique, avec garde-fous. Idempotent. */
router.get('/year-end-promotion', async (req, res) => {
  if (!isAuthorized(req)) {
    const configured = Boolean(String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({ error: 'Tâche planifiée indisponible.' });
  }
  try {
    const report = await runYearEndPromotionJob();
    res.json({ ok: true, ...report });
  } catch (error) {
    res.status(500).json({ ok: false, error: String(error?.message ?? error).slice(0, 200) });
  }
});

router.get('/attendance', async (req, res) => {
  if (!isAuthorized(req)) {
    const configured = Boolean(String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({ error: 'Tâche planifiée indisponible.' });
  }

  try {
    const result = await runAutomaticAbsenceJob();
    const ok = !result.error && result.saved !== false;
    return res.status(ok ? 200 : 503).json({
      ok,
      created: Number(result.created ?? 0),
      notified: Number(result.notified ?? 0),
      skipped: Boolean(result.skipped),
      ...(result.reason ? { reason: result.reason } : {}),
      ...(result.error ? { error: String(result.error).slice(0, 240) } : {}),
    });
  } catch (error) {
    return res.status(503).json({ error: String(error?.message ?? error).slice(0, 240) });
  }
});

/** Relances impayées e-mail, cadence par facture et par établissement. Le verrou partagé empêche le minuteur Node de doubler Vercel Cron. */
router.get('/dunning', async (req, res) => {
  if (!isAuthorized(req)) {
    const configured = Boolean(String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({ error: 'Tâche planifiée indisponible.' });
  }
  try {
    const result = await runAutomaticDunningJob();
    const ok = !result.error && result.saved !== false;
    return res.status(ok ? 200 : 503).json({ ...result, ok });
  } catch (error) {
    return res.status(503).json({ error: String(error?.message ?? error).slice(0, 240) });
  }
});

/** Rappels d'échéance d'abonnement (15, 10 et 5 jours). Idempotent par seuil et par cycle. */
router.get('/subscription-reminders', async (req, res) => {
  if (!isAuthorized(req)) {
    const configured = Boolean(String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({ error: 'Tâche planifiée indisponible.' });
  }
  try {
    const result = await runSubscriptionReminders();
    if (result.sent) await persistNow();
    return res.json({ ok: result.failed === 0, ...result });
  } catch (error) {
    return res.status(503).json({ error: String(error?.message ?? error).slice(0, 240) });
  }
});

/** Édition d'actualités ministérielles, également déclenchée par le minuteur Render. */
router.get('/education-news', async (req, res) => {
  if (!isAuthorized(req)) {
    const configured = Boolean(String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({ error: 'Tâche planifiée indisponible.' });
  }
  try {
    const result = await runScheduledEducationNews();
    const failed = ['failed', 'failed_fetch', 'failed_persistence', 'lock_unavailable'].includes(result.status);
    return res.status(failed ? 503 : 200).json({
      ok: !failed,
      status: result.status,
      slot: result.slot ?? null,
      ...(result.publicationId ? { publicationId: result.publicationId } : {}),
      ...(Number.isFinite(result.fetched) ? { fetched: result.fetched } : {}),
      ...(Number.isFinite(result.recipients) ? { recipients: result.recipients } : {}),
      ...(Number.isFinite(result.delivered) ? { delivered: result.delivered } : {}),
      ...(Number.isFinite(result.queued) ? { queued: result.queued } : {}),
      ...(Number.isFinite(result.failed) ? { failed: result.failed } : {}),
      ...(result.error ? { error: String(result.error).slice(0, 240) } : {}),
    });
  } catch (error) {
    return res.status(503).json({ error: String(error?.message ?? error).slice(0, 240) });
  }
});

/** Sauvegarde quotidienne par établissement (idempotente par jour). */
router.get('/backups', async (req, res) => {
  if (!isAuthorized(req)) {
    const configured = Boolean(String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({ error: 'Tâche planifiée indisponible.' });
  }
  try {
    const summary = await runDailyTenantBackups();
    if (summary.envoyees || summary.echecs || summary.sansTransport) await persistNow();
    return res.json({ ok: summary.echecs === 0, ...summary });
  } catch (error) {
    return res.status(503).json({ error: String(error?.message ?? error).slice(0, 240) });
  }
});

/** Bilan hebdomadaire de la semaine précédente (idempotent par semaine). */
router.get('/weekly-reports', async (req, res) => {
  if (!isAuthorized(req)) {
    const configured = Boolean(String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({ error: 'Tâche planifiée indisponible.' });
  }
  try {
    const summary = runWeeklyTenantReports();
    if (summary.created) await persistNow();
    return res.json({ ok: true, ...summary });
  } catch (error) {
    return res.status(503).json({ error: String(error?.message ?? error).slice(0, 240) });
  }
});

/** Reprise des e-mails non livrés, appelée périodiquement par Vercel Cron. */
router.get('/mail', async (req, res) => {
  if (!isAuthorized(req)) {
    const configured = Boolean(String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({ error: 'Tâche planifiée indisponible.' });
  }
  if (!mailReady()) return res.status(503).json({ ok: false, error: 'Canal e-mail non configuré.' });
  try {
    const result = await flushMailQueue({ limit: 1 });
    const ok = result.saved !== false && !result.error;
    return res.status(ok ? 200 : 503).json({ ok, ...result });
  } catch {
    return res.status(503).json({ ok: false, error: 'Reprise e-mail indisponible.' });
  }
});

/** Import Gmail entrant (lecture seule) et purge des messages arrivés à 90 jours. */
router.get('/gmail-inbox', async (req, res) => {
  if (!isAuthorized(req)) {
    const configured = Boolean(String(process.env.ATTENDANCE_CRON_SECRET || process.env.CRON_SECRET || '').trim());
    return res.status(configured ? 401 : 503).json({ error: 'Tâche planifiée indisponible.' });
  }
  try {
    const result = await syncGmailInbox();
    const ok = result.ok === true;
    return res.status(ok ? 200 : 503).json({
      ok,
      connected: result.connected === true,
      skipped: result.skipped === true,
      pages: Number(result.pages ?? 0),
      listed: Number(result.listed ?? 0),
      imported: Number(result.imported ?? 0),
      skippedMessages: Number(result.skippedMessages ?? 0),
      complete: result.complete === true,
    });
  } catch (error) {
    return res.status(503).json({
      ok: false,
      error: String(error?.message ?? 'Synchronisation Gmail indisponible.').slice(0, 240),
    });
  }
});

export default router;
