#!/usr/bin/env node
// Contrôle des coordonnées globales du secrétariat et des logos super-admin.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const dir = await mkdtemp(join(tmpdir(), 'sna-platform-content-'));
const databaseFile = join(dir, 'test.db');
function openTestDatabase() {
  const db = new DatabaseSync(databaseFile);
  db.exec('PRAGMA busy_timeout=5000');
  return db;
}
const child = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env, PORT: String(port), DB_FILE: databaseFile, SEED_DEMO: '1', NODE_ENV: 'development', EMAIL_CODE_TEST_BYPASS: '1', MODULES_ENFORCE: '0',
    SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', OPENAI_API_KEY: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Démarrage trop long')), 30000);
    child.stdout.on('data', (data) => {
      if (String(data).includes('School Net Academy —')) { clearTimeout(timer); resolve(); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Serveur arrêté : ${code}`)); });
  });

  async function request(path, method = 'GET', body, cookie = '') {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const bytes = Buffer.from(await response.arrayBuffer());
    const contentType = response.headers.get('content-type') ?? '';
    const text = contentType.includes('application/json') ? bytes.toString('utf8') : '';
    return {
      status: response.status, text, data: text ? JSON.parse(text) : null,
      contentType, bytes,
      cookie: response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; '),
    };
  }
  async function api(cookie, method, path, body, expected = 200) {
    const result = await request(path, method, body, cookie);
    assert.equal(result.status, expected, `${method} ${path}: ${result.text}`);
    return result.data;
  }
  async function login(email) {
    const result = await request('/api/auth/login', 'POST', { email, password: 'demo1234' });
    assert.equal(result.status, 200, result.text);
    assert(result.cookie, `Session absente pour ${email}.`);
    return result.cookie;
  }

  const owner = await login('superadmin@schoolnet.academy');
  const platformManager = await login('gestion@schoolnet.academy');
  const schoolAdmin = await login('direction@schoolnet.academy');
  const before = (await api(owner, 'GET', '/api/content')).content;
  assert.equal(before.video.url, '/videos/school-net-academy-presentation.mp4');
  assert.equal(before.video.enabled, true);

  await api(owner, 'PUT', '/api/platform/content', {
    illustrations: [
      { src: '/images/ecoliers-classe.jpg', alt: 'Première description' },
      { src: '/images/ecoliers-classe.jpg', alt: 'Copie en double' },
    ],
    social: {
      facebook: 'https://social.example.test/school/',
      instagram: 'https://social.example.test/school',
      linkedin: 'https://social.example.test/company',
      youtube: '', tiktok: '', x: '',
    },
  });
  const deduplicatedContent = (await api('', 'GET', '/api/content')).content;
  assert.equal(deduplicatedContent.illustrations.length, 1, 'les illustrations CMS identiques ne doivent apparaître qu’une fois');
  assert.equal(deduplicatedContent.illustrations[0].alt, 'Première description');
  assert.equal(deduplicatedContent.social.facebook, 'https://social.example.test/school/');
  assert.equal(deduplicatedContent.social.instagram, '', 'un même lien social ne doit pas apparaître sous deux réseaux');
  const contentDb = openTestDatabase();
  assert.equal(JSON.parse(contentDb.prepare("SELECT value FROM site_content WHERE key='illustrations'").get().value).length, 1,
    'les doublons d’illustrations sont éliminés avant écriture en base');
  contentDb.close();
  await api(owner, 'POST', '/api/platform/content/reset', { section: 'illustrations' });
  await api(owner, 'POST', '/api/platform/content/reset', { section: 'social' });
  const legacyContentDb = openTestDatabase();
  legacyContentDb.prepare(`INSERT OR REPLACE INTO site_content(key,value,updated_at,updated_by)
    VALUES('illustrations',?,?,?)`).run(JSON.stringify([
      { src: '/images/campus-community.jpg', alt: 'Ancienne photo de bibliothèque' },
      { src: '/images/campus-community.webp', alt: 'Copie moderne' },
    ]), new Date().toISOString(), null);
  legacyContentDb.close();
  const migratedImages = (await api('', 'GET', '/api/content')).content.illustrations;
  assert.equal(migratedImages.length, 1, 'l’ancienne variante JPEG retirée ne doit pas produire de doublon ou de lien cassé');
  assert.equal(migratedImages[0].src, '/images/campus-community.webp');
  assert.equal(migratedImages[0].alt, 'Ancienne photo de bibliothèque');
  await api(owner, 'POST', '/api/platform/content/reset', { section: 'illustrations' });
  console.log('✓ CMS public : les doublons d’illustrations/liens sociaux sont supprimés et les anciens liens JPEG sont normalisés.');

  const privateContent = (await api(owner, 'GET', '/api/platform/content')).content;
  const pricing = structuredClone(privateContent.pricing);
  pricing.plans.find((plan) => plan.id === 'essentiel').price = 17_000;
  pricing.plans.find((plan) => plan.id === 'pro').price = 47_000;
  pricing.plans.find((plan) => plan.id === 'universite').price = 2_000_000;
  await api(owner, 'PUT', '/api/platform/content', { pricing });
  const publicPricing = (await api('', 'GET', '/api/content')).content.pricing.plans;
  // Le site public n'expose plus aucun montant d'abonnement : tarifs et règlement sont dans l'espace privé.
  for (const plan of publicPricing) {
    assert.equal(Object.hasOwn(plan, 'price'), false, `le tarif de ${plan.name} n’est pas publié`);
    assert.equal(Object.hasOwn(plan, 'priceFcfa'), false);
  }
  const publicCatalog = await api('', 'GET', '/api/platform/catalog?currency=XAF');
  assert.equal(Object.hasOwn(publicCatalog.plans.find((plan) => plan.id === 'essentiel'), 'priceFcfa'), false, 'le catalogue public ne montre pas de prix');
  assert.equal(Object.hasOwn(publicCatalog.plans.find((plan) => plan.id === 'pro'), 'localPrice'), false);
  // Le tarif privé reste disponible à l'administration (catalogue admin) : il suit toujours le CMS.
  const privateCatalog = await api(owner, 'GET', '/api/platform/catalog/admin?currency=XAF');
  assert.equal(privateCatalog.plans.find((plan) => plan.id === 'essentiel').priceFcfa, 17_000);
  assert.deepEqual(publicCatalog.plans.map((plan) => plan.id), ['essentiel', 'pro'],
    'le catalogue public ne propose que les offres Essentiel et Pro');
  const adminCatalog = await api(owner, 'GET', '/api/platform/catalog/admin?currency=CDF');
  assert.equal(adminCatalog.plans.find((plan) => plan.id === 'universite').priceFcfa, 2_000_000);
  assert.equal(adminCatalog.plans.find((plan) => plan.id === 'universite').localPrice, 9_600_000);
  await api(schoolAdmin, 'GET', '/api/platform/catalog/admin', undefined, 403);
  await api(owner, 'POST', '/api/platform/content/reset', { section: 'pricing' });
  console.log('✓ Tarifs : le catalogue suit le CMS; le prix Université reste privé et accessible uniquement au catalogue admin.');
  await api(owner, 'PUT', '/api/platform/content', {
    video: {
      enabled: true,
      url: 'https://cdn.example.test/school-intro.webm',
      posterUrl: 'https://cdn.example.test/school-intro.jpg',
      subtitlesUrl: 'https://cdn.example.test/school-intro-fr.vtt',
    },
  });
  const publishedVideo = (await api('', 'GET', '/api/content')).content.video;
  assert.equal(publishedVideo.url, 'https://cdn.example.test/school-intro.webm');
  assert.equal(publishedVideo.posterUrl, 'https://cdn.example.test/school-intro.jpg');
  await api(owner, 'PUT', '/api/platform/content', {
    video: { enabled: true, url: 'javascript:alert(1)', posterUrl: '', subtitlesUrl: '' },
  }, 400);
  await api(owner, 'PUT', '/api/platform/content', {
    video: { enabled: true, url: 'https://cdn.example.test/watch', posterUrl: '', subtitlesUrl: '' },
  }, 400);
  await api(schoolAdmin, 'PUT', '/api/platform/content', {
    video: { enabled: false, url: '', posterUrl: '', subtitlesUrl: '' },
  }, 403);
  await api(owner, 'POST', '/api/platform/content/reset', { section: 'video' });
  assert.equal((await api('', 'GET', '/api/content')).content.video.url, before.video.url);
  const legacyEmail = 'businesscongo.inf@gmail.com';
  await api(owner, 'PUT', '/api/platform/content', {
    contact: { email: legacyEmail, phone: '+242 06 000 00 01' },
    secretariat: { phone: '+242 06 000 00 02', email: legacyEmail, hours: 'lundi au vendredi, 7h30 – 16h00.' },
    legal: { contactEmail: legacyEmail },
  });
  const privateContacts = (await api(owner, 'GET', '/api/platform/content')).content;
  assert.equal(privateContacts.contact.email, legacyEmail, 'Le propriétaire doit pouvoir identifier et corriger une ancienne valeur dans le CMS.');
  const legacyPublic = (await api('', 'GET', '/api/content')).content;
  assert.equal(legacyPublic.contact.email, '', 'Une ancienne adresse signalée incorrecte ne doit pas être exposée au public.');
  assert.equal(legacyPublic.secretariat.email, '');
  assert.equal(legacyPublic.legal.contactEmail, '');

  await api(owner, 'PUT', '/api/platform/content', {
    contact: { email: 'sales@example.test', phone: '+242 06 111 11 11' },
    secretariat: { phone: '+242 06 222 22 22', email: 'support@example.test', hours: 'lundi au vendredi, 8h00 – 16h00.' },
  });
  const published = (await api('', 'GET', '/api/content')).content;
  assert.equal(published.contact.email, 'sales@example.test');
  assert.equal(published.contact.phone, '+242 06 111 11 11');
  assert.equal(published.secretariat.phone, '+242 06 222 22 22');
  assert.equal(published.secretariat.email, 'support@example.test');
  await api(platformManager, 'PUT', '/api/platform/content', { contact: { phone: '+242 06 000 00 00' } }, 403);
  await api(schoolAdmin, 'PUT', '/api/platform/content', { contact: { phone: '+242 06 000 00 00' } }, 403);
  await api(schoolAdmin, 'PUT', '/api/platform/content', { secretariat: { phone: '+242 06 000 00 00' } }, 403);
  await api(owner, 'PUT', '/api/platform/content', { contact: { email: 'adresse-invalide' } }, 400);
  await api(owner, 'PUT', '/api/platform/content', { secretariat: { email: 'adresse-invalide' } }, 400);
  console.log('✓ Coordonnées : contrôle propriétaire, validation, séparation CMS et masquage public des anciennes adresses vérifiés.');

  const originalLegal = structuredClone(before.legal);
  const legalUpdate = structuredClone(originalLegal);
  legalUpdate.updatedAt = '2 novembre 2026';
  legalUpdate.terms.intro = 'Version de test persistée des conditions générales.';
  legalUpdate.privacy.sections[0].body = 'Version de test persistée des informations de confidentialité.';
  await api(owner, 'PUT', '/api/platform/content', { legal: legalUpdate });
  assert.deepEqual((await api('', 'GET', '/api/content')).content.legal, legalUpdate,
    'Les textes légaux modifiés doivent être persistés et publiés.');
  await api(platformManager, 'PUT', '/api/platform/content', { legal: legalUpdate }, 403);
  await api(schoolAdmin, 'PUT', '/api/platform/content', { legal: legalUpdate }, 403);
  await api(platformManager, 'POST', '/api/platform/content/reset', { section: 'legal' }, 403);
  await api(schoolAdmin, 'POST', '/api/platform/content/reset', { section: 'legal' }, 403);
  assert.deepEqual((await api('', 'GET', '/api/content')).content.legal, legalUpdate,
    'Un rôle autre que owner ne doit ni modifier ni réinitialiser les textes légaux.');
  const legalReset = await api(owner, 'POST', '/api/platform/content/reset', { section: 'legal' });
  assert.equal(legalReset.reset, 'legal');
  assert.deepEqual((await api('', 'GET', '/api/content')).content.legal, originalLegal,
    'La réinitialisation doit rétablir les textes légaux par défaut.');
  console.log('✓ CMS légal : persistance publique, écritures/réinitialisation réservées au owner et retour aux valeurs par défaut vérifiés.');

  const teamBefore = await api(schoolAdmin, 'GET', '/api/team');
  const tenantId = teamBefore.school?.id;
  const usedSeats = Number(teamBefore.summary?.active ?? 0);
  const originalSeatLimit = Number(teamBefore.summary?.seatLimit ?? 0);
  assert(tenantId && usedSeats > 0, 'l’établissement et ses comptes actifs doivent être présents');
  assert(originalSeatLimit >= usedSeats, 'la limite initiale doit couvrir les comptes actifs');
  assert(teamBefore.items.every((member) => ['admin', 'staff', 'teacher'].includes(member.role)),
    'la liste de l’équipe ne doit pas inclure les comptes parents ou élèves');

  await api(schoolAdmin, 'PUT', '/api/modules/notes', { enabled: false });
  let schoolModules = await api(schoolAdmin, 'GET', '/api/modules');
  assert.equal(schoolModules.modules.find((item) => item.code === 'notes').source, 'ecole');
  assert.equal(schoolModules.modules.find((item) => item.code === 'notes').enabled, false);
  await api(owner, 'PUT', `/api/platform/tenants/${tenantId}/modules`, { module: 'notes', enabled: true });
  schoolModules = await api(schoolAdmin, 'GET', '/api/modules');
  assert.equal(schoolModules.modules.find((item) => item.code === 'notes').source, 'plateforme');
  assert.equal(schoolModules.modules.find((item) => item.code === 'notes').enabled, true,
    'la décision plateforme prime sur la préférence de l’établissement');
  await api(schoolAdmin, 'PUT', '/api/modules/notes', { enabled: false }, 403);
  await api(owner, 'PUT', `/api/platform/tenants/${tenantId}/modules`, { module: 'notes', enabled: false });
  await api(schoolAdmin, 'GET', '/api/grades', undefined, 403);
  const platformControl = (await api(schoolAdmin, 'GET', '/api/modules')).modules.find((item) => item.code === 'notes');
  assert.equal(platformControl.enabled, false);
  assert.equal(platformControl.source, 'plateforme');
  await api(owner, 'PUT', `/api/platform/tenants/${tenantId}/modules`, { reset: true });
  schoolModules = await api(schoolAdmin, 'GET', '/api/modules');
  assert.equal(schoolModules.modules.find((item) => item.code === 'notes').enabled, false,
    'réinitialiser le contrôle plateforme restaure la préférence de l’école');
  assert.equal(schoolModules.modules.find((item) => item.code === 'notes').source, 'ecole');
  await api(schoolAdmin, 'PUT', '/api/modules/notes', { enabled: true });
  await api(schoolAdmin, 'GET', '/api/grades');

  const listedBefore = (await api(owner, 'GET', '/api/platform/tenants')).items.find((item) => item.id === tenantId);
  assert.equal(listedBefore?.users, usedSeats, 'la fiche plateforme affiche les comptes d’équipe actifs consommant des sièges');
  await api(owner, 'PATCH', `/api/platform/tenants/${tenantId}`, { seats: usedSeats });
  await api(platformManager, 'PATCH', `/api/platform/tenants/${tenantId}`, { seats: usedSeats + 1 }, 403);

  const suffix = String(Date.now());
  const memberBody = { name: 'Compte Limité', email: `quota.${suffix}@example.test`, staffRole: 'comptable' };
  await api(schoolAdmin, 'POST', '/api/team', memberBody, 409);
  await api(owner, 'PATCH', `/api/platform/tenants/${tenantId}`, { seats: usedSeats + 1 });
  const createdMember = await api(schoolAdmin, 'POST', '/api/team', memberBody, 201);
  const teamAfterCreate = await api(schoolAdmin, 'GET', '/api/team');
  assert.equal(teamAfterCreate.summary.active, usedSeats + 1, 'l’augmentation manuelle ouvre une place supplémentaire');

  await api(owner, 'PATCH', `/api/platform/tenants/${tenantId}`, { seats: usedSeats });
  await api(schoolAdmin, 'PATCH', `/api/team/${createdMember.member.id}`, { status: 'suspendu' });
  await api(schoolAdmin, 'PATCH', `/api/team/${createdMember.member.id}`, { status: 'actif' }, 409);
  await api(owner, 'PATCH', `/api/platform/tenants/${tenantId}`, { seats: usedSeats + 1 });
  await api(schoolAdmin, 'PATCH', `/api/team/${createdMember.member.id}`, { status: 'actif' });
  await api(schoolAdmin, 'PATCH', `/api/team/${createdMember.member.id}`, { status: 'suspendu' });
  await api(owner, 'PATCH', `/api/platform/tenants/${tenantId}`, { seats: originalSeatLimit });
  console.log('✓ Sièges équipe : modification réservée au super-administrateur, création/réactivation plafonnées côté serveur.');

  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const db = openTestDatabase();
  const tenant = db.prepare('SELECT id FROM tenants ORDER BY created_at LIMIT 1').get();
  assert(tenant?.id, 'Aucun établissement de démonstration.');
  db.prepare('UPDATE tenants SET logo_url = ?, updated_at = ? WHERE id = ?').run(image, new Date().toISOString(), tenant.id);
  db.close();

  const list = await api(owner, 'GET', '/api/platform/tenants');
  const listed = list.items.find((item) => item.id === tenant.id);
  assert(listed?.logoUrl?.startsWith(`/api/platform/tenants/${tenant.id}/logo?v=`), 'Le logo séparé ne figure pas dans la liste super-admin.');
  const logo = await request(listed.logoUrl, 'GET', undefined, owner);
  assert.equal(logo.status, 200, logo.text);
  assert(logo.contentType.startsWith('image/png'), `MIME inattendu : ${logo.contentType}`);
  assert(logo.bytes.length > 8, 'Flux d’image vide.');
  const unauthorized = await request(listed.logoUrl);
  assert.equal(unauthorized.status, 401, 'Le flux du logo doit rester réservé à la plateforme.');

  console.log('✓ Contenu plateforme : vidéo publique configurable/validée, secrétariat séparé, accès propriétaire et logo sécurisé vérifiés.');
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  await rm(dir, { recursive: true, force: true });
}
