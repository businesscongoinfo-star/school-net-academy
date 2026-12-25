/**
 * Carte du personnel : administration de l'établissement et agents de la
 * plateforme. La carte est créée par la base à la création du compte
 * (déclencheur `trg_users_staff_card`) ; ce module fournit la forme affichée
 * et la vérification publique.
 */
import { all, get, run, now } from './db.js';
import { brandingOf } from './branding.js';
import { staffRoleLabel } from './roles.js';

export const STAFF_CARD_ROLES = ['admin', 'staff'];

/** Compte porteur d'une carte du personnel (pas d'enseignant, pas d'élève, pas de ministère). */
export function isStaffCardAccount(row) {
  return Boolean(row) && STAFF_CARD_ROLES.includes(row.role) && !row.ministryId;
}

export function staffCardRoleLabel(row) {
  if (row.platformRole === 'owner') return 'Super-administration';
  if (row.platformRole) return row.title || 'Équipe plateforme';
  if (row.staffRole) return staffRoleLabel(row.staffRole) ?? 'Personnel';
  return row.role === 'admin' ? 'Direction' : 'Personnel';
}

/** Forme de carte attendue par l'interface (même gabarit que la carte enseignant). */
export function staffCardPayload(row) {
  const parts = String(row.name ?? '').trim().split(/\s+/);
  const brand = row.tenantId ? brandingOf(row.tenantId) : null;
  return {
    id: row.id,
    firstName: parts[0] || '—',
    lastName: parts.slice(1).join(' '),
    subject: staffCardRoleLabel(row),
    email: row.email ?? null,
    phone: row.phone ?? null,
    employeeNumber: null,
    photo: row.cardPhoto ?? row.profilePhoto ?? null,
    photoSource: row.cardPhoto ? 'carte' : (row.profilePhoto ? 'profil' : null),
    cardPhotoManual: Boolean(row.cardPhoto),
    cardCode: row.cardCode ?? null,
    cardNfcTag: row.nfcTag ?? null,
    cardIssuedAt: row.issuedAt ?? null,
    schoolName: row.tenantId ? (row.schoolName ?? brand?.schoolName ?? 'School Net Academy') : 'School Net Academy',
    signature: brand?.signature ?? null,
    stamp: brand?.stamp ?? null,
    signerName: brand?.signerName ?? null,
    signerTitle: brand?.signerTitle ?? null,
    status: row.status,
    kind: row.tenantId ? 'etablissement' : 'plateforme',
  };
}

/**
 * Émet la carte d'un compte du personnel qui n'en a pas encore (création,
 * consultation). Sans effet pour les autres comptes et pour une carte déjà émise.
 */
export function issueStaffCardIfMissing(userId) {
  const row = get('SELECT id, role, ministry_id AS ministryId, card_code AS cardCode FROM users WHERE id = ?', userId);
  if (!row || row.cardCode || !isStaffCardAccount(row)) return null;
  let code = newStaffCardCode();
  for (let attempt = 0; attempt < 20 && get('SELECT 1 AS x FROM users WHERE card_code = ?', code); attempt += 1) {
    code = newStaffCardCode();
  }
  run('UPDATE users SET card_code = ?, card_issued_at = ? WHERE id = ?', code, now(), userId);
  return code;
}

/** Après le semis de démonstration ou une reprise : émet les cartes manquantes du personnel. */
export function backfillStaffCards() {
  for (const row of all("SELECT id FROM users WHERE card_code IS NULL AND role IN ('admin','staff') AND ministry_id IS NULL")) {
    issueStaffCardIfMissing(row.id);
  }
}

/** Compte du personnel d'un établissement retrouvé par code carte ou badge NFC (pointage). */
export function staffByCardCode(schoolId, code) {
  if (!schoolId || !code) return null;
  return get(`SELECT id, name, role, status, tenant_id AS tenantId FROM users
    WHERE tenant_id = ? AND deleted_at IS NULL AND role IN ('admin','staff') AND ministry_id IS NULL
      AND (upper(card_code) = upper(?) OR upper(card_nfc_tag) = upper(?))
    LIMIT 1`, schoolId, code, code);
}

/** Code lisible et unique, même format que celui de la base. */
export function newStaffCardCode() {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(5));
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('').toUpperCase();
  return `STF-${String(new Date().getUTCFullYear()).slice(2)}-${hex}`;
}
