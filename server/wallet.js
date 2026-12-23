/**
 * Portefeuille d'un établissement : ce qu'il a encaissé en ligne, ce qu'il a
 * retiré, ce qui reste disponible.
 *
 * Règle de calcul (aucun stockage de solde, donc aucun risque de dérive) :
 *
 *   disponible = encaissements en ligne confirmés − retraits non refusés
 *
 * Les encaissements en ligne sont les intentions de paiement `paye` de l'école
 * (factures, frais d'inscription et documents pédagogiques), hors abonnements
 * de la plateforme. Les ventes de ressources créditent le principal document.
 * Un retrait demandé réserve immédiatement son montant : on ne peut pas retirer
 * deux fois le même argent.
 */
import { all, get, run, now, uid, db } from './db.js';
import { withdrawalPolicy } from './paymentNetwork.js';
import { monerailsConfig, requestMonerailsPayout } from './momo.js';
import {
  feeOperatorFor, feeOperatorsFor, maxPayoutAmountFromBalance, monerailsPayoutFeeMinor,
} from './monerailsFees.js';
import { parseMobileMoneyPhone } from './countries.js';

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
       f.reference AS invoice_reference, p.name AS plan_name, r.title AS resource_title
   FROM payment_intents i LEFT JOIN students s ON s.id = i.student_id
   LEFT JOIN invoices f ON f.id = i.invoice_id LEFT JOIN fee_plans p ON p.id = f.plan_id
   LEFT JOIN resource_purchases rp ON rp.reference = i.reference AND rp.school_id = i.school_id
   LEFT JOIN learning_resources r ON r.id = rp.resource_id AND r.school_id = rp.school_id
   WHERE i.school_id = ? AND i.status = 'paye'
     AND COALESCE(i.payload, '') NOT LIKE '%"kind":"subscription"%'`;

export function walletOf(schoolId, selectedOperator = null) {
  const tenant = get('SELECT id, name, currency, country_code FROM tenants WHERE id = ?', schoolId);
  const currency = String(tenant?.currency ?? 'XAF').toUpperCase();
  const country = String(tenant?.country_code ?? '').toUpperCase();
  const operators = feeOperatorsFor(country, currency);
  const payoutOperator = String(selectedOperator ?? operators[0]?.code ?? '').toUpperCase();
  const payoutRate = feeOperatorFor(country, currency, payoutOperator);
  const creditsRows = all(`${ONLINE_INTENTS} ORDER BY COALESCE(i.confirmed_at, i.created_at) DESC`, schoolId);
  const creditEntries = creditsRows.map((row) => {
    let payload = {};
    try { payload = JSON.parse(row.payload || '{}'); } catch { /* format ancien */ }
    const amount = Number(row.amount_minor) || 0;
    const principal = Number.isSafeInteger(Number(payload.principalMinor)) && Number(payload.principalMinor) > 0
      ? Number(payload.principalMinor) : amount;
    const feeValue = payload.providerFee?.collectionFeeMinor
      ?? payload.providerObject?.payment?.fee ?? payload.payment?.fee ?? payload.fee;
    const fee = Number(feeValue);
    const storedNet = Number(payload.providerFee?.collectionNetMinor
      ?? payload.providerObject?.net ?? payload.providerObject?.payment?.net ?? payload.collectionNetMinor);
    const net = Number.isSafeInteger(storedNet) && storedNet >= 0
      ? storedNet
      : Number.isSafeInteger(fee) && fee >= 0 ? Math.max(0, amount - fee) : null;
    return { row, payload, amount, principal, net };
  });
  const creditsMinor = creditEntries.reduce((total, entry) => total + entry.principal, 0);
  const providerNetMinor = creditEntries.reduce((total, entry) => total + (entry.net ?? 0), 0);
  const unreconciledMinor = creditEntries.reduce((total, entry) => total + (entry.net === null ? entry.principal : 0), 0);

  const withdrawals = all(
    `SELECT * FROM withdrawals WHERE school_id = ? ORDER BY created_at DESC LIMIT 100`, schoolId,
  );
  const reserved = Number(get("SELECT COALESCE(SUM(amount_minor), 0) AS total FROM withdrawals WHERE school_id = ? AND status IN ('demandee', 'validee', 'payee')", schoolId)?.total ?? 0);
  // Les nouvelles opérations Monerails débitent le principal + le frais réseau.
  // Les retraits historiques ont un frais applicatif retenu sur le principal :
  // seul leur ancien net représente une sortie du solde prestataire.
  const providerDebits = Number(get(`SELECT COALESCE(SUM(
    CASE WHEN provider = 'monerails' THEN amount_minor + fee_minor ELSE net_minor END
  ), 0) AS total FROM withdrawals WHERE school_id = ? AND status IN ('demandee', 'validee', 'payee')`, schoolId)?.total ?? 0);
  const principalAvailable = Math.max(0, creditsMinor - reserved);
  const providerFundsAvailable = Math.max(0, providerNetMinor - providerDebits);
  // Le parent a payé d'avance le frais de payout. On n'autorise le retrait
  // qu'à hauteur du principal effectivement couvert par le solde Monerails.
  const cashBackedPrincipal = payoutRate ? maxPayoutAmountFromBalance({
    balanceMinor: providerFundsAvailable, country, currency, operator: payoutOperator,
  }) : 0;
  const availableMinor = Math.min(principalAvailable, cashBackedPrincipal);

  const movements = [
    ...creditEntries.map(({ row, payload, principal }) => ({
      id: row.id,
      kind: 'encaissement',
      label: payload.kind === 'admission' ? "Frais d'inscription en ligne"
        : payload.kind === 'resource_purchase' ? 'Document pédagogique vendu'
          : 'Paiement de facture en ligne',
      reference: row.reference,
      studentName: row.student_name ?? null, invoiceReference: row.invoice_reference ?? null,
      planName: row.plan_name ?? null, resourceTitle: row.resource_title ?? null, provider: row.provider,
      amountMinor: principal,
      currency: row.currency,
      at: row.confirmed_at ?? row.created_at,
    })),
    ...withdrawals.map((row) => ({
      id: row.id,
      kind: 'retrait',
      label: `Retrait ${row.method === 'mobile_money' ? 'Mobile Money' : 'compte bancaire'}${row.status === 'refusee' ? ' (refusé)' : ''}`,
      reference: row.reference,
      amountMinor: -(Number(row.amount_minor) + (row.provider === 'monerails' ? Number(row.fee_minor) || 0 : 0)) || 0,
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
    providerNetMinor,
    providerFundsAvailableMinor: providerFundsAvailable,
    unreconciledMinor,
    reservedMinor: reserved,
    availableMinor,
    payoutOperator: payoutRate ? payoutOperator : null,
    payoutFeeBps: payoutRate?.payoutBps ?? null,
    payoutFeeSource: payoutRate ? feeOperatorsFor(country, currency).find((item) => item.code === payoutOperator)?.source ?? null : null,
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
    provider: row.provider ?? null,
    externalRef: row.external_ref ?? null,
    operator: row.operator ?? null,
    country: row.country ?? null,
    recipientName: row.recipient_name ?? null,
    failureCode: row.failure_code ?? null,
    status: row.status,
    note: row.note ?? null,
    createdAt: row.created_at,
    processedAt: row.processed_at ?? null,
    schoolId: row.school_id,
  };
}

/** Répercute un statut de retrait Mobile Money dans le bulletin de paie lié. */
function syncPayrollForWithdrawal(withdrawal) {
  if (!withdrawal?.id || !withdrawal?.school_id) return;
  const item = get('SELECT id,run_id,school_id,status FROM payroll_items WHERE school_id=? AND withdrawal_id=?',
    withdrawal.school_id, withdrawal.id);
  if (!item) return;
  const itemStatus = withdrawal.status === 'payee' ? 'paid'
    : withdrawal.status === 'refusee' ? 'failed' : 'processing';
  const isPaid = itemStatus === 'paid';
  run(`UPDATE payroll_items SET status=?, transfer_reference=COALESCE(?,transfer_reference),
       note=?, paid_by=CASE WHEN ?='paid' THEN COALESCE(paid_by,
         (SELECT authorized_by FROM payroll_runs WHERE id=? AND school_id=?)) ELSE paid_by END,
       paid_at=CASE WHEN ?='paid' THEN COALESCE(paid_at,?) ELSE paid_at END, updated_at=?
     WHERE school_id=? AND id=?`,
  itemStatus, withdrawal.external_ref ?? null,
  isPaid ? null : withdrawal.note ?? withdrawal.failure_code ?? 'Payout transmis; en attente de confirmation Monerails.',
  itemStatus, item.run_id, item.school_id, itemStatus, withdrawal.processed_at ?? now(), now(), item.school_id, item.id);

  const currentRun = get('SELECT funding_source,status FROM payroll_runs WHERE school_id=? AND id=?',
    item.school_id, item.run_id);
  if (!currentRun || currentRun.status === 'cancelled') return;
  const statuses = all('SELECT status FROM payroll_items WHERE school_id=? AND run_id=?',
    item.school_id, item.run_id).map((row) => row.status);
  const terminal = new Set(['paid', 'failed', 'cancelled']);
  let runStatus;
  if (statuses.length && statuses.every((status) => status === 'paid')) runStatus = 'paid';
  else if (statuses.length && statuses.every((status) => terminal.has(status))) runStatus = 'partial';
  else if (statuses.some((status) => ['authorized', 'processing'].includes(status))) runStatus = 'processing';
  else runStatus = currentRun.status;
  run('UPDATE payroll_runs SET status=?,updated_at=? WHERE school_id=? AND id=? AND status<>\'cancelled\'',
    runStatus, now(), item.school_id, item.run_id);
}

/**
 * Crée immédiatement un payout Monerails. Le montant demandé est celui reçu
 * par le bénéficiaire; le frais réseau public est débité en plus et couvert par
 * le supplément payé en amont par les familles.
 */
export async function requestWithdrawal({
  schoolId, amountMinor, method = 'mobile_money', destination, recipientName,
  operator, note = null, userId = null, onReserved = null, redactDestination = false,
}) {
  const amount = Math.round(Number(amountMinor) || 0);
  if (!Number.isSafeInteger(amount) || amount <= 0) {
    const error = new Error('Montant de retrait invalide.'); error.status = 400; throw error;
  }
  if (method !== 'mobile_money') {
    const error = new Error('Le payout automatique n’accepte que Mobile Money pour les marchés tarifés.');
    error.status = 400; throw error;
  }
  const settings = monerailsConfig();
  if (!settings.apiKey) {
    const error = new Error('La clé API Monerails est absente : aucun retrait automatique n’a été envoyé.');
    error.status = 400; throw error;
  }
  if (!settings.webhookSecret) {
    const error = new Error('Le secret du webhook Monerails est absent : configurez-le avant un retrait automatique.');
    error.status = 400; throw error;
  }

  const tenant = get('SELECT id, country_code, currency FROM tenants WHERE id = ?', schoolId);
  const country = String(tenant?.country_code ?? '').toUpperCase();
  const currency = String(tenant?.currency ?? 'XAF').toUpperCase();
  const operatorCode = String(operator ?? '').toUpperCase();
  if (!feeOperatorFor(country, currency, operatorCode)) {
    const error = new Error(`Aucun tarif de payout vérifié pour ${country || 'ce pays'} / ${operatorCode || 'cet opérateur'}.`);
    error.status = 400; throw error;
  }
  const recipient = String(recipientName ?? '').trim();
  if (recipient.length < 2 || recipient.length > 80) {
    const error = new Error('Indiquez le nom complet du bénéficiaire (2 à 80 caractères).');
    error.status = 400; throw error;
  }
  const parsedPhone = parseMobileMoneyPhone(destination, country);
  if (!parsedPhone) {
    const message = country === 'CG'
      ? 'Numéro Mobile Money invalide pour le Congo-Brazzaville. Conservez le 0 national après +242 (par exemple +242 06 …).'
      : `Numéro Mobile Money invalide pour ${country}. Saisissez un numéro international valide du pays de l’établissement.`;
    const error = new Error(message);
    error.status = 400; throw error;
  }
  if (parsedPhone.country.code !== country) {
    const error = new Error(`Le numéro appartient à ${parsedPhone.country.name} (+${parsedPhone.country.dial}), pas au pays de l’établissement (${country}).`);
    error.status = 400; throw error;
  }
  const phone = parsedPhone.msisdn;
  const storedDestination = redactDestination ? `•••• ${phone.slice(-4)}` : `+${phone}`;
  const fee = monerailsPayoutFeeMinor({ amountMinor: amount, country, currency, operator: operatorCode });
  if (!Number.isSafeInteger(fee) || fee < 0) {
    const error = new Error('Le frais de payout Monerails n’a pas pu être calculé.'); error.status = 400; throw error;
  }

  const id = uid('wdr');
  const ts = now();
  let withdrawalReference;
  db.exec('BEGIN IMMEDIATE');
  try {
    const wallet = walletOf(schoolId, operatorCode);
    if (amount < wallet.policy.minMinor) {
      const error = new Error(`Le retrait minimum est de ${wallet.policy.minMinor} ${wallet.currency}.`);
      error.status = 400; throw error;
    }
    if (amount > wallet.availableMinor) {
      const error = new Error(`Montant supérieur au solde retirable (${wallet.availableMinor} ${wallet.currency}).`);
      error.status = 400; throw error;
    }
    withdrawalReference = reference(schoolId);
    run(
      `INSERT INTO withdrawals (id, reference, school_id, amount_minor, fee_minor, net_minor, currency,
         method, destination, provider, external_ref, operator, country, recipient_name, failure_code,
         status, note, requested_by, decided_by, created_at, processed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'mobile_money', ?, 'monerails', NULL, ?, ?, ?, NULL,
         'demandee', ?, ?, NULL, ?, NULL)`,
      id, withdrawalReference, schoolId, amount, fee, amount, currency,
      storedDestination, operatorCode, country, recipient, note ?? 'Payout Monerails envoyé; confirmation du réseau en attente.',
      userId, ts,
    );
    if (typeof onReserved === 'function') onReserved({ withdrawalId: id, reference: withdrawalReference });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  let result;
  try {
    result = await requestMonerailsPayout({
      amountMinor: amount, currency, country, operator: operatorCode,
      recipientName: recipient, phone, reference: withdrawalReference,
      description: `Retrait école ${withdrawalReference}`,
    });
  } catch (error) {
    result = { ok: false, uncertain: true, code: 'request_uncertain',
      error: `Résultat Monerails incertain : ${String(error?.message ?? error).slice(0, 160)}` };
  }

  if (result?.ok && result.payout) {
    const payout = { ...result.payout, client_reference: result.payout.client_reference ?? withdrawalReference };
    syncMonerailsPayout(payout);
  } else if (result?.ok || result?.uncertain) {
    run(
      "UPDATE withdrawals SET failure_code = ?, note = ?, external_ref = COALESCE(?, external_ref) WHERE id = ? AND status = 'demandee'",
      String(result.code ?? 'request_uncertain').slice(0, 80),
      `${result.error ?? 'Résultat du payout inconnu'}. Ne recommencez pas; le résultat sera vérifié par webhook ou rapprochement.`.slice(0, 240),
      result?.payout?.id ?? null, id,
    );
  } else {
    run(
      "UPDATE withdrawals SET status = 'refusee', failure_code = ?, note = ?, processed_at = ? WHERE id = ? AND status = 'demandee'",
      String(result?.code ?? 'payout_rejected').slice(0, 80),
      String(result?.error ?? 'Monerails a refusé le payout.').slice(0, 240), now(), id,
    );
  }
  const completedWithdrawal = get('SELECT * FROM withdrawals WHERE id = ?', id);
  syncPayrollForWithdrawal(completedWithdrawal);
  return publicWithdrawal(completedWithdrawal);
}

/** Rapproche une réponse API ou un webhook payout signé avec le retrait réservé. */
export function syncMonerailsPayout(payout) {
  const payoutId = String(payout?.id ?? '').trim();
  const clientReference = String(payout?.client_reference ?? '').trim();
  const row = (clientReference && get('SELECT * FROM withdrawals WHERE reference = ?', clientReference))
    || (payoutId && get('SELECT * FROM withdrawals WHERE provider = ? AND external_ref = ?', 'monerails', payoutId));
  if (!row || row.provider !== 'monerails') return { ok: false, found: false };
  if (row.external_ref && payoutId && row.external_ref !== payoutId) {
    run('UPDATE withdrawals SET failure_code = ?, note = ? WHERE id = ?', 'payout_id_mismatch',
      'L’identifiant du payout reçu ne correspond pas à celui enregistré; vérification requise.', row.id);
    return { ok: false, found: true, mismatch: true, withdrawal: publicWithdrawal(get('SELECT * FROM withdrawals WHERE id = ?', row.id)) };
  }

  const amount = Number(payout?.amount);
  const currency = String(payout?.currency ?? '').toUpperCase();
  const expectedAmount = Number(row.amount_minor) || 0;
  if ((Number.isSafeInteger(amount) && amount > 0 && amount !== expectedAmount)
      || (currency && currency !== String(row.currency).toUpperCase())) {
    const reason = Number.isSafeInteger(amount) && amount > 0 && amount !== expectedAmount
      ? `Montant payout incohérent : ${amount} reçu, ${expectedAmount} attendu.`
      : `Devise payout incohérente : ${currency} reçue, ${row.currency} attendue.`;
    run('UPDATE withdrawals SET external_ref = COALESCE(?, external_ref), failure_code = ?, note = ? WHERE id = ?',
      payoutId || null, 'payout_amount_currency_mismatch', reason, row.id);
    return { ok: false, found: true, mismatch: true, withdrawal: publicWithdrawal(get('SELECT * FROM withdrawals WHERE id = ?', row.id)) };
  }

  const remoteStatus = String(payout?.status ?? '').toLowerCase();
  let status = remoteStatus === 'succeeded' ? 'payee'
    : ['failed', 'expired'].includes(remoteStatus) ? 'refusee' : 'demandee';
  if (row.status === 'payee' && status !== 'payee') status = 'payee';
  if (row.status === 'refusee' && status === 'demandee') status = 'refusee';
  const actualFee = Number(payout?.fee);
  const feeKnown = Number.isSafeInteger(actualFee) && actualFee >= 0;
  const feeMinor = feeKnown ? actualFee : Number(row.fee_minor) || 0;
  const feeMismatch = feeKnown && feeMinor !== (Number(row.fee_minor) || 0);
  const failureCode = status === 'refusee'
    ? String(payout?.failure_code ?? (remoteStatus === 'expired' ? 'expired' : 'payout_failed')).slice(0, 80)
    : feeMismatch ? 'public_fee_mismatch' : null;
  const failureMessage = status === 'refusee'
    ? String(payout?.failure_message ?? 'Monerails a signalé un payout échoué.').slice(0, 240)
    : feeMismatch
      ? `Frais réels Monerails ${feeMinor} ${row.currency}, estimation publique ${Number(row.fee_minor) || 0}; vérifiez le barème.`
      : status === 'payee' ? null : 'Payout transmis à Monerails; en attente de confirmation du réseau.';
  const processedAt = ['payee', 'refusee'].includes(status) ? now() : null;
  run(
    `UPDATE withdrawals SET status = ?, external_ref = COALESCE(?, external_ref), fee_minor = ?,
       net_minor = ?, failure_code = ?, note = ?, processed_at = ? WHERE id = ?`,
    status, payoutId || null, feeMinor, Number.isSafeInteger(amount) && amount > 0 ? amount : expectedAmount,
    failureCode, failureMessage, processedAt, row.id,
  );
  const updated = get('SELECT * FROM withdrawals WHERE id = ?', row.id);
  syncPayrollForWithdrawal(updated);
  return { ok: true, found: true, status, withdrawal: publicWithdrawal(updated) };
}

/** Décision de l'équipe : réserver les décisions manuelles aux retraits historiques. */
export function decideWithdrawal({ id, decision, note = null, userId = null }) {
  const row = get('SELECT * FROM withdrawals WHERE id = ?', id);
  if (!row) {
    const error = new Error('Demande de retrait introuvable.');
    error.status = 404;
    throw error;
  }
  if (row.provider === 'monerails') {
    const error = new Error('Ce payout est géré par Monerails; seul le statut reçu par API/webhook peut le clôturer.');
    error.status = 409;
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
