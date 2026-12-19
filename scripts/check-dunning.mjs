import assert from 'node:assert/strict';

// Isolated finance-reminder check. It uses an in-memory DB and deliberately
// clears provider credentials so no e-mail or SMS can reach a real recipient.
process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
process.env.SEED_DEMO_STAFF = '0';
for (const key of [
  'RESEND_API_KEY', 'MAIL_FROM', 'MAIL_RELAY_URL', 'MAIL_RELAY_SECRET', 'BREVO_API_KEY',
  'SMTP_HOST', 'SMTP_PORT', 'SMTP_USER', 'SMTP_PASS', 'SMS_PROVIDER', 'SMS_API_URL', 'SMS_API_KEY',
  'SMS_USERNAME', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'TWILIO_API_KEY_SID',
  'TWILIO_API_KEY_SECRET', 'ESMS_API_KEY', 'ESMS_SMS_API_KEY', 'BREVO_SMS_API_KEY',
  'ATTENDANCE_CRON_SECRET', 'CRON_SECRET',
]) delete process.env[key];

const { migrate, run, get, all } = await import('../server/db.js');
const { settingsOf, saveSettings, stageForDate, dunningCandidates, automaticDunningCandidates, refreshDunningMessage } = await import('../server/finance.js');
const { deliverDunning, runAutomaticDunningJob } = await import('../server/financeDunning.js');
const { default: express } = await import('express');
const { default: cronRouter } = await import('../server/routes/cron.js');
migrate();

const stamp = '2026-10-31T06:00:00.000Z';
run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,created_at,updated_at)
  VALUES('dunning-test','Établissement test','ecole','ecole','Congo','CG','XAF','actif',?,?)`, stamp, stamp);
run(`INSERT INTO classes(id,name,level,created_at,updated_at,school_id)
  VALUES('dunning-class','Classe test','CM2',?,?, 'dunning-test')`, stamp, stamp);

function addStudent(id, { email = null, phone = null } = {}) {
  run(`INSERT INTO students(id,matricule,first_name,last_name,gender,status,student_type,
      guardian_name,guardian_phone,guardian_email,school_id,tenant_id,created_at,updated_at)
    VALUES(?,?,?,'Test','F','actif','eleve','Parent test',?,?, 'dunning-test','dunning-test',?,?)`,
  id, `M-${id}`, id, phone, email, stamp, stamp);
}
function addInvoice(id, studentId, dueDate) {
  run(`INSERT INTO invoices(id,reference,school_id,student_id,year,currency,gross_minor,discount_minor,
      net_minor,paid_minor,status,issued_at,due_date,created_at,updated_at)
    VALUES(?,?, 'dunning-test',?,'2026-2027','XAF',50000,0,50000,0,'emise',?,?,?,?)`,
  id, `FAC-${id}`, studentId, stamp, dueDate, stamp, stamp);
}

addStudent('student-manual', { email: 'parent-manual@example.test', phone: '+242065000001' });
addStudent('student-auto', { email: 'parent-auto@example.test' });
addInvoice('invoice-manual', 'student-manual', '2026-10-31');
addInvoice('invoice-auto', 'student-auto', '2026-10-28');

assert.equal(settingsOf('dunning-test').automaticDunningEnabled, false,
  'scheduled notices are opt-in for existing and new schools');
saveSettings('dunning-test', { dunningEnabled: true, automaticDunningEnabled: true });
assert.equal(settingsOf('dunning-test').automaticDunningEnabled, true);
assert.equal(stageForDate('2026-10-31', '2026-10-28'), null,
  'the recurring three-day email is not a manual J+3 SMS stage');
assert.deepEqual(dunningCandidates('dunning-test', '2026-10-31').map(({ stage }) => stage), ['J']);
assert.equal(automaticDunningCandidates('dunning-test', '2026-10-30').some(({ row }) => row.id === 'invoice-auto'), false,
  'automatic reminders start only after three full days of lateness');
assert.equal(automaticDunningCandidates('dunning-test', '2026-10-31').some(({ row }) => row.id === 'invoice-auto'), true);

const invoiceManual = get(`SELECT i.*, s.first_name || ' ' || s.last_name AS student_name
  FROM invoices i JOIN students s ON s.id=i.student_id WHERE i.id='invoice-manual'`);
const firstManual = await deliverDunning({ schoolId: 'dunning-test', row: invoiceManual, stage: 'J', deliveryMode: 'manual' });
assert.equal(firstManual.created, true);
assert.equal(firstManual.record.channel, 'email,sms');
assert.equal(firstManual.record.email_status, 'en_attente', 'unconfigured e-mail is queued, not reported sent');
assert.equal(firstManual.record.sms_status, 'bloque_abonnement', 'SMS provider/subscription failure is visible');
assert.notEqual(firstManual.record.status, 'envoye', 'failed or queued transports are never reported as sent');
assert.equal(all(`SELECT id FROM email_outbox WHERE tenant_id='dunning-test'`).length, 1,
  'manual dunning attempts the required e-mail channel');
assert.equal(all(`SELECT id FROM sms_outbox WHERE tenant_id='dunning-test'`).length, 1,
  'manual dunning attempts the required SMS channel');
const duplicateManual = await deliverDunning({ schoolId: 'dunning-test', row: invoiceManual, stage: 'J', deliveryMode: 'manual' });
assert.equal(duplicateManual.created, false, 'repeating a manual stage is idempotent');
assert.equal(all(`SELECT id FROM email_outbox WHERE tenant_id='dunning-test'`).length, 1);

const autoCandidate = automaticDunningCandidates('dunning-test', '2026-10-31')
  .find(({ row }) => row.id === 'invoice-auto');
const invoiceAuto = autoCandidate.row;
const firstAuto = await deliverDunning({
  schoolId: 'dunning-test', row: invoiceAuto, stage: autoCandidate.stage,
  deliveryMode: 'automatic', scheduledFor: autoCandidate.scheduledFor,
});
assert.equal(firstAuto.record.channel, 'email', 'automatic reminders use e-mail only');
assert.equal(firstAuto.record.email_status, 'en_attente');
assert.equal(firstAuto.record.sms_status, null);
assert.equal(all(`SELECT id FROM sms_outbox WHERE tenant_id='dunning-test'`).length, 1,
  'the automatic cycle never writes a new SMS');
assert.equal(automaticDunningCandidates('dunning-test', '2026-11-01').some(({ row }) => row.id === 'invoice-auto'), false,
  'a pending e-mail blocks duplicate automatic reminders');

const autoEmailId = JSON.parse(firstAuto.record.email_outbox_ids)[0];
run(`UPDATE email_outbox SET status='envoye', sent_at='2026-10-31T06:05:00.000Z', error=NULL WHERE id=?`, autoEmailId);
const refreshed = refreshDunningMessage(get('SELECT * FROM dunning_messages WHERE id=?', firstAuto.record.id));
assert.equal(refreshed.status, 'envoye');
assert.equal(refreshed.sent_at, '2026-10-31T06:05:00.000Z');
assert.equal(automaticDunningCandidates('dunning-test', '2026-11-02').some(({ row }) => row.id === 'invoice-auto'), false,
  'the interval is three days from accepted e-mail, not the due date');
const nextCycle = automaticDunningCandidates('dunning-test', '2026-11-03')
  .find(({ row }) => row.id === 'invoice-auto');
assert.equal(nextCycle?.stage, 'AUTO:2026-11-03');
const nextAuto = await deliverDunning({
  schoolId: 'dunning-test', row: nextCycle.row, stage: nextCycle.stage,
  deliveryMode: 'automatic', scheduledFor: nextCycle.scheduledFor,
});
assert.equal(nextAuto.created, true);
assert.equal((await deliverDunning({
  schoolId: 'dunning-test', row: nextCycle.row, stage: nextCycle.stage,
  deliveryMode: 'automatic', scheduledFor: nextCycle.scheduledFor,
})).created, false, 'repeated scheduled attempts for the same invoice/day are idempotent');

addStudent('student-job', { email: 'parent-job@example.test' });
addInvoice('invoice-job', 'student-job', '2026-10-28');
const jobResults = await Promise.all([
  runAutomaticDunningJob({ today: '2026-10-31' }),
  runAutomaticDunningJob({ today: '2026-10-31' }),
]);
assert.equal(jobResults.filter((result) => result.attempted === 1).length, 1,
  'only one in-process scheduler starts the automatic batch');
assert.equal(jobResults.filter((result) => result.skipped && result.reason === 'already_running').length, 1);
assert.equal(all(`SELECT id FROM dunning_messages WHERE invoice_id='invoice-job' AND stage='AUTO:2026-10-31'`).length, 1,
  'the scheduled task persists a single automatic intent for a same-day run');
assert.equal(all(`SELECT id FROM email_outbox WHERE student_id='student-job'`).length, 1,
  'the scheduled task creates exactly one e-mail outbox entry');
assert.equal(all(`SELECT id FROM sms_outbox WHERE tenant_id='dunning-test'`).length, 1,
  'the scheduled task does not add an SMS outbox entry');

process.env.CRON_SECRET = 'dunning-cron-test-secret';
const cronApp = express();
cronApp.use('/api/cron', cronRouter);
const cronServer = cronApp.listen(0, '127.0.0.1');
await new Promise((resolve, reject) => {
  cronServer.once('listening', resolve);
  cronServer.once('error', reject);
});
try {
  const cronUrl = `http://127.0.0.1:${cronServer.address().port}/api/cron/dunning`;
  const unauthorizedCron = await fetch(cronUrl);
  assert.equal(unauthorizedCron.status, 401, 'cron rejects calls without its bearer secret');
  const authorizedCron = await fetch(cronUrl, {
    headers: { Authorization: `Bearer ${process.env.CRON_SECRET}` },
  });
  const cronResult = await authorizedCron.json();
  assert.equal(authorizedCron.status, 200);
  assert.equal(cronResult.ok, true);
  assert.equal(cronResult.saved, true, 'cron confirms that its result was persisted');
} finally {
  await new Promise((resolve, reject) => cronServer.close((error) => error ? reject(error) : resolve()));
}

saveSettings('dunning-test', { dunningEnabled: false, automaticDunningEnabled: true });
assert.equal(settingsOf('dunning-test').automaticDunningEnabled, false,
  'disabling dunning also disables its automatic schedule');

console.log('✓ Relances : manuel e-mail + SMS, automatique e-mail seulement, intervalle de trois jours, files, reprise idempotente et cron protégé.');
