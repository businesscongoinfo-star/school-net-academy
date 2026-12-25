import { Router } from 'express';
import { z } from 'zod';
import { get, run, now } from '../db.js';
import { asyncHandler, conflict, forbidden, notFound, parseBody, schoolIdOf } from '../helpers.js';
import { recordAudit } from '../audit.js';
import { isStaffCardAccount, issueStaffCardIfMissing, newStaffCardCode, staffCardPayload } from '../staffCards.js';
import { assertImageDataUrl } from '../reportProfiles.js';

const router = Router();

const SELECT = `SELECT u.id, u.name, u.email, u.phone, u.role, u.title, u.staff_role AS staffRole,
    u.card_photo AS cardPhoto, u.profile_photo AS profilePhoto, u.platform_role AS platformRole,
    u.tenant_id AS tenantId, u.ministry_id AS ministryId, u.status,
    u.card_code AS cardCode, u.card_nfc_tag AS nfcTag, u.card_issued_at AS issuedAt,
    (SELECT name FROM tenants t WHERE t.id = u.tenant_id) AS schoolName
  FROM users u`;

function isOwner(user) {
  return (user?.platformRole ?? user?.platform_role) === 'owner';
}

/** Charge la carte d'un compte du personnel, sans révéler l'existence des autres comptes. */
function loadStaffCard(userId) {
  issueStaffCardIfMissing(userId);
  const row = get(`${SELECT} WHERE u.id = ? AND u.deleted_at IS NULL`, userId);
  if (!isStaffCardAccount(row)) throw notFound('Carte du personnel introuvable.');
  return row;
}

/** Direction de l'établissement pour son personnel ; super-administration pour tous. */
function assertCanManage(user, target) {
  if (isOwner(user)) return;
  const school = schoolIdOf(user);
  if (user.role === 'admin' && school && target.tenantId === school) return;
  throw forbidden('La carte de ce membre est gérée par la direction de son établissement ou par la super-administration.');
}

/** Sa propre carte (tout compte du personnel). */
router.get('/me', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ card: staffCardPayload(loadStaffCard(req.user.id)) });
}));

router.get('/:userId', asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const target = loadStaffCard(req.params.userId);
  assertCanManage(req.user, target);
  res.json({ card: staffCardPayload(target) });
}));

router.post('/:userId/issue', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ reissue: z.boolean().optional() }).strict(), req.body ?? {});
  const target = loadStaffCard(req.params.userId);
  assertCanManage(req.user, target);
  const reissue = Boolean(data.reissue);
  if (target.cardCode && !reissue) return res.json({ card: staffCardPayload(target) });

  let code = newStaffCardCode();
  for (let attempt = 0; attempt < 20 && get('SELECT 1 AS x FROM users WHERE card_code = ?', code); attempt += 1) {
    code = newStaffCardCode();
  }
  const ts = now();
  run('UPDATE users SET card_code = ?, card_issued_at = ?, updated_at = ? WHERE id = ?', code, ts, ts, target.id);
  recordAudit({
    req, action: target.cardCode ? 'personnel.carte.renouvelee' : 'personnel.carte.emise', entity: 'staff_card', entityId: target.id,
    before: { cardCode: target.cardCode ?? null }, after: { cardCode: code },
  });
  res.json({ card: staffCardPayload(loadStaffCard(target.id)) });
}));

/** Photo de carte choisie à la main ; `photo: null` revient à la photo du profil. */
router.put('/:userId/photo', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ photo: z.string().max(400000).nullable() }).strict(), req.body);
  const target = loadStaffCard(req.params.userId);
  assertCanManage(req.user, target);
  const photo = data.photo ? assertImageDataUrl(data.photo, 400000, 'Photo de la carte') : null;
  run('UPDATE users SET card_photo = ?, updated_at = ? WHERE id = ?', photo, now(), target.id);
  recordAudit({
    req, action: photo ? 'personnel.carte.photo' : 'personnel.carte.photo_retiree', entity: 'staff_card', entityId: target.id,
    before: { photoManuelle: Boolean(target.cardPhoto) }, after: { photoManuelle: Boolean(photo) },
  });
  res.json({ card: staffCardPayload(loadStaffCard(target.id)) });
}));

router.patch('/:userId/nfc', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ nfcTag: z.string().trim().min(4).max(64).nullable() }).strict(), req.body);
  const target = loadStaffCard(req.params.userId);
  assertCanManage(req.user, target);
  if (data.nfcTag) {
    const clash = get(`SELECT u.id, u.name FROM users u
      WHERE u.card_nfc_tag = ? AND u.id <> ? AND u.tenant_id IS ?`, data.nfcTag, target.id, target.tenantId ?? null);
    if (clash) throw conflict(`Ce badge est déjà associé à ${clash.name}.`);
  }
  run('UPDATE users SET card_nfc_tag = ?, updated_at = ? WHERE id = ?', data.nfcTag, now(), target.id);
  recordAudit({
    req, action: 'personnel.carte.nfc', entity: 'staff_card', entityId: target.id,
    before: { nfcTag: target.nfcTag ?? null }, after: { nfcTag: data.nfcTag },
  });
  res.json({ card: staffCardPayload(loadStaffCard(target.id)) });
}));

export default router;
