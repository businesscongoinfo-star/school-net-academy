import { all, get, run, now, uid } from './db.js';
import { recordAudit } from './audit.js';
import { automaticDunningCandidates, refreshDunningMessage, settingsOf } from './finance.js';
import { formatMinor } from './money.js';
import { notifyGuardian } from './platform.js';
import { beginWrite } from './persist.js';

function bodyFor(row, deliveryMode, stage) {
  const balance = Math.max(0, Number(row.net_minor) - Number(row.paid_minor));
  if (deliveryMode === 'automatic') {
    return `Rappel de scolarité : la facture ${row.reference} de ${row.student_name} reste impayée depuis le ${row.due_date}. Solde dû : ${formatMinor(balance, row.currency)}. Merci de régulariser ou de contacter l’établissement.`;
  }
  if (stage === 'J-7') {
    return `Rappel : la scolarité de ${row.student_name} arrive à échéance le ${row.due_date}. Solde ${formatMinor(balance, row.currency)}.`;
  }
  if (stage === 'J') {
    return `La scolarité de ${row.student_name} est due aujourd’hui. Solde ${formatMinor(balance, row.currency)}.`;
  }
  return `La scolarité de ${row.student_name} est en retard depuis 7 jours. Solde ${formatMinor(balance, row.currency)}.`;
}

function idsOf(results = []) {
  return results.map((result) => result?.id).filter((id) => typeof id === 'string' && id.length <= 120);
}

/**
 * Enregistre d'abord l'intention avec une clé idempotente, puis demande les
 * canaux exacts à notifyGuardian. Les statuts proviennent des véritables files
 * e-mail/SMS, pas de la simple tentative d'appel.
 */
export async function deliverDunning({ schoolId, row, stage, deliveryMode = 'manual', scheduledFor = null }) {
  const channels = deliveryMode === 'automatic' ? ['email'] : ['email', 'sms'];
  const channelLabel = channels.join(',');
  const message = bodyFor(row, deliveryMode, stage);
  const id = uid('dun');
  const createdAt = now();
  const balance = Math.max(0, Number(row.net_minor) - Number(row.paid_minor));
  const insert = run(
    `INSERT OR IGNORE INTO dunning_messages
       (id, school_id, invoice_id, stage, channel, status, amount_minor, body, created_at,
        delivery_mode, scheduled_for, email_status, sms_status)
     VALUES (?, ?, ?, ?, ?, 'en_cours', ?, ?, ?, ?, ?, 'en_cours', ?)` ,
    id, schoolId, row.id, stage, channelLabel, balance, message, createdAt,
    deliveryMode, scheduledFor,
    deliveryMode === 'automatic' ? null : 'en_cours',
  );
  if (!Number(insert?.changes ?? 0)) {
    return { created: false, duplicate: true, record: get('SELECT * FROM dunning_messages WHERE invoice_id = ? AND stage = ?', row.id, stage) };
  }

  let delivery;
  try {
    delivery = await notifyGuardian(row.student_id, {
      kind: 'relance',
      title: deliveryMode === 'automatic' ? `Relance automatique — ${row.reference}` : `Relance ${stage} — ${row.reference}`,
      body: message,
      sms: `School Net Academy : ${message}`,
      link: '/app/paiements',
      email: true,
      channels,
      inApp: false,
      returnDelivery: true,
    });
  } catch (error) {
    const failure = String(error?.message ?? error).slice(0, 300) || 'Transport de notification indisponible.';
    run(`UPDATE dunning_messages SET status = 'echec', email_status = 'echec',
      sms_status = CASE WHEN delivery_mode = 'manual' THEN 'echec' ELSE NULL END, error = ? WHERE id = ?`,
    failure, id);
    return { created: true, record: get('SELECT * FROM dunning_messages WHERE id = ?', id) };
  }

  const emailIds = idsOf(delivery?.email);
  const smsIds = deliveryMode === 'manual'
    ? idsOf((delivery?.sms ?? []).filter((item) => item?.channel === 'sms')) : [];
  const emailStatus = emailIds.length ? 'en_cours' : 'aucun_destinataire';
  const smsStatus = deliveryMode === 'manual' ? (smsIds.length ? 'en_cours' : 'aucun_destinataire') : null;
  const missing = [];
  if (!emailIds.length) missing.push('Aucune adresse e-mail de parent exploitable.');
  if (deliveryMode === 'manual' && !smsIds.length) missing.push('Aucun numéro de téléphone de parent exploitable.');
  run(`UPDATE dunning_messages SET email_status = ?, sms_status = ?,
       email_outbox_ids = ?, sms_outbox_ids = ?, error = ? WHERE id = ?`,
  emailStatus, smsStatus,
  JSON.stringify(emailIds), JSON.stringify(smsIds), missing.join(' ' ) || null, id);
  const record = refreshDunningMessage(get('SELECT * FROM dunning_messages WHERE id = ?', id));
  run('UPDATE invoices SET updated_at = ? WHERE id = ?', now(), row.id);
  return { created: true, record };
}

/** Tâche planifiée, appelée par Vercel Cron et par le serveur Node persistant. */
let jobRunning = false;
export async function runAutomaticDunningJob({ today = new Date().toISOString().slice(0, 10) } = {}) {
  if (jobRunning) return {
    skipped: true, reason: 'already_running', attempted: 0, sent: 0, queued: 0, failed: 0, disabled: 0,
  };
  jobRunning = true;
  const summary = { skipped: false, attempted: 0, sent: 0, queued: 0, failed: 0, disabled: 0 };
  let context;
  try {
    // Cron et minuteur Node peuvent viser la même base distante. Toujours
    // prendre le bail et recharger l'état avant de calculer les candidats :
    // l'index unique local ne suffit pas à empêcher deux instances d'envoyer.
    context = await beginWrite({ timeoutMs: 8_000 });
    if (context.durable && (!context.leased || context.reload?.error)) {
      return {
        ...summary,
        skipped: true,
        saved: false,
        reason: 'verrou ou restauration indisponible',
        error: 'Relance reportée : verrou partagé ou restauration indisponible.',
      };
    }

    const schools = all(`SELECT t.id FROM tenants t
      JOIN finance_settings fs ON fs.school_id = t.id
      WHERE fs.dunning_enabled = 1 AND fs.automatic_dunning_enabled = 1
      ORDER BY t.id`);
    for (const { id: schoolId } of schools) {
      if (!settingsOf(schoolId).dunningEnabled || !settingsOf(schoolId).automaticDunningEnabled) {
        summary.disabled += 1;
        continue;
      }
      for (const candidate of automaticDunningCandidates(schoolId, today)) {
        const result = await deliverDunning({
          schoolId, row: candidate.row, stage: candidate.stage,
          deliveryMode: 'automatic', scheduledFor: candidate.scheduledFor,
        });
        if (!result.created) continue;
        summary.attempted += 1;
        const status = result.record?.status;
        if (status === 'envoye') summary.sent += 1;
        else if (status === 'en_attente' || status === 'partiel') summary.queued += 1;
        else summary.failed += 1;
        recordAudit({
          action: 'frais.relance_automatique', entity: 'dunning_message', entityId: result.record?.id ?? null,
          schoolId, tenantId: schoolId,
          after: { invoiceId: candidate.row.id, stage: candidate.stage, status: status ?? 'inconnu' },
        });
      }
    }

    const committed = await context.commit();
    if (!committed.ok) {
      return { ...summary, saved: false, error: committed.error || 'Publication de l’instantané impossible.' };
    }
    return { ...summary, saved: true };
  } catch (error) {
    return { ...summary, saved: false, error: String(error?.message ?? error).slice(0, 300) };
  } finally {
    context?.release();
    jobRunning = false;
  }
}
