#!/usr/bin/env node
/**
 * Vérifie le modèle officiel des bulletins envoyé par les établissements :
 * - un pays sans modèle prédéfini reste « en attente de validation » ;
 * - la direction envoie une image (PNG, JPEG, WebP) ; format invalide et doublon en attente refusés ;
 * - la demande reste privée : le bulletin de l'établissement ne contient jamais l'image ;
 * - la validation par la super-administration rend le modèle officiel du pays ;
 * - un refus exige un motif, et une demande traitée ne se traite plus (409) ;
 * - blocs (photo, QR) et emblème réglés par pays, réinitialisation sans perte du modèle officiel.
 * Base temporaire, aucun envoi d'e-mail.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = await mkdtemp(join(tmpdir(), 'sna-report-models-'));
process.env.NODE_ENV = 'development';
process.env.SEED_DEMO = '0';
process.env.SESSION_MODE = 'stateless';
process.env.SESSION_SECRET = 'report-models-check-secret-2026';
process.env.DB_FILE = join(dir, 'report-models.db');
process.env.DATA_DIR = dir;
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.SUPABASE_SECRET_KEY = '';
process.env.MAIL_PROVIDER = 'none';

const db = await import('../server/db.js');
const { get, run, now, all } = db;
const rp = await import('../server/reportProfiles.js');
const { AFRICAN_COUNTRIES } = await import('../server/africanCountries.js');
// Pays sans modèle prédéfini : un pays africain absent de COUNTRY_PROFILES.
const NO_PROFILE_ENTRY = AFRICAN_COUNTRIES.find((entry) => !rp.COUNTRY_PROFILES[entry.code]);
const NO_PROFILE = NO_PROFILE_ENTRY.code;
const NO_PROFILE_NAME = NO_PROFILE_ENTRY.name;
const WITH_PROFILE = 'CG';

let failures = 0;
const pass = (label) => console.log(`  ✔ ${label}`);
const check = (condition, label) => {
  if (condition) pass(label);
  else { failures += 1; console.error(`  ✖ ${label}`); }
};
const statusOf = async (fn) => {
  try { await fn(); return 200; } catch (error) { return error.status ?? 500; }
};

// PNG 1×1 valide, en data URL.
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

try {
  db.migrate();
  const ts = now();
  // Pays sans modèle prédéfini  et pays avec modèle prédéfini (Congo).
  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan, created_at, updated_at)
       VALUES ('tnt_rm_sn', 'École Test sans profil', 'ecole', 'ecole', ?, ?, 'FCFA', 'rm@ecole.test', '+221000000', 'actif', 'essentiel', ?, ?)`, NO_PROFILE_NAME, NO_PROFILE, ts, ts);
  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan, created_at, updated_at)
       VALUES ('tnt_rm_cg', 'Lycée Congo Test', 'ecole', 'ecole', 'Congo', ?, 'FCFA', 'rm2@ecole.test', '+242000000', 'actif', 'essentiel', ?, ?)`, WITH_PROFILE, ts, ts);

  console.log('Pays sans modèle prédéfini');
  let profile = rp.reportProfileFor('tnt_rm_sn', { countryCode: NO_PROFILE, country: NO_PROFILE_NAME });
  check(profile.validation === 'en_attente', 'un pays sans modèle prédéfini est « en attente de validation »');
  check(profile.usesGenericBase === true, 'le modèle générique reste utilisable en attendant');
  check(rp.reportProfileFor('tnt_rm_cg', { countryCode: WITH_PROFILE }).validation === 'valide', 'un pays avec modèle prédéfini est validé');

  console.log('Envoi par la direction');
  check(await statusOf(() => rp.createReportModelRequest('tnt_rm_sn', { reference: 'data:text/plain;base64,AAAA' })) === 400,
    'un fichier qui n’est pas une image est refusé (400)');
  const created = rp.createReportModelRequest('tnt_rm_sn', { reference: PNG, referenceName: 'bulletin.png' });
  check(created.status === 'pending' && created.countryCode === NO_PROFILE, 'la demande est créée en attente pour le pays');
  check(!('reference' in created), 'la demande renvoyée ne contient pas l’image');
  check(await statusOf(() => rp.createReportModelRequest('tnt_rm_sn', { reference: PNG })) === 409,
    'une seconde demande pendant qu’une autre est en attente est refusée (409)');
  const mine = rp.listReportModelRequests({ schoolId: 'tnt_rm_sn' });
  check(mine.length === 1 && !('reference' in mine[0]), 'la liste de l’établissement ne contient pas l’image');
  check(!JSON.stringify(rp.reportProfileFor('tnt_rm_sn', { countryCode: NO_PROFILE })).includes('iVBOR'),
    'le bulletin de l’établissement ne contient jamais l’image officielle');

  console.log('Refus');
  const rejected = rp.reviewReportModelRequest(created.id, { decision: 'reject', note: 'Image illisible, merci de la refaire.' });
  check(rejected.status === 'rejected' && rejected.reviewNote.startsWith('Image illisible'), 'refus enregistré avec son motif');
  check(rp.reportProfileFor('tnt_rm_sn', { countryCode: NO_PROFILE }).validation === 'en_attente', 'un refus ne valide pas le pays');
  check(await statusOf(() => rp.reviewReportModelRequest(created.id, { decision: 'approve' })) === 409,
    'une demande déjà refusée ne se traite plus (409)');

  console.log('Validation par la super-administration');
  const second = rp.createReportModelRequest('tnt_rm_sn', { reference: PNG, referenceName: 'officiel.png' });
  const approved = rp.reviewReportModelRequest(second.id, { decision: 'approve' });
  check(approved.status === 'approved', 'la demande est validée');
  profile = rp.reportProfileFor('tnt_rm_sn', { countryCode: NO_PROFILE, country: NO_PROFILE_NAME });
  check(profile.validation === 'valide', 'le pays est validé après approbation');
  const ref = rp.countryReference(NO_PROFILE);
  check(ref.reference === PNG && ref.referenceName === 'officiel.png', 'le modèle officiel est accessible à la super-administration');
  check(await statusOf(() => rp.countryReference(WITH_PROFILE)) === 404, 'pas de modèle officiel : 404');
  check(all("SELECT action FROM audit_log WHERE action IN ('bulletin_pays.demande_creee','bulletin_pays.demande_refusee','bulletin_pays.modele_valide')").length >= 3,
    'envoi, refus et validation sont journalisés');

  console.log('Blocs, emblème et réinitialisation');
  const EMBLEM = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
  check(await statusOf(() => rp.saveCountryReportProfile(NO_PROFILE, { emblem: 'javascript:alert(1)' })) === 400,
    'un emblème qui n’est pas une image est refusé');
  rp.saveCountryReportProfile(NO_PROFILE, { blocks: { photo: false }, emblem: EMBLEM });
  profile = rp.reportProfileFor('tnt_rm_sn', { countryCode: NO_PROFILE });
  check(profile.blocks.photo === false && profile.blocks.qr === true, 'un bloc masqué ne masque que lui (photo)');
  check(profile.emblem === EMBLEM, 'l’emblème du pays est appliqué au bulletin');
  rp.resetCountryReportProfile(NO_PROFILE);
  check(rp.countryReference(NO_PROFILE).reference === PNG, 'réinitialiser les réglages conserve le modèle officiel');
  check(rp.reportProfileFor('tnt_rm_sn', { countryCode: NO_PROFILE }).validation === 'valide', 'réinitialiser conserve la validation');
  check(rp.reportProfileFor('tnt_rm_sn', { countryCode: NO_PROFILE }).blocks.photo === true, 'réinitialiser rétablit les blocs par défaut');
  const listed = rp.countryReportProfilesList().find((item) => item.code === NO_PROFILE);
  check(listed.validated === true && listed.hasReference === true && listed.referenceName === 'officiel.png',
    'la liste de la super-administration signale la validation et le modèle reçu');
  check(!JSON.stringify(listed).includes('iVBOR'), 'la liste de pays ne charge pas l’image officielle');
} finally {
  db.close?.();
  await rm(dir, { recursive: true, force: true });
}

if (failures) {
  console.error(`\n${failures} vérification(s) en échec.`);
  process.exit(1);
}
console.log('\n✓ Modèles officiels des bulletins vérifiés : envoi, validation, refus, blocs et emblème.');
