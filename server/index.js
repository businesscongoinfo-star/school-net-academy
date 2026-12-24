/**
 * Point d'entrée serveur classique (Node) : `npm start`.
 * En serverless (Vercel), c'est `api/index.js` qui importe `server/app.js`.
 */
import { app, PORT, ready } from './app.js';
import { flush, persistNow } from './persist.js';
import { persistenceMode } from './persist.js';
import { mailReady } from './settings.js';
import { flushMailQueue } from './mailer.js';
import { runAutomaticAbsenceJob } from './attendanceAutomation.js';
import { runAutomaticDunningJob } from './financeDunning.js';
import { runSchoolExpiryAlerts } from './superadmin-alerts.js';
import { runSubscriptionReminders } from './subscriptionReminders.js';
import { runScheduledEducationNews } from './newsAutomation.js';
import { runDailyTenantBackups, runWeeklyTenantReports } from './tenantBackups.js';
import { runGmailInboxWorker } from './gmailInbox.js';

/*
 * Un envoi de notification ou une intégration qui échoue ne doit jamais arrêter
 * le serveur : on journalise et on continue de répondre aux écoles.
 */
process.on('unhandledRejection', (error) => {
  console.error('[promesse rejetée]', error?.message ?? error);
});

await ready;

const server = app.listen(PORT, '0.0.0.0', () => {
  console.log(`✔ School Net Academy — http://localhost:${PORT}`);
  console.log(`  Données   : ${process.env.DB_FILE || 'data/school-net.db'}`);
  console.log(`  Persistance : ${persistenceMode()}`);
  /*
   * Reprise périodique des e-mails ordinaires : un incident temporaire du
   * fournisseur ne doit pas laisser la file figée jusqu'au prochain déploiement.
   * Le worker ne journalise que des nombres, jamais les destinataires ni le contenu.
   */
  let mailQueueRunning = false;
  const runMailQueue = async () => {
    if (mailQueueRunning || !mailReady()) return;
    mailQueueRunning = true;
    try {
      const result = await flushMailQueue({ limit: 40 });
      if (result.saved === false) console.warn('[email-queue] reprise reportée : persistance ou verrou indisponible.');
      if (result.echec) console.warn(`[email-queue] ${result.echec} message(s) à reprendre`);
    } catch {
      console.error('[email-queue] Reprise e-mail indisponible.');
    } finally {
      mailQueueRunning = false;
    }
  };
  if (mailReady()) setTimeout(() => { void runMailQueue(); }, 3_000).unref?.();
  const mailQueueTimer = setInterval(() => { void runMailQueue(); }, 60_000);
  mailQueueTimer.unref?.();
  let attendanceJobRunning = false;
  const runAttendance = async () => {
    if (attendanceJobRunning) return;
    attendanceJobRunning = true;
    try {
      const result = await runAutomaticAbsenceJob();
      if (result.error) console.error('[attendance] tâche automatique :', result.error);
      else if (result.created) console.log(`[attendance] ${result.created} absence(s) automatique(s) enregistrée(s)`);
    } catch (error) {
      console.error('[attendance] tâche automatique :', error?.message ?? error);
    } finally {
      attendanceJobRunning = false;
    }
  };
  // La règle est active par défaut pour les établissements ayant un emploi du
  // temps; la direction peut ensuite la désactiver ou ajuster son délai. Les
  // heures sont évaluées dans le fuseau local de chaque établissement.
  const attendanceTimer = setInterval(() => { void runAttendance(); }, 60_000);
  attendanceTimer.unref?.();
  setTimeout(() => { void runAttendance(); }, 5_000).unref?.();

  let dunningJobRunning = false;
  const runDunning = async () => {
    if (dunningJobRunning) return;
    dunningJobRunning = true;
    try {
      const result = await runAutomaticDunningJob();
      if (result.saved === false || result.error) console.error('[dunning] tâche automatique non confirmée :', result.error ?? result.reason);
      else if (result.failed) console.warn(`[dunning] ${result.failed} relance(s) à reprendre`);
      else if (result.attempted) console.log(`[dunning] ${result.sent} e-mail(s) accepté(s), ${result.queued} en attente`);
    } catch (error) {
      console.error('[dunning] tâche automatique :', error?.message ?? error);
    } finally {
      dunningJobRunning = false;
    }
  };
  // Le service est idempotent par facture et date et ne s'active que si la
  // direction a explicitement autorisé les relances automatiques.
  const dunningTimer = setInterval(() => { void runDunning(); }, 60 * 60_000);
  dunningTimer.unref?.();
  setTimeout(() => { void runDunning(); }, 8_000).unref?.();

  let schoolExpiryJobRunning = false;
  const runSchoolExpiries = async () => {
    if (schoolExpiryJobRunning) return;
    schoolExpiryJobRunning = true;
    try {
      const result = await runSchoolExpiryAlerts();
      if (result.alerted) console.log(`[platform] ${result.alerted} alerte(s) d’expiration d’établissement envoyée(s)`);
    } catch (error) {
      console.error('[platform] alertes d’expiration :', error?.message ?? error);
    } finally {
      schoolExpiryJobRunning = false;
    }
  };
  const schoolExpiryTimer = setInterval(() => { void runSchoolExpiries(); }, 60 * 60_000);
  schoolExpiryTimer.unref?.();
  setTimeout(() => { void runSchoolExpiries(); }, 10_000).unref?.();

  // Rappels à 15, 10 et 5 jours de l'échéance (un message par seuil et par cycle).
  let subscriptionReminderRunning = false;
  const runSubscriptionReminderJob = async () => {
    if (subscriptionReminderRunning) return;
    subscriptionReminderRunning = true;
    try {
      const result = await runSubscriptionReminders();
      if (result.sent) console.log(`[abonnement] ${result.sent} rappel(s) d’échéance envoyé(s)`);
    } catch (error) {
      console.error('[abonnement] rappels d’échéance :', error?.message ?? error);
    } finally {
      subscriptionReminderRunning = false;
    }
  };
  const subscriptionReminderTimer = setInterval(() => { void runSubscriptionReminderJob(); }, 60 * 60_000);
  subscriptionReminderTimer.unref?.();
  setTimeout(() => { void runSubscriptionReminderJob(); }, 20_000).unref?.();

  let educationNewsJobRunning = false;
  const runEducationNews = async () => {
    if (educationNewsJobRunning) return;
    educationNewsJobRunning = true;
    try {
      const result = await runScheduledEducationNews();
      if (result.status === 'published' || result.status === 'published_partial') {
        console.log(`[newsroom] ${result.status} · ${result.slot?.slotName} · ${result.recipients} destinataire(s), ${result.fetched} actualité(s) collectée(s)`);
      } else if (['failed', 'failed_fetch', 'failed_persistence', 'lock_unavailable', 'skipped_no_sources'].includes(result.status)) {
        console.warn(`[newsroom] ${result.status} · ${result.error ?? result.slot?.slotName ?? ''}`);
      }
    } catch (error) {
      console.error('[newsroom] automatisation :', error?.message ?? error);
    } finally {
      educationNewsJobRunning = false;
    }
  };
  // Le worker Node vérifie le créneau chaque minute; le cron Vercel appelle
  // aussi la route protégée si ce déploiement est activé. Le bail et l'index
  // unique partagés empêchent les doubles éditions entre les deux exécutions.
  const educationNewsTimer = setInterval(() => { void runEducationNews(); }, 60_000);
  educationNewsTimer.unref?.();
  setTimeout(() => { void runEducationNews(); }, 15_000).unref?.();

  // Sauvegarde quotidienne par établissement et bilan hebdomadaire : une tâche
  // horaire idempotente (index uniques jour/semaine), reprise après redémarrage.
  let tenantBackupsJobRunning = false;
  const runTenantBackups = async () => {
    if (tenantBackupsJobRunning) return;
    tenantBackupsJobRunning = true;
    try {
      const backups = await runDailyTenantBackups();
      const reports = runWeeklyTenantReports();
      if (reports.created || backups.envoyees || backups.echecs || backups.sansTransport) await persistNow();
      if (backups.envoyees || backups.echecs || backups.sansTransport || reports.created) {
        console.log(`[sauvegardes] ${backups.envoyees} envoyée(s), ${backups.echecs} échec(s), ${backups.sansTransport} sans transport · ${reports.created} bilan(s)`);
      }
    } catch (error) {
      console.error('[sauvegardes] tâche indisponible :', error?.message ?? error);
    } finally {
      tenantBackupsJobRunning = false;
    }
  };
  const tenantBackupsTimer = setInterval(() => { void runTenantBackups(); }, 60 * 60_000);
  tenantBackupsTimer.unref?.();
  setTimeout(() => { void runTenantBackups(); }, 30_000).unref?.();

  let gmailInboxJobRunning = false;
  const runGmailInbox = async () => {
    if (gmailInboxJobRunning) return;
    gmailInboxJobRunning = true;
    try {
      const result = await runGmailInboxWorker();
      if (result.saved === false || !result.ok) {
        console.warn(`[gmail-inbox] synchronisation différée : ${result.reason ?? result.error ?? 'état partagé non confirmé'}`);
      } else if (result.imported) {
        console.log(`[gmail-inbox] ${result.imported} message(s) importé(s), ${result.pages ?? 0} page(s)`);
      }
    } catch {
      console.error('[gmail-inbox] synchronisation indisponible; une reprise est prévue.');
    } finally {
      gmailInboxJobRunning = false;
    }
  };
  // Synchronisation légère toutes les cinq minutes; le cron Vercel utilise le
  // même verrou d'instantané et les identifiants Gmail dédupliqués.
  const gmailInboxTimer = setInterval(() => { void runGmailInbox(); }, 5 * 60_000);
  gmailInboxTimer.unref?.();
  setTimeout(() => { void runGmailInbox(); }, 20_000).unref?.();
});

const shutdown = async () => {
  try { await flush(); } catch { /* ignoré */ }
  server.close(() => process.exit(0));
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
