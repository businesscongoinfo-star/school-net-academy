import { Router } from 'express';
import { get } from '../db.js';
import { asyncHandler } from '../helpers.js';
import { brandingOf } from '../branding.js';
import { toMinor } from '../money.js';
import { readReceiptVerificationToken } from '../receiptVerification.js';
import { schoolLocalDate } from '../attendanceAutomation.js';
import { cardTypeForStudent } from '../cardTypes.js';
import { cardDatesFor, cardDateStatus } from '../cardValidity.js';
import { isStaffCardAccount, staffCardRoleLabel } from '../staffCards.js';

/**
 * Vérification publique d'une carte scolaire.
 *
 * Un enseignant, un surveillant ou un agent de sécurité peut scanner le QR
 * code d'une carte sans disposer d'un compte. La réponse est volontairement
 * minimale : elle permet de reconnaître le titulaire et de vérifier que la
 * carte est en cours de validité, sans exposer la moindre donnée sensible
 * (date de naissance, coordonnées de la famille, scolarité, notes, adresse).
 *
 * Sécurité : code de carte à connaître (seul le porteur de la carte le lit),
 * limitation du débit par adresse IP, aucune mise en cache, indexation refusée.
 */

const router = Router();

const WINDOW_MS = 15 * 60 * 1000;
const MAX_HITS = 180;
const hits = new Map();

function throttle(ip) {
  const now = Date.now();
  const entry = hits.get(ip);
  if (!entry || now - entry.start > WINDOW_MS) {
    hits.set(ip, { start: now, count: 1 });
    if (hits.size > 5000) {
      for (const [key, value] of hits) {
        if (now - value.start > WINDOW_MS) hits.delete(key);
      }
    }
    return true;
  }
  entry.count += 1;
  return entry.count <= MAX_HITS;
}

/** Accepte un code brut, une URL de carte ou un tag NFC. */
function normalise(raw) {
  let code = String(raw ?? '').trim();
  if (/^https?:\/\//i.test(code)) {
    try {
      const url = new URL(code);
      code = url.searchParams.get('scan') ?? url.pathname.split('/').filter(Boolean).pop() ?? code;
    } catch {
      /* valeur brute conservée */
    }
  }
  return decodeURIComponent(code).slice(0, 60);
}

const toIsoDay = (value) => (value ? String(value).slice(0, 10) : null);

/** Validation publique d'un reçu par son QR signé; aucune identité familiale n'est exposée. */
router.get('/receipt/:token', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');
  const ip = (req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.ip || 'inconnu';
  if (!throttle(ip)) return res.status(429).json({ verified: false, reason: 'throttled', message: 'Trop de vérifications. Réessayez dans quelques minutes.' });
  const token = readReceiptVerificationToken(req.params.token);
  if (!token) return res.status(404).json({ verified: false, reason: 'unknown', message: 'Ce reçu ne peut pas être vérifié.' });

  let row;
  let amountMinor = 0;
  let totalMinor = 0;
  let currency = 'XAF';
  let receiptNumber = '';
  let label = '';
  let invoiceReference = null;
  let status = 'introuvable';
  let issuedAt = null;

  if (token.kind === 'fee') {
    row = get(`SELECT p.id,p.receipt_number,p.reference,p.status,p.amount_minor,p.amount,p.currency,p.paid_at,p.created_at,
        COALESCE(NULLIF(p.receipt_number,''),(SELECT r.number FROM receipts r
          WHERE r.payment_id=p.id AND r.school_id=p.school_id ORDER BY r.year DESC,r.seq DESC LIMIT 1)) AS official_receipt_number,
        i.reference AS invoice_reference,
        COALESCE((SELECT ii.label FROM invoice_items ii WHERE ii.invoice_id=i.id ORDER BY ii.position,ii.rowid LIMIT 1),
          (SELECT fp.name FROM fee_plans fp WHERE fp.id=i.plan_id),p.type,'Frais scolaires') AS item_label,
        (SELECT pi.amount_minor FROM payment_intents pi
          WHERE pi.school_id=p.school_id AND pi.provider='monerails' AND pi.external_ref=p.provider_ref
          ORDER BY pi.created_at DESC LIMIT 1) AS charged_minor,
        t.name AS school_name
      FROM payments p JOIN tenants t ON t.id=p.school_id
      LEFT JOIN invoices i ON i.id=p.invoice_id AND i.school_id=p.school_id
      WHERE p.id=? AND p.school_id=?
        AND (p.receipt_number IS NOT NULL OR EXISTS(SELECT 1 FROM receipts r WHERE r.payment_id=p.id AND r.school_id=p.school_id))`,
    token.recordId, token.schoolId);
    if (row) {
      amountMinor = Number(row.amount_minor) || toMinor(row.amount, row.currency);
      totalMinor = Math.max(amountMinor, Number(row.charged_minor) || amountMinor);
      currency = String(row.currency || 'XAF').toUpperCase();
      receiptNumber = row.official_receipt_number || row.reference;
      label = row.item_label || 'Frais scolaires';
      invoiceReference = row.invoice_reference ?? null;
      status = row.status;
      issuedAt = row.paid_at || row.created_at;
    }
  } else if (token.kind === 'resource') {
    row = get(`SELECT p.id,p.reference,p.status,p.amount_minor,p.charged_minor,p.currency,p.confirmed_at,p.created_at,
        r.title AS item_label,t.name AS school_name
      FROM resource_purchases p
      JOIN learning_resources r ON r.id=p.resource_id AND r.school_id=p.school_id
      JOIN tenants t ON t.id=p.school_id
      WHERE p.id=? AND p.school_id=?`, token.recordId, token.schoolId);
    if (row) {
      amountMinor = Number(row.amount_minor) || 0;
      totalMinor = Math.max(amountMinor, Number(row.charged_minor) || amountMinor);
      currency = String(row.currency || 'XAF').toUpperCase();
      receiptNumber = row.reference;
      label = row.item_label || 'Ressource pédagogique';
      status = row.status;
      issuedAt = row.confirmed_at || row.created_at;
    }
  }

  if (!row) return res.status(404).json({ verified: false, reason: 'unknown', message: 'Ce reçu ne peut pas être vérifié.' });
  const verified = status === 'paye';
  res.json({
    verified,
    reason: verified ? 'valid' : status === 'rembourse' ? 'refunded' : 'not_paid',
    receipt: {
      number: receiptNumber, kind: token.kind, label, invoiceReference,
      amountMinor, feeMinor: Math.max(0, totalMinor - amountMinor), totalMinor,
      currency, status, issuedAt,
    },
    school: { name: row.school_name },
    checkedAt: new Date().toISOString(),
    notice: 'Vérification d’authenticité uniquement — aucune identité familiale n’est communiquée.',
  });
}));

/** Réponse de vérification pour une carte du personnel (même forme que la carte enseignant). */
function staffVerification(staff) {
  const active = staff.status === 'actif';
  const brand = brandingOf(staff.tenantId ?? null);
  const parts = String(staff.name ?? '').trim().split(/\s+/);
  return {
    verified: active,
    reason: active ? 'valid' : 'inactive',
    kind: 'staff',
    card: {
      code: staff.cardCode,
      name: staff.name,
      firstName: parts[0] ?? '',
      lastNameInitial: parts.length > 1 ? `${parts[parts.length - 1][0]}.` : '',
      employeeNumber: null,
      subject: staffCardRoleLabel(staff),
      photo: null,
      status: active ? 'actif' : 'suspendu',
      issuedAt: toIsoDay(staff.issuedAt),
    },
    school: {
      name: staff.tenantId ? (staff.schoolName ?? brand.schoolName) : brand.platformName ?? brand.schoolName,
      short: brand.schoolShort,
      city: brand.city ?? 'Brazzaville',
      logo: brand.logo,
    },
    checkedAt: new Date().toISOString(),
    notice: 'Vérification d’authenticité uniquement — aucune coordonnée privée n’est communiquée.',
  };
}

/** Vérification publique d'un QR de carte professionnelle enseignant. */
router.get('/teacher/:code', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');

  const ip = (req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.ip || 'inconnu';
  if (!throttle(ip)) {
    return res.status(429).json({ verified: false, reason: 'throttled', message: 'Trop de vérifications. Réessayez dans quelques minutes.' });
  }
  const code = normalise(req.params.code).toUpperCase();
  if (code.length < 4) return res.status(400).json({ verified: false, reason: 'invalid' });

  const row = get(`SELECT t.id,t.first_name AS firstName,t.last_name AS lastName,t.subject,
      t.employee_number AS employeeNumber,t.status,t.card_code AS cardCode,
      t.card_issued_at AS issuedAt,t.photo_thumb AS photoThumb,t.school_id AS schoolId
    FROM teachers t WHERE t.card_code=? LIMIT 1`, code);
  if (!row) {
    // Carte du personnel (direction, agents, équipe plateforme) : même page de vérification.
    const staff = get(`SELECT u.id, u.name, u.role, u.title, u.staff_role AS staffRole, u.platform_role AS platformRole,
        u.status, u.tenant_id AS tenantId, u.ministry_id AS ministryId, u.card_code AS cardCode,
        u.card_issued_at AS issuedAt,
        (SELECT name FROM tenants t WHERE t.id = u.tenant_id) AS schoolName
      FROM users u WHERE u.card_code = ? AND u.deleted_at IS NULL LIMIT 1`, code);
    if (isStaffCardAccount(staff)) return res.json(staffVerification(staff));
    return res.status(404).json({
      verified: false, reason: 'unknown',
      message: 'Cette carte professionnelle n’est pas reconnue par un établissement.',
    });
  }

  const today = schoolLocalDate(row.schoolId);
  const approvedLeave = row.status !== 'parti' && get(`SELECT id FROM personnel_leave_requests
    WHERE teacher_id=? AND school_id=? AND status='approuve' AND start_date<=? AND end_date>=? LIMIT 1`,
  row.id, row.schoolId, today, today);
  const reason = row.status === 'parti' ? 'inactive'
    : row.status === 'conge' || approvedLeave ? 'on_leave'
      : row.status === 'actif' ? 'valid' : 'inactive';
  const thumb = typeof row.photoThumb === 'string' && row.photoThumb.length < 40_000 ? row.photoThumb : null;
  const brand = brandingOf(row.schoolId);
  res.json({
    verified: reason === 'valid',
    reason,
    card: {
      code: row.cardCode,
      name: `${row.firstName} ${row.lastName}`,
      firstName: row.firstName,
      lastNameInitial: row.lastName?.[0] ? `${row.lastName[0]}.` : '',
      employeeNumber: row.employeeNumber ?? null,
      subject: row.subject ?? 'Personnel',
      photo: thumb,
      status: row.status,
      issuedAt: toIsoDay(row.issuedAt),
    },
    school: {
      name: brand.schoolName,
      short: brand.schoolShort,
      city: brand.city ?? 'Brazzaville',
      logo: brand.logo,
    },
    checkedAt: new Date().toISOString(),
    notice: 'Vérification d’authenticité uniquement — aucune coordonnée privée n’est communiquée.',
  });
}));

router.get('/:code', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.set('X-Robots-Tag', 'noindex, nofollow');

  const ip = (req.headers['x-forwarded-for'] ?? '').split(',')[0].trim() || req.ip || 'inconnu';
  if (!throttle(ip)) {
    res.status(429).json({ verified: false, reason: 'throttled', message: 'Trop de vérifications. Réessayez dans quelques minutes.' });
    return;
  }

  const code = normalise(req.params.code);
  if (code.length < 4) {
    res.status(400).json({ verified: false, reason: 'invalid' });
    return;
  }

  const row = get(
    `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName, s.status,
            s.student_type AS studentType, s.card_code AS cardCode, s.card_issued_at AS issuedAt,
            s.card_valid_from AS cardValidFrom, s.card_valid_until AS cardValidUntil,
            s.photo_thumb AS photoThumb, s.updated_at AS updatedAt, s.school_id AS schoolId,
            t.institution_type AS institutionType, t.kind AS institutionKind,
            c.name AS className, p.name AS programName, s.academic_level AS academicLevel
       FROM students s
       LEFT JOIN tenants t ON t.id = s.school_id
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN programs p ON p.id = s.program_id
      WHERE s.card_code = ? OR s.nfc_tag = ? OR s.matricule = ?`,
    code, code, code.toUpperCase(),
  );

  if (!row) {
    res.status(404).json({
      verified: false,
      reason: 'unknown',
      message: "Cette carte n'est pas reconnue par l'établissement.",
    });
    return;
  }

  const today = schoolLocalDate(row.schoolId);
  const year = Number(today.slice(0, 4)) || new Date().getFullYear();
  const dates = cardDatesFor(row, today);
  const dateStatus = cardDateStatus(dates, today);
  const reason = row.status === 'suspendu' ? 'suspended'
    : row.status !== 'actif' ? 'inactive'
      : dateStatus;
  const thumb = typeof row.photoThumb === 'string' && row.photoThumb.length < 40_000 ? row.photoThumb : null;

  res.json({
    verified: reason === 'valid',
    reason,
    card: {
      code: row.cardCode ?? null,
      name: `${row.firstName} ${row.lastName}`,
      firstName: row.firstName,
      lastNameInitial: row.lastName?.[0] ? `${row.lastName[0]}.` : '',
      photo: thumb,
      className: row.className ?? null,
      programName: row.programName ?? null,
      academicLevel: row.academicLevel ?? null,
      studentType: row.studentType ?? 'eleve',
      cardType: cardTypeForStudent(row),
      status: row.status,
      schoolYear: `${year}-${year + 1}`,
      validFrom: dates.validFrom,
      validUntil: dates.validUntil,
      issuedAt: toIsoDay(row.issuedAt),
    },
    // L'établissement est nommé, avec son logo : le porteur du téléphone voit
    // tout de suite à quelle école appartient la carte présentée.
    school: (() => {
      const brand = brandingOf(row.schoolId);
      return {
        name: brand.schoolName,
        short: brand.schoolShort,
        city: brand.city ?? 'Brazzaville',
        logo: brand.logo,
        signerTitle: brand.signerTitle,
      };
    })(),
    platform: { name: 'School Net Academy', short: 'SNA' },
    checkedAt: new Date().toISOString(),
    notice: 'Vérification d’authenticité uniquement — aucune donnée personnelle sensible n’est communiquée.',
  });
}));

export default router;
