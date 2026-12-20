const EXAM_FEE = /\b(exam|examen|examens|concours|composition|test)\b/;
const NON_SCHOOL_FEE = /\b(cantine|transport|bus|bibliotheque|library|residence|logement|internat|boutique|ressource)\b/;

function normalizedLabel(...values) {
  return values.filter((value) => value !== null && value !== undefined)
    .join(' ')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

/**
 * Les factures du module financier sont des frais de scolarité par défaut.
 * Les dépenses clairement facultatives (cantine, transport, bibliothèque…)
 * ne bloquent pas l'entrée; les frais d'examen sont distingués explicitement.
 */
function invoiceFeeCategory(...labels) {
  const label = normalizedLabel(...labels);
  if (EXAM_FEE.test(label)) return 'examen';
  if (NON_SCHOOL_FEE.test(label)) return null;
  return 'scolarite';
}

function legacyPaymentCategory(value) {
  const label = normalizedLabel(value);
  if (EXAM_FEE.test(label)) return 'examen';
  if (/\b(scolarite|inscription|tuition|school fee|frais scolaire)\b/.test(label)) return 'scolarite';
  return null;
}

function safeMinor(value) {
  const amount = Number(value);
  return Number.isSafeInteger(amount) ? Math.max(0, amount) : 0;
}

function currencyCode(value) {
  const code = String(value || 'XAF').trim().toUpperCase();
  return ['CFA', 'FCFA'].includes(code) ? 'XAF' : code;
}

function addFee(fees, { id, category, label, balanceMinor, currency, dueDate, source }) {
  if (!category || balanceMinor <= 0) return;
  const normalizedCurrency = currencyCode(currency);
  const key = `${id}:${category}:${normalizedCurrency}`;
  const current = fees.get(key);
  if (current) {
    current.balanceMinor += balanceMinor;
    if (dueDate && (!current.dueDate || dueDate < current.dueDate)) current.dueDate = dueDate;
    return;
  }
  fees.set(key, {
    id, category,
    label: String(label || (category === 'examen' ? 'Frais d’examen' : 'Frais scolaires')).trim().slice(0, 120),
    balanceMinor, currency: normalizedCurrency, dueDate: dueDate || null, source,
  });
}

/**
 * Retourne les frais scolaires ou d'examen encore dus pour une fiche élève.
 * Les factures sont la source comptable principale; les anciens paiements
 * saisis sans facture restent couverts tant qu'ils sont en attente ou en retard.
 */
function outstandingStudentFees(database, studentId, schoolId) {
  const fees = new Map();
  const invoices = database.prepare(`SELECT i.id, i.reference, i.currency, i.net_minor, i.paid_minor,
      i.status, i.due_date, i.notes, fp.name AS plan_name,
      ii.id AS item_id, ii.label AS item_label, ii.amount_minor AS item_amount_minor,
      ii.paid_minor AS item_paid_minor, ii.due_date AS item_due_date, ii.position AS item_position
    FROM invoices i
    LEFT JOIN fee_plans fp ON fp.id=i.plan_id AND fp.school_id=i.school_id
    LEFT JOIN invoice_items ii ON ii.invoice_id=i.id
    WHERE i.student_id=? AND i.school_id=? AND i.status<>'annulee'
      AND i.net_minor>i.paid_minor
    ORDER BY i.created_at,i.id,COALESCE(ii.position,0),ii.rowid`).all(studentId, schoolId);
  const grouped = new Map();
  for (const row of invoices) {
    const invoice = grouped.get(row.id) ?? {
      id: row.id, reference: row.reference, currency: row.currency,
      balanceMinor: Math.max(0, safeMinor(row.net_minor) - safeMinor(row.paid_minor)),
      dueDate: row.due_date, notes: row.notes, planName: row.plan_name, items: [],
    };
    if (row.item_id) invoice.items.push({
      label: row.item_label,
      amountMinor: safeMinor(row.item_amount_minor),
      paidMinor: safeMinor(row.item_paid_minor),
      dueDate: row.item_due_date,
    });
    grouped.set(row.id, invoice);
  }

  for (const invoice of grouped.values()) {
    if (!invoice.balanceMinor) continue;
    const fallbackCategory = invoiceFeeCategory(invoice.planName, invoice.notes);
    if (!invoice.items.length) {
      addFee(fees, {
        id: invoice.id, category: fallbackCategory,
        label: invoice.planName || invoice.notes || 'Frais scolaires',
        balanceMinor: invoice.balanceMinor, currency: invoice.currency,
        dueDate: invoice.dueDate, source: 'facture',
      });
      continue;
    }

    let remaining = invoice.balanceMinor;
    for (const item of invoice.items) {
      if (remaining <= 0) break;
      const itemBalance = Math.min(remaining, Math.max(0, item.amountMinor - item.paidMinor));
      if (!itemBalance) continue;
      const category = invoiceFeeCategory(item.label, invoice.planName, invoice.notes);
      addFee(fees, {
        id: invoice.id, category,
        label: item.label || invoice.planName || 'Frais scolaires',
        balanceMinor: itemBalance, currency: invoice.currency,
        dueDate: item.dueDate || invoice.dueDate, source: 'facture',
      });
      remaining -= itemBalance;
    }
    if (remaining > 0) {
      addFee(fees, {
        id: invoice.id, category: fallbackCategory,
        label: invoice.planName || invoice.notes || 'Frais scolaires',
        balanceMinor: remaining, currency: invoice.currency,
        dueDate: invoice.dueDate, source: 'facture',
      });
    }
  }

  const legacyPayments = database.prepare(`SELECT p.id,p.reference,p.type,p.amount,p.amount_minor,p.currency,p.due_date
    FROM payments p
    WHERE p.student_id=? AND p.school_id=? AND p.status IN ('en_attente','retard')
      AND COALESCE(p.invoice_id,'')=''
      AND NOT EXISTS (SELECT 1 FROM payment_allocations a WHERE a.payment_id=p.id)
    ORDER BY p.created_at,p.id`).all(studentId, schoolId);
  for (const payment of legacyPayments) {
    const category = legacyPaymentCategory(payment.type);
    const amountMinor = payment.amount_minor === null || payment.amount_minor === undefined
      ? safeMinor(payment.amount) : safeMinor(payment.amount_minor);
    addFee(fees, {
      id: payment.id, category, label: payment.type,
      balanceMinor: amountMinor, currency: payment.currency,
      dueDate: payment.due_date, source: 'paiement',
    });
  }
  return [...fees.values()].sort((left, right) => {
    const categoryOrder = left.category.localeCompare(right.category);
    if (categoryOrder) return categoryOrder;
    return String(left.dueDate || '').localeCompare(String(right.dueDate || ''));
  });
}

/**
 * État d'accès aux cours et au pointage de la carte élève.
 * Une dérogation est limitée à une date de fin choisie par l'établissement;
 * le champ `valid_until` est une date locale d'école, pas un instant UTC.
 */
export function studentFeeAccess(database, { studentId, schoolId, today }) {
  if (!studentId || !schoolId) {
    return { allowed: false, status: 'indisponible', fees: [], categories: [], counts: { scolarite: 0, examen: 0 }, override: null };
  }
  const date = String(today || new Date().toISOString().slice(0, 10));
  const fees = outstandingStudentFees(database, studentId, schoolId);
  const override = database.prepare(`SELECT id,reason,valid_until AS validUntil,created_at AS createdAt,
      created_by AS createdBy
    FROM student_access_overrides
    WHERE student_id=? AND school_id=? AND revoked_at IS NULL AND valid_until>=?
    ORDER BY valid_until DESC,created_at DESC LIMIT 1`).get(studentId, schoolId, date) ?? null;
  const categories = [...new Set(fees.map((fee) => fee.category))];
  const counts = {
    scolarite: fees.filter((fee) => fee.category === 'scolarite').length,
    examen: fees.filter((fee) => fee.category === 'examen').length,
  };
  const status = fees.length === 0 ? 'a_jour' : override ? 'derogation' : 'impaye';
  return {
    allowed: fees.length === 0 || Boolean(override),
    status,
    fees,
    categories,
    counts,
    override,
  };
}

/** Version minimale affichée au personnel de vie scolaire et de sécurité. */
export function publicStudentFeeAccess(access, { revealAmounts = false, revealOverrideReason = false } = {}) {
  return {
    allowed: Boolean(access?.allowed),
    status: access?.status ?? 'indisponible',
    categories: access?.categories ?? [],
    counts: access?.counts ?? { scolarite: 0, examen: 0 },
    fees: (access?.fees ?? []).map((fee) => ({
      category: fee.category,
      label: fee.label,
      ...(revealAmounts ? { balanceMinor: fee.balanceMinor, currency: fee.currency } : {}),
    })),
    override: access?.override ? {
      validUntil: access.override.validUntil,
      ...(revealOverrideReason ? { reason: access.override.reason } : {}),
    } : null,
  };
}
