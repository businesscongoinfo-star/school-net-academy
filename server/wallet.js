/**
 * Portefeuille d'un établissement : ce qu'il a encaissé en ligne, ce qu'il a
 * retiré, ce qui reste disponible.
 *
 * Règle de calcul (aucun stockage de solde, donc aucun risque de dérive) :
 *
 *   disponible = encaissements en ligne confirmés − retraits non refusés
 *
 * Les encaissements en ligne sont les intentions de paiement `paye` de l'école
 * (factures d'élèves et frais d'inscription), hors abonnements de la plateforme.
 * Un retrait demandé réserve immédiatement son montant : on ne peut pas retirer
 * deux fois le même argent.
 */
import { all, get, run, now, uid } from './db.js';
import { withdrawalFee, withdrawalPolicy } from './paymentNetwork.js';

const VALID_STATUS = ['demandee', 'validee', 'payee', 'refusee'];

function reference(schoolId) {
  const year = new Date().getFullYear();
  const row = get('SELECT COUNT(*) AS c FROM withdrawals WHERE school_id = ?', schoolId);
  const seq = Number(row?.c ?? 0) + 1;
  let ref = `RET-${year}-${String(seq).padStart(4, '0')}`;
  while (get('SELECT 1 AS x FROM withdrawals WHERE reference = ?', ref)) {
    ref = `RET-${year}-${String(seq + Math.floor(Math.random() * 90) + 9).padStart(4, '0')}`;
  }
  return ref;
}

const ONLINE_INTENTS = `SELECT i.*, s.first_name || ' ' || s.last_name AS student_name,
       f.reference AS invoice_reference, p.name AS plan_name
   FROM payment_intents i LEFT JOIN students s ON s.id = i.student_id
   LEFT JOIN invoices f ON f.id = i.invoice_id LEFT JOIN fee_plans p ON p.id = f.plan_id
   WHERE i.school_id = ? AND i.status = 'paye'
     AND COALESCE(i.payload, '') NOT LIKE '%"kind":"subscription"%'`;

export function walletOf(schoolId) {
  const tenant = get('SELECT id, name, currency FROM tenants WHERE id = ?', schoolId);
  const currency = String(tenant?.currency ?? 'XAF').toUpperCase();
  const creditsRows = all(`${ONLINE_INTENTS} ORDER BY COALESCE(i.confirmed_at, i.created_at) DESC`, schoolId);
  const creditsMinor = creditsRows.reduce((total, row) => total + (Number(row.amount_minor) || 0), 0);

  const withdrawals = all(
    `SELECT * FROM withdrawals WHERE school_id = ? ORDER BY created_at DESC LIMIT 100`, schoolId,
  );
  const reserved = Number(get("SELECT COALESCE(SUM(amount_minor), 0) AS total FROM withdrawals WHERE school_id = ? AND status IN ('demandee', 'validee', 'payee')", schoolId)?.total ?? 0);

  const movements = [
    ...creditsRows.map((row) => {
      let payload = {};
      try { payload = JSON.parse(row.payload || '{}'); } catch { /* format ancien */ }
      return {
        id: row.id,
        kind: 'encaissement',
        label: payload.kind === 'admission' ? "Frais d'inscription en ligne" : 'Paiement de facture en ligne',
        reference: row.reference,
        studentName: row.student_name ?? null, invoiceReference: row.invoice_reference ?? null,
        planName: row.plan_name ?? null, provider: row.provider,
        amountMinor: Number(row.amount_minor) || 0,
        currency: row.currency,
        at: row.confirmed_at ?? row.created_at,
      };
    }),
    ...withdrawals.map((row) => ({
      id: row.id,
      kind: 'retrait',
      label: `Retrait ${row.method === 'mobile_money' ? 'Mobile Money' : 'compte bancaire'}${row.status === 'refusee' ? ' (refusé)' : ''}`,
      reference: row.reference,
      amountMinor: -(Number(row.amount_minor) || 0) || 0,
      currency: row.currency,
      at: row.created_at,
      status: row.status,
    })),
  ].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 60);

  return {
    schoolId,
    schoolName: tenant?.name ?? null,
    currency,
    creditsMinor,
    reservedMinor: reserved,
    availableMinor: Math.max(0, creditsMinor - reserved),
    policy: withdrawalPolicy(),
    withdrawals: withdrawals.map(publicWithdrawal),
    movements,
    onlineCollection: Number(get('SELECT online_collection FROM finance_settings WHERE school_id = ?', schoolId)?.online_collection ?? 0) === 1,
  };
}

export function publicWithdrawal(row) {
  if (!row) return null;
  return {
    id: row.id,
    reference: row.reference,
    amountMinor: Number(row.amount_minor) || 0,
    feeMinor: Number(row.fee_minor) || 0,
    netMinor: Number(row.net_minor) || 0,
    currency: row.currency,
    method: row.method,
    destination: row.destination,
    status: row.status,
    note: row.note ?? null,
    createdAt: row.created_at,
    processedAt: row.processed_at ?? null,
    schoolId: row.school_id,
  };
}

/**
 * Demande de retrait. Le montant est réservé immédiatement ; les frais de
 * transfert sont retenus (politique fixée par la plateforme).
 */
export function requestWithdrawal({ schoolId, amountMinor, method = 'mobile_money', destination, note = null, userId = null }) {
  const wallet = walletOf(schoolId);
  const amount = Math.round(Number(amountMinor) || 0);
  const policy = wallet.policy;
  if (amount < policy.minMinor) {
    const error = new Error(`Le retrait minimum est de ${policy.minMinor} ${wallet.currency}.`);
    error.status = 400;
    throw error;
  }
  if (amount > wallet.availableMinor) {
    const error = new Error(`Montant supérieur au solde disponible (${wallet.availableMinor} ${wallet.currency}).`);
    error.status = 400;
    throw error;
  }
  const destination_ = String(destination ?? '').trim();
  if (destination_.length < 6) {
    const error = new Error('Indiquez le numéro Mobile Money ou le compte bancaire à créditer.');
    error.status = 400;
    throw error;
  }
  const fee = withdrawalFee(amount);
  const id = uid('wdr');
  const ts = now();
  run(
    `INSERT INTO withdrawals (id, reference, school_id, amount_minor, fee_minor, net_minor, currency,
       method, destination, status, note, requested_by, decided_by, created_at, processed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'demandee', ?, ?, NULL, ?, NULL)`,
    id, reference(schoolId), schoolId, amount, fee, amount - fee, wallet.currency,
    method === 'bank' ? 'bank' : 'mobile_money', destination_, note, userId, ts,
  );
  return publicWithdrawal(get('SELECT * FROM withdrawals WHERE id = ?', id));
}

/** Décision de l'équipe : valider, marquer payé, ou refuser. */
export function decideWithdrawal({ id, decision, note = null, userId = null }) {
  const row = get('SELECT * FROM withdrawals WHERE id = ?', id);
  if (!row) {
    const error = new Error('Demande de retrait introuvable.');
    error.status = 404;
    throw error;
  }
  const map = { valider: 'validee', payer: 'payee', refuser: 'refusee' };
  const status = map[decision];
  if (!status || !VALID_STATUS.includes(status)) {
    const error = new Error('Décision inconnue : valider, payer ou refuser.');
    error.status = 400;
    throw error;
  }
  if (row.status === 'payee' && status !== 'payee') {
    const error = new Error('Ce retrait est déjà payé.');
    error.status = 409;
    throw error;
  }
  run(
    'UPDATE withdrawals SET status = ?, note = COALESCE(?, note), decided_by = ?, processed_at = ? WHERE id = ?',
    status, note, userId, status === 'demandee' ? null : now(), id,
  );
  return publicWithdrawal(get('SELECT * FROM withdrawals WHERE id = ?', id));
}

export function pendingWithdrawals(limit = 50) {
  return all(
    `SELECT w.*, t.name AS school_name FROM withdrawals w LEFT JOIN tenants t ON t.id = w.school_id
      WHERE w.status IN ('demandee', 'validee') ORDER BY w.created_at ASC LIMIT ?`,
    limit,
  ).map((row) => ({ ...publicWithdrawal(row), schoolName: row.school_name }));
}
