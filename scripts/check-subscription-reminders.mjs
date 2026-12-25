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
process.env.SUPERADMIN_EMAIL = 'reminder-owner@example.test';
process.env.SUPERADMIN_EMAIL_ALIASES = '';
process.env.ATTENDANCE_CRON_SECRET = 'test-reminder-secret';

const { app, ready } = await import('../server/app.js');
await ready;
const { run, all, get } = await import('../server/db.js');
const { createSession, sessionCookie } = await import('../server/auth.js');
const { dueSubscriptionReminder, runSubscriptionReminders, SUBSCRIPTION_REMINDER_DAYS } = await import('../server/subscriptionReminders.js');
const { accessStateFor, accessState } = await import('../server/platform.js');

const DAY = 86_400_000;
const T0 = Date.parse('2026-11-01T08:00:00Z');
const at = (days) => new Date(T0 + days * DAY);
const iso = (ms) => new Date(ms).toISOString();

// 1. Seuils : 15, 10 et 5 jours, un seul palier par date
assert.deepEqual(SUBSCRIPTION_REMINDER_DAYS, [15, 10, 5]);
const tenantAt = (daysUntilEnd, status = 'actif') => ({ id: 'x', status, paid_until: iso(T0 + daysUntilEnd * DAY) });
assert.equal(dueSubscriptionReminder(tenantAt(16), at(0)), null, 'pas de rappel à plus de 15 jours');
assert.equal(dueSubscriptionReminder(tenantAt(15), at(0)).threshold, 15);
assert.equal(dueSubscriptionReminder(tenantAt(12), at(0)).threshold, 15);
assert.equal(dueSubscriptionReminder(tenantAt(10), at(0)).threshold, 10);
assert.equal(dueSubscriptionReminder(tenantAt(7), at(0)).threshold, 10);
assert.equal(dueSubscriptionReminder(tenantAt(5), at(0)).threshold, 5);
assert.equal(dueSubscriptionReminder(tenantAt(1), at(0)).threshold, 5);
assert.equal(dueSubscriptionReminder(tenantAt(0), at(0)), null, 'échéance atteinte : plus de rappel');
assert.equal(dueSubscriptionReminder(tenantAt(10, 'essai'), at(0)), null, 'un essai n’a pas de rappel d’abonnement');
assert.equal(dueSubscriptionReminder({ status: 'actif', paid_until: null }, at(0)), null);

// 2. Données : établissement avec fin d’abonnement dans 14 jours, direction, équipe, famille
const stamp = iso(T0);
run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,paid_until,created_at,updated_at)
  VALUES('rem-school','Collège test','ecole','ecole','Congo','CG','XAF','actif',?,?,?)`, iso(T0 + 14 * DAY), stamp, stamp);
function addUser(id, role, extra = {}) {
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
    VALUES(?,?,?,?,?,'rem-school','rem-school','actif',?,?)`, id, `${id}@example.test`, 'test-hash', id, role, stamp, stamp);
  if (extra.phone) run('UPDATE users SET phone=? WHERE id=?', extra.phone, id);
}
addUser('rem-admin', 'admin');
addUser('rem-teacher', 'teacher');
addUser('rem-parent', 'parent');

// 3. Envoi : un seul message par seuil, direction notifiée, équipe non sollicitée
const first = await runSubscriptionReminders({ at: at(0) });
assert.equal(first.sent, 1, 'un rappel pour le seuil de 15 jours');
const sentMarkers = () => all("SELECT key FROM app_settings WHERE key LIKE 'subscription_reminder:rem-school:%' ORDER BY key");
assert.equal(sentMarkers().length, 1);
const adminNotes = () => all("SELECT title FROM notifications WHERE user_id='rem-admin' AND kind='info' AND title LIKE 'Votre abonnement%'");
assert.equal(adminNotes().length, 1, 'la direction est notifiée');
assert.equal(all("SELECT id FROM notifications WHERE user_id='rem-teacher' AND title LIKE 'Votre abonnement%'").length, 0, 'l’équipe n’est pas notifiée par le rappel de direction');
assert.equal(all("SELECT id FROM notifications WHERE user_id='rem-parent' AND title LIKE 'Votre abonnement%'").length, 0, 'les familles ne reçoivent jamais ce rappel');

// 4. Idempotence : relancer le même jour ne renvoie rien
const again = await runSubscriptionReminders({ at: at(0) });
assert.equal(again.sent, 0, 'pas de doublon le même jour');
assert.equal(adminNotes().length, 1);

// 5. Passage au seuil de 10 jours (fin dans 9 jours) : nouveau message
const at10 = await runSubscriptionReminders({ at: at(5) });
assert.equal(at10.sent, 1, 'nouveau message au seuil de 10 jours');
assert.equal(adminNotes().length, 2);

// 6. Seuil de 5 jours
const at5 = await runSubscriptionReminders({ at: at(10) });
assert.equal(at5.sent, 1, 'nouveau message au seuil de 5 jours');
assert.equal(adminNotes().length, 3);
assert.equal(sentMarkers().length, 3, 'un marqueur par seuil');

// 7. Renouvellement : nouvelle date de fin → nouveau cycle, le marqueur ne bloque pas
run("UPDATE tenants SET paid_until=? WHERE id='rem-school'", iso(T0 + 40 * DAY));
// Nouvelle fin à J+40 ; à J+25 elle est à 15 jours : le seuil 15 est dû pour ce nouveau cycle
const renewed = await runSubscriptionReminders({ at: at(25) });
assert.equal(renewed.sent, 1, 'un renouvellement ouvre un nouveau cycle de rappels');
assert.equal(sentMarkers().length, 4);

// 8. Accès à l’échéance : équipe bloquée, familles ouvertes
run("UPDATE tenants SET paid_until=? WHERE id='rem-school'", iso(T0 - DAY));
const tenant = get("SELECT * FROM tenants WHERE id='rem-school'");
const adminUser = get("SELECT * FROM users WHERE id='rem-admin'");
const parentUser = get("SELECT * FROM users WHERE id='rem-parent'");
const teacherUser = get("SELECT * FROM users WHERE id='rem-teacher'");
assert.equal(accessState(tenant).blocked, true, 'échéance dépassée : bloqué pour la plateforme');
assert.equal(accessStateFor(adminUser, tenant).blocked, true, 'la direction est bloquée');
assert.equal(accessStateFor(teacherUser, tenant).blocked, true, 'l’équipe est bloquée');
assert.equal(accessStateFor(parentUser, tenant).blocked, false, 'les familles gardent leur accès');
assert.equal(accessStateFor(parentUser, tenant).familyAccess, true);

// Essai expiré : toujours bloquant, y compris pour les familles (hors périmètre de cette demande)
run("UPDATE tenants SET status='essai', trial_ends_at=? WHERE id='rem-school'", iso(T0 - DAY));
assert.equal(accessStateFor(parentUser, get("SELECT * FROM tenants WHERE id='rem-school'")).blocked, true,
  'essai terminé : blocage inchangé');
run("UPDATE tenants SET status='actif', trial_ends_at=NULL WHERE id='rem-school'");

// Abonnement échu : pas de rappel, seulement le blocage
const expiredRun = await runSubscriptionReminders({ at: at(0) });
assert.equal(expiredRun.sent, 0, 'pas de rappel une fois l’échéance dépassée');

// 9. Routes HTTP : 402 pour l’équipe, pas de 402 pour la famille, /me cohérent
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const cookieFor = (userId) => sessionCookie(createSession(userId).token).split(';')[0];
async function call(userId, path) {
  const response = await fetch(`${baseUrl}${path}`, { headers: { cookie: cookieFor(userId) } });
  return { status: response.status, body: await response.json().catch(() => null) };
}
try {
  const adminGate = await call('rem-admin', '/api/students');
  assert.equal(adminGate.status, 402, `la direction doit recevoir 402 : ${adminGate.status}`);
  assert.equal(adminGate.body?.code, 'ABONNEMENT_REQUIS');
  const teacherGate = await call('rem-teacher', '/api/students');
  assert.equal(teacherGate.status, 402, 'l’équipe doit recevoir 402');

  const parentGate = await call('rem-parent', '/api/students');
  assert.notEqual(parentGate.status, 402, 'la famille ne doit pas recevoir 402 à l’échéance');

  const adminMe = await call('rem-admin', '/api/auth/me');
  assert.equal(adminMe.body?.access?.blocked, true);
  const parentMe = await call('rem-parent', '/api/auth/me');
  assert.equal(parentMe.body?.access?.blocked, false, '/me : la famille n’est pas bloquée');

  // Le déclencheur protégé : sans secret → 401 ; avec secret → 200
  const unauthorized = await fetch(`${baseUrl}/api/cron/subscription-reminders`);
  assert.equal(unauthorized.status, 401);
  const accepted = await fetch(`${baseUrl}/api/cron/subscription-reminders`, {
    headers: { Authorization: 'Bearer test-reminder-secret' },
  });
  assert.equal(accepted.status, 200, 'le déclencheur accepte le bon secret');
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log('✓ Échéance d’abonnement : rappels 15/10/5 jours uniques par cycle ; équipe et direction bloquées à l’échéance ; familles ouvertes ; essai inchangé ; déclencheur protégé.');
