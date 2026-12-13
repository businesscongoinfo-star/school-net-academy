import { Router } from 'express';
import { get } from '../db.js';
import { asyncHandler } from '../helpers.js';
import { brandingOf } from '../branding.js';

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
            s.photo_thumb AS photoThumb, s.updated_at AS updatedAt, s.school_id AS schoolId,
            c.name AS className, p.name AS programName, s.academic_level AS academicLevel
       FROM students s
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

  const year = new Date().getFullYear();
  const status = row.status === 'actif' ? 'valid' : row.status === 'suspendu' ? 'suspended' : 'inactive';
  const thumb = typeof row.photoThumb === 'string' && row.photoThumb.length < 40_000 ? row.photoThumb : null;

  res.json({
    verified: status === 'valid',
    reason: status,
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
      status: row.status,
      schoolYear: `${year}-${year + 1}`,
      validUntil: `${year + 1}-07-31`,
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
