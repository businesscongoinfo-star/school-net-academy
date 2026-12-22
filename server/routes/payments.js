import { Router } from 'express';
import { z } from 'zod';
import { all, db, get, run, now, uid } from '../db.js';
import {
  parseBody, asyncHandler, notFound, forbidden, badRequest, conflict, makeReference, stamp, parentScope,
  schoolScope, schoolIdOf,
} from '../helpers.js';
import { notifyGuardian } from '../platform.js';
import { recordAudit } from '../audit.js';
import { nextReceiptNumber } from '../finance.js';
import { toMinor } from '../money.js';
import { userHasStaffPermission } from '../roles.js';
import { deferConfirmedFeePayment } from '../superadmin-alerts.js';

const router = Router();

function requirePaymentManager(user) {
  if (!userHasStaffPermission(user, 'payments.manage')
      && !userHasStaffPermission(user, 'finance.manage')) {
    throw forbidden('Votre rôle ne permet pas de gérer les paiements.');
  }
}

const TYPES = ['Scolarité', 'Inscription', 'Cantine', 'Transport', "Frais d'examen"];
const METHODS = ['Mobile Money', 'Espèces', 'Virement bancaire', 'Chèque'];
const STATUSES = ['paye', 'en_attente', 'retard', 'rembourse'];
const dateOnly = z.string().trim().max(10).refine((value) => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}, 'Date invalide.');

const schema = z.object({
  studentId: z.string().trim().min(1, 'Élève requis.'),
  amount: z.coerce.number().int().min(1, 'Montant invalide.').max(100_000_000),
  type: z.enum(TYPES),
  method: z.enum(METHODS),
  status: z.enum(STATUSES).default('paye'),
  paidAt: dateOnly.nullable().optional(),
  dueDate: dateOnly.nullable().optional(),
  term: z.string().trim().max(30).nullable().optional(),
  note: z.string().trim().max(400).nullable().optional(),
});

const createSchema = schema.extend({ status: z.enum(['paye', 'en_attente', 'retard']).default('paye') });

function inTransaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
}

function invoiceIdOf(payment) {
  if (payment.invoice_id) return payment.invoice_id;
  return get('SELECT invoice_id FROM payment_allocations WHERE payment_id = ? ORDER BY created_at, id LIMIT 1', payment.id)?.invoice_id ?? null;
}

function receiptNumberOf(payment) {
  return payment.receipt_number
    || get('SELECT number FROM receipts WHERE payment_id = ? ORDER BY year DESC, seq DESC LIMIT 1', payment.id)?.number
    || null;
}

router.get('/', asyncHandler(async (req, res) => {
  const { search = '', status = '', method = '', type = '', studentId = '' } = req.query;
  const scope = parentScope(req.user);
  const school = schoolScope(req.user, 'p');
  const filters = [scope.sql, school.sql];
  const params = [...scope.params, ...school.params];
  if (search) {
    filters.push('(s.first_name LIKE ? OR s.last_name LIKE ? OR p.reference LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q);
  }
  if (status) { filters.push('p.status = ?'); params.push(status); }
  if (method) { filters.push('p.method = ?'); params.push(method); }
  if (type) { filters.push('p.type = ?'); params.push(type); }
  if (studentId) { filters.push('p.student_id = ?'); params.push(studentId); }

  const items = all(
    `SELECT p.id, p.reference, p.student_id AS studentId, p.amount, p.currency, p.type, p.method,
            p.status, p.paid_at AS paidAt, p.due_date AS dueDate, p.term, p.note,
            COALESCE(NULLIF(p.invoice_id, ''), (SELECT a.invoice_id FROM payment_allocations a WHERE a.payment_id = p.id ORDER BY a.created_at, a.id LIMIT 1)) AS invoiceId,
            COALESCE(NULLIF(p.receipt_number, ''), (SELECT r.number FROM receipts r WHERE r.payment_id = p.id ORDER BY r.year DESC, r.seq DESC LIMIT 1)) AS receiptNumber,
            s.first_name AS firstName, s.last_name AS lastName, s.matricule,
            s.first_name || ' ' || s.last_name AS studentName,
            c.name AS className
       FROM payments p
       JOIN students s ON s.id = p.student_id
       LEFT JOIN classes c ON c.id = s.class_id
      WHERE ${filters.join(' AND ')}
      ORDER BY COALESCE(p.paid_at, p.due_date) DESC`,
    ...params,
  );

  const since30 = new Date(Date.now() - 30 * 86400000).toISOString();
  const paid = items.filter((p) => p.status === 'paye');
  res.json({
    items,
    stats: {
      encaisse: paid.reduce((s, p) => s + p.amount, 0),
      enAttente: items.filter((p) => p.status === 'en_attente').reduce((s, p) => s + p.amount, 0),
      retard: items.filter((p) => p.status === 'retard').reduce((s, p) => s + p.amount, 0),
      recent: paid.filter((p) => (p.paidAt ?? '') >= since30).reduce((s, p) => s + p.amount, 0),
      transactions: items.length,
    },
  });
}));

router.post('/', asyncHandler(async (req, res) => {
  requirePaymentManager(req.user);
  const data = parseBody(createSchema, req.body);
  const school = schoolScope(req.user);
  if (!get(`SELECT id FROM students s WHERE s.id = ? AND ${school.sql}`, data.studentId, ...school.params)) {
    throw badRequest('Élève introuvable.');
  }
  const id = uid('pay');
  const { createdAt, updatedAt } = stamp();
  const isPaid = data.status === 'paye';
  const paidAt = isPaid ? (data.paidAt || now().slice(0, 10)) : null;
  const schoolId = schoolIdOf(req.user);
  const created = inTransaction(() => {
    const receipt = isPaid ? nextReceiptNumber(schoolId) : null;
    run(
      `INSERT INTO payments (id, reference, student_id, amount, currency, type, method, status, paid_at,
         due_date, term, note, school_id, created_at, updated_at, amount_minor, receipt_number)
       VALUES (?, ?, ?, ?, 'FCFA', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, makeReference('PAY', 'payments'), data.studentId, data.amount, data.type, data.method, data.status,
      paidAt, data.dueDate ?? null, data.term ?? null, data.note ?? null,
      schoolId, createdAt, updatedAt, toMinor(data.amount, 'XAF'), receipt?.number ?? null,
    );
    if (receipt) {
      run(
        `INSERT INTO receipts (id, school_id, year, seq, number, payment_id, amount_minor, issued_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        uid('rec'), schoolId, new Date().getFullYear(), receipt.seq, receipt.number, id,
        toMinor(data.amount, 'XAF'), now(),
      );
    }
    return get('SELECT * FROM payments WHERE id = ?', id);
  });
  // Les parents sont avertis du paiement (notification + SMS).
  if (isPaid) {
    const receiptNumber = created.receipt_number ?? created.reference;
    const formattedAmount = `${new Intl.NumberFormat('fr-FR').format(created.amount)} ${created.currency || 'FCFA'}`;
    notifyGuardian(data.studentId, {
      kind: 'paiement',
      title: `Paiement reçu : ${formattedAmount}`,
      body: `${data.type} — ${data.method}. Reçu ${receiptNumber}.`,
      sms: `School Net Academy : paiement de ${formattedAmount} reçu (${data.type}). Reçu ${receiptNumber}. Merci !`,
      link: `/app/paiements?recu=${encodeURIComponent(receiptNumber)}`,
      receipt: {
        number: receiptNumber, amount: formattedAmount, total: formattedAmount,
        method: data.method, paidAt: created.paid_at,
      },
    }).catch(() => undefined);
    deferConfirmedFeePayment({
      tenantId: schoolId, reference: receiptNumber, amount: created.amount,
      currency: created.currency || 'XAF', source: `paiement ${created.type} confirmé`, response: res,
    });
  }
  res.status(201).json({ payment: created });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  requirePaymentManager(req.user);
  const school = schoolScope(req.user, 'p');
  const existing = get(`SELECT * FROM payments p WHERE p.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Paiement introuvable.');
  const data = parseBody(schema.partial(), req.body);
  const keys = Object.keys(data);
  if (!keys.length) throw badRequest('Aucune modification fournie.');
  const refundOnly = keys.length === 1 && data.status === 'rembourse';
  const linkedInvoiceId = invoiceIdOf(existing);
  const existingReceiptNumber = receiptNumberOf(existing);

  if (data.status === 'rembourse') {
    if (!refundOnly) throw badRequest('Un remboursement doit être enregistré seul, sans modifier les données du paiement.');
    if (existing.status === 'rembourse') return res.json({ payment: existing });
    if (existing.status !== 'paye') throw conflict('Seul un paiement déjà encaissé peut être remboursé.');

    const refund = inTransaction(() => {
      const current = get(`SELECT * FROM payments p WHERE p.id = ? AND ${school.sql}`, req.params.id, ...school.params);
      if (!current) throw notFound('Paiement introuvable.');
      if (current.status === 'rembourse') return { payment: current, invoiceId: invoiceIdOf(current) };
      if (current.status !== 'paye') throw conflict('Seul un paiement déjà encaissé peut être remboursé.');
      const invoiceId = invoiceIdOf(current);
      const invoice = invoiceId ? get('SELECT * FROM invoices WHERE id = ? AND school_id = ?', invoiceId, schoolIdOf(req.user)) : null;
      const amountMinor = Number(current.amount_minor) || toMinor(current.amount, current.currency || 'XAF');
      const allocations = invoiceId
        ? all('SELECT * FROM payment_allocations WHERE payment_id = ? ORDER BY created_at DESC, id DESC', current.id)
        : [];
      let remainingToReverse = amountMinor;
      for (const allocation of allocations) {
        const allocationAmount = Math.max(0, Number(allocation.amount_minor) || 0);
        const reversal = Math.min(remainingToReverse, allocationAmount);
        if (allocation.item_id && reversal > 0) {
          const item = get('SELECT id, paid_minor FROM invoice_items WHERE id = ? AND invoice_id = ?', allocation.item_id, invoiceId);
          if (item) run('UPDATE invoice_items SET paid_minor = ? WHERE id = ?', Math.max(0, Number(item.paid_minor) - reversal), item.id);
        }
        remainingToReverse -= reversal;
        run('DELETE FROM payment_allocations WHERE id = ?', allocation.id);
      }
      // Les paiements historiques peuvent avoir invoice_id sans lignes de répartition.
      if (invoice && remainingToReverse > 0) {
        const items = all('SELECT id, paid_minor FROM invoice_items WHERE invoice_id = ? ORDER BY position DESC, rowid DESC', invoiceId);
        for (const item of items) {
          if (remainingToReverse <= 0) break;
          const reversal = Math.min(remainingToReverse, Math.max(0, Number(item.paid_minor) || 0));
          if (!reversal) continue;
          run('UPDATE invoice_items SET paid_minor = ? WHERE id = ?', Math.max(0, Number(item.paid_minor) - reversal), item.id);
          remainingToReverse -= reversal;
        }
      }
      if (invoice) {
        const paidMinor = Math.max(0, Number(invoice.paid_minor) - amountMinor);
        const status = invoice.status === 'annulee' ? 'annulee'
          : paidMinor > 0 && paidMinor >= Number(invoice.net_minor) ? 'payee'
            : paidMinor > 0 ? 'partielle' : 'emise';
        run('UPDATE invoices SET paid_minor = ?, status = ?, updated_at = ? WHERE id = ?', paidMinor, status, now(), invoice.id);
      }
      run("UPDATE payments SET status = 'rembourse', updated_at = ? WHERE id = ?", now(), current.id);
      const payment = get('SELECT * FROM payments WHERE id = ?', current.id);
      recordAudit({
        req, action: 'paiement.rembourse', entity: 'payment', entityId: current.id,
        before: { montant: current.amount, statut: current.status, facture: invoiceId, recu: receiptNumberOf(current) },
        after: { montant: payment.amount, statut: payment.status, facture: invoiceId, recuConserve: receiptNumberOf(payment) },
      });
      return { payment, invoiceId };
    });
    notifyGuardian(refund.payment.student_id, {
      kind: 'paiement',
      title: `Remboursement confirmé : ${new Intl.NumberFormat('fr-FR').format(refund.payment.amount)} FCFA`,
      body: `Le paiement ${refund.payment.receipt_number ?? refund.payment.reference} a été marqué comme remboursé.`,
      sms: `School Net Academy : remboursement de ${refund.payment.amount} FCFA confirme (${refund.payment.receipt_number ?? refund.payment.reference}).`,
      link: '/app/paiements',
    }).catch(() => undefined);
    return res.json({ payment: refund.payment, invoiceId: refund.invoiceId });
  }

  if (existing.status === 'rembourse') throw conflict('Un paiement remboursé ne peut plus être modifié.');
  if (linkedInvoiceId) throw conflict('Ce paiement est rapproché d’une facture : ses données comptables ne peuvent pas être modifiées ici.');
  if (existingReceiptNumber) throw conflict('Un reçu a été émis : ce paiement ne peut plus être modifié. Utilisez l’action « Rembourser ».');
  if (data.studentId !== undefined && !get(`SELECT id FROM students s WHERE s.id = ? AND ${school.sql}`, data.studentId, ...school.params)) {
    throw badRequest('Élève introuvable.');
  }

  const map = {
    studentId: 'student_id', amount: 'amount', type: 'type', method: 'method', status: 'status',
    paidAt: 'paid_at', dueDate: 'due_date', term: 'term', note: 'note',
  };
  const wasPaid = existing.status === 'paye';
  const updated = inTransaction(() => {
    const fields = [];
    const params = [];
    for (const [key, column] of Object.entries(map)) {
      if (key === 'paidAt') continue;
      if (data[key] !== undefined) {
        fields.push(`${column} = ?`);
        params.push(data[key] ?? null);
      }
    }
    if (data.amount !== undefined) {
      fields.push('amount_minor = ?');
      params.push(toMinor(data.amount, existing.currency || 'XAF'));
    }
    const isNowPaid = data.status === 'paye';
    if (isNowPaid) {
      fields.push('paid_at = ?');
      params.push(data.paidAt || existing.paid_at || now());
    } else if (data.status) {
      fields.push('paid_at = ?');
      params.push(null);
    } else if (data.paidAt !== undefined) {
      fields.push('paid_at = ?');
      params.push(data.paidAt ?? null);
    }
    const receipt = isNowPaid && !existingReceiptNumber ? nextReceiptNumber(schoolIdOf(req.user)) : null;
    if (receipt) {
      fields.push('receipt_number = ?');
      params.push(receipt.number);
    }
    if (!fields.length) throw badRequest('Aucune modification fournie.');
    fields.push('updated_at = ?');
    params.push(now(), req.params.id);
    run(`UPDATE payments SET ${fields.join(', ')} WHERE id = ?`, ...params);
    if (receipt) {
      run(
        `INSERT INTO receipts (id, school_id, year, seq, number, payment_id, amount_minor, issued_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        uid('rec'), schoolIdOf(req.user), new Date().getFullYear(), receipt.seq, receipt.number,
        req.params.id, toMinor(data.amount ?? existing.amount, existing.currency || 'XAF'), now(),
      );
    }
    const payment = get('SELECT * FROM payments WHERE id = ?', req.params.id);
    recordAudit({
      req, action: 'paiement.modifie', entity: 'payment', entityId: req.params.id,
      before: {
        montant: existing.amount, statut: existing.status, moyen: existing.method,
        type: existing.type, echeance: existing.due_date, payeLe: existing.paid_at,
      },
      after: {
        montant: payment.amount, statut: payment.status, moyen: payment.method,
        type: payment.type, echeance: payment.due_date, payeLe: payment.paid_at,
        recu: payment.receipt_number ?? null,
      },
    });
    return payment;
  });
  if (!wasPaid && updated.status === 'paye') {
    const receiptNumber = updated.receipt_number ?? updated.reference;
    const formattedAmount = `${new Intl.NumberFormat('fr-FR').format(updated.amount)} ${updated.currency || 'FCFA'}`;
    notifyGuardian(updated.student_id, {
      kind: 'paiement',
      title: `Paiement reçu : ${formattedAmount}`,
      body: `${updated.type} — ${updated.method}. Reçu ${receiptNumber}.`,
      sms: `School Net Academy : paiement de ${formattedAmount} reçu (${updated.type}). Reçu ${receiptNumber}. Merci !`,
      link: `/app/paiements?recu=${encodeURIComponent(receiptNumber)}`,
      receipt: {
        number: receiptNumber, amount: formattedAmount, total: formattedAmount,
        method: updated.method, paidAt: updated.paid_at,
      },
    }).catch(() => undefined);
    deferConfirmedFeePayment({
      tenantId: schoolIdOf(req.user), reference: receiptNumber, amount: updated.amount,
      currency: updated.currency || 'XAF', source: `paiement ${updated.type} confirmé`, response: res,
    });
  }
  res.json({ payment: updated });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  requirePaymentManager(req.user);
  const school = schoolScope(req.user, 'p');
  const existing = get(`SELECT * FROM payments p WHERE p.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Paiement introuvable.');
  if (invoiceIdOf(existing)) throw conflict('Ce paiement est rapproché d’une facture et ne peut pas être supprimé.');
  if (receiptNumberOf(existing)) throw conflict('Un reçu officiel a été émis : le paiement doit être conservé dans l’historique. Enregistrez un remboursement si nécessaire.');
  const removed = inTransaction(() => {
    const current = get(`SELECT * FROM payments p WHERE p.id = ? AND ${school.sql}`, req.params.id, ...school.params);
    if (!current) throw notFound('Paiement introuvable.');
    if (invoiceIdOf(current)) throw conflict('Ce paiement est rapproché d’une facture et ne peut pas être supprimé.');
    if (receiptNumberOf(current)) throw conflict('Un reçu officiel a été émis : le paiement doit être conservé dans l’historique. Enregistrez un remboursement si nécessaire.');
    run('DELETE FROM payments WHERE id = ?', req.params.id);
    recordAudit({
      req, action: 'paiement.supprime', entity: 'payment', entityId: req.params.id,
      before: {
        reference: current.reference, eleve: current.student_id, montant: current.amount,
        statut: current.status, type: current.type,
      },
    });
    return current;
  });
  res.json({ ok: true, removed: removed.id });
}));

export default router;
