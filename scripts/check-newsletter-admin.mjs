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
process.env.SUPERADMIN_EMAIL = 'newsletter-owner@example.test';
process.env.SUPERADMIN_EMAIL_ALIASES = '';
process.env.ATTENDANCE_CRON_SECRET = 'test-newsletter-secret';

const { app, ready } = await import('../server/app.js');
await ready;
const { run, all, get } = await import('../server/db.js');
const { createSession, sessionCookie } = await import('../server/auth.js');

const stamp = new Date().toISOString();

function addPlatformUser(id, platformRole) {
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,platform_role,created_at,updated_at)
    VALUES(?,?,?,?,'admin',NULL,NULL,'actif',?,?,?)`, id, `${id}@example.test`, 'test-hash', id, platformRole, stamp, stamp);
}
addPlatformUser('nl-owner', 'owner');
addPlatformUser('nl-marketing', 'marketing');
addPlatformUser('nl-finance', 'finance');

// Campagnes : brouillon, envoyée, et une campagne automatique liée à une publication d'actualités.
run(`INSERT INTO newsletter_campaigns (id, subject, body, image_url, audience, status, recipients, sent_at, created_by, created_at)
  VALUES ('nwc-draft','Brouillon test','Texte du brouillon de test.',NULL,'abonnes','brouillon',0,NULL,'nl-marketing',?)`, stamp);
run(`INSERT INTO newsletter_campaigns (id, subject, body, image_url, audience, status, recipients, sent_at, created_by, created_at)
  VALUES ('nwc-sent','Envoyée test','Texte envoyé de test.',NULL,'abonnes','envoyee',3,?,'nl-marketing',?)`, stamp, stamp);
run(`INSERT INTO newsletter_campaigns (id, subject, body, image_url, audience, status, recipients, sent_at, created_by, created_at)
  VALUES ('nwc-auto','Actualités test','Texte automatique de test.',NULL,'abonnes','brouillon',0,NULL,'system:ministerial-news',?)`, stamp);
run(`INSERT INTO platform_news_publications (id, slot_date, slot_name, status, campaign_id, created_at)
  VALUES ('pnp-test','2026-11-01','matin','published','nwc-auto',?)`, stamp);

run(`INSERT INTO newsletter_subscribers (id, email, name, country_code, source, status, created_at)
  VALUES ('nls-one','personne.un@example.test','Personne Un','CG','site','actif',?)`, stamp);
run(`INSERT INTO newsletter_subscribers (id, email, name, country_code, source, status, created_at)
  VALUES ('nls-two','personne.deux@example.test','Personne Deux','CG','site','actif',?)`, stamp);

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

try {
  // 1. Sans session : refusé.
  assert.equal((await call(null, 'DELETE', '/api/platform/newsletter/nwc-draft')).status, 401);

  // 2. Finance ne gère pas la newsletter : refusé, rien supprimé.
  assert.equal((await call('nl-finance', 'DELETE', '/api/platform/newsletter/nwc-sent')).status, 403);
  assert.ok(get("SELECT id FROM newsletter_campaigns WHERE id='nwc-sent'"), 'la campagne envoyée reste en place');

  // 3. Marketing supprime un brouillon.
  const draft = await call('nl-marketing', 'DELETE', '/api/platform/newsletter/nwc-draft');
  assert.equal(draft.status, 200, JSON.stringify(draft.body));
  assert.ok(!get("SELECT id FROM newsletter_campaigns WHERE id='nwc-draft'"));

  // 4. Le propriétaire supprime une campagne envoyée (historique).
  assert.equal((await call('nl-owner', 'DELETE', '/api/platform/newsletter/nwc-sent')).status, 200);
  assert.ok(!get("SELECT id FROM newsletter_campaigns WHERE id='nwc-sent'"));

  // 5. Campagne automatique : supprimée, lien de publication détaché sans effacer la publication.
  assert.equal((await call('nl-marketing', 'DELETE', '/api/platform/newsletter/nwc-auto')).status, 200);
  const publication = get("SELECT id, campaign_id FROM platform_news_publications WHERE id='pnp-test'");
  assert.ok(publication, 'la publication d’actualités reste en place');
  assert.equal(publication.campaign_id, null, 'le lien vers la campagne supprimée est retiré');

  // 6. Campagne inconnue : 404.
  assert.equal((await call('nl-marketing', 'DELETE', '/api/platform/newsletter/nwc-inconnue')).status, 404);

  // 7. Abonnés : finance refusée, marketing supprime, inconnu renvoie 404.
  assert.equal((await call('nl-finance', 'DELETE', '/api/platform/newsletter/subscribers/nls-two')).status, 403);
  assert.equal((await call('nl-marketing', 'DELETE', '/api/platform/newsletter/subscribers/nls-one')).status, 200);
  assert.ok(!get("SELECT id FROM newsletter_subscribers WHERE id='nls-one'"));
  assert.equal((await call('nl-marketing', 'DELETE', '/api/platform/newsletter/subscribers/nls-inconnu')).status, 404);

  // 8. Journal d’audit : les suppressions sont tracées, sans adresse e-mail complète.
  const auditRows = all(`SELECT action, before_json AS details, after_json FROM audit_log WHERE action LIKE 'newsletter.%'`);
  assert.ok(auditRows.some((row) => row.action === 'newsletter.abonne.supprime'));
  assert.ok(auditRows.filter((row) => row.action === 'newsletter.campagne.supprimee').length >= 3);
  for (const row of auditRows) {
    assert.ok(!(String(row.details ?? '') + String(row.after_json ?? '')).includes('personne.un@example.test'), 'pas d’adresse complète dans le journal');
  }

  // 9. Rappels d’échéance lancés à la main : propriétaire et gestionnaire seulement.
  assert.equal((await call('nl-marketing', 'POST', '/api/platform/subscription-reminders/run', {})).status, 403);
  assert.equal((await call('nl-finance', 'POST', '/api/platform/subscription-reminders/run', {})).status, 403);
  const reminders = await call('nl-owner', 'POST', '/api/platform/subscription-reminders/run', {});
  assert.equal(reminders.status, 200, JSON.stringify(reminders.body));
  assert.equal(reminders.body.ok, true);
  assert.equal(typeof reminders.body.sent, 'number');

  // 10. Relances familles lancées à la main : même périmètre, verrou partagé.
  assert.equal((await call('nl-marketing', 'POST', '/api/platform/dunning/run', {})).status, 403);
  assert.equal((await call('nl-finance', 'POST', '/api/platform/dunning/run', {})).status, 403);
  const dunning = await call('nl-owner', 'POST', '/api/platform/dunning/run', {});
  assert.equal(dunning.status, 200, JSON.stringify(dunning.body));
  assert.equal(dunning.body.ok, true);
  assert.equal(typeof dunning.body.attempted, 'number');
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log('✓ Newsletter : suppression des campagnes et des abonnés (marketing, gestionnaire, propriétaire), refus pour la finance, journal sans adresse complète ; rappels d’échéance et relances familles lancés à la main, réservés au propriétaire et au gestionnaire.');
