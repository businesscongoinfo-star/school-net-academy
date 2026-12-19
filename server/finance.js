import { all, get, run, now, uid } from './db.js';
import { HttpError } from './helpers.js';
import { toMinor, fromMinor, applyDiscount, splitEvenly, formatMinor } from './money.js';

/**
 * Moteur financier : plans de frais → facture et échéancier → encaissement et
 * rapprochement → reçu séquentiel → relances → caisse journalière.
 *
 * Invariants :
 *   · tous les montants sont des entiers en unités mineures (`*_minor`) ;
 *   · un reçu porte un numéro séquentiel **sans trou** par école et par année ;
 *   · un paiement est toujours rattaché à une facture (rapprochement) et son
 *     montant est réparti sur les échéances les plus anciennes d'abord ;
 *   · chaque écriture reste dans son école (`school_id`).
 */

/* ------------------------------ Paramètres ------------------------------- */

export function settingsOf(schoolId) {
  const row = get('SELECT * FROM finance_settings WHERE school_id = ?', schoolId);
  if (row) {
    return {
      currency: row.currency,
      dunningEnabled: Number(row.dunning_enabled) === 1,
      automaticDunningEnabled: Number(row.automatic_dunning_enabled ?? 0) === 1,
      blockReportsOnDebt: Number(row.block_reports_on_debt) === 1,
      debtThresholdMinor: Number(row.debt_threshold_minor) || 0,
      installmentDefault: Number(row.installment_default) || 3,
      // Encaissement en ligne : l'école décide elle-même de l'ouvrir ou non.
      onlineCollection: Number(row.online_collection ?? 0) === 1,
      onlineNote: row.online_note ?? null,
    };
  }
  const tenant = get('SELECT currency FROM tenants WHERE id = ?', schoolId);
  const currency = String(tenant?.currency ?? 'XAF').toUpperCase();
  return {
    currency,
    dunningEnabled: true,
    automaticDunningEnabled: false,
    blockReportsOnDebt: false,
    debtThresholdMinor: 0,
    installmentDefault: 3,
    onlineCollection: false,
    onlineNote: null,
  };
}

export function saveSettings(schoolId, patch) {
  const current = settingsOf(schoolId);
  const next = { ...current, ...patch };
  if (!next.dunningEnabled) next.automaticDunningEnabled = false;
  const existing = get('SELECT school_id FROM finance_settings WHERE school_id = ?', schoolId);
  const ts = now();
  if (existing) {
    run(
      `UPDATE finance_settings SET currency = ?, dunning_enabled = ?, automatic_dunning_enabled = ?, block_reports_on_debt = ?,
         debt_threshold_minor = ?, installment_default = ?, online_collection = ?, online_note = ?,
         updated_at = ? WHERE school_id = ?`,
      next.currency, next.dunningEnabled ? 1 : 0, next.automaticDunningEnabled ? 1 : 0,
      next.blockReportsOnDebt ? 1 : 0, next.debtThresholdMinor, next.installmentDefault,
      next.onlineCollection ? 1 : 0, next.onlineNote ?? null, ts, schoolId,
    );
  } else {
    run(
      `INSERT INTO finance_settings (school_id, currency, dunning_enabled, automatic_dunning_enabled,
         block_reports_on_debt, debt_threshold_minor, installment_default, online_collection, online_note, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      schoolId, next.currency, next.dunningEnabled ? 1 : 0, next.automaticDunningEnabled ? 1 : 0,
      next.blockReportsOnDebt ? 1 : 0, next.debtThresholdMinor, next.installmentDefault,
      next.onlineCollection ? 1 : 0, next.onlineNote ?? null, ts,
    );
  }
  return next;
}

/* ------------------------------ Numérotation ------------------------------ */

/** Numéro de facture lisible et unique dans l'école : FAC-2026-0001. */
export function nextInvoiceReference(schoolId, year = new Date().getFullYear()) {
  const row = get(
    "SELECT COUNT(*) AS c FROM invoices WHERE school_id = ? AND reference LIKE ?",
    schoolId, `FAC-${year}-%`,
  );
  let n = (row?.c ?? 0) + 1;
  let reference = `FAC-${year}-${String(n).padStart(4, '0')}`;
  while (get('SELECT 1 AS x FROM invoices WHERE school_id = ? AND reference = ?', schoolId, reference)) {
    n += 1;
    reference = `FAC-${year}-${String(n).padStart(4, '0')}`;
  }
  return reference;
}

/**
 * Reçu séquentiel sans trou : on prend le dernier numéro émis + 1.
 * Le numéro n'est jamais réutilisé, même si un paiement est supprimé ailleurs.
 */
export function nextReceiptNumber(schoolId, year = new Date().getFullYear()) {
  const row = get('SELECT MAX(seq) AS last FROM receipts WHERE school_id = ? AND year = ?', schoolId, year);
  const seq = (Number(row?.last) || 0) + 1;
  return { seq, number: `REC-${year}-${String(seq).padStart(6, '0')}` };
}

/* ------------------------------- Plans de frais --------------------------- */

export function planItemsOf(planId) {
  return all('SELECT * FROM fee_plan_items WHERE plan_id = ? ORDER BY position, rowid', planId);
}

export function planTotals(planId) {
  const row = get('SELECT COALESCE(SUM(amount_minor), 0) AS total FROM fee_plan_items WHERE plan_id = ?', planId);
  return Number(row?.total) || 0;
}

/* --------------------------------- Factures ------------------------------- */

export function invoicePublic(row, extra = {}) {
  if (!row) return null;
  const currency = row.currency || 'XAF';
  return {
    id: row.id,
    reference: row.reference,
    studentId: row.student_id,
    studentName: row.student_name ?? null,
    matricule: row.matricule ?? null,
    className: row.class_name ?? null,
    planId: row.plan_id,
    planName: row.plan_name ?? null,
    itemLabel: row.item_label ?? null,
    year: row.year,
    currency,
    discountId: row.discount_id,
    discountName: row.discount_name ?? null,
    grossMinor: Number(row.gross_minor) || 0,
    discountMinor: Number(row.discount_minor) || 0,
    netMinor: Number(row.net_minor) || 0,
    paidMinor: Number(row.paid_minor) || 0,
    balanceMinor: Math.max(0, (Number(row.net_minor) || 0) - (Number(row.paid_minor) || 0)),
    gross: fromMinor(row.gross_minor, currency),
    discount: fromMinor(row.discount_minor, currency),
    net: fromMinor(row.net_minor, currency),
    paid: fromMinor(row.paid_minor, currency),
    balance: fromMinor(Math.max(0, (Number(row.net_minor) || 0) - (Number(row.paid_minor) || 0)), currency),
    status: row.status,
    issuedAt: row.issued_at,
    dueDate: row.due_date,
    createdAt: row.created_at,
    ...extra,
  };
}

const INVOICE_SELECT = `SELECT i.*, s.first_name || ' ' || s.last_name AS student_name, s.matricule,
    c.name AS class_name, p.name AS plan_name, d.name AS discount_name,
    (SELECT ii.label FROM invoice_items ii WHERE ii.invoice_id = i.id ORDER BY ii.position, ii.rowid LIMIT 1) AS item_label
  FROM invoices i
  JOIN students s ON s.id = i.student_id
  LEFT JOIN classes c ON c.id = s.class_id
  LEFT JOIN fee_plans p ON p.id = i.plan_id
  LEFT JOIN discounts d ON d.id = i.discount_id`;

export const invoiceById = (id) => get(`${INVOICE_SELECT} WHERE i.id = ?`, id);

export function invoiceItems(invoiceId) {
  return all('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY position, rowid', invoiceId)
    .map((row) => ({
      id: row.id,
      label: row.label,
      amountMinor: Number(row.amount_minor) || 0,
      paidMinor: Number(row.paid_minor) || 0,
      dueDate: row.due_date,
      position: row.position,
      settled: (Number(row.paid_minor) || 0) >= (Number(row.amount_minor) || 0),
    }));
}

/**
 * Crée la facture d'un élève à partir d'un plan de frais et d'une remise
 * éventuelle. L'échéancier suit les lignes du plan ; à défaut, le total est
 * réparti en `installments` échéances égales à partir de `firstDueDate`.
 */
export function createInvoice({
  schoolId, studentId, plan = null, discount = null, year = null, firstDueDate = null,
  installments = null, customItems = null, notes = null,
}) {
  const currency = plan?.currency || settingsOf(schoolId).currency || 'XAF';
  const baseDate = firstDueDate || plan?.first_due_date || new Date().toISOString().slice(0, 10);
  const ts = now();
  const id = uid('inv');
  const reference = nextInvoiceReference(schoolId, new Date().getFullYear());

  let items = [];
  if (Array.isArray(customItems) && customItems.length) {
    items = customItems.map((item, index) => ({
      label: String(item.label ?? `Échéance ${index + 1}`).slice(0, 80),
      amountMinor: Math.max(0, Math.round(Number(item.amountMinor) || 0)),
      dueDate: item.dueDate || baseDate,
    }));
  } else if (plan) {
    const planLines = planItemsOf(plan.id);
    if (planLines.length) {
      items = planLines.map((line) => ({
        label: line.label,
        amountMinor: Number(line.amount_minor) || 0,
        dueDate: addDaysIso(baseDate, Number(line.due_offset_days) || 0),
      }));
    } else {
      const count = Number(installments) || Number(plan.installments) || 3;
      const parts = splitEvenly(Number(plan.total_minor) || 0, count);
      items = parts.map((amount, index) => ({
        label: `Échéance ${index + 1}/${parts.length}`,
        amountMinor: amount,
        dueDate: addMonthsIso(baseDate, index),
      }));
    }
  }

  if (!items.length) throw new HttpError(400, 'Aucune ligne de facturation : vérifiez le plan de frais.');

  const gross = items.reduce((sum, item) => sum + item.amountMinor, 0);
  const discountMinor = applyDiscount(gross, discount);
  const net = Math.max(0, gross - discountMinor);

  // La remise est répartie au prorata pour que la somme des échéances = net.
  if (discountMinor > 0) {
    let remaining = discountMinor;
    items = items.map((item, index) => {
      const isLast = index === items.length - 1;
      const share = isLast ? remaining : Math.min(remaining, Math.round((item.amountMinor * discountMinor) / Math.max(gross, 1)));
      remaining -= share;
      return { ...item, amountMinor: Math.max(0, item.amountMinor - share) };
    });
  }

  run(
    `INSERT INTO invoices (id, reference, school_id, student_id, plan_id, year, currency, discount_id,
       gross_minor, discount_minor, net_minor, paid_minor, status, issued_at, due_date, notes,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'emise', ?, ?, ?, ?, ?)`,
    id, reference, schoolId, studentId, plan?.id ?? null, year || plan?.year || String(new Date().getFullYear()),
    currency, discount?.id ?? null, gross, discountMinor, net, ts, items[items.length - 1].dueDate,
    notes ?? null, ts, ts,
  );

  items.forEach((item, index) => {
    run(
      `INSERT INTO invoice_items (id, invoice_id, label, amount_minor, paid_minor, due_date, position)
       VALUES (?, ?, ?, ?, 0, ?, ?)`,
      uid('ivi'), id, item.label, item.amountMinor, item.dueDate, index,
    );
  });

  return invoiceById(id);
}

/**
 * Encaisse un montant sur une facture et répartit le règlement sur les
 * échéances les plus anciennes. Met à jour la facture, crée le paiement
 * « historique » (visible dans la page Paiements et les tableaux de bord) et
 * attribue le numéro de reçu séquentiel.
 */
export function registerPayment({
  schoolId, invoiceId, amountMinor, method = 'Espèces', providerRef = null,
  userId = null, note = null, paidAt = null,
}) {
  const invoice = get('SELECT * FROM invoices WHERE id = ? AND school_id = ?', invoiceId, schoolId);
  if (!invoice) throw new HttpError(404, 'Facture introuvable.');
  if (invoice.status === 'annulee') throw new HttpError(409, 'Cette facture est annulée.');
  const amount = Math.round(Number(amountMinor) || 0);
  if (amount <= 0) throw new HttpError(400, 'Montant invalide.');
  const balance = Math.max(0, Number(invoice.net_minor) - Number(invoice.paid_minor));
  if (amount > balance) {
    throw new HttpError(400, `Le montant dépasse le solde de ${formatMinor(balance, invoice.currency)}.`);
  }

  const ts = paidAt ? `${paidAt}T00:00:00.000Z` : now();
  const paymentId = uid('pay');
  const { seq, number } = nextReceiptNumber(schoolId, new Date().getFullYear());
  const currency = invoice.currency || 'XAF';
  const major = fromMinor(amount, currency);

  run(
    `INSERT INTO payments (id, reference, student_id, amount, currency, type, method, status, paid_at,
       due_date, term, note, invoice_id, amount_minor, receipt_number, provider_ref, school_id,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'Scolarité', ?, 'paye', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`,
    paymentId, number, invoice.student_id, major, currency, method, ts, invoice.due_date,
    note ?? `Encaissement facture ${invoice.reference}`, invoice.id, amount, number,
    providerRef, schoolId, ts, ts,
  );

  run(
    `INSERT INTO receipts (id, school_id, year, seq, number, payment_id, amount_minor, issued_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    uid('rec'), schoolId, new Date().getFullYear(), seq, number, paymentId, amount, ts,
  );

  // Répartition sur les échéances les plus anciennes.
  let remaining = amount;
  const items = all('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY position, rowid', invoice.id);
  for (const item of items) {
    if (remaining <= 0) break;
    const itemBalance = Math.max(0, Number(item.amount_minor) - Number(item.paid_minor));
    if (itemBalance <= 0) continue;
    const take = Math.min(remaining, itemBalance);
    run('UPDATE invoice_items SET paid_minor = paid_minor + ? WHERE id = ?', take, item.id);
    run(
      `INSERT INTO payment_allocations (id, payment_id, invoice_id, item_id, amount_minor, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      uid('alc'), paymentId, invoice.id, item.id, take, ts,
    );
    remaining -= take;
  }

  const paidTotal = Number(invoice.paid_minor) + amount;
  const status = paidTotal >= Number(invoice.net_minor) ? 'payee' : 'partielle';
  run('UPDATE invoices SET paid_minor = ?, status = ?, updated_at = ? WHERE id = ?', paidTotal, status, ts, invoice.id);

  return {
    payment: get('SELECT * FROM payments WHERE id = ?', paymentId),
    receipt: { number, seq, amountMinor: amount, currency, issuedAt: ts },
    invoice: invoiceById(invoice.id),
    userId,
  };
}

/** Solde et échéance en retard d'un élève (utilisé pour bloquer les bulletins). */
export function studentDebt(studentId) {
  const row = get(
    `SELECT COALESCE(SUM(net_minor - paid_minor), 0) AS balance,
            MIN(CASE WHEN net_minor > paid_minor THEN due_date END) AS dueDate
       FROM invoices WHERE student_id = ? AND status <> 'annulee'`,
    studentId,
  );
  const balance = Math.max(0, Number(row?.balance) || 0);
  const overdue = Boolean(row?.dueDate && row.dueDate < new Date().toISOString().slice(0, 10));
  return { balanceMinor: balance, dueDate: row?.dueDate ?? null, overdue };
}

/* --------------------------------- Relances -------------------------------- */

const STAGES = ['J-7', 'J', 'J+7'];

export function stageForDate(dueDate, today = new Date().toISOString().slice(0, 10)) {
  if (!dueDate) return null;
  const due = new Date(`${dueDate}T00:00:00Z`).getTime();
  const current = new Date(`${today}T00:00:00Z`).getTime();
  const diff = Math.round((due - current) / 86400000);
  if (diff === 7) return 'J-7';
  if (diff === 0) return 'J';
  if (diff === -7) return 'J+7';
  return null;
}

/** Factures en retard ou arrivant à échéance, avec leur stade de relance. */
export function dunningCandidates(schoolId, today = new Date().toISOString().slice(0, 10)) {
  const rows = all(
    `${INVOICE_SELECT} WHERE i.school_id = ? AND i.status IN ('emise','partielle') AND i.net_minor > i.paid_minor`,
    schoolId,
  );
  return rows
    .map((row) => ({ row, stage: stageForDate(row.due_date, today) }))
    .filter((entry) => Boolean(entry.stage));
}

function idsFromJson(value) {
  try {
    const items = JSON.parse(value || '[]');
    return Array.isArray(items) ? items.filter((id) => typeof id === 'string' && id.length <= 120) : [];
  } catch { return []; }
}

function aggregateOutboxStatus(rows, expectedCount, fallback) {
  const statuses = rows.map((row) => String(row.status || 'echec'));
  if (rows.length < expectedCount) statuses.push('echec');
  if (!statuses.length) return fallback ?? 'aucun_destinataire';
  const sent = statuses.filter((status) => status === 'envoye').length;
  const simulated = statuses.filter((status) => status === 'simule').length;
  const waiting = statuses.filter((status) => ['en_attente', 'envoi'].includes(status)).length;
  const failed = statuses.filter((status) => ['echec', 'bloque_abonnement'].includes(status)).length;
  if ((failed || waiting || simulated) && sent) return 'partiel';
  if (failed) return statuses.every((status) => status === 'bloque_abonnement') ? 'bloque_abonnement' : 'echec';
  if (waiting) return 'en_attente';
  if (simulated && sent) return 'partiel';
  if (simulated) return 'simule';
  return statuses.every((status) => status === 'envoye') ? 'envoye' : 'echec';
}

/** Rafraîchit le statut depuis les files réellement utilisées par les transports. */
export function refreshDunningMessage(message) {
  if (!message) return null;
  const emailIds = idsFromJson(message.email_outbox_ids);
  const smsIds = idsFromJson(message.sms_outbox_ids);
  if (!emailIds.length && !smsIds.length) return message;
  const emailRows = emailIds.length
    ? all(`SELECT id, status, error, sent_at FROM email_outbox WHERE id IN (${emailIds.map(() => '?').join(',')})`, ...emailIds)
    : [];
  const smsRows = smsIds.length
    ? all(`SELECT id, status, error, sent_at FROM sms_outbox WHERE id IN (${smsIds.map(() => '?').join(',')})`, ...smsIds)
    : [];
  const emailStatus = aggregateOutboxStatus(emailRows, emailIds.length, message.email_status);
  const smsStatus = message.delivery_mode === 'automatic'
    ? null : aggregateOutboxStatus(smsRows, smsIds.length, message.sms_status);
  const required = message.delivery_mode === 'automatic' ? [emailStatus] : [emailStatus, smsStatus];
  const anyAccepted = required.includes('envoye');
  let status = 'envoye';
  if (required.some((value) => ['echec', 'bloque_abonnement', 'aucun_destinataire'].includes(value))) {
    status = anyAccepted || required.includes('partiel') ? 'partiel' : 'echec';
  } else if (required.includes('en_attente')) {
    status = anyAccepted || required.includes('partiel') ? 'partiel' : 'en_attente';
  } else if (required.includes('simule')) {
    status = anyAccepted || required.includes('partiel') ? 'partiel' : 'simule';
  } else if (required.includes('partiel')) {
    status = 'partiel';
  } else if (!required.every((value) => value === 'envoye')) {
    status = 'echec';
  }
  const errors = [...emailRows, ...smsRows]
    .filter((row) => row.error)
    .map((row) => String(row.error).slice(0, 300));
  if (emailStatus === 'aucun_destinataire') errors.push('Aucune adresse e-mail de parent exploitable.');
  if (smsStatus === 'aucun_destinataire' && message.delivery_mode !== 'automatic') {
    errors.push('Aucun numéro de téléphone de parent exploitable.');
  }
  const successfulTimes = [...emailRows, ...smsRows]
    .filter((row) => row.status === 'envoye' && row.sent_at)
    .map((row) => row.sent_at)
    .sort();
  const sentAt = status === 'envoye'
    ? (successfulTimes.at(-1) ?? message.sent_at ?? message.created_at)
    : null;
  if (message.email_status !== emailStatus || message.sms_status !== smsStatus
      || message.status !== status || message.error !== (errors.join(' · ') || null)
      || (message.sent_at ?? null) !== (sentAt ?? null)) {
    run(`UPDATE dunning_messages SET email_status = ?, sms_status = ?, status = ?, error = ?, sent_at = ? WHERE id = ?`,
      emailStatus, smsStatus, status, errors.join(' · ') || null, sentAt, message.id);
    const refreshed = get('SELECT * FROM dunning_messages WHERE id = ?', message.id);
    return refreshed ? { ...message, ...refreshed } : {
      ...message, email_status: emailStatus, sms_status: smsStatus, status, error: errors.join(' · ') || null, sent_at: sentAt,
    };
  }
  return message;
}

/** Factures impayées à relancer par e-mail, au plus une fois tous les trois jours. */
export function automaticDunningCandidates(schoolId, today = new Date().toISOString().slice(0, 10)) {
  const cutoff = addDaysIso(today, -3);
  const rows = all(
    `${INVOICE_SELECT} WHERE i.school_id = ? AND i.status IN ('emise','partielle')
      AND i.net_minor > i.paid_minor AND i.due_date IS NOT NULL AND i.due_date <= ?`,
    schoolId, cutoff,
  );
  const candidates = [];
  for (const row of rows) {
    const lastRaw = get(`SELECT * FROM dunning_messages
      WHERE invoice_id = ? AND school_id = ? AND delivery_mode = 'automatic'
      ORDER BY COALESCE(sent_at, scheduled_for, substr(created_at, 1, 10)) DESC, created_at DESC LIMIT 1`,
    row.id, schoolId);
    if (lastRaw) {
      const last = refreshDunningMessage(lastRaw);
      // Une livraison en attente/échec doit être reprise, pas doublée par une
      // nouvelle relance. Après succès, le délai repart de l'envoi effectif.
      if (last.status !== 'envoye') continue;
      const referenceDate = String(last.sent_at || last.scheduled_for || last.created_at).slice(0, 10);
      if (today < addDaysIso(referenceDate, 3)) continue;
    }
    candidates.push({ row, stage: `AUTO:${today}`, scheduledFor: today });
  }
  return candidates;
}

/* ---------------------------------- Caisse --------------------------------- */

export function cashbookOf(schoolId, date) {
  const currency = settingsOf(schoolId).currency;
  const payments = all(
    `SELECT p.id, p.reference, p.amount, p.amount_minor, p.method, p.type, p.paid_at, p.receipt_number,
            s.first_name || ' ' || s.last_name AS studentName, p.invoice_id
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE p.school_id = ? AND substr(COALESCE(p.paid_at, p.created_at), 1, 10) = ?
        AND p.status = 'paye'
      ORDER BY p.created_at`,
    schoolId, date,
  );
  const byMethod = new Map();
  let total = 0;
  for (const payment of payments) {
    const minor = Number(payment.amount_minor) || toMinor(payment.amount, currency);
    total += minor;
    const item = byMethod.get(payment.method) ?? { method: payment.method, count: 0, totalMinor: 0 };
    item.count += 1;
    item.totalMinor += minor;
    byMethod.set(payment.method, item);
  }
  const session = get('SELECT * FROM cash_sessions WHERE school_id = ? AND date = ?', schoolId, date);
  return {
    date,
    currency,
    totalMinor: total,
    total: fromMinor(total, currency),
    count: payments.length,
    methods: [...byMethod.values()].map((item) => ({
      ...item,
      total: fromMinor(item.totalMinor, currency),
    })),
    payments: payments.map((payment) => ({
      id: payment.id,
      reference: payment.receipt_number || payment.reference,
      studentName: payment.studentName,
      method: payment.method,
      type: payment.type,
      amount: fromMinor(Number(payment.amount_minor) || toMinor(payment.amount, currency), currency),
      paidAt: payment.paid_at,
    })),
    session: session ? {
      id: session.id,
      status: session.status,
      openingMinor: Number(session.opening_minor) || 0,
      expectedMinor: Number(session.expected_minor) || 0,
      countedMinor: Number(session.counted_minor) || 0,
      differenceMinor: Number(session.difference_minor) || 0,
      openedBy: session.opened_by,
      closedBy: session.closed_by,
      openedAt: session.opened_at,
      closedAt: session.closed_at,
      notes: session.notes,
    } : null,
  };
}

/* --------------------------------- Utilitaires ----------------------------- */

export function addDaysIso(date, days) {
  const base = new Date(`${String(date).slice(0, 10)}T00:00:00Z`);
  base.setUTCDate(base.getUTCDate() + (Number(days) || 0));
  return base.toISOString().slice(0, 10);
}

export function addMonthsIso(date, months) {
  const base = new Date(`${String(date).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(base.getTime())) throw new RangeError('Date invalide pour une échéance mensuelle.');
  const offset = Number(months) || 0;
  if (!Number.isFinite(offset)) throw new RangeError('Décalage mensuel invalide.');
  const day = base.getUTCDate();
  base.setUTCDate(1);
  base.setUTCMonth(base.getUTCMonth() + Math.trunc(offset));
  const lastDay = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + 1, 0)).getUTCDate();
  base.setUTCDate(Math.min(day, lastDay));
  return base.toISOString().slice(0, 10);
}

export const DUNNING_STAGES = STAGES;
export { toMinor, fromMinor };
