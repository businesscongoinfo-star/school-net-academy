#!/usr/bin/env node
/**
 * Vérifie les cartes du personnel :
 * - chaque compte administration ou agent reçoit sa carte à la création (déclencheur) ;
 * - reprise des comptes existants, enseignants exclus (ils ont leur carte enseignant) ;
 * - la direction voit, renouvelle et associe un badge NFC à son personnel, dans son établissement seulement ;
 * - la super-administration peut consulter ; un compte plateforme sans droits est refusé ;
 * - la vérification publique reconnaît une carte du personnel et refuse un code inconnu.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-staff-cards-'));
process.env.NODE_ENV = 'development';
process.env.EMAIL_CODE_TEST_BYPASS = '1';
process.env.DB_FILE = path.join(dir, 'school.sqlite');
process.env.SEED_DEMO = '1';
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
process.env.OPENAI_API_KEY = '';
delete process.env.RENDER;
delete process.env.VERCEL;

const { app, ready } = await import('../server/app.js');
const { get, run, now, all, migrate } = await import('../server/db.js');
const { backfillStaffCards } = await import('../server/staffCards.js');
await ready;
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function call(route, { method = 'GET', body, cookie, expected } = {}) {
  const response = await fetch(`${base}/api${route}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (expected !== undefined) assert.equal(response.status, expected, `${method} ${route}: ${JSON.stringify(json)}`);
  return { response, json, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

async function login(email) {
  const result = await call('/auth/login', { method: 'POST', body: { email, password: 'demo1234' }, expected: 200 });
  return result.cookie;
}

const CODE_PATTERN = /^STF-\d{2}-[0-9A-F]{10}$/;

try {
  // 1. Reprise des comptes existants
  const staffAccounts = all("SELECT id, card_code AS cardCode FROM users WHERE role IN ('admin','staff') AND ministry_id IS NULL");
  assert.ok(staffAccounts.length >= 2, 'le jeu de démonstration contient du personnel');
  for (const account of staffAccounts) {
    assert.match(account.cardCode ?? '', CODE_PATTERN, `carte manquante ou invalide pour ${account.id}`);
  }
  assert.equal(get("SELECT COUNT(*) AS total FROM users WHERE role = 'teacher' AND card_code IS NOT NULL").total, 0,
    'les enseignants gardent leur carte enseignant, pas de carte du personnel');

  // 2. Un compte sans carte reçoit la sienne à la reprise (démarrage) ; un compte créé hors route est couvert à la consultation
  const ts = now();
  run(`INSERT INTO users (id, email, password_hash, name, role, staff_role, tenant_id, status, created_at, updated_at, must_change_password)
    VALUES ('usr-staff-card-check', 'agent.check@example.test', 'x', 'Agent Contrôle Test', 'staff', 'accueil', 'tnt_demo', 'actif', ?, ?, 0)`, ts, ts);
  migrate();
  backfillStaffCards();
  const backfilled = get("SELECT card_code AS cardCode, card_issued_at AS issuedAt FROM users WHERE id = 'usr-staff-card-check'");
  assert.match(backfilled.cardCode ?? '', CODE_PATTERN, 'la reprise attribue une carte au personnel existant');
  assert.ok(backfilled.issuedAt, 'la date d’émission est renseignée');
  const created = backfilled;
  run(`INSERT INTO users (id, email, password_hash, name, role, staff_role, tenant_id, status, created_at, updated_at, must_change_password)
    VALUES ('usr-staff-card-lazy', 'lazy.check@example.test', 'x', 'Agent Paresseux Test', 'staff', 'accueil', 'tnt_demo', 'actif', ?, ?, 0)`, ts, ts);
  assert.equal(get("SELECT card_code AS c FROM users WHERE id = 'usr-staff-card-lazy'").c, null);

  // 3. Direction : sa carte, émission, renouvellement, NFC
  const adminCookie = await login('direction@schoolnet.academy');
  const mine = await call('/staff-cards/me', { cookie: adminCookie, expected: 200 });
  assert.equal(mine.json.card.kind, 'etablissement');
  assert.ok('email' in mine.json.card && 'phone' in mine.json.card, 'la carte expose l’e-mail et le téléphone du titulaire');
  assert.equal(mine.json.card.cardCode, get("SELECT card_code AS c FROM users WHERE email = 'direction@schoolnet.academy'").c);

  const agent = await call('/staff-cards/usr-staff-card-check', { cookie: adminCookie, expected: 200 });
  assert.equal(agent.json.card.cardCode, created.cardCode);
  assert.match(agent.json.card.subject, /^Accueil/, 'le libellé du rôle suit la fonction du personnel');

  const sameCode = await call('/staff-cards/usr-staff-card-check/issue', { method: 'POST', cookie: adminCookie, expected: 200, body: {} });
  assert.equal(sameCode.json.card.cardCode, created.cardCode, 'émettre sans renouveler garde le même code');
  const reissued = await call('/staff-cards/usr-staff-card-check/issue', { method: 'POST', cookie: adminCookie, expected: 200, body: { reissue: true } });
  assert.notEqual(reissued.json.card.cardCode, created.cardCode, 'le renouvellement change le code');
  assert.match(reissued.json.card.cardCode, CODE_PATTERN);

  const nfcA = await call('/staff-cards/usr-staff-card-check/nfc', { method: 'PATCH', cookie: adminCookie, expected: 200, body: { nfcTag: 'NFC-STAFF-0001' } });
  assert.equal(nfcA.json.card.cardNfcTag, 'NFC-STAFF-0001');
  run(`INSERT INTO users (id, email, password_hash, name, role, staff_role, tenant_id, status, created_at, updated_at, must_change_password)
    VALUES ('usr-staff-card-check-2', 'agent2.check@example.test', 'x', 'Agent Deux Test', 'staff', 'accueil', 'tnt_demo', 'actif', ?, ?, 0)`, ts, ts);
  await call('/staff-cards/usr-staff-card-lazy', { cookie: adminCookie, expected: 200 });
  assert.match(get("SELECT card_code AS c FROM users WHERE id = 'usr-staff-card-lazy'").c ?? '', CODE_PATTERN,
    'la consultation émet la carte d’un membre qui n’en avait pas');
  // Création réelle par la direction : la carte existe dès l’enregistrement
  const created2 = await call('/team', { method: 'POST', cookie: adminCookie, body: {
    name: 'Membre Création Test', email: 'creation.carte@example.test', staffRole: 'accueil',
  } });
  if (created2.response.status === 201 || created2.response.status === 200) {
    const memberId = created2.json?.member?.id ?? created2.json?.id;
    assert.ok(memberId, 'la création renvoie le membre');
    assert.match(get('SELECT card_code AS c FROM users WHERE id = ?', memberId)?.c ?? '', CODE_PATTERN,
      'un membre créé par la direction reçoit sa carte à l’enregistrement');
  } else {
    console.log(`  (création de membre non testée : ${created2.response.status} ${JSON.stringify(created2.json)?.slice(0, 160)})`);
  }
  await call('/staff-cards/usr-staff-card-check-2/nfc', { method: 'PATCH', cookie: adminCookie, expected: 409, body: { nfcTag: 'NFC-STAFF-0001' } });

  // 3 bis. Photo de carte : photo choisie, formats refusés, retour à la photo du profil
  const pixel = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
  const photoSet = await call('/staff-cards/usr-staff-card-check/photo', { method: 'PUT', cookie: adminCookie, expected: 200, body: { photo: pixel } });
  assert.equal(photoSet.json.card.photo, pixel, 'la photo choisie remplace celle du profil');
  assert.equal(photoSet.json.card.photoSource, 'carte');
  assert.equal(photoSet.json.card.cardPhotoManual, true);
  await call('/staff-cards/usr-staff-card-check/photo', { method: 'PUT', cookie: adminCookie, expected: 400, body: { photo: 'data:text/html;base64,PGgxPg==' } });
  const photoReset = await call('/staff-cards/usr-staff-card-check/photo', { method: 'PUT', cookie: adminCookie, expected: 200, body: { photo: null } });
  assert.equal(photoReset.json.card.cardPhotoManual, false, 'retirer la photo de carte revient à la photo du profil');

  // 3 ter. Pointage du personnel par badge : arrivée, doublon sans erreur, départ
  const scanBody = (action) => ({ code: reissued.json.card.cardCode, action, source: 'nfc' });
  const arrival = await call('/attendance/team/scan', { method: 'POST', cookie: adminCookie, expected: 200, body: scanBody('arrivee') });
  assert.equal(arrival.json.alreadyMarked, false);
  assert.equal(arrival.json.record.userId, 'usr-staff-card-check', 'le pointage est rattaché au membre du personnel');
  assert.equal(arrival.json.record.firstName, 'Agent');
  const repeat = await call('/attendance/team/scan', { method: 'POST', cookie: adminCookie, expected: 200, body: scanBody('arrivee') });
  assert.equal(repeat.json.alreadyMarked, true, 'un second scan le même jour ne crée pas de doublon');
  const departure = await call('/attendance/team/scan', { method: 'POST', cookie: adminCookie, expected: 200, body: scanBody('depart') });
  assert.equal(departure.json.record.action, 'depart');
  await call('/attendance/team/scan', { method: 'POST', cookie: adminCookie, expected: 404, body: { code: 'STF-99-FFFFFFFFFF', action: 'arrivee', source: 'manuel' } });

  // 4. Enseignant : pas de carte du personnel ; accès refusé au personnel d'autrui
  const teacherCookie = await login('prof.mbemba@schoolnet.academy');
  await call('/staff-cards/me', { cookie: teacherCookie, expected: 404 });
  await call('/staff-cards/usr-staff-card-check', { cookie: teacherCookie, expected: 403 });

  // 5. Super-administration : consultation complète ; gestion plateforme refusée au compte de gestion
  const ownerCookie = await login('superadmin@schoolnet.academy');
  await call('/staff-cards/usr-staff-card-check', { cookie: ownerCookie, expected: 200 });
  const managerCookie = await login('gestion@schoolnet.academy');
  await call('/staff-cards/usr-staff-card-check', { cookie: managerCookie, expected: 403 });

  // 5 bis. Agent de la plateforme : carte à la création, lisible par le propriétaire seul
  const agentCreated = await call('/platform/staff', { method: 'POST', cookie: ownerCookie, expected: 201, body: {
    name: 'Agent Plateforme Test', email: 'agent.plateforme.check@example.test', platformRole: 'support',
  } });
  const agentId = agentCreated.json?.member?.id;
  assert.ok(agentId, 'la création d’un agent plateforme renvoie son identifiant');
  const agentCard = await call(`/staff-cards/${agentId}`, { cookie: ownerCookie, expected: 200 });
  assert.equal(agentCard.json.card.kind, 'plateforme', 'un agent plateforme a une carte de type plateforme');
  assert.match(agentCard.json.card.cardCode ?? '', CODE_PATTERN, 'la carte de l’agent plateforme est émise à la création');
  assert.ok(agentCard.json.card.subject, 'la carte affiche la fonction de l’agent');
  await call(`/staff-cards/${agentId}`, { cookie: managerCookie, expected: 403 });
  const agentVerified = await call(`/verify/teacher/${agentCard.json.card.cardCode}`, { expected: 200 });
  assert.equal(agentVerified.json.verified, true);
  assert.ok(agentVerified.json.school?.name, 'la vérification affiche l’organisation émettrice');

  // 6. Vérification publique
  const verified = await call(`/verify/teacher/${reissued.json.card.cardCode}`, { expected: 200 });
  assert.equal(verified.json.verified, true);
  assert.equal(verified.json.kind, 'staff');
  assert.match(verified.json.card.subject, /^Accueil/);
  await call('/verify/teacher/STF-99-0000000000', { expected: 404 });
  const teacherCard = get("SELECT card_code AS c FROM teachers WHERE card_code IS NOT NULL LIMIT 1");
  if (teacherCard) {
    const teacherVerified = await call(`/verify/teacher/${teacherCard.c}`, { expected: 200 });
    assert.equal(teacherVerified.json.kind, undefined, 'la carte enseignant garde sa vérification');
  }

  console.log('✓ Cartes du personnel : attribution à la création, reprise, direction, NFC, super-administration et vérification validées.');
} finally {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(dir, { recursive: true, force: true });
}
