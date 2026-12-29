import { Router } from 'express';
import { publicAppUrl } from '../env.js';
import { deferConfirmedFeePayment } from '../superadmin-alerts.js';
import { z } from 'zod';
import { all, get, run, now, uid, db } from '../db.js';
import {
  parseBody, asyncHandler, notFound, forbidden, badRequest, conflict, schoolScope, schoolIdOf,
  parentScope,
} from '../helpers.js';
import { recordAudit } from '../audit.js';
import { notifyGuardian, resendSms, FX_RATES } from '../platform.js';
import { resendEmail } from '../mailer.js';
import { deliverDunning } from '../financeDunning.js';
import { requireModule } from '../modules.js';
import { toMinor, fromMinor, formatMinor, applyDiscount, splitEvenly, decimalsOf } from '../money.js';
import {
  settingsOf, saveSettings, planItemsOf, planTotals, createInvoice, registerPayment,
  invoiceById, invoicePublic, invoiceItems, dunningCandidates, automaticDunningCandidates,
  refreshDunningMessage, cashbookOf, addDaysIso, nextReceiptNumber, stageForDate, DUNNING_STAGES,
} from '../finance.js';
import {
  providersPublic, providerPublic, requestPayment, requestMonerailsCollection, retrieveMonerailsCollection,
  findMonerailsCollectionByReference, authorizeMonerailsCollection, retrieveMonerailsPayout,
  findMonerailsPayoutByReference, storeIntent, intentById, intentReference, monerailsConfig,
  publicMonerailsCheckoutUrl,
} from '../momo.js';
import { walletOf, requestWithdrawal, publicWithdrawal, syncMonerailsPayout } from '../wallet.js';
import { startOptgatewayInvoicePayment, refreshOptgatewayIntent, optgatewayAvailability } from '../optgatewayPayments.js';
import { cdfPerUsdRate } from '../fxRate.js';
import { withdrawalPolicy, collectionTarget, countryOnline, RDC_COUNTRY } from '../paymentNetwork.js';
import { MOBILE_MONEY_COUNTRIES, onlineCountry, parseMobileMoneyPhone } from '../countries.js';
import { familyPaymentQuote, feeOperatorsFor } from '../monerailsFees.js';
import { createReceiptVerificationToken } from '../receiptVerification.js';
import { userHasStaffPermission } from '../roles.js';
import { tenantFeatureEnabled } from '../tenant-features.js';
import { sendEmailCode, consumeEmailCode, emailCodeTestBypassEnabled } from '../emailAuth.js';
import {
  payrollTeamOf, savePayrollProfile, createPayrollRun, payrollRunsOf, payrollRunOf,
  payrollReadiness, payrollChallengeReadiness, payrollConfirmationContext,
  authorizePayrollRun, processNextPayrollPayout, markExternalPayrollItemPaid,
  cancelPayrollRun, refreshPayrollRun,
} from '../payroll.js';

/**
 * Module 2 — paiements avancés.
 *
 * Tout est cloisonné par école (`schoolScope`) et protégé par le drapeau de
 * module `paiements` (voir modules.js). Chaque action sensible est journalisée.
 */
const router = Router();
router.use(requireModule('paiements'));

const METHOD_LABELS = ['Espèces', 'Mobile Money', 'Virement bancaire', 'Chèque', 'Carte bancaire'];

function publicHttpsUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && parsed.hostname && !parsed.username && !parsed.password
      ? parsed.href : null;
  } catch { return null; }
}

function publicCollectionAction(value) {
  if (!value || typeof value !== 'object') return null;
  const type = ['customer_approval', 'otp', 'redirect'].includes(String(value.type)) ? String(value.type) : null;
  if (!type) return null;
  return {
    type,
    message: typeof value.message === 'string' ? value.message.slice(0, 300) : null,
    ussdCode: typeof (value.ussd_code ?? value.ussdCode) === 'string'
      ? String(value.ussd_code ?? value.ussdCode).slice(0, 40) : null,
    url: publicHttpsUrl(value.url),
  };
}

function collectionPayloadOf(intent) {
  try { return JSON.parse(intent?.payload || '{}'); } catch { return {}; }
}

function storeCollectionState(intentId, payload, collection) {
  const current = intentById(intentId);
  const alreadyPaid = current?.status === 'paye';
  const collectionStatus = alreadyPaid ? 'succeeded'
    : String(collection?.status ?? '').toLowerCase().slice(0, 40) || 'processing';
  const nextAction = alreadyPaid ? null : publicCollectionAction(collection?.next_action ?? collection?.nextAction);
  const nextPayload = {
    ...payload,
    ...collectionPayloadOf(current),
    paymentFlow: 'collection',
    collectionStatus,
    nextAction,
    providerMessage: typeof collection?.failure_message === 'string'
      ? collection.failure_message.slice(0, 240) : null,
  };
  const intentStatus = alreadyPaid ? 'paye'
    : ['failed', 'expired', 'canceled', 'cancelled'].includes(collectionStatus) ? 'echec' : 'en_attente';
  run(`UPDATE payment_intents SET external_ref = COALESCE(?, external_ref),
       status = CASE WHEN status = 'paye' THEN 'paye' ELSE ? END, payload = ?, updated_at = ? WHERE id = ?`,
  typeof collection?.id === 'string' ? collection.id : null, intentStatus,
  JSON.stringify(nextPayload).slice(0, 4000), now(), intentId);
  return { collectionStatus, nextAction, payload: nextPayload, intentStatus };
}

const schoolOf = (req) => req.schoolId ?? req.user.schoolId ?? schoolIdOf(req.user);
const today = () => new Date().toISOString().slice(0, 10);

function requireFinanceManager(req) {
  if (!userHasStaffPermission(req.user, 'finance.manage')) {
    throw forbidden('Votre rôle ne permet pas de gérer les paramètres et opérations financières.');
  }
}

const withdrawalRequestSchema = z.object({
  amountMinor: z.coerce.number().int().min(1).max(1_000_000_000),
  method: z.literal('mobile_money').default('mobile_money'),
  recipientName: z.string().trim().min(2, 'Nom du bénéficiaire requis.').max(80),
  operator: z.string().trim().min(2).max(32).transform((value) => value.toUpperCase()),
  destination: z.string().trim().min(6, 'Numéro Mobile Money requis.').max(40),
  note: z.string().trim().max(240).nullable().optional(),
});

const payrollProfileSchema = z.object({
  baseAmountMinor: z.coerce.number().int().min(0).max(1_000_000_000),
  mobileMoneyOperator: z.string().trim().min(2).max(32).transform((value) => value.toUpperCase()).nullable().optional(),
  mobileMoneyPhone: z.string().trim().min(6).max(40).nullable().optional(),
  bankName: z.string().trim().min(2).max(120).nullable().optional(),
  bankAccount: z.string().trim().min(2).max(80).nullable().optional(),
});

const payrollRunSchema = z.object({
  period: z.string().trim().min(2).max(40),
  fundingSource: z.enum(['wallet', 'external']),
  employees: z.array(z.object({
    employeeKey: z.string().trim().min(3).max(200),
    amountMinor: z.coerce.number().int().min(1).max(1_000_000_000),
    method: z.enum(['mobile_money', 'bank', 'cash']),
  })).min(1).max(30),
});

const payrollConfirmationSchema = z.object({
  confirmed: z.literal(true),
  ticket: z.string().min(10).optional(),
  code: z.string().regex(/^\d{6}$/).optional(),
});

const payrollManualPaymentSchema = z.object({
  confirmed: z.literal(true),
  transferReference: z.string().trim().max(120).nullable().optional(),
  note: z.string().trim().max(240).nullable().optional(),
});

function withdrawalCodeContext(schoolId, data) {
  return {
    schoolId,
    amountMinor: data.amountMinor,
    method: data.method,
    recipientName: data.recipientName,
    operator: data.operator,
    destination: data.destination,
    note: data.note ?? null,
  };
}

/* ============================== PARAMÈTRES =============================== */

router.get('/settings', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  res.json({
    settings: settingsOf(schoolId),
    providers: providersPublic(),
    wallet: walletOf(schoolId),
    admissionFee: admissionFeeOf(schoolId),
  });
}));

/** Frais d'inscription en ligne de l'établissement (montant + libellé). */
function admissionFeeOf(schoolId) {
  const tenant = get('SELECT test_fee, test_fee_note, test_fee_required, currency FROM tenants WHERE id = ?', schoolId);
  return {
    amountMinor: Number(tenant?.test_fee ?? 0) || 0,
    note: tenant?.test_fee_note ?? null,
    required: Number(tenant?.test_fee_required ?? 0) === 1,
    currency: String(tenant?.currency ?? 'XAF').toUpperCase(),
  };
}

/**
 * Les frais d'inscription relèvent de l'école : elle fixe le montant, le
 * libellé et s'ils sont obligatoires. C'est ce montant que la famille paie en
 * ligne depuis son dossier d'inscription.
 */
router.put('/admission-fee', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(z.object({
    amountMinor: z.coerce.number().int().min(0).max(100_000_000),
    note: z.string().max(240).nullable().optional(),
    required: z.boolean().optional(),
  }), req.body);
  const schoolId = schoolOf(req);
  const before = admissionFeeOf(schoolId);
  run(
    'UPDATE tenants SET test_fee = ?, test_fee_note = ?, test_fee_required = ?, updated_at = ? WHERE id = ?',
    data.amountMinor, data.note ?? null, data.required ? 1 : 0, now(), schoolId,
  );
  const after = admissionFeeOf(schoolId);
  recordAudit({
    req, action: 'finance.frais_inscription', entity: 'tenant', entityId: schoolId,
    before, after,
  });
  res.json({ admissionFee: after });
}));

router.put('/settings', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(z.object({
    currency: z.string().min(3).max(3).optional(),
    dunningEnabled: z.boolean().optional(),
    automaticDunningEnabled: z.boolean().optional(),
    blockReportsOnDebt: z.boolean().optional(),
    debtThresholdMinor: z.coerce.number().int().min(0).max(1_000_000_000).optional(),
    installmentDefault: z.coerce.number().int().min(1).max(24).optional(),
    // Encaissement en ligne : la direction l'active quand elle est prête.
    onlineCollection: z.boolean().optional(),
    onlineNote: z.string().max(240).nullable().optional(),
  }), req.body);
  const schoolId = schoolOf(req);
  const before = settingsOf(schoolId);
  const after = saveSettings(schoolId, data);
  recordAudit({
    req, action: 'finance.parametres', entity: 'finance_settings', entityId: schoolId,
    before, after,
  });
  res.json({ settings: after });
}));

/* ==================== ENCAISSEMENT EN LIGNE & RETRAITS =================== */

/**
 * Portefeuille de l'école : encaissements en ligne encaissés, retraits
 * demandés, solde disponible. Affiché dans le tableau de bord.
 */
router.get('/wallet', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const tenant = get('SELECT * FROM tenants WHERE id = ?', schoolId);
  const payoutOptions = feeOperatorsFor(tenant?.country_code, tenant?.currency);
  const selectedOperator = String(req.query.operator ?? payoutOptions[0]?.code ?? '').toUpperCase();
  if (req.query.operator && !payoutOptions.some((item) => item.code === selectedOperator)) {
    throw badRequest('Opérateur de payout non disponible pour cet établissement.');
  }
  res.json({
    wallet: walletOf(schoolId, selectedOperator),
    policy: withdrawalPolicy(),
    payoutOptions,
    decimals: decimalsOf(tenant?.currency),
    country: onlineCountry(tenant?.country_code),
    target: collectionTarget(tenant),
    onlineCollection: settingsOf(schoolId).onlineCollection && tenantFeatureEnabled(schoolId, 'paiements_famille_en_ligne'),
  });
}));

/** Envoie le code de confirmation avant une demande de retrait. */
router.post('/withdrawals/challenge', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(withdrawalRequestSchema, req.body);
  const schoolId = schoolOf(req);
  const challenge = await sendEmailCode({
    req, user: req.user, purpose: 'withdrawal', tenantId: schoolId,
    context: withdrawalCodeContext(schoolId, data),
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ emailCodeRequired: true, ...challenge });
}));

/** Demande de retrait du solde en ligne (réservée à la direction, code requis). */
router.post('/withdrawals', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const bypassEmailCode = emailCodeTestBypassEnabled();
  const schema = bypassEmailCode ? withdrawalRequestSchema : withdrawalRequestSchema.extend({
    ticket: z.string().min(10, 'Session de vérification invalide.'),
    code: z.string().regex(/^\d{6}$/, 'Saisissez les 6 chiffres reçus par e-mail.'),
  });
  const data = parseBody(schema, req.body);
  const schoolId = schoolOf(req);
  if (!bypassEmailCode) {
    consumeEmailCode({
      ticket: data.ticket, code: data.code, purpose: 'withdrawal', userId: req.user.id,
      tenantId: schoolId, context: withdrawalCodeContext(schoolId, data),
    });
  }
  const withdrawal = await requestWithdrawal({
    schoolId,
    amountMinor: data.amountMinor,
    method: data.method,
    recipientName: data.recipientName,
    operator: data.operator,
    destination: data.destination,
    note: data.note ?? null,
    userId: req.user.id,
  });
  recordAudit({
    req, action: 'finance.demande_retrait', entity: 'withdrawal', entityId: withdrawal.id,
    after: { reference: withdrawal.reference, montant: withdrawal.amountMinor, frais: withdrawal.feeMinor,
      operator: withdrawal.operator, providerStatus: withdrawal.status, provider: withdrawal.provider },
  });
  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json({ withdrawal, wallet: walletOf(schoolId, data.operator) });
}));

/* ============================== PAIE ÉQUIPE ============================== */

router.get('/payroll/team', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  res.setHeader('Cache-Control', 'no-store');
  res.json(payrollTeamOf(schoolOf(req)));
}));

router.put('/payroll/team/:employeeKey', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const input = parseBody(payrollProfileSchema, req.body);
  const schoolId = schoolOf(req);
  const profile = savePayrollProfile({
    schoolId, employeeKey: req.params.employeeKey, input, userId: req.user.id,
  });
  recordAudit({
    req, action: 'finance.paie.profil', entity: 'payroll_profile', entityId: req.params.employeeKey,
    after: {
      montantReference: input.baseAmountMinor, operateur: profile.mobileMoneyOperator,
      mobileMoneyConfigured: profile.mobileMoneyConfigured, bankConfigured: profile.bankConfigured,
    }, schoolId, tenantId: schoolId,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ employee: profile });
}));

router.get('/payroll/runs', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: payrollRunsOf(schoolOf(req)) });
}));

router.post('/payroll/runs', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(payrollRunSchema, req.body);
  const schoolId = schoolOf(req);
  const payrollRun = createPayrollRun({
    schoolId, userId: req.user.id, period: data.period,
    fundingSource: data.fundingSource, employees: data.employees,
  });
  recordAudit({
    req, action: 'finance.paie.lot_cree', entity: 'payroll_run', entityId: payrollRun.id,
    after: {
      periode: payrollRun.period, source: payrollRun.fundingSource,
      totalMinor: payrollRun.totalMinor, effectif: payrollRun.items.length,
    }, schoolId, tenantId: schoolId,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.status(201).json({ run: payrollRun, readiness: payrollReadiness(schoolId, payrollRun.id) });
}));

router.get('/payroll/runs/:runId', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const payrollRun = payrollRunOf(schoolId, req.params.runId);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    run: payrollRun,
    readiness: payrollRun.status === 'draft' ? payrollReadiness(schoolId, payrollRun.id) : null,
  });
}));

router.post('/payroll/runs/:runId/challenge', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const readiness = payrollChallengeReadiness(schoolId, req.params.runId);
  const context = payrollConfirmationContext(schoolId, req.params.runId);
  if (emailCodeTestBypassEnabled()) {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ emailCodeRequired: false, readiness });
  }
  const challenge = await sendEmailCode({
    req, user: req.user, purpose: 'payroll', tenantId: schoolId, context,
  });
  recordAudit({
    req, action: 'finance.paie.code_envoye', entity: 'payroll_run', entityId: req.params.runId,
    after: { emailHint: challenge.emailHint, emailProvider: challenge.emailProvider ?? null }, schoolId, tenantId: schoolId,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ emailCodeRequired: true, ...challenge, readiness });
}));

router.post('/payroll/runs/:runId/confirm', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const bypassEmailCode = emailCodeTestBypassEnabled();
  const data = parseBody(payrollConfirmationSchema, req.body);
  const schoolId = schoolOf(req);
  payrollChallengeReadiness(schoolId, req.params.runId);
  const context = payrollConfirmationContext(schoolId, req.params.runId);
  if (!bypassEmailCode) {
    if (!data.ticket || !data.code) throw badRequest('Saisissez le code e-mail reçu avant de confirmer le lot.');
    consumeEmailCode({
      ticket: data.ticket, code: data.code, purpose: 'payroll', userId: req.user.id,
      tenantId: schoolId, context,
    });
  }
  const authorized = authorizePayrollRun({ schoolId, runId: req.params.runId, userId: req.user.id });
  recordAudit({
    req, action: 'finance.paie.lot_confirme', entity: 'payroll_run', entityId: authorized.id,
    after: {
      source: authorized.fundingSource, totalMinor: authorized.totalMinor,
      effectif: authorized.items.length, confirmationEmail: !bypassEmailCode,
    }, schoolId, tenantId: schoolId,
  });
  if (authorized.fundingSource === 'external') {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ run: authorized, item: null, remainingAuthorized: 0, pendingCount: authorized.items.length });
  }
  const result = await processNextPayrollPayout({ schoolId, runId: authorized.id, userId: req.user.id });
  if (result.item) {
    recordAudit({
      req, action: 'finance.paie.payout_envoye', entity: 'payroll_item', entityId: result.item.id,
      after: { runId: authorized.id, status: result.item.status, amountMinor: result.item.amountMinor,
        operator: result.item.operator, withdrawalId: result.item.withdrawalId },
      schoolId, tenantId: schoolId,
    });
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json(result);
}));

router.post('/payroll/runs/:runId/process-next', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(z.object({ confirmed: z.literal(true) }), req.body);
  void data;
  const schoolId = schoolOf(req);
  const result = await processNextPayrollPayout({
    schoolId, runId: req.params.runId, userId: req.user.id,
  });
  if (result.item) {
    recordAudit({
      req, action: 'finance.paie.payout_envoye', entity: 'payroll_item', entityId: result.item.id,
      after: { runId: req.params.runId, status: result.item.status, amountMinor: result.item.amountMinor,
        operator: result.item.operator, withdrawalId: result.item.withdrawalId },
      schoolId, tenantId: schoolId,
    });
  }
  res.setHeader('Cache-Control', 'no-store');
  res.json(result);
}));

router.post('/payroll/runs/:runId/refresh', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const result = await refreshPayrollRun({ schoolId, runId: req.params.runId });
  recordAudit({
    req, action: 'finance.paie.lot_actualise', entity: 'payroll_run', entityId: req.params.runId,
    after: { status: result.run.status, erreurs: result.errors.length }, schoolId, tenantId: schoolId,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json(result);
}));

router.post('/payroll/runs/:runId/cancel', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  parseBody(z.object({ confirmed: z.literal(true) }), req.body);
  const schoolId = schoolOf(req);
  const payrollRun = cancelPayrollRun({ schoolId, runId: req.params.runId, userId: req.user.id });
  recordAudit({
    req, action: 'finance.paie.lot_annule', entity: 'payroll_run', entityId: payrollRun.id,
    after: { source: payrollRun.fundingSource, totalMinor: payrollRun.totalMinor }, schoolId, tenantId: schoolId,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ run: payrollRun });
}));

router.post('/payroll/items/:itemId/paid', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(payrollManualPaymentSchema, req.body);
  const schoolId = schoolOf(req);
  const payrollRun = markExternalPayrollItemPaid({
    schoolId, itemId: req.params.itemId, userId: req.user.id,
    transferReference: data.transferReference, note: data.note,
  });
  const item = payrollRun.items.find((line) => line.id === req.params.itemId);
  recordAudit({
    req, action: 'finance.paie.paiement_externe_confirme', entity: 'payroll_item', entityId: req.params.itemId,
    after: { runId: payrollRun.id, montant: item?.amountMinor, methode: item?.method,
      statut: item?.status, referenceRenseignee: Boolean(item?.transferReference) }, schoolId, tenantId: schoolId,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.json({ run: payrollRun });
}));

router.get('/withdrawals', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const rows = all('SELECT * FROM withdrawals WHERE school_id = ? ORDER BY created_at DESC LIMIT 100', schoolId);
  res.json({ items: rows.map(publicWithdrawal), policy: withdrawalPolicy() });
}));

/** Vérification API à la demande si le webhook payout tarde à arriver. */
router.post('/withdrawals/:id/refresh', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const withdrawal = get('SELECT * FROM withdrawals WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!withdrawal) throw notFound('Retrait introuvable.');
  if (withdrawal.provider !== 'monerails') throw conflict('Ce retrait historique n’utilise pas le payout Monerails.');
  if (['payee', 'refusee'].includes(withdrawal.status)) return res.json({ withdrawal: publicWithdrawal(withdrawal) });
  const result = withdrawal.external_ref
    ? await retrieveMonerailsPayout(withdrawal.external_ref)
    : await findMonerailsPayoutByReference(withdrawal.reference);
  if (!result.ok) throw Object.assign(new Error(result.error ?? 'Vérification Monerails impossible.'), { status: result.status ?? 502 });
  if (!result.payout) throw conflict('Monerails ne retrouve pas encore ce payout. Attendez le webhook signé; ne créez pas une seconde demande.');
  const synced = syncMonerailsPayout({ ...result.payout, client_reference: result.payout?.client_reference ?? withdrawal.reference });
  if (!synced.found) throw conflict('Payout Monerails non rapproché; contactez la plateforme avec la référence du retrait.');
  recordAudit({ req, action: synced.mismatch ? 'finance.payout_verification_incoherente' : 'finance.payout_verifie',
    entity: 'withdrawal', entityId: withdrawal.id,
    after: { reference: withdrawal.reference, status: synced.withdrawal?.status, externalRef: withdrawal.external_ref },
    schoolId, tenantId: schoolId });
  res.json({ withdrawal: synced.withdrawal, wallet: walletOf(schoolId, withdrawal.operator) });
}));

/* ============================ PLANS DE FRAIS ============================ */

const planSchema = z.object({
  name: z.string().min(3, 'Nom du plan requis.').max(120),
  year: z.string().min(4, 'Année scolaire requise.').max(20),
  level: z.string().max(40).nullable().optional(),
  classId: z.string().nullable().optional(),
  installments: z.coerce.number().int().min(1).max(24).default(3),
  firstDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue au format AAAA-MM-JJ.').optional(),
  total: z.coerce.number().min(0).max(1_000_000_000).optional(),
  status: z.enum(['actif', 'archive']).default('actif'),
  notes: z.string().max(600).nullable().optional(),
  items: z.array(z.object({
    label: z.string().min(2).max(80),
    amount: z.coerce.number().min(0).max(1_000_000_000),
    dueOffsetDays: z.coerce.number().int().min(0).max(720).default(0),
  })).max(20).optional(),
});

function planPublic(row, currency) {
  const items = planItemsOf(row.id);
  const totalMinor = Number(row.total_minor) || 0;
  return {
    id: row.id,
    name: row.name,
    year: row.year,
    level: row.level,
    classId: row.class_id,
    className: row.class_name ?? null,
    currency: row.currency,
    totalMinor,
    total: fromMinor(totalMinor, row.currency || currency),
    installments: Number(row.installments) || 1,
    firstDueDate: row.first_due_date,
    status: row.status,
    notes: row.notes,
    createdAt: row.created_at,
    items: items.map((item) => ({
      id: item.id,
      label: item.label,
      amountMinor: Number(item.amount_minor) || 0,
      amount: fromMinor(item.amount_minor, row.currency || currency),
      dueOffsetDays: Number(item.due_offset_days) || 0,
    })),
    invoiceCount: Number(row.invoice_count) || 0,
  };
}

const PLAN_SELECT = `SELECT p.*, c.name AS class_name,
    (SELECT COUNT(*) FROM invoices i WHERE i.plan_id = p.id) AS invoice_count
  FROM fee_plans p LEFT JOIN classes c ON c.id = p.class_id`;

router.get('/fee-plans', asyncHandler(async (req, res) => {
  const schoolId = schoolOf(req);
  const { year = '', level = '', status = '' } = req.query;
  const filters = ['p.school_id = ?'];
  const params = [schoolId];
  if (year) { filters.push('p.year = ?'); params.push(year); }
  if (level) { filters.push('p.level = ?'); params.push(level); }
  if (status) { filters.push('p.status = ?'); params.push(status); }

  const rows = all(`${PLAN_SELECT} WHERE ${filters.join(' AND ')} ORDER BY p.year DESC, p.name`, ...params);
  const currency = settingsOf(schoolId).currency;
  const items = rows.map((row) => planPublic(row, currency));
  res.json({
    items,
    currency,
    stats: {
      total: items.length,
      actifs: items.filter((plan) => plan.status === 'actif').length,
      montantTotalMinor: items.reduce((sum, plan) => sum + plan.totalMinor, 0),
      factures: items.reduce((sum, plan) => sum + plan.invoiceCount, 0),
    },
    years: [...new Set(items.map((plan) => plan.year))],
    levels: [...new Set(items.map((plan) => plan.level).filter(Boolean))],
  });
}));

router.post('/fee-plans', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(planSchema, req.body);
  const schoolId = schoolOf(req);
  const currency = settingsOf(schoolId).currency;
  if (data.classId && !get(`SELECT id FROM classes c WHERE c.id = ? AND ${schoolScope(req.user, 'c').sql}`,
    data.classId, ...schoolScope(req.user, 'c').params)) {
    throw badRequest('Classe introuvable.');
  }

  const lines = (data.items ?? []).map((item) => ({
    label: item.label, amountMinor: toMinor(item.amount, currency), dueOffsetDays: item.dueOffsetDays,
  }));
  const totalMinor = lines.length
    ? lines.reduce((sum, item) => sum + item.amountMinor, 0)
    : toMinor(data.total ?? 0, currency);
  if (totalMinor <= 0) throw badRequest('Indiquez au moins une ligne ou un montant total.');

  const id = uid('fee');
  const ts = now();
  run(
    `INSERT INTO fee_plans (id, school_id, name, year, level, class_id, currency, total_minor,
       installments, first_due_date, status, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, schoolId, data.name, data.year, data.level ?? null, data.classId ?? null, currency,
    totalMinor, data.installments, data.firstDueDate ?? today(), data.status, data.notes ?? null, ts, ts,
  );
  lines.forEach((line, index) => {
    run(
      `INSERT INTO fee_plan_items (id, plan_id, label, amount_minor, due_offset_days, position)
       VALUES (?, ?, ?, ?, ?, ?)`,
      uid('fei'), id, line.label, line.amountMinor, line.dueOffsetDays, index,
    );
  });

  recordAudit({
    req, action: 'frais.plan_cree', entity: 'fee_plan', entityId: id,
    after: { nom: data.name, annee: data.year, niveau: data.level, totalMinor },
  });
  res.status(201).json({ plan: planPublic(get(`${PLAN_SELECT} WHERE p.id = ?`, id), currency) });
}));

router.patch('/fee-plans/:id', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const plan = get('SELECT * FROM fee_plans WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!plan) throw notFound('Plan de frais introuvable.');
  const data = parseBody(planSchema.partial(), req.body);
  const currency = plan.currency || settingsOf(schoolId).currency;

  const fields = [];
  const params = [];
  const map = { name: 'name', year: 'year', level: 'level', classId: 'class_id', installments: 'installments', firstDueDate: 'first_due_date', status: 'status', notes: 'notes' };
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) { fields.push(`${column} = ?`); params.push(data[key] ?? null); }
  }
  if (data.items) {
    const lines = data.items.map((item) => ({ ...item, amountMinor: toMinor(item.amount, currency) }));
    run('DELETE FROM fee_plan_items WHERE plan_id = ?', plan.id);
    lines.forEach((line, index) => {
      run(
        `INSERT INTO fee_plan_items (id, plan_id, label, amount_minor, due_offset_days, position)
         VALUES (?, ?, ?, ?, ?, ?)`,
        uid('fei'), plan.id, line.label, line.amountMinor, line.dueOffsetDays, index,
      );
    });
    fields.push('total_minor = ?');
    params.push(lines.reduce((sum, item) => sum + item.amountMinor, 0));
  } else if (data.total !== undefined) {
    fields.push('total_minor = ?');
    params.push(toMinor(data.total, currency));
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), plan.id);
  run(`UPDATE fee_plans SET ${fields.join(', ')} WHERE id = ?`, ...params);

  recordAudit({
    req, action: 'frais.plan_modifie', entity: 'fee_plan', entityId: plan.id,
    before: { nom: plan.name, totalMinor: plan.total_minor, statut: plan.status },
    after: { nom: data.name ?? plan.name, totalMinor: data.total !== undefined ? toMinor(data.total, currency) : plan.total_minor },
  });
  res.json({ plan: planPublic(get(`${PLAN_SELECT} WHERE p.id = ?`, plan.id), currency) });
}));

router.delete('/fee-plans/:id', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const plan = get('SELECT * FROM fee_plans WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!plan) throw notFound('Plan de frais introuvable.');
  const used = get('SELECT COUNT(*) AS c FROM invoices WHERE plan_id = ?', plan.id)?.c ?? 0;
  if (used > 0) throw conflict(`Ce plan est utilisé par ${used} facture(s). Archivez-le plutôt que de le supprimer.`);
  run('DELETE FROM fee_plan_items WHERE plan_id = ?', plan.id);
  run('DELETE FROM fee_plans WHERE id = ?', plan.id);
  recordAudit({ req, action: 'frais.plan_supprime', entity: 'fee_plan', entityId: plan.id, before: { nom: plan.name } });
  res.json({ ok: true });
}));

/* ================================ REMISES =============================== */

const discountSchema = z.object({
  name: z.string().min(2, 'Nom de la remise requis.').max(100),
  kind: z.enum(['pourcentage', 'montant']).default('pourcentage'),
  value: z.coerce.number().min(0).max(1_000_000_000),
  scholarship: z.boolean().default(false),
  reason: z.string().max(300).nullable().optional(),
  status: z.enum(['actif', 'archive']).default('actif'),
});

const discountPublic = (row) => ({
  id: row.id,
  name: row.name,
  kind: row.kind,
  value: Number(row.value) || 0,
  /** Pour un pourcentage : 12,5 % ; pour un montant : entier en unités mineures. */
  percent: row.kind === 'pourcentage' ? (Number(row.value) || 0) / 100 : null,
  scholarship: Number(row.scholarship) === 1,
  reason: row.reason,
  status: row.status,
  usage: Number(row.usage) || 0,
  createdAt: row.created_at,
});

router.get('/discounts', asyncHandler(async (req, res) => {
  const schoolId = schoolOf(req);
  const rows = all(
    `SELECT d.*, (SELECT COUNT(*) FROM invoices i WHERE i.discount_id = d.id) AS usage
       FROM discounts d WHERE d.school_id = ? ORDER BY d.scholarship DESC, d.name`,
    schoolId,
  );
  const items = rows.map(discountPublic);
  res.json({
    items,
    stats: {
      total: items.length,
      bourses: items.filter((item) => item.scholarship).length,
      actives: items.filter((item) => item.status === 'actif').length,
    },
  });
}));

router.post('/discounts', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(discountSchema, req.body);
  if (data.kind === 'pourcentage' && data.value > 10000) throw badRequest('Un pourcentage ne peut pas dépasser 100 %.');
  const schoolId = schoolOf(req);
  const id = uid('dsc');
  const ts = now();
  run(
    `INSERT INTO discounts (id, school_id, name, kind, value, scholarship, reason, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, schoolId, data.name, data.kind, Math.round(data.value), data.scholarship ? 1 : 0,
    data.reason ?? null, data.status, ts, ts,
  );
  recordAudit({
    req, action: 'frais.remise_creee', entity: 'discount', entityId: id,
    after: { nom: data.name, type: data.kind, valeur: data.value, bourse: data.scholarship },
  });
  res.status(201).json({ discount: discountPublic(get('SELECT * FROM discounts WHERE id = ?', id)) });
}));

router.patch('/discounts/:id', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const row = get('SELECT * FROM discounts WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!row) throw notFound('Remise introuvable.');
  const data = parseBody(discountSchema.partial(), req.body);
  const fields = [];
  const params = [];
  const map = { name: 'name', kind: 'kind', value: 'value', scholarship: 'scholarship', reason: 'reason', status: 'status' };
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      params.push(key === 'scholarship' ? (data.scholarship ? 1 : 0) : data[key] ?? null);
    }
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), row.id);
  run(`UPDATE discounts SET ${fields.join(', ')} WHERE id = ?`, ...params);
  recordAudit({
    req, action: 'frais.remise_modifiee', entity: 'discount', entityId: row.id,
    before: { nom: row.name, valeur: row.value }, after: data,
  });
  res.json({ discount: discountPublic(get('SELECT * FROM discounts WHERE id = ?', row.id)) });
}));

/* ========================= FACTURES & ÉCHÉANCIERS ======================== */

router.get('/invoices', asyncHandler(async (req, res) => {
  const schoolId = schoolOf(req);
  const { search = '', status = '', studentId = '', year = '', overdue = '' } = req.query;
  const filters = ['i.school_id = ?'];
  const params = [schoolId];
  if (req.user.role === 'parent') {
    const guard = parentScope(req.user, 's');
    filters.push(guard.sql);
    params.push(...guard.params);
  }
  if (search) {
    filters.push('(i.reference LIKE ? OR s.first_name LIKE ? OR s.last_name LIKE ? OR s.matricule LIKE ?)');
    const q = `%${search}%`;
    params.push(q, q, q, q);
  }
  if (status) { filters.push('i.status = ?'); params.push(status); }
  if (studentId) { filters.push('i.student_id = ?'); params.push(studentId); }
  if (year) { filters.push('i.year = ?'); params.push(year); }
  if (overdue === '1') {
    filters.push("i.net_minor > i.paid_minor AND i.due_date < ? AND i.status <> 'annulee'");
    params.push(today());
  }

  const rows = all(
    `SELECT i.*, s.first_name || ' ' || s.last_name AS student_name, s.matricule, c.name AS class_name,
            p.name AS plan_name, d.name AS discount_name,
            (SELECT ii.label FROM invoice_items ii WHERE ii.invoice_id = i.id ORDER BY ii.position, ii.rowid LIMIT 1) AS item_label
       FROM invoices i
       JOIN students s ON s.id = i.student_id
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN fee_plans p ON p.id = i.plan_id
       LEFT JOIN discounts d ON d.id = i.discount_id
      WHERE ${filters.join(' AND ')}
      ORDER BY i.created_at DESC LIMIT 500`,
    ...params,
  );
  const items = rows.map((row) => ({ ...invoicePublic(row), decimals: decimalsOf(row.currency) }));
  const currency = settingsOf(schoolId).currency;
  const netMinor = items.reduce((sum, item) => sum + item.netMinor, 0);
  const paidMinor = items.reduce((sum, item) => sum + item.paidMinor, 0);
  res.json({
    items,
    currency,
    stats: {
      total: items.length,
      netMinor,
      paidMinor,
      balanceMinor: netMinor - paidMinor,
      net: fromMinor(netMinor, currency),
      paid: fromMinor(paidMinor, currency),
      balance: fromMinor(netMinor - paidMinor, currency),
      payees: items.filter((item) => item.status === 'payee').length,
      partielles: items.filter((item) => item.status === 'partielle').length,
      enRetard: items.filter((item) => item.balanceMinor > 0 && item.dueDate && item.dueDate < today()).length,
      tauxRecouvrement: netMinor > 0 ? Math.round((paidMinor / netMinor) * 1000) / 10 : 0,
    },
  });
}));

router.get('/invoices/:id', asyncHandler(async (req, res) => {
  const schoolId = schoolOf(req);
  const row = get(
    `SELECT i.*, s.first_name || ' ' || s.last_name AS student_name, s.matricule, c.name AS class_name,
            p.name AS plan_name, d.name AS discount_name,
            (SELECT ii.label FROM invoice_items ii WHERE ii.invoice_id = i.id ORDER BY ii.position, ii.rowid LIMIT 1) AS item_label
       FROM invoices i
       JOIN students s ON s.id = i.student_id
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN fee_plans p ON p.id = i.plan_id
       LEFT JOIN discounts d ON d.id = i.discount_id
      WHERE i.id = ? AND i.school_id = ?`,
    req.params.id, schoolId,
  );
  if (!row) throw notFound('Facture introuvable.');
  if (req.user.role === 'parent') {
    const guard = get(`SELECT s.id FROM students s WHERE s.id = ? AND ${parentScope(req.user).sql}`,
      row.student_id, ...parentScope(req.user).params);
    if (!guard) throw notFound('Facture introuvable.');
  }
  const payments = all(
    `SELECT p.id, p.reference, p.receipt_number, p.amount, p.amount_minor, p.method, p.paid_at, p.created_at, p.status
       FROM payments p
      WHERE p.invoice_id = ? OR EXISTS (
        SELECT 1 FROM payment_allocations a WHERE a.payment_id = p.id AND a.invoice_id = ?
      )
      ORDER BY p.created_at`,
    row.id, row.id,
  );
  res.json({
    invoice: invoicePublic(row),
    items: invoiceItems(row.id),
    payments: payments.map((payment) => ({
      id: payment.id,
      reference: payment.receipt_number || payment.reference,
      amountMinor: Number(payment.amount_minor) || toMinor(payment.amount, row.currency),
      amount: fromMinor(Number(payment.amount_minor) || toMinor(payment.amount, row.currency), row.currency),
      method: payment.method,
      status: payment.status,
      paidAt: payment.paid_at,
      createdAt: payment.created_at,
    })),
  });
}));

const assignmentSchema = z.object({
  studentId: z.string().min(1, 'Élève requis.'),
  planId: z.string().min(1, 'Plan de frais requis.'),
  discountId: z.string().nullable().optional(),
  firstDueDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  installments: z.coerce.number().int().min(1).max(24).optional(),
  notes: z.string().max(600).nullable().optional(),
});

router.post('/invoices', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(assignmentSchema, req.body);
  const schoolId = schoolOf(req);
  const scope = schoolScope(req.user);

  const student = get(`SELECT id, first_name, last_name FROM students s WHERE s.id = ? AND ${scope.sql}`,
    data.studentId, ...scope.params);
  if (!student) throw badRequest('Élève introuvable.');

  const plan = get('SELECT * FROM fee_plans WHERE id = ? AND school_id = ?', data.planId, schoolId);
  if (!plan) throw badRequest('Plan de frais introuvable.');

  const discount = data.discountId
    ? get('SELECT * FROM discounts WHERE id = ? AND school_id = ?', data.discountId, schoolId)
    : null;
  if (data.discountId && !discount) throw badRequest('Remise introuvable.');
  if (discount && discount.kind === 'pourcentage' && Number(discount.value) > 10000) {
    throw badRequest('Remise en pourcentage invalide.');
  }

  const invoice = createInvoice({
    schoolId,
    studentId: student.id,
    plan,
    discount,
    year: plan.year,
    firstDueDate: data.firstDueDate ?? plan.first_due_date,
    installments: data.installments,
    notes: data.notes ?? null,
  });

  recordAudit({
    req,
    action: 'frais.facture_creee',
    entity: 'invoice',
    entityId: invoice.id,
    after: {
      reference: invoice.reference,
      eleve: `${student.first_name} ${student.last_name}`,
      plan: plan.name,
      remise: discount?.name ?? null,
      netMinor: invoice.net_minor,
    },
  });

  res.status(201).json({
    invoice: invoicePublic(invoice),
    items: invoiceItems(invoice.id),
  });
}));

router.post('/invoices/:id/cancel', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const invoice = get('SELECT * FROM invoices WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!invoice) throw notFound('Facture introuvable.');
  if (Number(invoice.paid_minor) > 0) throw conflict('Des paiements existent : remboursez-les avant d’annuler.');
  run("UPDATE invoices SET status = 'annulee', updated_at = ? WHERE id = ?", now(), invoice.id);
  recordAudit({
    req, action: 'frais.facture_annulee', entity: 'invoice', entityId: invoice.id,
    before: { reference: invoice.reference, statut: invoice.status, netMinor: invoice.net_minor },
    after: { statut: 'annulee' },
  });
  res.json({ invoice: invoicePublic(get(
    `SELECT i.*, s.first_name || ' ' || s.last_name AS student_name, s.matricule
       FROM invoices i JOIN students s ON s.id = i.student_id WHERE i.id = ?`, invoice.id,
  )) });
}));

/* ============================== ENCAISSEMENTS ============================ */

const paymentSchema = z.object({
  invoiceId: z.string().min(1, 'Facture requise.'),
  amount: z.coerce.number().min(0.01, 'Montant invalide.').max(1_000_000_000).optional(),
  amountMinor: z.coerce.number().int().min(1).max(100_000_000_000).optional(),
  method: z.enum(METHOD_LABELS).default('Espèces'),
  paidAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  note: z.string().max(300).nullable().optional(),
});

router.post('/payments', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(paymentSchema, req.body);
  const schoolId = schoolOf(req);
  const invoice = get('SELECT * FROM invoices WHERE id = ? AND school_id = ?', data.invoiceId, schoolId);
  if (!invoice) throw notFound('Facture introuvable.');
  const amountMinor = data.amountMinor ?? toMinor(data.amount, invoice.currency || 'XAF');

  const result = registerPayment({
    schoolId,
    invoiceId: invoice.id,
    amountMinor,
    method: data.method,
    userId: req.user.id,
    note: data.note ?? null,
    paidAt: data.paidAt ?? null,
  });

  recordAudit({
    req,
    action: 'paiement.encaisse',
    entity: 'payment',
    entityId: result.payment.id,
    before: { facture: invoice.reference, payeMinor: invoice.paid_minor, statut: invoice.status },
    after: {
      facture: invoice.reference, recu: result.receipt.number, montantMinor: amountMinor, moyen: data.method,
      statut: result.invoice?.status,
    },
  });

  // Avis aux tuteurs (in-app + SMS) : inutile d’attendre un traitement de fond.
  const student = get('SELECT id FROM students WHERE id = ?', invoice.student_id);
  if (student) {
    void notifyGuardian(invoice.student_id, {
      kind: 'paiement',
      title: `Paiement reçu — ${result.receipt.number}`,
      body: `${formatMinor(amountMinor, invoice.currency)} encaissés sur la facture ${invoice.reference}. Solde : ${formatMinor(result.invoice?.balanceMinor ?? 0, invoice.currency)}.`,
      sms: `School Net Academy : paiement de ${fromMinor(amountMinor, invoice.currency)} ${invoice.currency} recu. Recu ${result.receipt.number}. Merci !`,
      link: `/app/paiements?recu=${encodeURIComponent(result.receipt.number)}`,
      receipt: {
        number: result.receipt.number, invoiceReference: invoice.reference,
        amount: formatMinor(amountMinor, invoice.currency), total: formatMinor(amountMinor, invoice.currency),
        method: data.method, paidAt: result.receipt.issuedAt,
      },
    }).catch(() => null);
  }
  deferConfirmedFeePayment({
    tenantId: schoolId, reference: result.receipt.number,
    amount: fromMinor(amountMinor, invoice.currency), currency: invoice.currency,
    source: 'encaissement de facture confirmé', response: res,
  });

  res.status(201).json({
    payment: {
      id: result.payment.id,
      reference: result.receipt.number,
      amountMinor,
      amount: fromMinor(amountMinor, invoice.currency),
      currency: invoice.currency,
      method: data.method,
      paidAt: result.payment.paid_at,
    },
    receipt: result.receipt,
    invoice: invoicePublic(result.invoice),
  });
}));

/* ============================== RAPPROCHEMENT ============================ */

router.get('/reconciliation', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const orphans = all(
    `SELECT p.id, p.reference, p.amount, p.amount_minor, p.method, p.paid_at, p.status,
            s.first_name || ' ' || s.last_name AS studentName
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE p.school_id = ? AND p.invoice_id IS NULL AND p.status = 'paye'
      ORDER BY p.paid_at DESC LIMIT 200`,
    schoolId,
  );
  const allocated = get(
    `SELECT COUNT(*) AS c, COALESCE(SUM(a.amount_minor), 0) AS total
       FROM payment_allocations a JOIN payments p ON p.id = a.payment_id
      WHERE p.school_id = ?`,
    schoolId,
  );
  const missingAllocations = all(
    `SELECT p.id, p.reference, p.amount FROM payments p
      WHERE p.school_id = ? AND p.invoice_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.payment_id = p.id)
      LIMIT 100`,
    schoolId,
  );
  res.json({
    unreserved: orphans.length,
    pending: orphans.map((row) => ({
      id: row.id,
      reference: row.reference,
      amount: row.amount,
      amountMinor: Number(row.amount_minor) || 0,
      method: row.method,
      paidAt: row.paid_at,
      studentName: row.studentName,
    })),
    allocated: { count: Number(allocated?.c) || 0, totalMinor: Number(allocated?.total) || 0 },
    missingAllocations: missingAllocations.length,
  });
}));

/** Rattache un paiement « libre » (saisi avant la facturation) à une facture. */
router.post('/reconciliation/:paymentId', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const { invoiceId } = parseBody(z.object({ invoiceId: z.string().min(1) }), req.body);
  const payment = get('SELECT * FROM payments WHERE id = ? AND school_id = ?', req.params.paymentId, schoolId);
  if (!payment) throw notFound('Paiement introuvable.');
  if (payment.invoice_id) throw conflict('Ce paiement est déjà rapproché.');
  const invoice = get('SELECT * FROM invoices WHERE id = ? AND school_id = ?', invoiceId, schoolId);
  if (!invoice) throw notFound('Facture introuvable.');
  if (invoice.student_id !== payment.student_id) throw badRequest('Le paiement et la facture ne concernent pas le même élève.');
  const remaining = Math.max(0, Number(invoice.net_minor) - Number(invoice.paid_minor));
  const amount = Math.min(remaining, Number(payment.amount_minor) || toMinor(payment.amount, invoice.currency));
  if (amount <= 0) throw conflict('La facture est déjà soldée.');

  const ts = now();
  run('UPDATE payments SET invoice_id = ?, amount_minor = ?, updated_at = ? WHERE id = ?',
    invoice.id, amount, ts, payment.id);
  let left = amount;
  for (const item of all('SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY position', invoice.id)) {
    if (left <= 0) break;
    const balance = Math.max(0, Number(item.amount_minor) - Number(item.paid_minor));
    if (balance <= 0) continue;
    const take = Math.min(left, balance);
    run('UPDATE invoice_items SET paid_minor = paid_minor + ? WHERE id = ?', take, item.id);
    run(
      `INSERT INTO payment_allocations (id, payment_id, invoice_id, item_id, amount_minor, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      uid('alc'), payment.id, invoice.id, item.id, take, ts,
    );
    left -= take;
  }
  const paid = Number(invoice.paid_minor) + amount;
  run('UPDATE invoices SET paid_minor = ?, status = ?, updated_at = ? WHERE id = ?',
    paid, paid >= Number(invoice.net_minor) ? 'payee' : 'partielle', ts, invoice.id);

  recordAudit({
    req, action: 'paiement.rapproche', entity: 'payment', entityId: payment.id,
    before: { facture: null, montantMinor: Number(payment.amount_minor) || null },
    after: { facture: invoice.reference, montantMinor: amount },
  });
  res.json({ ok: true, invoice: invoicePublic(invoiceById(invoice.id)) });
}));

/* ================================ RELANCES =============================== */

function parseDunningOutboxIds(value) {
  try {
    const ids = JSON.parse(value || '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id.length <= 120) : [];
  } catch { return []; }
}

function publicDunningMessage(row) {
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    invoiceReference: row.invoice_reference,
    studentName: row.studentName,
    stage: row.stage,
    deliveryMode: row.delivery_mode || 'manual',
    channel: row.channel,
    status: row.status,
    emailStatus: row.email_status,
    smsStatus: row.sms_status,
    error: row.error ?? null,
    body: row.body,
    createdAt: row.created_at,
    sentAt: row.sent_at ?? null,
    canRetry: row.status !== 'envoye' && row.status !== 'en_cours',
  };
}

router.get('/dunning', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const settings = settingsOf(schoolId);
  const candidates = dunningCandidates(schoolId);
  const upcoming = candidates.filter(({ row, stage }) =>
    !get('SELECT id FROM dunning_messages WHERE invoice_id = ? AND school_id = ? AND stage = ? AND delivery_mode = \'manual\'',
      row.id, schoolId, stage));
  const historyRows = all(
    `SELECT d.*, i.reference AS invoice_reference, s.first_name || ' ' || s.last_name AS studentName
       FROM dunning_messages d
       JOIN invoices i ON i.id = d.invoice_id AND i.school_id = d.school_id
       JOIN students s ON s.id = i.student_id AND COALESCE(s.school_id, s.tenant_id) = d.school_id
      WHERE d.school_id = ? ORDER BY d.created_at DESC LIMIT 100`,
    schoolId,
  ).map(refreshDunningMessage);
  const history = historyRows.map(publicDunningMessage);
  const automaticCandidates = settings.dunningEnabled && settings.automaticDunningEnabled
    ? automaticDunningCandidates(schoolId).map(({ row, scheduledFor }) => ({
      ...invoicePublic(row), stage: 'Tous les 3 jours', scheduledFor,
    })) : [];
  res.json({
    enabled: settings.dunningEnabled,
    automaticEnabled: settings.dunningEnabled && settings.automaticDunningEnabled,
    stages: DUNNING_STAGES,
    automaticUpcoming: automaticCandidates,
    upcoming: upcoming.map(({ row, stage }) => ({ ...invoicePublic(row), stage })),
    sent: history,
    stats: {
      aRelancer: upcoming.length,
      envoyees: history.filter((message) => message.status === 'envoye').length,
      enAttente: history.filter((message) => message.status === 'en_attente' || message.status === 'en_cours').length,
      echecs: history.filter((message) => ['echec', 'partiel', 'simule'].includes(message.status)).length,
      montantMinor: upcoming.reduce((sum, entry) => sum + Math.max(0, Number(entry.row.net_minor) - Number(entry.row.paid_minor)), 0),
    },
  });
}));

router.post('/dunning/run', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const settings = settingsOf(schoolId);
  if (!settings.dunningEnabled) throw conflict('Les relances sont désactivées pour cet établissement.');

  const summary = { attempted: 0, sent: 0, queued: 0, failed: 0, simulated: 0, items: [] };
  for (const { row, stage } of dunningCandidates(schoolId)) {
    const result = await deliverDunning({ schoolId, row, stage, deliveryMode: 'manual' });
    if (!result.created) continue;
    summary.attempted += 1;
    const message = result.record;
    if (message?.status === 'envoye') summary.sent += 1;
    else if (message?.status === 'en_attente') summary.queued += 1;
    else if (message?.status === 'simule') summary.simulated += 1;
    else summary.failed += 1;
    summary.items.push({
      invoiceId: row.id, reference: row.reference, stage,
      status: message?.status ?? 'echec', emailStatus: message?.email_status ?? null,
      smsStatus: message?.sms_status ?? null, error: message?.error ?? null,
    });
  }

  recordAudit({
    req, action: 'frais.relances', entity: 'invoice', entityId: null,
    after: { tentatives: summary.attempted, acceptees: summary.sent, enAttente: summary.queued, echecs: summary.failed },
  });
  res.json(summary);
}));

router.post('/dunning/:id/retry', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const row = get(`SELECT d.*, i.reference AS invoice_reference, s.first_name || ' ' || s.last_name AS studentName
    FROM dunning_messages d JOIN invoices i ON i.id = d.invoice_id AND i.school_id = d.school_id
    JOIN students s ON s.id = i.student_id AND COALESCE(s.school_id, s.tenant_id) = d.school_id
    WHERE d.id = ? AND d.school_id = ?`, req.params.id, schoolId);
  if (!row) throw notFound('Relance introuvable.');
  if (row.status === 'envoye') throw conflict('Les canaux prévus par cette relance sont déjà acceptés par leur transport.');

  const emailIds = parseDunningOutboxIds(row.email_outbox_ids);
  const smsIds = parseDunningOutboxIds(row.sms_outbox_ids);
  for (const id of emailIds) {
    const queued = get('SELECT * FROM email_outbox WHERE id = ?', id);
    if (queued && queued.status !== 'envoye') await resendEmail(queued);
  }
  for (const id of smsIds) {
    const queued = get('SELECT * FROM sms_outbox WHERE id = ?', id);
    if (queued && !['envoye', 'en_attente', 'envoi'].includes(queued.status)) await resendSms(queued);
  }

  const missingChannels = [];
  if (!emailIds.length && row.email_status !== 'envoye') missingChannels.push('email');
  if (row.delivery_mode !== 'automatic' && !smsIds.length && row.sms_status !== 'envoye') missingChannels.push('sms');
  if (missingChannels.length) {
    const invoice = get(`SELECT i.*, s.first_name || ' ' || s.last_name AS student_name
      FROM invoices i JOIN students s ON s.id = i.student_id
      WHERE i.id = ? AND i.school_id = ?`, row.invoice_id, schoolId);
    if (invoice && invoice.status !== 'annulee' && Number(invoice.net_minor) > Number(invoice.paid_minor)) {
      const delivery = await notifyGuardian(invoice.student_id, {
        kind: 'relance', title: `Relance ${row.stage} — ${row.invoice_reference}`,
        body: row.body, sms: `School Net Academy : ${row.body}`,
        link: '/app/paiements', channels: missingChannels, inApp: false, returnDelivery: true,
      });
      const newEmailIds = [...emailIds, ...parseDunningOutboxIds(JSON.stringify((delivery?.email ?? []).map((item) => item?.id).filter(Boolean)))];
      const newSmsIds = [...smsIds, ...parseDunningOutboxIds(JSON.stringify((delivery?.sms ?? [])
        .filter((item) => item?.channel === 'sms').map((item) => item?.id).filter(Boolean)))];
      const addedEmail = newEmailIds.length > emailIds.length;
      const addedSms = newSmsIds.length > smsIds.length;
      run(`UPDATE dunning_messages SET email_outbox_ids = ?, sms_outbox_ids = ?,
        email_status = CASE WHEN ? THEN ? ELSE email_status END,
        sms_status = CASE WHEN ? THEN ? ELSE sms_status END, error = NULL WHERE id = ?`,
      JSON.stringify(newEmailIds), JSON.stringify(newSmsIds),
      missingChannels.includes('email') ? 1 : 0, addedEmail ? 'en_cours' : 'aucun_destinataire',
      missingChannels.includes('sms') ? 1 : 0, addedSms ? 'en_cours' : 'aucun_destinataire', row.id);
    }
  }
  const refreshed = refreshDunningMessage(get(`SELECT d.*, i.reference AS invoice_reference,
    s.first_name || ' ' || s.last_name AS studentName FROM dunning_messages d
    JOIN invoices i ON i.id = d.invoice_id JOIN students s ON s.id = i.student_id
    WHERE d.id = ? AND d.school_id = ?`, row.id, schoolId));
  recordAudit({ req, action: 'frais.relance_reprise', entity: 'dunning_message', entityId: row.id,
    before: { statut: row.status }, after: { statut: refreshed?.status ?? 'inconnu' } });
  res.json({ message: publicDunningMessage(refreshed) });
}));

/* ================================= CAISSE =============================== */

router.get('/cashbook', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : today();
  const book = cashbookOf(schoolId, date);
  const recent = all(
    'SELECT date, status, expected_minor, counted_minor, difference_minor FROM cash_sessions WHERE school_id = ? ORDER BY date DESC LIMIT 10',
    schoolId,
  ).map((row) => ({
    date: row.date,
    status: row.status,
    expectedMinor: Number(row.expected_minor) || 0,
    countedMinor: Number(row.counted_minor) || 0,
    differenceMinor: Number(row.difference_minor) || 0,
  }));
  res.json({ ...book, history: recent });
}));

router.post('/cashbook/open', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), opening: z.coerce.number().min(0).default(0) }), req.body);
  const schoolId = schoolOf(req);
  const date = data.date ?? today();
  const existing = get('SELECT * FROM cash_sessions WHERE school_id = ? AND date = ?', schoolId, date);
  if (existing) throw conflict('La caisse de cette journée est déjà ouverte.');
  const currency = settingsOf(schoolId).currency;
  const ts = now();
  run(
    `INSERT INTO cash_sessions (id, school_id, date, status, currency, opening_minor, expected_minor,
       counted_minor, difference_minor, opened_by, closed_by, notes, opened_at, closed_at)
     VALUES (?, ?, ?, 'ouverte', ?, ?, 0, 0, 0, ?, NULL, NULL, ?, NULL)`,
    uid('csh'), schoolId, date, currency, toMinor(data.opening, currency), req.user.name, ts,
  );
  recordAudit({ req, action: 'caisse.ouverture', entity: 'cash_session', entityId: date, after: { date, ouverture: data.opening } });
  res.status(201).json({ cashbook: cashbookOf(schoolId, date) });
}));

router.post('/cashbook/close', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    counted: z.coerce.number().min(0),
    notes: z.string().max(500).nullable().optional(),
  }), req.body);
  const schoolId = schoolOf(req);
  const date = data.date ?? today();
  const book = cashbookOf(schoolId, date);
  const currency = book.currency;
  const countedMinor = toMinor(data.counted, currency);
  const expected = book.totalMinor;
  const difference = countedMinor - expected;
  const ts = now();
  const session = get('SELECT * FROM cash_sessions WHERE school_id = ? AND date = ?', schoolId, date);
  if (session) {
    run(
      `UPDATE cash_sessions SET status = 'fermee', expected_minor = ?, counted_minor = ?,
         difference_minor = ?, closed_by = ?, notes = ?, closed_at = ? WHERE id = ?`,
      expected, countedMinor, difference, req.user.name, data.notes ?? null, ts, session.id,
    );
  } else {
    run(
      `INSERT INTO cash_sessions (id, school_id, date, status, currency, opening_minor, expected_minor,
         counted_minor, difference_minor, opened_by, closed_by, notes, opened_at, closed_at)
       VALUES (?, ?, ?, 'fermee', ?, 0, ?, ?, ?, NULL, ?, ?, ?, ?)`,
      uid('csh'), schoolId, date, currency, expected, countedMinor, difference, req.user.name,
      data.notes ?? null, ts, ts,
    );
  }
  recordAudit({
    req, action: 'caisse.cloture', entity: 'cash_session', entityId: date,
    before: session ? { statut: session.status } : null,
    after: { date, attenduMinor: expected, compteMinor: countedMinor, ecartMinor: difference, notes: data.notes ?? null },
  });
  res.json({ cashbook: cashbookOf(schoolId, date) });
}));

router.get('/cashbook/export.csv', asyncHandler(async (req, res) => {
  const schoolId = schoolOf(req);
  const date = typeof req.query.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : today();
  const book = cashbookOf(schoolId, date);
  const cell = (value) => {
    const text = String(value ?? '').replace(/"/g, '""');
    return /[;"\n\r]/.test(text) ? `"${text}"` : text;
  };
  const lines = [['Date', 'Recu', 'Eleve', 'Moyen', 'Type', 'Montant', 'Devise'].join(';')];
  for (const payment of book.payments) {
    lines.push([date, payment.reference, payment.studentName, payment.method, payment.type,
      payment.amount, book.currency].map(cell).join(';'));
  }
  lines.push(['TOTAL', '', '', '', '', book.total, book.currency].map(cell).join(';'));
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="caisse-${date}.csv"`);
  res.send(`\uFEFF${lines.join('\r\n')}`);
}));

/* ============================== MOBILE MONEY ============================= */

router.get('/momo/intents', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const rows = all(
    `SELECT i.*, s.first_name || ' ' || s.last_name AS student_name
       FROM payment_intents i LEFT JOIN students s ON s.id = i.student_id
      WHERE i.school_id = ? ORDER BY i.created_at DESC LIMIT 100`,
    schoolId,
  );
  res.json({
    providers: providersPublic(),
    items: rows.map((row) => {
      let payload = {};
      try { payload = JSON.parse(row.payload || '{}'); } catch { /* format ancien */ }
      return {
        id: row.id,
        reference: row.reference,
        provider: row.provider,
        msisdn: row.msisdn,
        amountMinor: Number(row.amount_minor) || 0,
        principalMinor: Number(payload.principalMinor) || Number(row.amount_minor) || 0,
        operator: payload.operator ?? null,
        amount: fromMinor(row.amount_minor, row.currency),
        currency: row.currency,
        status: row.status,
        externalRef: row.external_ref,
        invoiceId: row.invoice_id,
        studentName: row.student_name,
        createdAt: row.created_at,
        confirmedAt: row.confirmed_at,
      };
    }),
    stats: {
      total: rows.length,
      enAttente: rows.filter((row) => row.status === 'en_attente').length,
      payes: rows.filter((row) => row.status === 'paye').length,
      echoues: rows.filter((row) => row.status === 'echec').length,
    },
  });
}));

// Reçus numérotés de la famille, cloisonnés aux élèves réellement rattachés au parent.
router.get('/family/receipts', asyncHandler(async (req, res) => {
  if (req.user.role !== 'parent') throw forbidden();
  const schoolId = schoolOf(req);
  const scope = parentScope(req.user, 's');
  const rows = all(`SELECT p.id,p.reference,p.receipt_number,p.amount,p.amount_minor,p.currency,p.method,p.status,p.paid_at,p.created_at,
      i.reference AS invoice_reference,
      COALESCE((SELECT ii.label FROM invoice_items ii WHERE ii.invoice_id=i.id ORDER BY ii.position,ii.rowid LIMIT 1),
        (SELECT fp.name FROM fee_plans fp WHERE fp.id=i.plan_id),p.type,'Frais scolaires') AS item_label,
      s.first_name || ' ' || s.last_name AS student_name,t.name AS school_name,
      (SELECT pi.amount_minor FROM payment_intents pi
        WHERE pi.school_id=p.school_id AND pi.provider='monerails' AND pi.external_ref=p.provider_ref
        ORDER BY pi.created_at DESC LIMIT 1) AS charged_minor,
      COALESCE(NULLIF(p.receipt_number,''),(SELECT r.number FROM receipts r
        WHERE r.payment_id=p.id AND r.school_id=p.school_id ORDER BY r.year DESC,r.seq DESC LIMIT 1)) AS public_receipt_number
    FROM payments p
    JOIN students s ON s.id=p.student_id AND COALESCE(s.school_id,s.tenant_id)=p.school_id
    JOIN tenants t ON t.id=p.school_id
    LEFT JOIN invoices i ON i.id=p.invoice_id AND i.school_id=p.school_id
    WHERE p.school_id=? AND ${scope.sql}
      AND p.status IN ('paye','rembourse')
      AND (p.receipt_number IS NOT NULL OR EXISTS(SELECT 1 FROM receipts r WHERE r.payment_id=p.id AND r.school_id=p.school_id))
    ORDER BY COALESCE(p.paid_at,p.created_at) DESC LIMIT 200`, schoolId, ...scope.params);
  res.json({ items: rows.map((row) => {
    const amountMinor = Number(row.amount_minor) || toMinor(row.amount, row.currency);
    const totalMinor = Math.max(amountMinor, Number(row.charged_minor) || amountMinor);
    const receiptNumber = row.public_receipt_number || row.receipt_number || row.reference;
    return {
      id: row.id, receiptNumber, invoiceReference: row.invoice_reference ?? null,
      itemLabel: row.item_label || 'Frais scolaires', studentName: row.student_name,
      schoolName: row.school_name, amountMinor, feeMinor: Math.max(0, totalMinor - amountMinor), totalMinor,
      currency: String(row.currency || 'XAF').toUpperCase(), method: row.method,
      status: row.status, issuedAt: row.paid_at || row.created_at,
      verificationToken: createReceiptVerificationToken({ kind: 'fee', schoolId, recordId: row.id }),
    };
  }) });
}));

// Historique des demandes en ligne, limité aux enfants de la famille.
router.get('/family/payment-intents', asyncHandler(async (req, res) => {
  if (req.user.role !== 'parent') throw forbidden();
  const scope = parentScope(req.user, 's');
  const rows = all(`SELECT i.reference, i.amount_minor, i.currency, i.status, i.provider, i.payload,
    i.created_at, i.confirmed_at, s.first_name || ' ' || s.last_name AS student_name,
    f.reference AS invoice_reference, p.name AS plan_name,
    (SELECT ii.label FROM invoice_items ii WHERE ii.invoice_id = f.id ORDER BY ii.position, ii.rowid LIMIT 1) AS item_label
    FROM payment_intents i JOIN students s ON s.id = i.student_id
    JOIN invoices f ON f.id = i.invoice_id LEFT JOIN fee_plans p ON p.id = f.plan_id
    WHERE i.school_id = ? AND ${scope.sql} ORDER BY i.created_at DESC LIMIT 100`, schoolOf(req), ...scope.params);
  res.json({ items: rows.map((row) => {
    let payload = {};
    try { payload = JSON.parse(row.payload || '{}'); } catch { /* format ancien */ }
    const principalMinor = Number.isSafeInteger(Number(payload.principalMinor)) && Number(payload.principalMinor) > 0
      ? Number(payload.principalMinor) : Number(row.amount_minor) || 0;
    return {
      reference: row.reference, amount: fromMinor(row.amount_minor, row.currency),
      principalAmount: fromMinor(principalMinor, row.currency),
      surchargeAmount: fromMinor(Math.max(0, Number(row.amount_minor) - principalMinor), row.currency),
      operator: payload.operator ?? null,
      collectionStatus: row.provider === 'monerails' ? payload.collectionStatus ?? null : null,
      nextAction: row.provider === 'monerails' ? publicCollectionAction(payload.nextAction) : null,
      checkoutUrl: row.status === 'en_attente' && row.provider === 'monerails' && payload.paymentFlow !== 'collection'
        ? publicMonerailsCheckoutUrl(payload.checkoutUrl) : null,
      providerMessage: typeof payload.providerMessage === 'string' ? payload.providerMessage.slice(0, 240) : null,
      legacyAbandoned: row.status === 'echec' && payload.legacyAbandonment?.confirmedNoDebit === true,
      payerCountry: payload.payerCountry ?? null,
      currency: row.currency, status: row.status, provider: row.provider, createdAt: row.created_at,
      confirmedAt: row.confirmed_at, studentName: row.student_name, invoiceReference: row.invoice_reference,
      planName: row.plan_name ?? row.item_label,
    };
  }) });
}));

// Une famille peut clôturer une ancienne demande d'un prestataire retiré si elle
// a vérifié qu'aucun débit n'est en cours. Les sessions Monerails restent non annulables ici.
router.post('/family/payment-intents/:reference/abandon', asyncHandler(async (req, res) => {
  if (req.user.role !== 'parent') throw forbidden();
  parseBody(z.object({ confirmNoDebit: z.literal(true) }), req.body);
  const schoolId = schoolOf(req);
  const scope = parentScope(req.user, 's');

  db.exec('BEGIN IMMEDIATE');
  try {
    const intent = get(`SELECT i.* FROM payment_intents i JOIN students s ON s.id = i.student_id
      WHERE i.reference = ? AND i.school_id = ? AND ${scope.sql}`,
    req.params.reference, schoolId, ...scope.params);
    if (!intent || !intent.invoice_id) throw notFound('Paiement introuvable.');

    const invoice = get('SELECT status, net_minor, paid_minor FROM invoices WHERE id = ? AND school_id = ?',
      intent.invoice_id, schoolId);
    if (!invoice) throw notFound('Facture introuvable.');
    if (invoice.status === 'annulee' || Number(invoice.paid_minor) >= Number(invoice.net_minor)) {
      throw conflict('Cette facture est déjà réglée ou annulée. Actualisez la page avant de continuer.');
    }

    let payload = {};
    try { payload = JSON.parse(intent.payload || '{}'); } catch { /* ancienne intention */ }
    if (intent.status === 'echec' && payload.legacyAbandonment?.confirmedNoDebit === true) {
      db.exec('COMMIT');
      return res.json({ ok: true, state: 'echec', legacyAbandoned: true,
        message: 'Cette ancienne demande est déjà clôturée. Vous pouvez reprendre le paiement de la facture.' });
    }
    if (intent.provider === 'monerails') {
      throw conflict('Cette session Monerails peut encore être vérifiée ou reprise; elle ne peut pas être clôturée ici.');
    }
    if (intent.status !== 'en_attente') throw conflict('Cette ancienne demande n’est plus en attente.');

    const closedAt = now();
    const message = 'Demande clôturée après confirmation du parent qu’aucun débit n’est en cours. Aucun paiement n’a été enregistré.';
    const principalMinor = Number(payload.principalMinor);
    const closedPayload = {
      ...(Number.isSafeInteger(principalMinor) && principalMinor > 0 ? { principalMinor } : {}),
      ...(typeof payload.operator === 'string' ? { operator: payload.operator.slice(0, 32) } : {}),
      providerMessage: message,
      legacyAbandonment: { confirmedNoDebit: true, at: closedAt },
    };
    const updated = run(`UPDATE payment_intents SET status = 'echec', payload = ?, updated_at = ?
      WHERE id = ? AND status = 'en_attente' AND provider <> 'monerails'`,
    JSON.stringify(closedPayload), closedAt, intent.id);
    if (!updated.changes) throw conflict('Le statut de cette demande a changé. Actualisez la page.');

    recordAudit({ req, action: 'paiement.ancienne_demande_cloturee', entity: 'payment_intent', entityId: intent.id,
      before: { reference: intent.reference, provider: intent.provider, status: 'en_attente' },
      after: { reference: intent.reference, provider: intent.provider, status: 'echec', confirmedNoDebit: true } });
    db.exec('COMMIT');
    res.json({ ok: true, state: 'echec', legacyAbandoned: true, message });
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}));

// Un code OTP de Monerails n'est transmis qu'après vérification de la famille et de la collecte.
router.post('/family/payment-intents/:reference/authorize', asyncHandler(async (req, res) => {
  if (req.user.role !== 'parent') throw forbidden();
  const { otp } = parseBody(z.object({ otp: z.string().trim().regex(/^\d{4,8}$/, 'Le code doit comporter de 4 à 8 chiffres.') }), req.body);
  const schoolId = schoolOf(req);
  const scope = parentScope(req.user, 's');
  const intent = get(`SELECT i.* FROM payment_intents i JOIN students s ON s.id = i.student_id
    WHERE i.reference = ? AND i.school_id = ? AND ${scope.sql}`,
  req.params.reference, schoolId, ...scope.params);
  if (!intent || !intent.invoice_id) throw notFound('Paiement introuvable.');
  if (intent.provider !== 'monerails') throw conflict('Cette intention utilise un prestataire retiré.');
  const details = collectionPayloadOf(intent);
  if (details.paymentFlow !== 'collection') throw conflict('Cette demande n’attend pas un code de collecte.');
  if (intent.status !== 'en_attente') throw conflict('Cette collecte n’est plus en attente.');
  if (details.collectionStatus !== 'requires_otp' || !intent.external_ref) {
    throw conflict('Monerails n’attend pas de code pour cette collecte. Vérifiez son statut.');
  }
  const result = await authorizeMonerailsCollection(intent.external_ref, otp);
  if (!result.ok) {
    throw Object.assign(new Error(result.error || 'Monerails n’a pas accepté le code.'), {
      status: result.uncertain ? 502 : result.status === 402 ? 400 : result.status || 502,
    });
  }
  const collection = result.collection;
  if (collection?.client_reference !== intent.reference
      || Number(collection?.amount) !== Number(intent.amount_minor)
      || String(collection?.currency ?? '').toUpperCase() !== String(intent.currency).toUpperCase()) {
    throw conflict('La réponse Monerails ne correspond pas à cette facture. Contactez l’établissement.');
  }
  const state = storeCollectionState(intent.id, details, collection);
  const confirmation = state.collectionStatus === 'succeeded'
    ? await confirmIntent(intentById(intent.id), req, collection) : null;
  recordAudit({ req, action: 'paiement.parent_code_monerails', entity: 'payment_intent', entityId: intent.id,
    after: { reference: intent.reference, providerStatus: state.collectionStatus, ok: true } });
  res.json({
    ok: true, state: confirmation ? 'paye' : state.intentStatus === 'echec' ? 'echec' : 'en_attente',
    collectionStatus: state.collectionStatus, nextAction: state.nextAction,
    message: confirmation ? 'Code accepté et paiement confirmé.'
      : state.nextAction?.message || 'Code transmis à Monerails. La collecte est en cours; vérifiez son statut dans quelques instants.',
  });
}));

// Vérification serveur à serveur si le webhook est en retard. Le parent ne peut
// vérifier que les intentions de l'un de ses enfants.
router.post('/family/payment-intents/:reference/confirm', asyncHandler(async (req, res) => {
  if (req.user.role !== 'parent') throw forbidden();
  const schoolId = schoolOf(req);
  const scope = parentScope(req.user, 's');
  const intent = get(`SELECT i.* FROM payment_intents i JOIN students s ON s.id = i.student_id
    WHERE i.reference = ? AND i.school_id = ? AND ${scope.sql}`,
  req.params.reference, schoolId, ...scope.params);
  if (!intent || !intent.invoice_id) throw notFound('Paiement introuvable.');
  if (intent.provider !== 'monerails') throw conflict('Cette intention utilise un prestataire retiré.');
  if (intent.status === 'paye') return res.json({ ok: true, state: 'paye', alreadyConfirmed: true });
  if (intent.status !== 'en_attente') return res.json({ ok: false, state: intent.status });

  const config = monerailsConfig();
  if (!config.apiKey) throw badRequest('La clé API Monerails est absente. Contactez l’établissement.');
  const details = collectionPayloadOf(intent);
  const isCollection = details.paymentFlow === 'collection';
  let session;
  if (isCollection) {
    let collectionId = intent.external_ref;
    if (!collectionId) {
      const found = await findMonerailsCollectionByReference(intent.reference);
      if (!found.ok) throw Object.assign(new Error(found.error || 'Recherche Monerails impossible.'), { status: 502 });
      if (!found.collection) {
        return res.json({ ok: true, state: 'en_attente', collectionStatus: 'creating', nextAction: null,
          message: 'La demande est en cours de rapprochement auprès de Monerails. Ne recommencez pas le paiement.' });
      }
      collectionId = found.collection.id;
    }
    const retrieved = await retrieveMonerailsCollection(collectionId);
    if (!retrieved.ok) throw Object.assign(new Error(retrieved.error || 'Vérification Monerails impossible.'), { status: 502 });
    session = retrieved.collection;
    if (session?.client_reference !== intent.reference
        || !Number.isSafeInteger(Number(session?.amount)) || Number(session.amount) !== Number(intent.amount_minor)
        || String(session?.currency ?? '').toUpperCase() !== String(intent.currency).toUpperCase()) {
      recordAudit({ req, action: 'paiement.monerails_montant_invalide', entity: 'payment_intent', entityId: intent.id,
        after: { attenduMinor: Number(intent.amount_minor), recu: Number.isSafeInteger(Number(session?.amount)) ? Number(session.amount) : null, source: 'verification_collection' } });
      throw conflict('La collecte confirmée ne correspond pas au montant ou à la devise de la facture. Contactez l’établissement.');
    }
    const state = storeCollectionState(intent.id, details, session);
    if (state.collectionStatus === 'succeeded') {
      const result = await confirmIntent(intentById(intent.id), req, session);
      recordAudit({ req, action: 'paiement.parent_verification', entity: 'payment_intent', entityId: intent.id,
        after: { reference: intent.reference, state: 'paye', source: 'collection' } });
      return res.json({ ok: true, state: 'paye', collectionStatus: state.collectionStatus, nextAction: null, ...result });
    }
    if (state.intentStatus === 'echec') {
      const failure = { code: session?.failure_code ?? state.collectionStatus,
        message: session?.failure_message ?? null, at: now() };
      const failedPayload = { ...state.payload, failure };
      run('UPDATE payment_intents SET payload = ?, updated_at = ? WHERE id = ? AND status = \'echec\'',
        JSON.stringify(failedPayload).slice(0, 4000), now(), intent.id);
      recordAudit({ req, action: 'paiement.parent_verification', entity: 'payment_intent', entityId: intent.id,
        after: { reference: intent.reference, state: 'echec', providerCode: failure.code } });
      return res.json({ ok: false, state: 'echec', collectionStatus: state.collectionStatus,
        nextAction: null, message: failure.message || 'Monerails n’a pas confirmé cette collecte.' });
    }
    recordAudit({ req, action: 'paiement.parent_verification', entity: 'payment_intent', entityId: intent.id,
      after: { reference: intent.reference, state: 'en_attente', providerStatus: state.collectionStatus } });
    return res.json({ ok: true, state: 'en_attente', collectionStatus: state.collectionStatus,
      nextAction: state.nextAction, message: state.nextAction?.message || 'La collecte est encore en attente chez Monerails.' });
  }

  if (!intent.external_ref) {
    // En cas de réponse réseau perdue, réutilise la même référence idempotente :
    // Monerails restitue la session existante au lieu d’en créer une seconde.
    const recovered = await requestPayment({
      provider: intent.provider, amountMinor: Number(intent.amount_minor), currency: intent.currency,
      reference: intent.reference, description: details.checkoutDescription ?? details.description ?? '',
      country: details.country ?? config.country, operator: details.operator ?? null,
      successUrl: details.checkoutSuccessUrl ?? null, cancelUrl: details.checkoutCancelUrl ?? null,
    });
    if (recovered.status === 'echec' && !recovered.uncertain) {
      const failedPayload = { ...details, checkoutUrl: null, providerMessage: recovered.message };
      run("UPDATE payment_intents SET status = 'echec', payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
        JSON.stringify(failedPayload).slice(0, 4000), now(), intent.id);
      const updated = intentById(intent.id);
      if (updated?.status === 'paye') return res.json({ ok: true, state: 'paye', alreadyConfirmed: true });
      recordAudit({ req, action: 'paiement.parent_verification', entity: 'payment_intent', entityId: intent.id,
        after: { reference: intent.reference, state: 'echec', source: 'reprise_checkout' } });
      return res.json({ ok: false, state: 'echec', message: recovered.message || 'Monerails n’a pas pu reprendre cette session.' });
    }
    const checkoutUrl = publicMonerailsCheckoutUrl(recovered.checkoutUrl);
    const recoveredPayload = {
      ...details, paymentFlow: details.paymentFlow ?? 'checkout', mode: recovered.mode,
      checkoutUrl, uncertain: recovered.uncertain === true,
      providerMessage: recovered.status === 'echec' ? recovered.message : null,
    };
    run("UPDATE payment_intents SET external_ref = COALESCE(?, external_ref), payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
      recovered.externalRef ?? null, JSON.stringify(recoveredPayload).slice(0, 4000), now(), intent.id);
    const recoveredStatus = String(recovered.session?.status ?? '').toLowerCase();
    if (['complete', 'completed', 'succeeded', 'paid', 'successful'].includes(recoveredStatus)) {
      const result = await confirmIntent(intentById(intent.id), req, recovered.session);
      recordAudit({ req, action: 'paiement.parent_verification', entity: 'payment_intent', entityId: intent.id,
        after: { reference: intent.reference, state: 'paye', source: 'reprise_checkout' } });
      return res.json({ ok: true, state: 'paye', ...result });
    }
    recordAudit({ req, action: 'paiement.parent_verification', entity: 'payment_intent', entityId: intent.id,
      after: { reference: intent.reference, state: 'en_attente', source: 'reprise_checkout', hostedUrlVerified: Boolean(checkoutUrl) } });
    return res.json({ ok: true, state: 'en_attente', checkoutUrl,
      message: checkoutUrl
        ? 'La session Checkout existante a été retrouvée. Autorisez le paiement sur la page sécurisée Monerails.'
        : recovered.message || 'La session est encore en cours de rapprochement auprès de Monerails.' });
  }
  let response;
  let payload;
  try {
    response = await fetch(`${config.baseUrl}/checkout/sessions/${encodeURIComponent(intent.external_ref)}`, {
      headers: { Authorization: `Bearer ${config.apiKey}`, Accept: 'application/json' },
      signal: AbortSignal.timeout(15_000),
    });
    payload = await response.json().catch(() => null);
  } catch (error) {
    throw Object.assign(new Error(`Vérification Monerails impossible : ${String(error?.message ?? error).slice(0, 140)}`), { status: 502 });
  }
  if (!response.ok || !payload) {
    throw Object.assign(new Error(`Monerails n’a pas pu vérifier ce paiement (HTTP ${response.status}).`), { status: 502 });
  }

  session = payload?.data?.object ?? payload?.data ?? payload;
  const sessionAmount = Number(session?.amount);
  if (session?.client_reference !== intent.reference
      || !Number.isSafeInteger(sessionAmount) || sessionAmount !== Number(intent.amount_minor)
      || String(session?.currency ?? '').toUpperCase() !== String(intent.currency).toUpperCase()) {
    recordAudit({ req, action: 'paiement.monerails_session_invalide', entity: 'payment_intent', entityId: intent.id,
      after: { reference: intent.reference, source: 'verification_serveur',
        amountMatch: Number.isSafeInteger(sessionAmount) && sessionAmount === Number(intent.amount_minor),
        currencyMatch: String(session?.currency ?? '').toUpperCase() === String(intent.currency).toUpperCase(),
        referenceMatch: session?.client_reference === intent.reference } });
    throw conflict('La session Monerails ne correspond pas à la référence, au montant ou à la devise de cette facture.');
  }
  const status = String(session?.status ?? session?.payment_status ?? '').toLowerCase();
  const paid = ['complete', 'completed', 'succeeded', 'paid', 'successful'].includes(status);
  const failed = ['failed', 'expired', 'canceled', 'cancelled'].includes(status);
  if (failed) {
    const failedDetails = { ...details, failure: { code: session?.failure_code ?? status,
      message: session?.failure_message ?? null, at: now() } };
    run("UPDATE payment_intents SET status = 'echec', payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
      JSON.stringify(failedDetails).slice(0, 4000), now(), intent.id);
    const updated = intentById(intent.id);
    if (updated?.status === 'paye') return res.json({ ok: true, state: 'paye', alreadyConfirmed: true });
    recordAudit({ req, action: 'paiement.parent_verification', entity: 'payment_intent', entityId: intent.id,
      after: { reference: intent.reference, state: 'echec' } });
    return res.json({ ok: false, state: 'echec' });
  }
  if (!paid) {
    const checkoutUrl = status === 'open'
      ? publicMonerailsCheckoutUrl(session?.url ?? session?.checkout_url ?? session?.checkoutUrl)
        ?? publicMonerailsCheckoutUrl(details.checkoutUrl)
      : null;
    if (checkoutUrl && details.checkoutUrl !== checkoutUrl) {
      run("UPDATE payment_intents SET payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
        JSON.stringify({ ...details, checkoutUrl }).slice(0, 4000), now(), intent.id);
    }
    recordAudit({ req, action: 'paiement.parent_verification', entity: 'payment_intent', entityId: intent.id,
      after: { reference: intent.reference, state: 'en_attente', repriseCheckout: Boolean(checkoutUrl) } });
    return res.json({ ok: true, state: 'en_attente', checkoutUrl,
      message: checkoutUrl
        ? 'La session Monerails est encore ouverte. Reprenez le paiement depuis son lien sécurisé.'
        : 'Le paiement est encore en attente chez Monerails.' });
  }

  const result = await confirmIntent(intent, req, session);
  res.json({ ok: true, state: 'paye', ...result });
}));

// Réseau d'opérateurs pour lequel un tarif public Monerails est vérifié.
// Le résultat dépend uniquement du pays et de la devise de l'établissement.
router.get('/payment-operators', asyncHandler(async (req, res) => {
  if (!['parent', 'admin'].includes(req.user.role)) throw forbidden();
  const schoolId = schoolOf(req);
  const tenant = get('SELECT country_code, currency FROM tenants WHERE id = ?', schoolId);
  const country = String(tenant?.country_code ?? '').toUpperCase();
  const currency = String(tenant?.currency ?? '').toUpperCase();
  const payerCurrencies = [...new Set(MOBILE_MONEY_COUNTRIES.map((item) => item.currency))];
  const fxRates = Object.fromEntries([...new Set([currency, ...payerCurrencies])]
    .filter((code) => Number.isFinite(Number(FX_RATES[code])) && Number(FX_RATES[code]) > 0)
    .map((code) => [code, Number(FX_RATES[code])]));
  res.json({
    country, currency,
    onlineCollection: settingsOf(schoolId).onlineCollection && tenantFeatureEnabled(schoolId, 'paiements_famille_en_ligne'),
    // RDC : pas d'opérateurs Monerails (paiement par OPT Gateway, voir /optgateway-availability).
    operators: country === RDC_COUNTRY ? [] : feeOperatorsFor(country, currency),
    phoneCountries: MOBILE_MONEY_COUNTRIES.map(({ code, name, currency: localCurrency, dial }) => ({
      code, name, currency: localCurrency, dial,
    })),
    fxBaseCurrency: 'XAF',
    fxRates,
    fxRateKind: 'indicative',
  });
}));

// Devis de frais sans session prestataire : le parent voit le total avant de partir
// sur Monerails. Les tarifs ne sont disponibles que pour les pays/opérateurs
// dont le barème public est vérifié.
router.get('/family/payment-quote', asyncHandler(async (req, res) => {
  if (!['parent', 'admin'].includes(req.user.role)) throw forbidden();
  const schoolId = schoolOf(req);
  const invoiceId = String(req.query.invoiceId ?? '');
  const amountMinor = Number(req.query.amountMinor);
  const operator = String(req.query.operator ?? '').toUpperCase();
  if (!Number.isSafeInteger(amountMinor) || amountMinor <= 0) throw badRequest('Montant de paiement invalide.');
  const invoice = req.user.role === 'parent'
    ? (() => {
      const guard = parentScope(req.user, 's');
      return get(`SELECT i.* FROM invoices i JOIN students s ON s.id = i.student_id
        WHERE i.id = ? AND i.school_id = ? AND ${guard.sql}`, invoiceId, schoolId, ...guard.params);
    })()
    : get('SELECT * FROM invoices WHERE id = ? AND school_id = ?', invoiceId, schoolId);
  if (!invoice) throw notFound('Facture introuvable.');
  const balance = Math.max(0, Number(invoice.net_minor) - Number(invoice.paid_minor));
  if (!balance || invoice.status === 'annulee' || amountMinor > balance) throw badRequest('Le montant dépasse le solde de la facture.');
  const tenant = get('SELECT * FROM tenants WHERE id = ?', schoolId);
  const country = String(tenant?.country_code ?? '').toUpperCase();
  if (country === RDC_COUNTRY) throw badRequest('Pour la RDC, les encaissements en ligne passent par OPT Gateway : utilisez le paiement OPT Gateway.');
  const quote = familyPaymentQuote({ principalMinor: amountMinor, country, currency: invoice.currency, operator });
  if (!quote) throw badRequest(`Aucun tarif Monerails vérifié pour ${country || 'ce pays'} / ${operator || 'cet opérateur'}. Le paiement en ligne reste indisponible jusqu’à confirmation du barème.`);
  res.json({ quote });
}));

// Paiement familial via la page Checkout hébergée par Monerails. L’URL vient
// exclusivement de la réponse API authentifiée et n’est renvoyée qu’après
// validation de la référence, du montant, de la devise et de l’hôte HTTPS.
router.post('/invoices/:id/checkout-session', asyncHandler(async (req, res) => {
  if (req.user.role !== 'parent') throw forbidden();
  const data = parseBody(z.object({
    operator: z.string().trim().min(2).max(32),
    amountMinor: z.number().int().min(1).max(1_000_000_000),
  }), req.body);
  const schoolId = schoolOf(req);
  const guard = parentScope(req.user, 's');
  const invoice = get(`SELECT i.* FROM invoices i JOIN students s ON s.id = i.student_id
    WHERE i.id = ? AND i.school_id = ? AND ${guard.sql}`, req.params.id, schoolId, ...guard.params);
  if (!invoice) throw notFound('Facture introuvable.');
  const balance = Math.max(0, Number(invoice.net_minor) - Number(invoice.paid_minor));
  if (!balance || invoice.status === 'annulee') throw conflict('Cette facture ne peut pas être réglée.');
  if (data.amountMinor > balance) throw badRequest('Le montant dépasse le solde de la facture.');
  if (!settingsOf(schoolId).onlineCollection || !tenantFeatureEnabled(schoolId, 'paiements_famille_en_ligne')) throw badRequest("Le paiement en ligne des frais scolaires est désactivé pour cet établissement.");
  const tenant = get('SELECT * FROM tenants WHERE id = ?', schoolId);
  if (!onlineCountry(tenant?.country_code)) throw badRequest('Le pays de l’établissement doit être renseigné avant le paiement en ligne.');
  // Route Mobile Money : l'opérateur est obligatoire.
  const target = collectionTarget(tenant, { method: 'mobile_money' });
  if (!target.ok) throw badRequest(target.reason);
  if (target.provider.adapter !== 'monerails') throw badRequest('Pour la RDC, les encaissements en ligne passent par OPT Gateway : utilisez le paiement OPT Gateway.');
  const provider = target.provider.adapter;
  const providerConfig = providerPublic(provider);
  if (!providerConfig?.configured) throw badRequest('La clé API Monerails n’est pas configurée.');
  if (!providerConfig.webhook) throw badRequest('Le secret du webhook Monerails n’est pas configuré : aucun paiement ne pourra être confirmé.');
  const quote = familyPaymentQuote({
    principalMinor: data.amountMinor, country: target.country, currency: invoice.currency, operator: data.operator,
  });
  if (!quote) throw badRequest(`Aucun tarif Monerails vérifié pour ${target.country || 'ce pays'} / ${data.operator}.`);

  const reference = intentReference();
  const appUrl = publicAppUrl();
  const successUrl = `${appUrl}/app/paiements?paiement=reussi&ref=${encodeURIComponent(reference)}`;
  const cancelUrl = `${appUrl}/app/paiements?paiement=annule&ref=${encodeURIComponent(reference)}`;
  const description = `${invoice.reference} · frais ${quote.principalMinor} + réseau ${quote.surchargeMinor} ${invoice.currency}`;
  const intentPayload = {
    paymentFlow: 'checkout', mode: 'creating',
    feeModel: 'monerails-public-v1', principalMinor: quote.principalMinor,
    operator: quote.operator, country: quote.country,
    collectionBps: quote.collectionBps, payoutBps: quote.payoutBps,
    collectionFeeMinor: quote.collectionFeeMinor, payoutFeeMinor: quote.payoutFeeMinor,
    surchargeMinor: quote.surchargeMinor, scheduleVersion: quote.scheduleVersion,
    feeSource: quote.source, checkoutUrl: null, checkoutDescription: description,
    checkoutSuccessUrl: successUrl, checkoutCancelUrl: cancelUrl,
  };

  let id;
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = get('SELECT * FROM invoices WHERE id = ? AND school_id = ?', invoice.id, schoolId);
    if (!current || current.status === 'annulee' || data.amountMinor > Number(current.net_minor) - Number(current.paid_minor)) {
      throw conflict('Le solde de la facture a changé. Actualisez avant de payer.');
    }
    const pending = get("SELECT id FROM payment_intents WHERE invoice_id = ? AND school_id = ? AND status = 'en_attente'", invoice.id, schoolId);
    if (pending) throw conflict('Un paiement est déjà en attente pour cette facture. Vérifiez ou reprenez sa session avant de recommencer.');
    id = storeIntent({ schoolId, invoiceId: invoice.id, studentId: invoice.student_id,
      provider, msisdn: null, amountMinor: quote.totalMinor, currency: invoice.currency,
      reference, status: 'en_attente', externalRef: null, payload: intentPayload });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const result = await requestPayment({
    provider, amountMinor: quote.totalMinor, currency: invoice.currency, reference,
    description, country: target.country, operator: data.operator, successUrl, cancelUrl,
  });
  const uncertain = result.uncertain === true;
  if (result.status === 'echec' && !uncertain) {
    const failedPayload = { ...intentPayload, mode: result.mode, providerMessage: result.message };
    run("UPDATE payment_intents SET status = 'echec', payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
      JSON.stringify(failedPayload).slice(0, 4000), now(), id);
    recordAudit({ req, action: 'paiement.parent_checkout', entity: 'payment_intent', entityId: id,
      after: { reference, facture: invoice.reference, principalMinor: quote.principalMinor,
        totalMinor: quote.totalMinor, operator: quote.operator, ok: false } });
    throw badRequest(result.message || 'Monerails ne peut pas créer la page de paiement.');
  }

  const checkoutUrl = publicMonerailsCheckoutUrl(result.checkoutUrl);
  const storedPayload = {
    ...intentPayload, mode: result.mode, checkoutUrl,
    uncertain, providerMessage: result.status === 'echec' ? result.message : null,
  };
  run("UPDATE payment_intents SET external_ref = COALESCE(?, external_ref), payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'",
    result.externalRef ?? null, JSON.stringify(storedPayload).slice(0, 4000), now(), id);
  const sessionStatus = String(result.session?.status ?? '').toLowerCase();
  const alreadyPaid = ['complete', 'completed', 'succeeded', 'paid', 'successful'].includes(sessionStatus);
  const confirmation = alreadyPaid ? await confirmIntent(intentById(id), req, result.session) : null;
  recordAudit({ req, action: 'paiement.parent_checkout', entity: 'payment_intent', entityId: id,
    after: { reference, facture: invoice.reference, principalMinor: quote.principalMinor,
      totalMinor: quote.totalMinor, operator: quote.operator, ok: !uncertain,
      uncertain, hostedUrlVerified: Boolean(checkoutUrl), state: confirmation ? 'paye' : 'en_attente' } });
  res.status(uncertain ? 202 : 201).json({ intent: {
    reference, status: confirmation ? 'paye' : 'en_attente', checkoutUrl: confirmation ? null : checkoutUrl,
    message: confirmation ? 'Paiement confirmé par Monerails; le solde de la facture a été mis à jour.'
      : checkoutUrl ? 'La page sécurisée Monerails est prête. Autorisez le paiement sur cette page.'
        : 'La session est en cours de rapprochement auprès de Monerails. Reprenez-la depuis l’historique avant toute nouvelle tentative.',
    quote, ...(confirmation ? { invoice: confirmation.invoice } : {}),
  } });
}));

// Disponibilité OPT Gateway pour le parent (affichage du panneau de paiement).
router.get('/optgateway-availability', asyncHandler(async (req, res) => {
  if (req.user.role !== 'parent') throw forbidden();
  const schoolId = schoolOf(req);
  const tenant = get('SELECT * FROM tenants WHERE id = ?', schoolId);
  const open = Boolean(settingsOf(schoolId).onlineCollection)
    && tenantFeatureEnabled(schoolId, 'paiements_famille_en_ligne') && Boolean(onlineCountry(tenant?.country_code));
  const availability = optgatewayAvailability(tenant);
  // Taux CDF/USD de la plateforme (affichage des montants en USD pour les familles).
  const rate = cdfPerUsdRate();
  res.json({ available: open && availability.available, methods: open ? availability.methods : {},
    rate: rate ? { cdfPerUsd: rate.cdfPerUsd, setAt: rate.setAt } : null });
}));

// Compatibilité : collecte Mobile Money directe pour les demandes existantes,
// avec approbation sur téléphone ou code OTP selon la réponse Monerails.
// OPT Gateway (paiement direct) : mobile money ou carte, même contrôles que Monerails.
router.post('/invoices/:id/optgateway-payment', asyncHandler(async (req, res) => {
  if (req.user.role !== 'parent') throw forbidden();
  const data = parseBody(z.object({
    method: z.enum(['mobile_money', 'card']),
    msisdn: z.string().trim().max(30).optional(),
    amountMinor: z.number().int().min(1).max(1_000_000_000),
  }), req.body);
  const schoolId = schoolOf(req);
  const guard = parentScope(req.user, 's');
  const invoice = get(`SELECT i.* FROM invoices i JOIN students s ON s.id = i.student_id
    WHERE i.id = ? AND i.school_id = ? AND ${guard.sql}`, req.params.id, schoolId, ...guard.params);
  if (!invoice) throw notFound('Facture introuvable.');
  const balance = Math.max(0, Number(invoice.net_minor) - Number(invoice.paid_minor));
  if (!balance || invoice.status === 'annulee') throw conflict('Cette facture ne peut pas être réglée.');
  if (data.amountMinor > balance) throw badRequest('Le montant dépasse le solde de la facture.');
  if (!settingsOf(schoolId).onlineCollection || !tenantFeatureEnabled(schoolId, 'paiements_famille_en_ligne')) {
    throw badRequest('Le paiement en ligne des frais scolaires est désactivé pour cet établissement.');
  }
  const tenant = get('SELECT * FROM tenants WHERE id = ?', schoolId);
  if (!onlineCountry(tenant?.country_code)) throw badRequest('Le pays de l’établissement doit être renseigné avant le paiement en ligne.');
  if (data.method === 'mobile_money' && !data.msisdn) throw badRequest('Numéro Mobile Money requis (format international, ex. +242 06 …).');
  const appUrl = publicAppUrl();
  const result = await startOptgatewayInvoicePayment({
    schoolId, tenant, invoice, amountMinor: data.amountMinor, method: data.method,
    phone: data.msisdn ?? null,
    returnUrlFor: (reference) => `${appUrl}/app/paiements?paiement=reussi&ref=${encodeURIComponent(reference)}`,
    description: `${invoice.reference} · frais scolaires`,
  });
  recordAudit({ req, action: 'paiement.optgateway_cree', entity: 'payment_intent', entityId: result.intentId,
    after: { reference: result.reference, facture: invoice.reference, moyen: data.method, montantMinor: data.amountMinor } });
  res.status(201).json({ intent: {
    reference: result.reference, status: result.status, method: result.method, nextAction: result.nextAction,
  } });
}));

// Rafraîchit un paiement OPT Gateway : relecture chez le fournisseur (utile au retour de carte).
router.post('/optgateway-payments/:reference/refresh', asyncHandler(async (req, res) => {
  if (req.user.role !== 'parent') throw forbidden();
  const schoolId = schoolOf(req);
  const guard = parentScope(req.user, 's');
  const intent = get(`SELECT pi.* FROM payment_intents pi JOIN invoices i ON i.id = pi.invoice_id
    JOIN students s ON s.id = i.student_id
    WHERE pi.provider = 'optgateway' AND pi.reference = ? AND pi.school_id = ? AND ${guard.sql}`,
  req.params.reference, schoolId, ...guard.params);
  if (!intent) throw notFound('Paiement introuvable.');
  const result = await refreshOptgatewayIntent(intent);
  res.json({ intent: { reference: intent.reference, status: result.status, providerStatus: result.providerStatus ?? null } });
}));

router.post('/invoices/:id/checkout', asyncHandler(async (req, res) => {
  if (req.user.role !== 'parent') throw forbidden();
  const data = parseBody(z.object({
    msisdn: z.string().trim().min(6, 'Numéro Mobile Money requis.').max(30),
    operator: z.string().trim().min(2).max(32),
    amountMinor: z.number().int().min(1).max(1_000_000_000),
  }), req.body);
  const schoolId = schoolOf(req);
  const guard = parentScope(req.user, 's');
  const invoice = get(`SELECT i.* FROM invoices i JOIN students s ON s.id = i.student_id
    WHERE i.id = ? AND i.school_id = ? AND ${guard.sql}`, req.params.id, schoolId, ...guard.params);
  if (!invoice) throw notFound('Facture introuvable.');
  const balance = Math.max(0, Number(invoice.net_minor) - Number(invoice.paid_minor));
  if (!balance || invoice.status === 'annulee') throw conflict('Cette facture ne peut pas être réglée.');
  if (data.amountMinor > balance) throw badRequest('Le montant dépasse le solde de la facture.');
  if (!settingsOf(schoolId).onlineCollection || !tenantFeatureEnabled(schoolId, 'paiements_famille_en_ligne')) throw badRequest("Le paiement en ligne des frais scolaires est désactivé pour cet établissement.");
  const tenant = get('SELECT * FROM tenants WHERE id = ?', schoolId);
  if (!onlineCountry(tenant?.country_code)) throw badRequest('Le pays de l’établissement doit être renseigné avant le paiement en ligne.');
  const target = collectionTarget(tenant);
  if (!target.ok) throw badRequest(target.reason);
  if (target.provider.adapter !== 'monerails') throw badRequest('Pour la RDC, les encaissements en ligne passent par OPT Gateway : utilisez le paiement OPT Gateway.');
  const phone = parseMobileMoneyPhone(data.msisdn, target.country);
  if (!phone) throw badRequest(target.country === 'CG'
    ? 'Numéro Mobile Money invalide. Au Congo-Brazzaville, conservez le 0 national après +242 (par exemple +242 06 …).'
    : 'Numéro Mobile Money invalide. Saisissez un numéro international (+ indicatif pays) ou un numéro local de l’établissement.');
  if (phone.country.code !== target.country) {
    throw badRequest(`Le numéro correspond à ${phone.country.name} (${phone.country.currency}), tandis que l’établissement encaisse en ${invoice.currency} depuis ${onlineCountry(target.country)?.name ?? target.country}. L’estimation de conversion est indicative et ne change pas le montant débité. Pour ce paiement, utilisez un numéro Mobile Money du pays de l’établissement ou un autre moyen de règlement.`);
  }
  const provider = target.provider.adapter;
  const providerConfig = providerPublic(provider);
  if (!providerConfig?.configured) throw badRequest('La clé API Monerails n’est pas configurée.');
  if (!providerConfig.webhook) throw badRequest('Le secret du webhook Monerails n’est pas configuré : aucun paiement ne pourra être confirmé.');
  const quote = familyPaymentQuote({
    principalMinor: data.amountMinor, country: target.country, currency: invoice.currency, operator: data.operator,
  });
  if (!quote) throw badRequest(`Aucun tarif Monerails vérifié pour ${target.country || 'ce pays'} / ${data.operator}.`);

  const intentPayload = {
    paymentFlow: 'collection', mode: 'direct', status: 'creating',
    feeModel: 'monerails-public-v1', principalMinor: quote.principalMinor,
    operator: quote.operator, country: quote.country, payerCountry: phone.country.code,
    collectionBps: quote.collectionBps, payoutBps: quote.payoutBps,
    collectionFeeMinor: quote.collectionFeeMinor, payoutFeeMinor: quote.payoutFeeMinor,
    surchargeMinor: quote.surchargeMinor, scheduleVersion: quote.scheduleVersion,
    feeSource: quote.source, collectionStatus: 'creating', nextAction: null,
  };
  // Réserver l'intention avant tout appel réseau : un double clic ne peut pas
  // démarrer deux collectes et une réponse réseau perdue reste rapprochable.
  let id;
  let reference;
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = get('SELECT * FROM invoices WHERE id = ? AND school_id = ?', invoice.id, schoolId);
    if (!current || current.status === 'annulee' || data.amountMinor > Number(current.net_minor) - Number(current.paid_minor)) {
      throw conflict('Le solde de la facture a changé. Actualisez avant de payer.');
    }
    const pending = get("SELECT id FROM payment_intents WHERE invoice_id = ? AND school_id = ? AND status = 'en_attente'", invoice.id, schoolId);
    if (pending) throw conflict('Un paiement est déjà en attente pour cette facture. Vérifiez son statut avant de recommencer.');
    reference = intentReference();
    id = storeIntent({ schoolId, invoiceId: invoice.id, studentId: invoice.student_id,
      provider, msisdn: phone.msisdn, amountMinor: quote.totalMinor, currency: invoice.currency, reference,
      status: 'en_attente', externalRef: null, payload: intentPayload });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const result = await requestMonerailsCollection({
    amountMinor: quote.totalMinor, currency: invoice.currency, reference,
    description: `${invoice.reference} · frais ${quote.principalMinor} + réseau ${quote.surchargeMinor} ${invoice.currency}`,
    country: target.country, operator: data.operator, phone: phone.msisdn,
    customerName: req.user.name || 'Parent School Net',
  });
  if (!result.ok) {
    const uncertain = result.uncertain === true;
    const failedPayload = {
      ...intentPayload, collectionStatus: uncertain ? 'creating' : 'failed',
      providerMessage: result.error, providerErrorCode: result.code ?? null,
    };
    run(`UPDATE payment_intents SET external_ref = COALESCE(?, external_ref), status = ?,
         payload = ?, updated_at = ? WHERE id = ? AND status = 'en_attente'`,
    result.externalRef ?? null, uncertain ? 'en_attente' : 'echec',
    JSON.stringify(failedPayload).slice(0, 4000), now(), id);
    recordAudit({ req, action: 'paiement.parent_demande', entity: 'payment_intent', entityId: id,
      after: { reference, facture: invoice.reference, principalMinor: quote.principalMinor,
        totalMinor: quote.totalMinor, operator: quote.operator, ok: false, uncertain,
        providerCode: result.code ?? null } });
    if (uncertain) {
      throw Object.assign(new Error(`Résultat incertain (${reference}). Vérifiez l’historique avant toute nouvelle tentative.`), { status: 502 });
    }
    throw badRequest(result.error || 'Monerails ne peut pas démarrer cette collecte.');
  }

  const state = storeCollectionState(id, intentPayload, result.collection);
  let confirmed = null;
  if (state.collectionStatus === 'succeeded') {
    confirmed = await confirmIntent(intentById(id), req, result.collection);
  }
  const failureMessage = ['failed', 'expired', 'canceled', 'cancelled'].includes(state.collectionStatus)
    ? (result.collection.failure_message || 'Monerails a refusé la collecte. Vérifiez le numéro et réessayez.')
    : null;
  recordAudit({ req, action: 'paiement.parent_demande', entity: 'payment_intent', entityId: id,
    after: { reference, facture: invoice.reference, principalMinor: quote.principalMinor,
      totalMinor: quote.totalMinor, surchargeMinor: quote.surchargeMinor,
      operator: quote.operator, providerStatus: state.collectionStatus } });
  res.status(201).json({ intent: {
    reference, status: confirmed ? 'paye' : state.intentStatus, collectionStatus: state.collectionStatus,
    nextAction: state.nextAction,
    message: failureMessage || state.nextAction?.message || (state.collectionStatus === 'succeeded'
      ? 'Paiement confirmé par Monerails; le solde de la facture a été mis à jour.'
      : 'Demande envoyée à Monerails. Confirmez-la sur votre téléphone puis vérifiez son statut.'),
    quote, ...(confirmed ? { invoice: confirmed.invoice } : {}),
  } });
}));

router.post('/momo/intents', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const data = parseBody(z.object({
    invoiceId: z.string().min(1, 'Facture requise.'),
    provider: z.literal('monerails'),
    msisdn: z.string().trim().min(6, 'Numéro invalide.').max(30).nullable().optional(),
    operator: z.string().trim().min(2).max(32),
    amountMinor: z.coerce.number().int().min(1).optional(),
  }), req.body);
  const schoolId = schoolOf(req);
  const invoice = get('SELECT * FROM invoices WHERE id = ? AND school_id = ?', data.invoiceId, schoolId);
  if (!invoice) throw notFound('Facture introuvable.');
  const balance = Math.max(0, Number(invoice.net_minor) - Number(invoice.paid_minor));
  if (balance <= 0) throw conflict('Cette facture est déjà soldée.');
  const principalMinor = data.amountMinor ?? balance;
  if (principalMinor > balance) throw badRequest('Le montant dépasse le solde de la facture.');
  if (!settingsOf(schoolId).onlineCollection || !tenantFeatureEnabled(schoolId, 'paiements_famille_en_ligne')) throw badRequest("Le paiement en ligne des frais scolaires est désactivé pour cet établissement.");
  const tenant = get('SELECT * FROM tenants WHERE id = ?', schoolId);
  if (!onlineCountry(tenant?.country_code)) throw badRequest('Le pays de l’établissement doit être renseigné avant le paiement en ligne.');
  const providerConfig = providerPublic(data.provider);
  const target = collectionTarget(tenant);
  if (!countryOnline(tenant?.country_code)) throw badRequest(target.reason);
  if (providerConfig?.configured) {
    if (!target.ok) throw badRequest(target.reason);
    if (target.provider.adapter !== data.provider) throw badRequest(target.provider.adapter === 'optgateway' ? 'Pour la RDC, les encaissements en ligne passent par OPT Gateway : utilisez le paiement OPT Gateway.' : 'Monerails est le seul prestataire en ligne autorisé.');
    if (!providerConfig.webhook) throw badRequest('Le secret complet du webhook signé (whsec_…) doit être configuré avant le paiement.');
  } else if (process.env.NODE_ENV === 'production') {
    throw badRequest('La clé API Monerails est absente : aucun paiement réel ne peut être créé.');
  }
  const quote = familyPaymentQuote({
    principalMinor, country: tenant.country_code, currency: invoice.currency, operator: data.operator,
  });
  if (!quote) throw badRequest(`Aucun tarif Monerails vérifié pour ${tenant?.country_code ?? 'ce pays'} / ${data.operator}.`);

  const reference = intentReference();
  const payload = {
    feeModel: 'monerails-public-v1', principalMinor: quote.principalMinor,
    operator: quote.operator, country: quote.country,
    collectionBps: quote.collectionBps, payoutBps: quote.payoutBps,
    collectionFeeMinor: quote.collectionFeeMinor, payoutFeeMinor: quote.payoutFeeMinor,
    surchargeMinor: quote.surchargeMinor, scheduleVersion: quote.scheduleVersion, feeSource: quote.source,
    mode: 'initialisation', message: 'Préparation de la session Monerails', checkoutUrl: null,
  };
  let id;
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = get('SELECT * FROM invoices WHERE id = ? AND school_id = ?', invoice.id, schoolId);
    if (!current || current.status === 'annulee' || principalMinor > Number(current.net_minor) - Number(current.paid_minor)) {
      throw conflict('Le solde de la facture a changé. Actualisez avant de payer.');
    }
    const pending = get("SELECT id FROM payment_intents WHERE invoice_id = ? AND school_id = ? AND status = 'en_attente'", invoice.id, schoolId);
    if (pending) throw conflict('Un paiement est déjà en attente pour cette facture. Contactez la famille avant de créer une autre session.');
    id = storeIntent({
      schoolId, invoiceId: invoice.id, studentId: invoice.student_id, provider: data.provider,
      msisdn: data.msisdn ?? null, amountMinor: quote.totalMinor, currency: invoice.currency,
      reference, status: 'en_attente', externalRef: null, payload,
    });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  const result = await requestPayment({
    provider: data.provider, msisdn: data.msisdn, amountMinor: quote.totalMinor,
    currency: invoice.currency, reference, country: target.country, operator: data.operator,
    description: `${invoice.reference} · principal ${quote.principalMinor} + réseau ${quote.surchargeMinor} ${invoice.currency}`,
  });
  const intentStatus = result.status === 'echec' && result.uncertain ? 'en_attente' : result.status;
  const intentPayload = {
    ...payload, mode: result.mode, message: result.message, checkoutUrl: result.checkoutUrl ?? null,
    uncertain: result.uncertain === true,
  };
  run('UPDATE payment_intents SET status = ?, external_ref = ?, payload = ?, updated_at = ? WHERE id = ? AND status = \'en_attente\'',
    intentStatus, result.externalRef ?? null, JSON.stringify(intentPayload).slice(0, 4000), now(), id);

  recordAudit({
    req, action: 'paiement.momo_demande', entity: 'payment_intent', entityId: id,
    after: { reference, facture: invoice.reference, prestataire: data.provider,
      principalMinor: quote.principalMinor, totalMinor: quote.totalMinor, operator: quote.operator, mode: result.mode },
  });
  if (intentStatus === 'echec') throw badRequest(result.message || 'Monerails a refusé la création de la session.');

  res.status(201).json({
    intent: {
      id, reference, provider: data.provider, msisdn: data.msisdn ?? null,
      amountMinor: quote.totalMinor, principalMinor: quote.principalMinor,
      amount: fromMinor(quote.totalMinor, invoice.currency), currency: invoice.currency,
      operator: quote.operator, surchargeMinor: quote.surchargeMinor,
      status: intentStatus, externalRef: result.externalRef, mode: result.mode, message: result.message,
      quote,
      // Monerails : URL de la page de paiement hébergée, à ouvrir sur le téléphone.
      checkoutUrl: result.checkoutUrl ?? null,
    },
  });
}));

/** Simulation locale Monerails ; une intention d'un ancien fournisseur ne peut pas être confirmée ici. */
router.post('/momo/intents/:id/simulate', asyncHandler(async (req, res) => {
  requireFinanceManager(req);
  const schoolId = schoolOf(req);
  const intent = get('SELECT * FROM payment_intents WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!intent) throw notFound('Intention introuvable.');
  if (intent.status !== 'en_attente') throw conflict('Cette intention n’est plus en attente.');
  if (intent.provider !== 'monerails') {
    throw conflict('Cette ancienne intention utilise un prestataire retiré. Rapprochez le paiement manuellement.');
  }
  const config = providerPublic(intent.provider);
  if (config?.configured && process.env.MONERAILS_ALLOW_SIMULATE !== '1') {
    throw forbidden('Monerails est configuré : la confirmation doit venir de son webhook signé.');
  }
  const result = await confirmIntent(intent, req);
  res.json(result);
}));

/** Confirmation commune (webhook ou simulation) : encaisse et génère le reçu. */
export async function confirmIntent(intent, req = null, payload = null) {
  let result;
  let current;
  let principalMinor;
  db.exec('BEGIN IMMEDIATE');
  try {
    current = get('SELECT * FROM payment_intents WHERE id = ?', intent.id);
    if (!current) throw notFound('Intention introuvable.');
    if (!current.invoice_id) throw conflict('Intention sans facture : rapprochement impossible.');
    let storedPayload = {};
    try { storedPayload = JSON.parse(current.payload || '{}'); } catch { /* format ancien */ }
    const providerFee = Number(payload?.payment?.fee ?? payload?.fee);
    const feeKnown = Number.isSafeInteger(providerFee) && providerFee >= 0;
    const reportedNet = Number(payload?.net ?? payload?.payment?.net);
    const collectionNetMinor = Number.isSafeInteger(reportedNet) && reportedNet >= 0
      ? reportedNet
      : feeKnown ? Math.max(0, Number(current.amount_minor) - providerFee) : null;
    if (current.status === 'paye') {
      if (feeKnown || collectionNetMinor !== null) {
        const expectedPayoutFeeMinor = Number(storedPayload.payoutFeeMinor) || 0;
        const principalMinor = Number(storedPayload.principalMinor) || Number(current.amount_minor) || 0;
        storedPayload.providerFee = {
          ...(storedPayload.providerFee ?? {}),
          collectionFeeMinor: feeKnown ? providerFee : storedPayload.providerFee?.collectionFeeMinor ?? null,
          collectionNetMinor,
          feeConfirmed: feeKnown || storedPayload.providerFee?.feeConfirmed === true,
          payoutFeeCoverageShortfallMinor: collectionNetMinor === null ? null
            : Math.max(0, principalMinor + expectedPayoutFeeMinor - collectionNetMinor),
          payoutFeeReserveMinor: expectedPayoutFeeMinor,
          confirmedAt: now(),
        };
        run('UPDATE payment_intents SET payload = ?, updated_at = ? WHERE id = ?',
          JSON.stringify(storedPayload).slice(0, 4000), now(), current.id);
      }
      db.exec('COMMIT');
      return { ok: true, alreadyConfirmed: true, intentId: current.id };
    }
    principalMinor = Number.isSafeInteger(Number(storedPayload.principalMinor))
      && Number(storedPayload.principalMinor) > 0
      ? Number(storedPayload.principalMinor)
      : Number(current.amount_minor) || 0;
    const expectedPayoutFeeMinor = Number(storedPayload.payoutFeeMinor) || 0;
    const payoutFeeCoverageShortfallMinor = feeKnown
      ? Math.max(0, principalMinor + expectedPayoutFeeMinor - collectionNetMinor)
      : null;
    result = registerPayment({ schoolId: current.school_id, invoiceId: current.invoice_id,
      amountMinor: principalMinor, method: storedPayload.methodLabel || 'Mobile Money',
      providerRef: current.external_ref ?? null, note: `Mobile Money ${current.provider} — ${current.reference}` });
    const confirmation = {
      ...storedPayload,
      providerFee: {
        collectionFeeMinor: feeKnown ? providerFee : null,
        collectionNetMinor,
        feeConfirmed: feeKnown,
        payoutFeeCoverageShortfallMinor,
        payoutFeeReserveMinor: expectedPayoutFeeMinor,
        confirmedAt: now(),
      },
      providerObject: payload ? {
        id: payload.id ?? null, status: payload.status ?? null,
        amount: payload.amount ?? null, currency: payload.currency ?? null,
        payment: payload.payment ? { collection: payload.payment.collection ?? null,
          fee: payload.payment.fee ?? null, amount: payload.payment.amount ?? null,
          net: payload.payment.net ?? null } : null,
        fee: payload.fee ?? null, net: payload.net ?? null,
      } : null,
    };
    run("UPDATE payment_intents SET status = 'paye', confirmed_at = ?, updated_at = ?, payload = ? WHERE id = ?",
      now(), now(), JSON.stringify(confirmation).slice(0, 4000), current.id);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }

  if (req) {
    recordAudit({
      req, action: 'paiement.momo_confirme', entity: 'payment_intent', entityId: intent.id,
      before: { statut: 'en_attente' },
      after: { statut: 'paye', recu: result.receipt.number, montantMinor: intent.amount_minor },
    });
  }

  deferConfirmedFeePayment({
    tenantId: current.school_id, reference: result.receipt.number ?? current.reference,
    amount: fromMinor(principalMinor, current.currency), currency: current.currency,
    source: 'paiement Mobile Money confirmé', response: req?.res ?? null,
  });

  const confirmedInvoice = invoicePublic(result.invoice);
  const feeLabel = confirmedInvoice.itemLabel || confirmedInvoice.planName || "les frais de l'établissement";
  const surchargeMinor = Math.max(0, Number(current.amount_minor) - principalMinor);
  await notifyGuardian(confirmedInvoice.studentId, {
    kind: 'paiement',
    title: `Paiement reçu — ${result.receipt.number}`,
    body: `${formatMinor(principalMinor, current.currency)} reçus pour ${feeLabel} (facture ${confirmedInvoice.reference}). Solde restant : ${formatMinor(confirmedInvoice.balanceMinor, current.currency)}.`,
    sms: `School Net Academy : paiement de ${formatMinor(principalMinor, current.currency)} reçu (${feeLabel}). Reçu ${result.receipt.number}.`,
    link: `/app/paiements?recu=${encodeURIComponent(result.receipt.number)}`,
    receipt: {
      number: result.receipt.number, invoiceReference: confirmedInvoice.reference,
      amount: formatMinor(principalMinor, current.currency),
      fee: surchargeMinor ? formatMinor(surchargeMinor, current.currency) : null,
      total: formatMinor(principalMinor + surchargeMinor, current.currency),
      method: 'Mobile Money', paidAt: result.receipt.issuedAt,
    },
  }).catch(() => null);

  return { ok: true, intentId: intent.id, receipt: result.receipt, invoice: confirmedInvoice };
}

export const confirmIntentById = (id) => get('SELECT * FROM payment_intents WHERE id = ?', id);

export default router;
