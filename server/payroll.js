import crypto from 'node:crypto';
import { all, db, get, now, run, uid } from './db.js';
import { badRequest, conflict, notFound } from './helpers.js';
import { staffRoleLabel } from './roles.js';
import { decimalsOf } from './money.js';
import { feeOperatorFor, feeOperatorsFor, monerailsPayoutFeeMinor } from './monerailsFees.js';
import { parseMobileMoneyPhone } from './countries.js';
import { withdrawalPolicy } from './paymentNetwork.js';
import { monerailsConfig, findMonerailsPayoutByReference, retrieveMonerailsPayout } from './momo.js';
import { requestWithdrawal, walletOf, syncMonerailsPayout } from './wallet.js';

const MAX_RUN_ITEMS = 30;
const EMPLOYEE_ROLES = ['admin', 'staff', 'teacher'];
const TERMINAL_ITEM_STATUSES = new Set(['paid', 'failed', 'cancelled']);

function payrollEncryptionKey() {
  const secret = String(process.env.SESSION_SECRET
    || (process.env.NODE_ENV === 'production' ? '' : 'school-net-academy-stateless-secret')).trim();
  if (!secret) throw new Error('SESSION_SECRET manquant : impossible de protéger les coordonnées de paie.');
  return Buffer.from(crypto.hkdfSync(
    'sha256', Buffer.from(secret), Buffer.from('school-net-academy'),
    Buffer.from('payroll-destination-v1'), 32,
  ));
}

function payrollAad(schoolId, rowId, field) {
  return Buffer.from(JSON.stringify(['school-payroll-v1', String(schoolId), String(rowId), String(field)]));
}

function encryptDestination(value, { schoolId, rowId, field }) {
  const plaintext = String(value ?? '').trim();
  if (!plaintext) return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', payrollEncryptionKey(), iv);
  cipher.setAAD(payrollAad(schoolId, rowId, field));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64url')}:${cipher.getAuthTag().toString('base64url')}:${ciphertext.toString('base64url')}`;
}

function decryptDestination(envelope, { schoolId, rowId, field }) {
  const [version, ivText, tagText, ciphertextText] = String(envelope ?? '').split(':');
  if (version !== 'v1' || !ivText || !tagText || !ciphertextText) {
    throw new Error('Coordonnée de paie chiffrée invalide.');
  }
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm', payrollEncryptionKey(), Buffer.from(ivText, 'base64url'),
  );
  decipher.setAAD(payrollAad(schoolId, rowId, field));
  decipher.setAuthTag(Buffer.from(tagText, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextText, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

function lastFourHint(value) {
  const clean = String(value ?? '').replace(/\s/g, '');
  if (!clean) return null;
  return `•••• ${clean.slice(-4)}`;
}

function tenantOf(schoolId) {
  const tenant = get('SELECT id, name, country_code, currency FROM tenants WHERE id = ?', schoolId);
  if (!tenant) throw notFound('Établissement introuvable.');
  return tenant;
}

/**
 * Équipe payable : comptes d'équipe actifs, plus anciennes fiches enseignant
 * actives restées sans compte. Parents, élèves et agents plateforme ne sont
 * jamais inclus.
 */
function employeeRows(schoolId) {
  const accountRows = all(`
    SELECT u.id AS user_id, u.email, u.name AS employee_name, u.role AS account_role,
           u.staff_role, u.title, u.status AS account_status
      FROM users u
     WHERE u.tenant_id = ? AND u.platform_role IS NULL AND u.deleted_at IS NULL
       AND u.role IN ('admin','staff','teacher') AND COALESCE(u.status,'actif') = 'actif'
     ORDER BY CASE u.role WHEN 'admin' THEN 0 WHEN 'teacher' THEN 1 ELSE 2 END,
              u.name COLLATE NOCASE, u.id`,
  schoolId);
  const accounts = accountRows.map((row) => {
    const teacher = get(`SELECT id,status,employee_number,salary_minor,bank_name,bank_account
      FROM teachers WHERE school_id=?
        AND (user_id=? OR (user_id IS NULL AND lower(trim(email))=lower(trim(?))))
      ORDER BY CASE WHEN user_id=? THEN 0 ELSE 1 END,created_at,id LIMIT 1`,
    schoolId, row.user_id, row.email, row.user_id);
    return {
      ...row,
      teacher_id: teacher?.id ?? null,
      teacher_status: teacher?.status ?? null,
      employee_number: teacher?.employee_number ?? null,
      salary_minor: teacher?.salary_minor ?? null,
      bank_name: teacher?.bank_name ?? null,
      bank_account: teacher?.bank_account ?? null,
    };
  }).filter((row) => !row.teacher_id || row.teacher_status === 'actif');
  const unlinkedTeachers = all(`
    SELECT NULL AS user_id, t.first_name || ' ' || t.last_name AS employee_name,
           'teacher' AS account_role, 'enseignant' AS staff_role, 'Enseignant' AS title,
           'actif' AS account_status, t.id AS teacher_id, t.status AS teacher_status,
           t.employee_number, t.salary_minor, t.bank_name, t.bank_account
      FROM teachers t
     WHERE t.school_id = ? AND t.status = 'actif'
       AND NOT EXISTS (
         SELECT 1 FROM users u
          WHERE (u.id = t.user_id OR lower(trim(u.email)) = lower(trim(t.email)))
            AND u.tenant_id = t.school_id AND u.platform_role IS NULL AND u.deleted_at IS NULL
            AND u.role IN ('admin','staff','teacher') AND COALESCE(u.status,'actif') = 'actif'
       )
     ORDER BY t.last_name COLLATE NOCASE, t.first_name COLLATE NOCASE, t.id`,
  schoolId);

  return [
    ...accounts.map((row) => ({
      ...row,
      employee_key: `user:${row.user_id}`,
      employee_role: staffRoleLabel(row.staff_role)
        ?? (row.account_role === 'admin' ? 'Direction' : row.account_role === 'teacher' ? 'Enseignant' : row.title || 'Personnel'),
    })),
    ...unlinkedTeachers.map((row) => ({
      ...row,
      employee_key: `teacher:${row.teacher_id}`,
      employee_role: 'Enseignant',
    })),
  ];
}

function employeeByKey(schoolId, employeeKey) {
  return employeeRows(schoolId).find((row) => row.employee_key === employeeKey) ?? null;
}

function profileFor(schoolId, employeeKey) {
  return get('SELECT * FROM payroll_profiles WHERE school_id = ? AND employee_key = ?', schoolId, employeeKey);
}

function publicEmployee(schoolId, employee, tenant) {
  const profile = profileFor(schoolId, employee.employee_key);
  let mobilePhone = null;
  let bankAccount = profile ? null : employee.bank_account ?? null;
  if (profile?.mobile_money_phone_encrypted) {
    try {
      mobilePhone = decryptDestination(profile.mobile_money_phone_encrypted, {
        schoolId, rowId: profile.id, field: 'mobile_money_phone',
      });
    } catch { /* une ancienne clé de session impose de ressaisir le numéro */ }
  }
  if (profile?.bank_account_encrypted) {
    try {
      bankAccount = decryptDestination(profile.bank_account_encrypted, {
        schoolId, rowId: profile.id, field: 'bank_account',
      });
    } catch { bankAccount = null; }
  }
  return {
    employeeKey: employee.employee_key,
    userId: employee.user_id ?? null,
    teacherId: employee.teacher_id ?? null,
    name: employee.employee_name,
    role: employee.employee_role,
    accountRole: employee.account_role,
    employeeNumber: employee.employee_number ?? null,
    baseAmountMinor: Number(profile?.base_amount_minor ?? employee.salary_minor) || 0,
    currency: profile?.currency ?? tenant.currency,
    mobileMoneyOperator: profile?.mobile_money_operator ?? null,
    mobileMoneyConfigured: Boolean(mobilePhone && profile?.mobile_money_operator),
    mobileMoneyPhoneHint: lastFourHint(mobilePhone),
    bankName: (profile ? profile.bank_name : employee.bank_name) ?? null,
    bankConfigured: Boolean(bankAccount),
    bankAccountHint: lastFourHint(bankAccount),
  };
}

export function payrollTeamOf(schoolId) {
  const tenant = tenantOf(schoolId);
  const options = feeOperatorsFor(tenant.country_code, tenant.currency);
  const wallet = walletOf(schoolId, options[0]?.code ?? null);
  const config = monerailsConfig();
  return {
    employees: employeeRows(schoolId).map((employee) => publicEmployee(schoolId, employee, tenant)),
    currency: String(tenant.currency ?? 'XAF').toUpperCase(),
    decimals: decimalsOf(tenant.currency),
    operators: options.map((item) => ({
      code: item.code, label: item.label, payoutBps: item.payoutBps, source: item.source,
    })),
    wallet: {
      availableMinor: wallet.availableMinor,
      providerFundsAvailableMinor: wallet.providerFundsAvailableMinor,
      currency: wallet.currency,
      unreconciledMinor: wallet.unreconciledMinor,
    },
    monerailsConfigured: Boolean(config.apiKey && config.webhookSecret),
  };
}

export function savePayrollProfile({ schoolId, employeeKey, input, userId }) {
  const tenant = tenantOf(schoolId);
  const employee = employeeByKey(schoolId, employeeKey);
  if (!employee) throw notFound('Membre du personnel actif introuvable dans cet établissement.');
  const existing = profileFor(schoolId, employeeKey);
  const id = existing?.id ?? uid('ppr');
  const ts = now();

  const amount = Number(input.baseAmountMinor);
  if (!Number.isSafeInteger(amount) || amount < 0 || amount > 1_000_000_000) {
    throw badRequest('Le montant de référence de paie est invalide.');
  }
  const operator = input.mobileMoneyOperator === undefined
    ? existing?.mobile_money_operator ?? null
    : input.mobileMoneyOperator == null ? null : String(input.mobileMoneyOperator).trim().toUpperCase();
  if (operator && !feeOperatorFor(tenant.country_code, tenant.currency, operator)) {
    throw badRequest('Opérateur Mobile Money non tarifé pour le pays et la devise de l’établissement.');
  }

  const phoneEncrypted = input.mobileMoneyPhone === undefined
    ? existing?.mobile_money_phone_encrypted ?? null
    : input.mobileMoneyPhone == null || !String(input.mobileMoneyPhone).trim() ? null
      : encryptDestination(input.mobileMoneyPhone, { schoolId, rowId: id, field: 'mobile_money_phone' });
  const bankEncrypted = input.bankAccount === undefined
    ? existing ? existing.bank_account_encrypted ?? null
      : employee.bank_account ? encryptDestination(employee.bank_account, { schoolId, rowId: id, field: 'bank_account' }) : null
    : input.bankAccount == null || !String(input.bankAccount).trim() ? null
      : encryptDestination(input.bankAccount, { schoolId, rowId: id, field: 'bank_account' });
  const bankName = input.bankName === undefined
    ? existing?.bank_name ?? employee.bank_name ?? null
    : input.bankName == null || !String(input.bankName).trim() ? null : String(input.bankName).trim();

  run(`INSERT INTO payroll_profiles
      (id,school_id,employee_key,user_id,teacher_id,base_amount_minor,currency,mobile_money_operator,
       mobile_money_phone_encrypted,bank_name,bank_account_encrypted,created_by,updated_by,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    ON CONFLICT(school_id,employee_key) DO UPDATE SET
      user_id=excluded.user_id, teacher_id=excluded.teacher_id, base_amount_minor=excluded.base_amount_minor,
      currency=excluded.currency, mobile_money_operator=excluded.mobile_money_operator,
      mobile_money_phone_encrypted=excluded.mobile_money_phone_encrypted, bank_name=excluded.bank_name,
      bank_account_encrypted=excluded.bank_account_encrypted, updated_by=excluded.updated_by,
      updated_at=excluded.updated_at`,
  id, schoolId, employeeKey, employee.user_id ?? null, employee.teacher_id ?? null, amount,
  String(tenant.currency ?? 'XAF').toUpperCase(), operator, phoneEncrypted, bankName, bankEncrypted,
  existing?.created_by ?? userId, userId, existing?.created_at ?? ts, ts);

  return publicEmployee(schoolId, employee, tenant);
}

function publicPayrollItem(row) {
  return {
    id: row.id,
    employeeKey: row.employee_key,
    userId: row.user_id ?? null,
    teacherId: row.teacher_id ?? null,
    name: row.employee_name,
    role: row.employee_role,
    employeeNumber: row.employee_number ?? null,
    amountMinor: Number(row.amount_minor) || 0,
    currency: row.currency,
    fundingSource: row.funding_source,
    method: row.destination_type,
    destinationHint: row.destination_hint ?? null,
    operator: row.operator ?? null,
    bankName: row.bank_name ?? null,
    status: row.status,
    withdrawalId: row.withdrawal_id ?? null,
    transferReference: row.transfer_reference ?? null,
    note: row.note ?? null,
    paidAt: row.paid_at ?? null,
  };
}

function publicPayrollRun(row, items = []) {
  if (!row) return null;
  return {
    id: row.id,
    period: row.period,
    fundingSource: row.funding_source,
    status: row.status,
    currency: row.currency,
    totalMinor: Number(row.total_minor) || 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    authorizedAt: row.authorized_at ?? null,
    items: items.map(publicPayrollItem),
  };
}

function runRow(schoolId, runId) {
  return get('SELECT * FROM payroll_runs WHERE id = ? AND school_id = ?', runId, schoolId);
}

function itemRows(schoolId, runId) {
  return all(`SELECT * FROM payroll_items WHERE school_id = ? AND run_id = ? ORDER BY employee_name COLLATE NOCASE, id`,
    schoolId, runId);
}

function fingerprintRun(row, items) {
  const snapshot = {
    run: {
      id: row.id, schoolId: row.school_id, period: row.period,
      fundingSource: row.funding_source, status: row.status,
      currency: row.currency, totalMinor: row.total_minor,
    },
    items: items.map((item) => ({
      id: item.id, employeeKey: item.employee_key, userId: item.user_id,
      teacherId: item.teacher_id, name: item.employee_name, role: item.employee_role,
      employeeNumber: item.employee_number, amountMinor: item.amount_minor,
      currency: item.currency, fundingSource: item.funding_source,
      destinationType: item.destination_type, destination: item.destination_encrypted,
      destinationHint: item.destination_hint, operator: item.operator, bankName: item.bank_name,
      status: item.status,
    })),
  };
  return crypto.createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
}

export function payrollConfirmationContext(schoolId, runId) {
  const row = runRow(schoolId, runId);
  if (!row) throw notFound('Lot de paie introuvable.');
  const items = itemRows(schoolId, runId);
  return { schoolId, runId, digest: fingerprintRun(row, items) };
}

export function payrollRunOf(schoolId, runId) {
  const row = runRow(schoolId, runId);
  if (!row) throw notFound('Lot de paie introuvable.');
  return publicPayrollRun(row, itemRows(schoolId, runId));
}

export function payrollRunsOf(schoolId) {
  return all(`SELECT r.*,
      COUNT(i.id) AS item_count,
      SUM(CASE WHEN i.status='paid' THEN 1 ELSE 0 END) AS paid_count,
      SUM(CASE WHEN i.status='failed' THEN 1 ELSE 0 END) AS failed_count
    FROM payroll_runs r LEFT JOIN payroll_items i ON i.run_id=r.id AND i.school_id=r.school_id
    WHERE r.school_id=?
    GROUP BY r.id
    ORDER BY r.created_at DESC LIMIT 50`, schoolId).map((row) => ({
    id: row.id, period: row.period, fundingSource: row.funding_source, status: row.status,
    currency: row.currency, totalMinor: Number(row.total_minor) || 0,
    createdAt: row.created_at, itemCount: Number(row.item_count) || 0,
    paidCount: Number(row.paid_count) || 0, failedCount: Number(row.failed_count) || 0,
  }));
}

export function createPayrollRun({ schoolId, userId, period, fundingSource, employees }) {
  const tenant = tenantOf(schoolId);
  const label = String(period ?? '').trim();
  if (label.length < 2 || label.length > 40) throw badRequest('Saisissez un libellé de période de paie (2 à 40 caractères).');
  if (!Array.isArray(employees) || employees.length < 1 || employees.length > MAX_RUN_ITEMS) {
    throw badRequest(`Un lot doit contenir de 1 à ${MAX_RUN_ITEMS} membres du personnel.`);
  }
  const keys = new Set(employees.map((item) => item.employeeKey));
  if (keys.size !== employees.length) throw badRequest('Un même membre ne peut apparaître deux fois dans un lot.');

  const rowsByKey = new Map(employeeRows(schoolId).map((row) => [row.employee_key, row]));
  const runId = uid('pay');
  const timestamp = now();
  let totalMinor = 0;
  const prepared = employees.map((requested) => {
    const employee = rowsByKey.get(requested.employeeKey);
    if (!employee) throw notFound('Un membre sélectionné n’est plus actif dans cet établissement.');
    const amount = Number(requested.amountMinor);
    if (!Number.isSafeInteger(amount) || amount <= 0 || amount > 1_000_000_000) {
      throw badRequest(`Montant invalide pour ${employee.employee_name}.`);
    }
    totalMinor += amount;
    if (!Number.isSafeInteger(totalMinor) || totalMinor > 10_000_000_000) {
      throw badRequest('Le total de ce lot dépasse la limite autorisée.');
    }

    const method = String(requested.method ?? '').toLowerCase();
    const profile = profileFor(schoolId, employee.employee_key);
    const itemId = uid('pitem');
    let destinationType;
    let destinationValue = null;
    let destinationHint = null;
    let operator = null;
    let bankName = null;

    if (fundingSource === 'wallet') {
      if (method !== 'mobile_money') throw badRequest('Le portefeuille de l’école paie uniquement par Mobile Money.');
      const encryptedPhone = profile?.mobile_money_phone_encrypted;
      if (!encryptedPhone || !profile?.mobile_money_operator) {
        throw badRequest(`Configurez le numéro Mobile Money de ${employee.employee_name} avant de créer le lot.`);
      }
      let phone;
      try {
        phone = decryptDestination(encryptedPhone, { schoolId, rowId: profile.id, field: 'mobile_money_phone' });
      } catch {
        throw badRequest(`Le numéro Mobile Money enregistré pour ${employee.employee_name} doit être ressaisi.`);
      }
      const parsed = parseMobileMoneyPhone(phone, tenant.country_code);
      if (!parsed || parsed.country.code !== String(tenant.country_code ?? '').toUpperCase()) {
        throw badRequest(`Le numéro Mobile Money de ${employee.employee_name} est invalide pour le pays de l’établissement.`);
      }
      destinationType = 'mobile_money';
      destinationValue = parsed.e164;
      destinationHint = lastFourHint(parsed.e164);
      operator = String(profile.mobile_money_operator).toUpperCase();
    } else if (fundingSource === 'external' && method === 'bank') {
      let account = null;
      if (profile?.bank_account_encrypted) {
        try {
          account = decryptDestination(profile.bank_account_encrypted, { schoolId, rowId: profile.id, field: 'bank_account' });
        } catch {
          throw badRequest(`Le compte bancaire enregistré pour ${employee.employee_name} doit être ressaisi.`);
        }
      } else if (employee.bank_account) {
        // Compatibilité des fiches enseignants historiques (coordonnée déjà réservée à la direction).
        account = String(employee.bank_account).trim();
      }
      bankName = profile?.bank_name ?? employee.bank_name ?? null;
      if (!account || !bankName) throw badRequest(`Renseignez la banque et le compte de ${employee.employee_name}, ou choisissez espèces.`);
      destinationType = 'bank';
      destinationValue = account;
      destinationHint = lastFourHint(account);
    } else if (fundingSource === 'external' && method === 'cash') {
      destinationType = 'cash';
    } else {
      throw badRequest('Un lot financé par des fonds externes doit être payé par virement bancaire ou en espèces.');
    }

    return {
      id: itemId, employee, amount, destinationType, destinationValue, destinationHint,
      operator, bankName, profile,
    };
  });

  const activeDuplicate = prepared.find(({ employee }) => get(`
      SELECT i.id FROM payroll_items i JOIN payroll_runs r ON r.id=i.run_id AND r.school_id=i.school_id
       WHERE i.school_id=? AND i.period=? AND i.employee_key=?
         AND i.status NOT IN ('failed','cancelled') AND r.status <> 'cancelled' LIMIT 1`,
  schoolId, label, employee.employee_key));
  if (activeDuplicate) {
    throw conflict('Un membre sélectionné a déjà une paie active ou payée pour ce libellé de période. Utilisez le lot existant ou un libellé distinct.');
  }

  db.exec('BEGIN IMMEDIATE');
  try {
    run(`INSERT INTO payroll_runs
        (id,school_id,period,funding_source,status,currency,total_minor,created_by,created_at,updated_at)
      VALUES (?,?,?,?,'draft',?,?,?,?,?)`,
    runId, schoolId, label, fundingSource, String(tenant.currency ?? 'XAF').toUpperCase(), totalMinor,
    userId, timestamp, timestamp);

    for (const item of prepared) {
      const encrypted = item.destinationValue == null ? null : encryptDestination(item.destinationValue, {
        schoolId, rowId: item.id, field: `destination:${item.destinationType}`,
      });
      run(`INSERT INTO payroll_items
          (id,school_id,run_id,period,employee_key,user_id,teacher_id,employee_name,employee_role,employee_number,
           amount_minor,currency,funding_source,destination_type,destination_encrypted,destination_hint,operator,
           bank_name,status,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'draft',?,?)`,
      item.id, schoolId, runId, label, item.employee.employee_key, item.employee.user_id ?? null,
      item.employee.teacher_id ?? null, item.employee.employee_name, item.employee.employee_role,
      item.employee.employee_number ?? null, item.amount, String(tenant.currency ?? 'XAF').toUpperCase(),
      fundingSource, item.destinationType, encrypted, item.destinationHint, item.operator, item.bankName,
      timestamp, timestamp);
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* rien à annuler */ }
    if (String(error?.message ?? error).includes('idx_payroll_items_period_employee_active')) {
      throw conflict('Un membre sélectionné a déjà une paie active ou payée pour ce libellé de période. Utilisez le lot existant ou un libellé distinct.');
    }
    throw error;
  }
  return payrollRunOf(schoolId, runId);
}

export function payrollReadiness(schoolId, runId) {
  const row = runRow(schoolId, runId);
  if (!row) throw notFound('Lot de paie introuvable.');
  const items = itemRows(schoolId, runId);
  const issues = [];
  if (row.status !== 'draft') issues.push('Seul un lot en brouillon peut être confirmé.');
  if (!items.length) issues.push('Le lot ne contient aucun bénéficiaire.');
  const total = items.reduce((sum, item) => sum + (Number(item.amount_minor) || 0), 0);
  if (total !== Number(row.total_minor)) issues.push('Le total enregistré ne correspond pas aux lignes du lot.');

  if (row.funding_source === 'wallet') {
    const config = monerailsConfig();
    if (!config.apiKey) issues.push('La clé API Monerails est absente : aucun transfert ne peut être envoyé.');
    if (!config.webhookSecret) issues.push('Le secret du webhook Monerails est absent : configurez-le avant les paiements.');
    const tenant = tenantOf(schoolId);
    const policy = withdrawalPolicy();
    let expectedFees = 0;
    for (const item of items) {
      if (item.destination_type !== 'mobile_money' || !item.destination_encrypted || !item.operator) {
        issues.push(`Coordonnées Mobile Money manquantes pour ${item.employee_name}.`);
        continue;
      }
      if (item.amount_minor < policy.minMinor) {
        issues.push(`${item.employee_name} : le minimum par payout est de ${policy.minMinor} ${row.currency}.`);
      }
      if (String(item.employee_name).trim().length < 2 || String(item.employee_name).trim().length > 80) {
        issues.push(`${item.employee_name} : le nom doit contenir de 2 à 80 caractères pour Monerails.`);
      }
      let phone = null;
      try {
        phone = decryptDestination(item.destination_encrypted, {
          schoolId, rowId: item.id, field: `destination:${item.destination_type}`,
        });
      } catch {
        issues.push(`Le numéro Mobile Money de ${item.employee_name} ne peut pas être déchiffré; recréez le lot.`);
      }
      const parsed = parseMobileMoneyPhone(phone, tenant.country_code);
      if (!parsed || parsed.country.code !== String(tenant.country_code ?? '').toUpperCase()) {
        issues.push(`Le numéro Mobile Money de ${item.employee_name} n’est pas valide pour l’établissement.`);
      }
      if (!feeOperatorFor(tenant.country_code, tenant.currency, item.operator)) {
        issues.push(`Aucun tarif Monerails vérifié pour l’opérateur de ${item.employee_name}.`);
      }
      const fee = monerailsPayoutFeeMinor({
        amountMinor: item.amount_minor, country: tenant.country_code,
        currency: tenant.currency, operator: item.operator,
      });
      if (!Number.isSafeInteger(fee) || fee < 0) issues.push(`Frais Monerails indisponible pour ${item.employee_name}.`);
      else expectedFees += fee;
    }
    const wallet = walletOf(schoolId);
    const principalAvailable = Math.max(0, Number(wallet.creditsMinor) - Number(wallet.reservedMinor));
    const providerAvailable = Number(wallet.providerFundsAvailableMinor) || 0;
    if (total > principalAvailable) {
      issues.push(`Le solde retirable ne couvre pas le lot : ${principalAvailable} ${row.currency} disponibles.`);
    }
    if (total + expectedFees > providerAvailable) {
      issues.push(`Le solde Monerails ne couvre pas les montants et frais estimés : ${providerAvailable} ${row.currency} disponibles.`);
    }
    return {
      ready: issues.length === 0, issues,
      totalMinor: total, expectedPayoutFeesMinor: expectedFees,
      wallet: {
        principalAvailableMinor: principalAvailable,
        providerFundsAvailableMinor: providerAvailable,
        currency: row.currency,
      },
    };
  }

  if (row.funding_source !== 'external') issues.push('Source de financement inconnue.');
  for (const item of items) {
    if (!['bank', 'cash'].includes(item.destination_type)) {
      issues.push(`${item.employee_name} : un lot externe doit utiliser un virement bancaire ou les espèces.`);
    }
    if (item.destination_type === 'bank' && (!item.destination_encrypted || !item.bank_name)) {
      issues.push(`Coordonnées bancaires manquantes pour ${item.employee_name}.`);
    }
  }
  return { ready: issues.length === 0, issues, totalMinor: total, expectedPayoutFeesMinor: 0, wallet: null };
}

export function payrollChallengeReadiness(schoolId, runId) {
  const readiness = payrollReadiness(schoolId, runId);
  if (!readiness.ready) throw badRequest(readiness.issues[0], { issues: readiness.issues });
  return readiness;
}

export function authorizePayrollRun({ schoolId, runId, userId }) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = runRow(schoolId, runId);
    if (!row) throw notFound('Lot de paie introuvable.');
    if (row.status !== 'draft') throw conflict('Ce lot ne peut plus être confirmé. Actualisez son état.');
    const readiness = payrollReadiness(schoolId, runId);
    if (!readiness.ready) throw badRequest(readiness.issues[0], { issues: readiness.issues });
    const timestamp = now();
    run(`UPDATE payroll_runs SET status='authorized', authorized_by=?, authorized_at=?, updated_at=?
      WHERE id=? AND school_id=? AND status='draft'`, userId, timestamp, timestamp, runId, schoolId);
    run(`UPDATE payroll_items SET status=CASE WHEN funding_source='external' THEN 'manual_pending' ELSE 'authorized' END,
           updated_at=? WHERE school_id=? AND run_id=? AND status='draft'`, timestamp, schoolId, runId);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* rien à annuler */ }
    throw error;
  }
  return payrollRunOf(schoolId, runId);
}

function recalculateRunStatus(schoolId, runId) {
  const row = runRow(schoolId, runId);
  if (!row || row.status === 'cancelled') return row?.status ?? null;
  const statuses = all('SELECT status FROM payroll_items WHERE school_id=? AND run_id=?', schoolId, runId)
    .map((item) => item.status);
  if (!statuses.length) return row.status;
  let next = row.status;
  if (row.funding_source === 'external') {
    if (statuses.every((status) => status === 'paid')) next = 'paid';
    else if (statuses.some((status) => status === 'paid')) next = 'partial';
    else if (statuses.every((status) => TERMINAL_ITEM_STATUSES.has(status))) next = 'partial';
    else next = 'authorized';
  } else if (statuses.every((status) => status === 'paid')) next = 'paid';
  else if (statuses.every((status) => TERMINAL_ITEM_STATUSES.has(status))) next = 'partial';
  else if (statuses.some((status) => status === 'authorized' || status === 'processing')) next = 'processing';
  else next = 'authorized';
  run('UPDATE payroll_runs SET status=?, updated_at=? WHERE id=? AND school_id=? AND status<>\'cancelled\'',
    next, now(), runId, schoolId);
  return next;
}

/** Un payout Monerails suit le retrait réservé; on reporte son statut au bulletin. */
export async function processNextPayrollPayout({ schoolId, runId, userId }) {
  let item;
  db.exec('BEGIN IMMEDIATE');
  try {
    const runRecord = runRow(schoolId, runId);
    if (!runRecord) throw notFound('Lot de paie introuvable.');
    if (runRecord.funding_source !== 'wallet') throw conflict('Ce lot n’utilise pas le portefeuille de l’établissement.');
    if (!['authorized', 'processing'].includes(runRecord.status)) {
      throw conflict('Ce lot ne contient aucun payout autorisé à envoyer.');
    }
    // Un processus arrêté avant la réservation n'a pas encore appelé Monerails.
    // Le retrait et la ligne sont liés dans la même transaction avant l'appel réseau.
    run(`UPDATE payroll_items SET status='authorized', updated_at=?
      WHERE school_id=? AND run_id=? AND status='processing' AND withdrawal_id IS NULL`, now(), schoolId, runId);
    item = get(`SELECT * FROM payroll_items
      WHERE school_id=? AND run_id=? AND status='authorized'
      ORDER BY created_at, id LIMIT 1`, schoolId, runId);
    if (!item) {
      db.exec('COMMIT');
      return {
        run: payrollRunOf(schoolId, runId), item: null,
        remainingAuthorized: 0,
        pendingCount: Number(get(`SELECT COUNT(*) AS n FROM payroll_items
          WHERE school_id=? AND run_id=? AND status='processing'`, schoolId, runId)?.n ?? 0),
      };
    }
    run(`UPDATE payroll_runs SET status='processing', updated_at=?
      WHERE school_id=? AND id=? AND status='authorized'`, now(), schoolId, runId);
    const claimed = run(`UPDATE payroll_items SET status='processing', updated_at=?
      WHERE school_id=? AND run_id=? AND id=? AND status='authorized'`, now(), schoolId, runId, item.id);
    if (Number(claimed?.changes ?? 0) !== 1) throw conflict('Cette ligne de paie est déjà en cours de traitement.');
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* rien à annuler */ }
    throw error;
  }

  let phone;
  try {
    phone = decryptDestination(item.destination_encrypted, {
      schoolId, rowId: item.id, field: `destination:${item.destination_type}`,
    });
  } catch {
    run(`UPDATE payroll_items SET status='failed', note=?, updated_at=?
      WHERE school_id=? AND run_id=? AND id=? AND status='processing'`,
    'Coordonnée chiffrée illisible; recréez le lot avant tout transfert.', now(), schoolId, runId, item.id);
    recalculateRunStatus(schoolId, runId);
    throw conflict('Le numéro Mobile Money de cette ligne ne peut pas être déchiffré. Aucun transfert n’a été envoyé.');
  }

  let withdrawal;
  try {
    withdrawal = await requestWithdrawal({
      schoolId,
      amountMinor: item.amount_minor,
      method: 'mobile_money',
      recipientName: item.employee_name,
      operator: item.operator,
      destination: phone,
      note: `Paie ${item.period} — lot ${runId}. Confirmation Monerails en attente.`,
      userId,
      redactDestination: true,
      onReserved: ({ withdrawalId }) => {
        const linked = run(`UPDATE payroll_items SET withdrawal_id=?, updated_at=?
          WHERE school_id=? AND run_id=? AND id=? AND status='processing' AND withdrawal_id IS NULL`,
        withdrawalId, now(), schoolId, runId, item.id);
        if (Number(linked?.changes ?? 0) !== 1) throw conflict('Impossible de réserver la ligne de paie avant le payout.');
      },
    });
  } catch (error) {
    // Erreur avant création du retrait : aucun appel Monerails n'a été envoyé.
    const message = String(error?.message ?? error).slice(0, 240);
    run(`UPDATE payroll_items SET status='failed', note=?, updated_at=?
      WHERE school_id=? AND run_id=? AND id=? AND withdrawal_id IS NULL`,
    message, now(), schoolId, runId, item.id);
    recalculateRunStatus(schoolId, runId);
    throw error;
  }

  const currentItem = get('SELECT * FROM payroll_items WHERE school_id=? AND id=?', schoolId, item.id);
  if (withdrawal?.status === 'payee') {
    run(`UPDATE payroll_items SET status='paid', transfer_reference=COALESCE(?,transfer_reference),
         paid_by=COALESCE(paid_by,?), paid_at=COALESCE(paid_at,?), updated_at=?
      WHERE school_id=? AND id=?`,
    withdrawal.externalRef ?? null, get('SELECT authorized_by FROM payroll_runs WHERE school_id=? AND id=?', schoolId, runId)?.authorized_by ?? null,
    withdrawal.processedAt ?? now(), now(), schoolId, item.id);
  } else if (withdrawal?.status === 'refusee') {
    run(`UPDATE payroll_items SET status='failed', transfer_reference=COALESCE(?,transfer_reference),
         note=?, updated_at=? WHERE school_id=? AND id=?`,
    withdrawal.externalRef ?? null, withdrawal.note ?? withdrawal.failureCode ?? 'Payout refusé par Monerails.',
    now(), schoolId, item.id);
  } else if (currentItem?.withdrawal_id) {
    run(`UPDATE payroll_items SET status='processing', transfer_reference=COALESCE(?,transfer_reference),
         note=?, updated_at=? WHERE school_id=? AND id=?`,
    withdrawal?.externalRef ?? null, withdrawal?.note ?? 'Payout transmis; en attente de confirmation Monerails.',
    now(), schoolId, item.id);
  }
  recalculateRunStatus(schoolId, runId);
  return {
    run: payrollRunOf(schoolId, runId),
    item: payrollRunOf(schoolId, runId)?.items.find((entry) => entry.id === item.id) ?? null,
    remainingAuthorized: Number(get(`SELECT COUNT(*) AS n FROM payroll_items
      WHERE school_id=? AND run_id=? AND status='authorized'`, schoolId, runId)?.n ?? 0),
    pendingCount: Number(get(`SELECT COUNT(*) AS n FROM payroll_items
      WHERE school_id=? AND run_id=? AND status='processing'`, schoolId, runId)?.n ?? 0),
  };
}

export function markExternalPayrollItemPaid({ schoolId, itemId, userId, transferReference, note }) {
  const item = get('SELECT * FROM payroll_items WHERE school_id=? AND id=?', schoolId, itemId);
  if (!item) throw notFound('Ligne de paie introuvable.');
  const runRecord = runRow(schoolId, item.run_id);
  if (!runRecord || runRecord.funding_source !== 'external') {
    throw conflict('Cette ligne ne relève pas d’un paiement externe manuel.');
  }
  if (!['authorized', 'partial'].includes(runRecord.status) || item.status !== 'manual_pending') {
    throw conflict('Cette ligne ne peut plus être confirmée comme payée.');
  }
  const reference = String(transferReference ?? '').trim();
  if (item.destination_type === 'bank' && reference.length < 2) {
    throw badRequest('La référence du virement bancaire est requise pour le rapprochement.');
  }
  if (reference.length > 120) throw badRequest('La référence de paiement ne peut pas dépasser 120 caractères.');
  const timestamp = now();
  const changed = run(`UPDATE payroll_items SET status='paid', transfer_reference=?, note=?, paid_by=?, paid_at=?, updated_at=?
    WHERE school_id=? AND id=? AND status='manual_pending'`,
  reference || null, note == null ? null : String(note).trim().slice(0, 240) || null,
  userId, timestamp, timestamp, schoolId, itemId);
  if (Number(changed?.changes ?? 0) !== 1) throw conflict('Cette ligne a déjà été traitée. Actualisez le lot.');
  recalculateRunStatus(schoolId, item.run_id);
  return payrollRunOf(schoolId, item.run_id);
}

export function cancelPayrollRun({ schoolId, runId, userId }) {
  const record = runRow(schoolId, runId);
  if (!record) throw notFound('Lot de paie introuvable.');
  const items = itemRows(schoolId, runId);
  const hasPaidItem = items.some((item) => item.status === 'paid');
  const safeToCancel = record.status === 'draft'
    || (record.funding_source === 'external' && ['authorized', 'partial'].includes(record.status) && !hasPaidItem);
  if (!safeToCancel) throw conflict('Un lot confirmé ou déjà envoyé ne peut pas être annulé ici. Vérifiez les statuts Monerails.');
  const timestamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    run(`UPDATE payroll_runs SET status='cancelled', updated_at=? WHERE id=? AND school_id=?`, timestamp, runId, schoolId);
    run(`UPDATE payroll_items SET status='cancelled', paid_by=?, note=COALESCE(note,'Lot annulé avant paiement.'), updated_at=?
      WHERE school_id=? AND run_id=? AND status IN ('draft','authorized','manual_pending')`,
    userId, timestamp, schoolId, runId);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* rien à annuler */ }
    throw error;
  }
  return payrollRunOf(schoolId, runId);
}

export async function refreshPayrollRun({ schoolId, runId }) {
  const row = runRow(schoolId, runId);
  if (!row) throw notFound('Lot de paie introuvable.');
  if (row.funding_source !== 'wallet') throw conflict('Seuls les payouts Mobile Money se rapprochent via Monerails.');
  const pending = itemRows(schoolId, runId).filter((item) => item.status === 'processing' && item.withdrawal_id);
  const errors = [];
  for (const item of pending.slice(0, MAX_RUN_ITEMS)) {
    const withdrawal = get('SELECT * FROM withdrawals WHERE id=? AND school_id=?', item.withdrawal_id, schoolId);
    if (!withdrawal || ['payee', 'refusee'].includes(withdrawal.status)) continue;
    const result = withdrawal.external_ref
      ? await retrieveMonerailsPayout(withdrawal.external_ref)
      : await findMonerailsPayoutByReference(withdrawal.reference);
    if (!result.ok) {
      errors.push(result.error ?? 'Vérification Monerails impossible.');
      continue;
    }
    if (!result.payout) {
      errors.push(`Monerails ne retrouve pas encore ${withdrawal.reference}; ne renvoyez pas ce payout.`);
      continue;
    }
    syncMonerailsPayout({ ...result.payout, client_reference: result.payout?.client_reference ?? withdrawal.reference });
  }
  return { run: payrollRunOf(schoolId, runId), errors };
}
