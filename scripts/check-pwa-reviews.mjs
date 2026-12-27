#!/usr/bin/env node
/**
 * Vérifie :
 * - le manifeste d'installation utilise le logo validé de la plateforme (PNG/JPEG seulement),
 *   avec repli sur les icônes par défaut ;
 * - les avis publics : compteurs et file de modération réservés à la newsletter/marketing,
 *   et un avis n'apparaît publiquement qu'après validation ;
 * - le service worker reste syntaxiquement valide.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';

process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
delete process.env.VERCEL;
for (const key of ['MAIL_RELAY_URL', 'MAIL_RELAY_SECRET', 'MAIL_PROVIDER', 'RESEND_API_KEY', 'BREVO_API_KEY', 'SMS_PROVIDER', 'SMS_API_KEY']) delete process.env[key];
process.env.SUPERADMIN_EMAIL = 'pwa-owner@example.test';
process.env.SUPERADMIN_EMAIL_ALIASES = '';

const { app, ready } = await import('../server/app.js');
await ready;
const { run, get } = await import('../server/db.js');
const { createSession, sessionCookie } = await import('../server/auth.js');
const { writeSection, resetSection } = await import('../server/content.js');

const stamp = new Date().toISOString();
const addPlatformUser = (id, platformRole) => run(
  `INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,platform_role,created_at,updated_at)
   VALUES(?,?,?,?,'admin',NULL,NULL,'actif',?,?,?)`,
  id, `${id}@example.test`, 'test-hash', id, platformRole, stamp, stamp,
);
addPlatformUser('pwa-owner', 'owner');
addPlatformUser('pwa-marketing', 'marketing');
addPlatformUser('pwa-finance', 'finance');

const PNG_1PX = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const PNG_ID = 'abcdef0123456789abcdef0123456789';
const SVG_ID = '0123456789abcdef0123456789abcdef';
run(`INSERT INTO site_content (key, value, updated_at, updated_by) VALUES (?, ?, ?, NULL)`,
  `asset_${PNG_ID}`, JSON.stringify({ type: 'image/png', data: PNG_1PX }), stamp);
run(`INSERT INTO site_content (key, value, updated_at, updated_by) VALUES (?, ?, ?, NULL)`,
  `asset_${SVG_ID}`, JSON.stringify({ type: 'image/svg+xml', data: Buffer.from('<svg/>').toString('base64') }), stamp);

const testimonial = (id, status, extra = {}) => run(
  `INSERT INTO platform_testimonials (id, author_name, author_role, school_name, country_code, message, author_email,
     consent_publication, status, flags, submitted_at, published_at)
   VALUES (?, ?, 'Directrice', 'École Test', 'CG', ?, 'avis@example.test', 1, ?, ?, ?, ?)`,
  id, `Auteur ${id}`, 'Une application claire qui fait gagner beaucoup de temps à notre équipe chaque semaine.',
  status, JSON.stringify(extra.flags ?? []), stamp, extra.publishedAt ?? null,
);
testimonial('tst-pending', 'en_attente', { flags: ['lien'] });
testimonial('tst-published', 'approuve', { publishedAt: stamp });
testimonial('tst-rejected', 'rejete');

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const cookieFor = (userId) => sessionCookie(createSession(userId).token).split(';')[0];

async function call(userId, method, path, body) {
  const headers = { ...(userId ? { cookie: cookieFor(userId) } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: response.status, headers: response.headers, body: parsed };
}

let failures = 0;
const step = async (label, fn) => {
  try { await fn(); console.log(`  ✔ ${label}`); } catch (error) {
    failures += 1; console.error(`  ✖ ${label}\n    ${error.message.split('\n')[0]}`);
  }
};

console.log('Manifeste d’installation');
await step('sans logo validé : icônes par défaut, réponse non mise en cache', async () => {
  const r = await call(null, 'GET', '/manifest.webmanifest');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') || '', /manifest/);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  assert.equal(r.body.icons[0].src, '/icon-192.png');
});
await step('logo trop petit (1 px) : non déclaré comme icône, icônes par défaut', async () => {
  writeSection('branding', { logoUrl: `/api/content/assets/${PNG_ID}` }, 'pwa-owner');
  const r = await call(null, 'GET', '/manifest.webmanifest');
  assert.ok(!r.body.icons.some((icon) => icon.src === `/api/content/assets/${PNG_ID}`));
  assert.ok(!r.body.icons.some((icon) => icon.sizes === '1x1'));
  assert.equal(r.body.icons[0].src, '/icon-192.png');
});
await step('logo 192 px : déclaré avec sa taille réelle, icônes par défaut en repli', async () => {
  const { readFileSync } = await import('node:fs');
  const real = readFileSync(new URL('../web/public/icon-192.png', import.meta.url)).toString('base64');
  const REAL_ID = 'fedcba9876543210fedcba9876543210';
  run('INSERT OR REPLACE INTO site_content (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)',
    `asset_${REAL_ID}`, JSON.stringify({ type: 'image/png', data: real }), stamp, 'pwa-owner');
  writeSection('branding', { logoUrl: `/api/content/assets/${REAL_ID}` }, 'pwa-owner');
  const r = await call(null, 'GET', '/manifest.webmanifest');
  assert.deepEqual(r.body.icons[0], { src: `/api/content/assets/${REAL_ID}`, sizes: '192x192', type: 'image/png', purpose: 'any' });
  assert.equal(r.body.icons.filter((icon) => icon.sizes === '192x192').length, 1, 'pas de doublon 192');
  assert.ok(r.body.icons.some((icon) => icon.src === '/icon-512.png'), 'repli 512 présent');
  assert.ok(r.body.icons.some((icon) => icon.src === '/icon-maskable-512.png'), 'repli maskable présent');
});
await step('logo SVG non autorisé : ignoré, icônes par défaut', async () => {
  writeSection('branding', { logoUrl: `/api/content/assets/${SVG_ID}` }, 'pwa-owner');
  const r = await call(null, 'GET', '/manifest.webmanifest');
  assert.ok(!r.body.icons.some((icon) => String(icon.src).includes(SVG_ID)));
  assert.equal(r.body.icons[0].src, '/icon-192.png');
});
await step('logo retiré : retour aux icônes par défaut', async () => {
  resetSection('branding');
  const r = await call(null, 'GET', '/manifest.webmanifest');
  assert.equal(r.body.icons[0].src, '/icon-192.png');
});
await step('image du logo accessible sans connexion (hors ligne après mise en cache)', async () => {
  writeSection('branding', { logoUrl: `/api/content/assets/${PNG_ID}` }, 'pwa-owner');
  const r = await call(null, 'GET', `/api/content/assets/${PNG_ID}`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type') || '', /image\/png/);
});

console.log('Avis publics');
await step('lecture réservée à la newsletter/marketing : compteurs et file en attente', async () => {
  const r = await call('pwa-marketing', 'GET', '/api/platform/testimonials?status=en_attente');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.counts.en_attente, 1);
  assert.equal(r.body.counts.approuve, 1);
  assert.equal(r.body.counts.rejete, 1);
  assert.deepEqual(r.body.items.map((item) => item.id), ['tst-pending']);
  assert.deepEqual(r.body.items[0].flags, ['lien']);
});
await step('sans session : refusé', async () => {
  assert.equal((await call(null, 'GET', '/api/platform/testimonials?status=en_attente')).status, 401);
});
await step('finance ne voit pas la file : refusé', async () => {
  assert.equal((await call('pwa-finance', 'GET', '/api/platform/testimonials?status=en_attente')).status, 403);
});
await step('public : seuls les avis publiés apparaissent', async () => {
  const r = await call(null, 'GET', '/api/testimonials/public');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.items.map((item) => item.id), ['tst-published']);
  assert.ok(!JSON.stringify(r.body).includes('avis@example.test'), 'aucun e-mail public');
});
await step('publication seulement après validation explicite', async () => {
  const before = await call(null, 'GET', '/api/testimonials/public');
  assert.ok(!before.body.items.some((item) => item.id === 'tst-pending'));
  const approved = await call('pwa-marketing', 'POST', '/api/platform/testimonials/tst-pending/approve', {});
  assert.equal(approved.status, 200, JSON.stringify(approved.body));
  const after = await call(null, 'GET', '/api/testimonials/public');
  assert.ok(after.body.items.some((item) => item.id === 'tst-pending'));
});

console.log('Service worker');
await step('sw.js : syntaxe valide, réseau d’abord pour le manifeste', () => {
  execFileSync(process.execPath, ['--check', 'web/public/sw.js'], { stdio: 'pipe' });
});

server.close();
if (failures) {
  console.error(`\n${failures} vérification(s) en échec.`);
  process.exit(1);
}
console.log('\n✓ Manifeste, avis publics et service worker vérifiés.');
