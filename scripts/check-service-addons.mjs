#!/usr/bin/env node
/**
 * Vérifie les services hors offre :
 * - ajout d'un service à une offre (standard) : visible pour tous ses abonnés, sans toucher aux services de base ;
 * - complément acheté par un établissement : montant, motif, date de fin, expiration automatique ;
 * - refus des services déjà inclus, des doublons, des dates passées ; retrait journalisé.
 * Le contrôle des services est activé (MODULES_ENFORCE=1) pour que le plan s'applique réellement.
 */
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
process.env.MODULES_ENFORCE = '1';
delete process.env.VERCEL;
for (const key of ['MAIL_RELAY_URL', 'MAIL_RELAY_SECRET', 'MAIL_PROVIDER', 'RESEND_API_KEY', 'BREVO_API_KEY', 'SMS_PROVIDER', 'SMS_API_KEY']) delete process.env[key];
process.env.SUPERADMIN_EMAIL = 'services-owner@example.test';
process.env.SUPERADMIN_EMAIL_ALIASES = '';

const { app, ready } = await import('../server/app.js');
await ready;
const { run, get, all } = await import('../server/db.js');
const { createSession, sessionCookie } = await import('../server/auth.js');
const { modulesForTenant } = await import('../server/modules.js');

const stamp = new Date().toISOString();
const isoDay = (offsetDays) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);
const addPlatformUser = (id, platformRole) => run(
  `INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,platform_role,created_at,updated_at)
   VALUES(?,?,?,?,'admin',NULL,NULL,'actif',?,?,?)`,
  id, `${id}@example.test`, 'test-hash', id, platformRole, stamp, stamp,
);
addPlatformUser('sv-owner', 'owner');
addPlatformUser('sv-manager', 'manager');
addPlatformUser('sv-finance', 'finance');
addPlatformUser('sv-support', 'support');

run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan, created_at, updated_at)
  VALUES ('tnt_ess', 'École Essentiel', 'ecole', 'ecole', 'Congo', 'CG', 'FCFA', 'ess@ecole.test', '+242000001', 'actif', 'essentiel', ?, ?)`, stamp, stamp);
run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan, created_at, updated_at)
  VALUES ('tnt_ess2', 'École Essentiel 2', 'ecole', 'ecole', 'Congo', 'CG', 'FCFA', 'ess2@ecole.test', '+242000002', 'actif', 'essentiel', ?, ?)`, stamp, stamp);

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
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

let failures = 0;
const step = async (label, fn) => {
  try { await fn(); console.log(`  ✔ ${label}`); } catch (error) {
    failures += 1; console.error(`  ✖ ${label}\n    ${error.message.split('\n')[0]}`);
  }
};
const stateOf = (tenantId, code) => {
  const tenant = get('SELECT * FROM tenants WHERE id = ?', tenantId);
  return modulesForTenant(tenant).find((module) => module.code === code);
};

console.log('Offre standard');
await step('au départ, Essentiel n’inclut pas les cours en ligne (contrôle actif)', () => {
  const module = stateOf('tnt_ess', 'cours_en_ligne');
  assert.equal(module.enabled, false);
  assert.equal(module.inPlan, false);
});
await step('service ajouté à l’offre : refus pour la finance, motif trop court refusé', async () => {
  assert.equal((await call('sv-finance', 'PUT', '/api/platform/service-offers/essentiel', { modules: ['cours_en_ligne'], reason: 'ajout' })).status, 403);
  assert.equal((await call('sv-manager', 'PUT', '/api/platform/service-offers/essentiel', { modules: ['cours_en_ligne'], reason: 'ok' })).status, 400);
});
await step('gestionnaire ajoute les cours en ligne à Essentiel', async () => {
  const r = await call('sv-manager', 'PUT', '/api/platform/service-offers/essentiel', {
    modules: ['cours_en_ligne', 'notes'], reason: 'Demande commerciale validée',
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.extraModules, ['cours_en_ligne']);
});
await step('tous les abonnés de l’offre reçoivent le service, sans toucher aux services de base', () => {
  const module = stateOf('tnt_ess2', 'cours_en_ligne');
  assert.equal(module.enabled, true);
  assert.equal(module.source, 'offre');
  assert.equal(stateOf('tnt_ess2', 'notes').enabled, true, 'le service de base reste');
});
await step('catalogue : services de base et ajoutés distingués', async () => {
  const r = await call('sv-finance', 'GET', '/api/platform/service-offers');
  assert.equal(r.status, 200);
  const essentiel = r.body.offers.find((offer) => offer.id === 'essentiel');
  assert.ok(essentiel.baseModules.includes('notes'));
  assert.deepEqual(essentiel.extraModules, ['cours_en_ligne']);
});
await step('retrait du service de l’offre : les abonnés le perdent', async () => {
  const r = await call('sv-owner', 'PUT', '/api/platform/service-offers/essentiel', { modules: [], reason: 'Retrait de la promotion' });
  assert.equal(r.status, 200);
  assert.equal(stateOf('tnt_ess2', 'cours_en_ligne').enabled, false);
  run('DELETE FROM plan_service_extras WHERE plan_id = ?', 'essentiel');
  await call('sv-manager', 'PUT', '/api/platform/service-offers/essentiel', { modules: ['cours_en_ligne'], reason: 'Remise en place de l’offre' });
});

console.log('Compléments par établissement');
let addonId = null;
await step('achat d’un complément : refus pour le support, motif requis', async () => {
  const body = { module: 'api', amount: 25000, periodEnd: isoDay(30), reason: 'Achat par le client' };
  assert.equal((await call('sv-support', 'POST', '/api/platform/tenants/tnt_ess/service-addons', body)).status, 403);
  assert.equal((await call('sv-finance', 'POST', '/api/platform/tenants/tnt_ess/service-addons', { ...body, reason: 'x' })).status, 400);
});
await step('complément acheté : service actif, montant et date de fin enregistrés', async () => {
  const r = await call('sv-finance', 'POST', '/api/platform/tenants/tnt_ess/service-addons', {
    module: 'api', amount: 25000, periodEnd: isoDay(30), reason: 'Achat par le client',
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.addon.amount, 25000);
  assert.equal(r.body.addon.currency, 'FCFA');
  assert.equal(r.body.addon.active, true);
  addonId = r.body.addon.id;
  const module = stateOf('tnt_ess', 'api');
  assert.equal(module.enabled, true);
  assert.equal(module.source, 'complement');
  assert.equal(stateOf('tnt_ess2', 'api').enabled, false, 'le complément ne concerne que son établissement');
});
await step('service déjà inclus ou complément déjà actif : refusés (409)', async () => {
  const included = await call('sv-finance', 'POST', '/api/platform/tenants/tnt_ess/service-addons', {
    module: 'notes', amount: 0, reason: 'Service déjà inclus',
  });
  assert.equal(included.status, 409);
  const duplicate = await call('sv-finance', 'POST', '/api/platform/tenants/tnt_ess/service-addons', {
    module: 'api', amount: 1000, reason: 'Deuxième achat',
  });
  assert.equal(duplicate.status, 409);
});
await step('date de fin passée et montant négatif refusés', async () => {
  const past = await call('sv-finance', 'POST', '/api/platform/tenants/tnt_ess/service-addons', {
    module: 'residences', amount: 1000, periodEnd: isoDay(-1), reason: 'Date passée',
  });
  assert.equal(past.status, 400);
  const negative = await call('sv-finance', 'POST', '/api/platform/tenants/tnt_ess/service-addons', {
    module: 'residences', amount: -5, reason: 'Montant négatif',
  });
  assert.equal(negative.status, 400);
});
await step('à l’échéance, le complément ne donne plus accès au service', () => {
  run('UPDATE tenant_service_addons SET period_end = ? WHERE id = ?', isoDay(-1), addonId);
  assert.equal(stateOf('tnt_ess', 'api').enabled, false);
});
await step('liste : le complément expiré reste visible dans l’historique', async () => {
  const r = await call('sv-finance', 'GET', '/api/platform/tenants/tnt_ess/service-addons');
  assert.equal(r.status, 200);
  const row = r.body.addons.find((addon) => addon.id === addonId);
  assert.equal(row.active, false);
});
await step('retrait : motif requis, puis journalisé ; second retrait refusé', async () => {
  run('UPDATE tenant_service_addons SET period_end = ? WHERE id = ?', isoDay(30), addonId);
  assert.equal((await call('sv-finance', 'POST', `/api/platform/tenants/tnt_ess/service-addons/${addonId}/remove`, { reason: 'x' })).status, 400);
  const removed = await call('sv-finance', 'POST', `/api/platform/tenants/tnt_ess/service-addons/${addonId}/remove`, { reason: 'Demande du client' });
  assert.equal(removed.status, 200);
  assert.equal(removed.body.addon.status, 'retire');
  assert.equal(stateOf('tnt_ess', 'api').enabled, false);
  const again = await call('sv-finance', 'POST', `/api/platform/tenants/tnt_ess/service-addons/${addonId}/remove`, { reason: 'Deuxième fois' });
  assert.equal(again.status, 409);
});
await step('audit : achat et retrait tracés', () => {
  assert.ok(get("SELECT id FROM audit_log WHERE action = 'service.complement_ajoute'"));
  assert.ok(get("SELECT id FROM audit_log WHERE action = 'service.complement_retire'"));
  assert.ok(get("SELECT id FROM audit_log WHERE action = 'offre.services_modifies'"));
});
await step('accès anonyme refusé', async () => {
  assert.equal((await call(null, 'GET', '/api/platform/service-offers')).status, 401);
});
void all;

server.close();
if (failures) {
  console.error(`\n${failures} vérification(s) en échec.`);
  process.exit(1);
}
console.log('\n✓ Services par offre et compléments par établissement vérifiés.');
