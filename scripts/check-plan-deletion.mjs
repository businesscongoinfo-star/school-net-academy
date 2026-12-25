import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
delete process.env.VERCEL;
for (const key of [
  'MAIL_RELAY_URL', 'MAIL_RELAY_SECRET', 'MAIL_PROVIDER', 'RESEND_API_KEY', 'BREVO_API_KEY',
  'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMS_PROVIDER', 'SMS_API_URL', 'SMS_API_KEY', 'SMS_USERNAME',
  'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'ESMS_SMS_API_KEY', 'ESMS_API_KEY',
  'BREVO_SMS_API_KEY', 'SMS_DEVICE_TOKEN',
]) delete process.env[key];
process.env.SUPERADMIN_EMAIL = 'plan-owner@example.test';
process.env.SUPERADMIN_EMAIL_ALIASES = '';

const { app, ready } = await import('../server/app.js');
await ready;
const { run, all, get } = await import('../server/db.js');
const { createSession, sessionCookie } = await import('../server/auth.js');

const stamp = new Date().toISOString();

function addPlatformUser(id, platformRole) {
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,platform_role,created_at,updated_at)
    VALUES(?,?,?,?,'admin',NULL,NULL,'actif',?,?,?)`, id, `${id}@example.test`, 'test-hash', id, platformRole, stamp, stamp);
}
addPlatformUser('pl-owner', 'owner');
addPlatformUser('pl-finance', 'finance');
addPlatformUser('pl-manager', 'manager');

function addPlan(id, name, status = 'actif') {
  run(`INSERT INTO subscription_plans (id, name, tagline, price_fcfa, period, seats, trial_days, popular, features, modules, status, created_by, created_at, updated_at)
    VALUES (?, ?, '', 25000, 'mois', 10, 7, 0, '[]', '[]', ?, 'pl-owner', ?, ?)`, id, name, status, stamp, stamp);
}
addPlan('offre-libre', 'Offre libre test');
addPlan('offre-archivee', 'Offre archivée test', 'archive');
addPlan('offre-utilisee', 'Offre utilisée test');
addPlan('offre-souscrite', 'Offre souscrite test');

// Un établissement utilise « offre-utilisee » ; un abonnement utilise « offre-souscrite ».
run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,plan,created_at,updated_at)
  VALUES('plan-school','Établissement offre test','ecole','ecole','Congo','CG','XAF','actif','offre-utilisee',?,?)`, stamp, stamp);
run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,plan,created_at,updated_at)
  VALUES('plan-school-two','Autre établissement test','ecole','ecole','Congo','CG','XAF','actif','essentiel',?,?)`, stamp, stamp);
run(`INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, currency, method, status, period_start, period_end, created_at)
  VALUES ('sub-test','REF-PLAN-TEST','plan-school-two','offre-souscrite',25000,'XAF','virement','paye',?,?,?)`,
stamp, stamp, stamp);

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
const planRow = (id) => get('SELECT id FROM subscription_plans WHERE id = ?', id);
const reason = { reason: 'Offre créée par erreur, à retirer.' };

try {
  // 1. Accès : sans session 401 ; gestionnaire et finance refusés (propriétaire seul).
  assert.equal((await call(null, 'DELETE', '/api/platform/plans/offre-libre', reason)).status, 401);
  assert.equal((await call('pl-manager', 'DELETE', '/api/platform/plans/offre-libre', reason)).status, 403);
  assert.equal((await call('pl-finance', 'DELETE', '/api/platform/plans/offre-libre', reason)).status, 403);
  assert.ok(planRow('offre-libre'), 'l’offre reste en place après un refus');

  // 2. Motif obligatoire.
  assert.equal((await call('pl-owner', 'DELETE', '/api/platform/plans/offre-libre', {})).status, 400);
  assert.equal((await call('pl-owner', 'DELETE', '/api/platform/plans/offre-libre', { reason: 'non' })).status, 400);
  assert.ok(planRow('offre-libre'));

  // 3. Offres standard et offres inconnues.
  assert.equal((await call('pl-owner', 'DELETE', '/api/platform/plans/essentiel', reason)).status, 400);
  assert.equal((await call('pl-owner', 'DELETE', '/api/platform/plans/offre-inconnue', reason)).status, 404);

  // 4. Offre utilisée par un établissement, ou par un abonnement : refusée, rien effacé.
  const used = await call('pl-owner', 'DELETE', '/api/platform/plans/offre-utilisee', reason);
  assert.equal(used.status, 409, JSON.stringify(used.body));
  assert.match(used.body.error, /1 établissement/);
  assert.ok(planRow('offre-utilisee'), 'l’offre utilisée est conservée');
  const subscribed = await call('pl-owner', 'DELETE', '/api/platform/plans/offre-souscrite', reason);
  assert.equal(subscribed.status, 409, JSON.stringify(subscribed.body));
  assert.match(subscribed.body.error, /1 abonnement/);
  assert.ok(planRow('offre-souscrite'), 'l’offre souscrite est conservée');

  // 5. Offre active inutilisée : supprimée, traçée au journal avec le motif.
  const deleted = await call('pl-owner', 'DELETE', '/api/platform/plans/offre-libre', reason);
  assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
  assert.equal(deleted.body.ok, true);
  assert.equal(planRow('offre-libre'), null);
  const audit = get("SELECT action, after_json FROM audit_log WHERE action = 'offre.supprimee' AND entity_id = 'offre-libre'");
  assert.ok(audit, 'suppression tracée au journal');
  assert.match(audit.after_json, /Offre créée par erreur/);

  // 6. Offre archivée inutilisée : aussi supprimable.
  assert.equal((await call('pl-owner', 'DELETE', '/api/platform/plans/offre-archivee', reason)).status, 200);
  assert.equal(planRow('offre-archivee'), null);

  // 7. Le catalogue public ne propose plus l’offre supprimée.
  const catalogue = await call(null, 'GET', '/api/content/plans');
  if (catalogue.status === 200 && Array.isArray(catalogue.body?.plans ?? catalogue.body)) {
    const list = catalogue.body.plans ?? catalogue.body;
    assert.ok(!list.some((plan) => plan.id === 'offre-libre'), 'offre supprimée absente du catalogue');
  }

  assert.equal(all("SELECT id FROM subscription_plans WHERE id IN ('offre-libre','offre-archivee')").length, 0);
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log('✓ Offres : suppression réservée au propriétaire, motif obligatoire, offres standard protégées, refus si un établissement ou un abonnement utilise l’offre, suppression tracée au journal.');
