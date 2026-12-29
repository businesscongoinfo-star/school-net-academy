/**
 * Frais d'inscription (test) payés par OPT Gateway, en RDC.
 *
 * Même règle que les factures : le dossier ne passe « payé » qu'après relecture du
 * paiement chez OPT Gateway (montant, devise et référence exacts). Les effets
 * (dossier, alerte école, notification) reprennent ceux du flux Monerails.
 */
import { db, get, run, now, uid } from './db.js';
import { fromMinor } from './money.js';
import { notifyStaff } from './notify.js';
import { deferConfirmedFeePayment } from './superadmin-alerts.js';

const METHOD_LABEL = { mobile_money: 'Mobile Money (OPT Gateway)', card: 'Carte bancaire (OPT Gateway)' };

function payloadOf(intent) {
  try { return JSON.parse(intent?.payload || '{}'); } catch { return {}; }
}

/** Enregistre la tentative de paiement d'un dossier (en attente). */
export function openAdmissionOptgatewayPayment({ admission, reference, amountMajor, currency, method, phone }) {
  const timestamp = now();
  run(
    `INSERT INTO admission_payments (id, admission_id, school_id, reference, amount, currency, method,
       provider, phone, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'optgateway', ?, 'en_attente', ?)`,
    uid('adp'), admission.id, admission.school_id, reference, amountMajor, currency,
    METHOD_LABEL[method] ?? 'OPT Gateway', phone ?? null, timestamp,
  );
  run(
    "UPDATE admissions SET test_fee_status = 'en_attente', test_fee_method = ?, updated_at = ? WHERE id = ?",
    METHOD_LABEL[method] ?? 'OPT Gateway', timestamp, admission.id,
  );
}

/** Retour arrière quand le paiement ne peut pas être lancé ou a échoué. */
export function failAdmissionOptgatewayPayment(admissionId, reference) {
  db.exec('BEGIN IMMEDIATE');
  try {
    run("UPDATE admission_payments SET status = 'echec' WHERE admission_id = ? AND reference = ? AND status = 'en_attente'",
      admissionId, reference);
    const stillPending = get("SELECT 1 AS x FROM admission_payments WHERE admission_id = ? AND status = 'en_attente' LIMIT 1", admissionId);
    const alreadyPaid = get("SELECT 1 AS x FROM admission_payments WHERE admission_id = ? AND status = 'paye' LIMIT 1", admissionId);
    if (!stillPending && !alreadyPaid) {
      run("UPDATE admissions SET test_fee_status = 'a_payer', test_fee_method = NULL, updated_at = ? WHERE id = ? AND test_fee_status = 'en_attente'",
        now(), admissionId);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
}

/**
 * Confirme les frais d'inscription après relecture OPT. `providerPayment` est l'objet
 * relu chez OPT (jamais une déclaration du navigateur).
 */
export function confirmAdmissionOptgateway(intent) {
  const payload = payloadOf(intent);
  const admissionId = String(payload.admissionId ?? '');
  let admission = null;
  let schoolAmount = null;
  let currency = null;
  const ts = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = get('SELECT * FROM payment_intents WHERE id = ?', intent?.id);
    if (!current || current.provider !== 'optgateway' || payload.kind !== 'admission') {
      db.exec('ROLLBACK');
      return { ok: false, error: 'Intention OPT Gateway de frais d’inscription introuvable.' };
    }
    if (current.status === 'paye') {
      db.exec('COMMIT');
      return { ok: true, alreadyConfirmed: true };
    }
    admission = get('SELECT * FROM admissions WHERE id = ? AND school_id = ?', admissionId, current.school_id);
    const payment = admission
      ? get('SELECT * FROM admission_payments WHERE admission_id = ? AND reference = ?', admission.id, current.reference)
      : null;
    currency = String(current.currency).toUpperCase();
    schoolAmount = fromMinor(current.amount_minor, currency);
    if (!admission || !payment || Number(payment.amount) !== Number(schoolAmount)
        || String(payment.currency).toUpperCase() !== currency) {
      db.exec('ROLLBACK');
      return { ok: false, error: 'Dossier, montant ou devise incohérent.' };
    }
    run("UPDATE admission_payments SET status = 'paye', confirmed_at = ? WHERE id = ?", ts, payment.id);
    run(`UPDATE admissions SET test_fee_status = 'paye', test_fee_method = ?, test_fee_paid_at = ?, updated_at = ?
         WHERE id = ?`, METHOD_LABEL[payload.method] ?? 'OPT Gateway', ts, ts, admission.id);
    run("UPDATE payment_intents SET status = 'paye', confirmed_at = ?, updated_at = ? WHERE id = ?", ts, ts, current.id);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }

  deferConfirmedFeePayment({
    tenantId: admission.school_id, reference: intent.reference,
    amount: schoolAmount, currency, studentName: admission.student_name,
    source: 'frais d’inscription confirmés en ligne (OPT Gateway)',
  });
  notifyStaff({
    schoolId: admission.school_id,
    roles: ['admin'],
    kind: 'paiement',
    title: 'Frais d’inscription payés en ligne',
    body: `${admission.student_name} (dossier ${admission.reference}) : ${schoolAmount} ${currency} de frais scolaires confirmés.`,
    link: '/app/inscriptions',
  }).catch(() => null);
  return { ok: true, alreadyConfirmed: false };
}
