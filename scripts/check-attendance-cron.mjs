import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
delete process.env.STUDENT_PORTAL_ENABLED;
process.env.STUDENT_PORTAL_PILOT = '1';
delete process.env.VERCEL;
for (const key of [
  'MAIL_RELAY_URL', 'MAIL_RELAY_SECRET', 'MAIL_PROVIDER', 'RESEND_API_KEY', 'BREVO_API_KEY',
  'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMS_PROVIDER', 'SMS_API_URL', 'SMS_API_KEY', 'SMS_USERNAME',
  'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'ESMS_SMS_API_KEY', 'ESMS_API_KEY',
  'BREVO_SMS_API_KEY', 'SMS_DEVICE_TOKEN',
]) delete process.env[key];
delete process.env.ATTENDANCE_CRON_SECRET;
delete process.env.CRON_SECRET;
process.env.SUPERADMIN_EMAIL = 'attendance-owner@example.test';
process.env.SUPERADMIN_EMAIL_ALIASES = '';

const { app, ready } = await import('../server/app.js');
await ready;
const { run, all, get } = await import('../server/db.js');
const { createSession, sessionCookie } = await import('../server/auth.js');
const { saveNotificationSettings, notificationSettings } = await import('../server/settings.js');
const { notifyAttendance, notifyStaff } = await import('../server/notify.js');
const timestamp = new Date().toISOString();
run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,created_at,updated_at)
  VALUES('notify-school','Établissement test','universite','universite','Congo','CG','XAF','actif',?,?)`, timestamp, timestamp);

function addUser(id, role, { status = 'actif', staffRole = null } = {}) {
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,staff_role,created_at,updated_at)
    VALUES(?,?,?,?,?,'notify-school','notify-school',?,?,?,?)`,
  id, `${id}@example.test`, 'test-hash', id, role, status, staffRole, timestamp, timestamp);
}
addUser('notify-admin', 'admin');
addUser('notify-teacher', 'teacher');
addUser('notify-attendance-staff', 'staff', { staffRole: 'surveillant' });
addUser('notify-finance-staff', 'staff', { staffRole: 'comptable' });
addUser('notify-suspended-staff', 'staff', { status: 'suspendu', staffRole: 'surveillant' });
addUser('notify-parent', 'parent');
addUser('notify-student-account', 'student');
addUser('notify-student-suspended', 'student', { status: 'suspendu' });

function addStudent(id, firstName, studentEmail, guardianUserId = null) {
  run(`INSERT INTO students(id,matricule,first_name,last_name,gender,status,student_type,student_email,
      guardian_user_id,school_id,tenant_id,created_at,updated_at)
    VALUES(?,?,?,'Test','F','actif','etudiant',?,?,'notify-school','notify-school',?,?)`,
  id, `SNA-${id}`, firstName, studentEmail, guardianUserId, timestamp, timestamp);
}
addStudent('notify-student', 'Amina', 'notify-student-account@example.test', 'notify-parent');
addStudent('notify-student-suspended', 'Paul', 'notify-student-suspended@example.test');
run(`INSERT INTO student_accounts(student_id,user_id,school_id,created_at) VALUES(?,?,?,?)`,
  'notify-student', 'notify-student-account', 'notify-school', timestamp);
run(`INSERT INTO student_accounts(student_id,user_id,school_id,created_at) VALUES(?,?,?,?)`,
  'notify-student-suspended', 'notify-student-suspended', 'notify-school', timestamp);
run("UPDATE students SET guardian_phone='+242061234567' WHERE id='notify-student'");
saveNotificationSettings({ absence: { email: false, sms: false, whatsapp: false } }, 'notify-school');
assert.equal(notificationSettings('notify-school').absence.email, true,
  'school preferences cannot disable attendance emails');
assert.equal(notificationSettings('notify-school').absence.sms, true,
  'school preferences cannot disable attendance SMS');

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

try {
  const unconfigured = await fetch(`${baseUrl}/api/cron/attendance`);
  assert.equal(unconfigured.status, 503, 'cron must fail closed if no secret is configured');

  process.env.ATTENDANCE_CRON_SECRET = 'test-attendance-secret';
  const unauthorized = await fetch(`${baseUrl}/api/cron/attendance`);
  assert.equal(unauthorized.status, 401, 'cron must reject a missing bearer token');
  const wrong = await fetch(`${baseUrl}/api/cron/attendance`, {
    headers: { Authorization: 'Bearer wrong-secret' },
  });
  assert.equal(wrong.status, 401, 'cron must reject an incorrect bearer token');

  const accepted = await fetch(`${baseUrl}/api/cron/attendance`, {
    headers: { Authorization: 'Bearer test-attendance-secret' },
  });
  assert.equal(accepted.status, 200);
  const result = await accepted.json();
  assert.equal(result.ok, true);
  assert.equal(result.skipped, true, 'no school with automation enabled should be a safe no-op');

  delete process.env.ATTENDANCE_CRON_SECRET;
  process.env.CRON_SECRET = 'fallback-cron-secret';
  const fallback = await fetch(`${baseUrl}/api/cron/attendance`, {
    headers: { Authorization: 'Bearer fallback-cron-secret' },
  });
  assert.equal(fallback.status, 200, 'CRON_SECRET is an accepted fallback');

  await notifyAttendance({
    studentId: 'notify-student', status: 'absent', date: '2026-11-02',
    session: 'Avant-midi', schoolId: 'notify-school', includeStudent: true,
  });
  const familyRecipients = all(`SELECT user_id AS userId FROM notifications
    WHERE tenant_id='notify-school' AND kind='presence' ORDER BY user_id`).map((row) => row.userId);
  assert.deepEqual(familyRecipients, ['notify-admin', 'notify-parent', 'notify-student-account'],
    'attendance alerts reach the direction, linked parent and active university account');
  const attendanceEmails = all(`SELECT to_email AS recipient FROM email_outbox
    WHERE tenant_id='notify-school' AND student_id='notify-student' AND kind='presence'
    ORDER BY to_email`).map((row) => row.recipient);
  assert.deepEqual(attendanceEmails, [
    'notify-admin@example.test', 'notify-parent@example.test', 'notify-student-account@example.test',
  ], 'pointage emails are queued for the direction, parent and active student account');
  const superAdminAttendanceEmails = all(`SELECT to_email AS recipient, student_id AS studentId, text_body AS body
    FROM email_outbox WHERE tenant_id='notify-school' AND student_id='notify-student'
      AND kind='alerte-superadmin' ORDER BY to_email`);
  assert.equal(superAdminAttendanceEmails.length, 1,
    'each pointage also queues an individual alert to the super-administration');
  assert.equal(superAdminAttendanceEmails[0].recipient, 'attendance-owner@example.test');
  assert.equal(superAdminAttendanceEmails[0].studentId, 'notify-student');
  assert.match(superAdminAttendanceEmails[0].body, /Établissement test/);
  assert.match(superAdminAttendanceEmails[0].body, /Amina Test/);
  assert.match(superAdminAttendanceEmails[0].body, /absent\(e\).*2026-11-02/);
  const attendanceSms = all(`SELECT status,to_number AS recipient FROM sms_outbox
    WHERE tenant_id='notify-school' ORDER BY created_at`);
  assert.equal(attendanceSms.length, 1, 'one SMS attempt is recorded for the guardian phone');
  assert.equal(attendanceSms[0].status, 'bloque_abonnement',
    'the SMS attempt still obeys the paid-subscription gate');
  assert.equal(attendanceSms[0].recipient, '+242061234567');
  await notifyAttendance({
    studentId: 'notify-student-suspended', status: 'absent', date: '2026-11-02',
    session: 'Avant-midi', schoolId: 'notify-school', includeStudent: true,
  });
  assert.equal(all(`SELECT id FROM notifications WHERE user_id='notify-student-suspended'`).length, 0,
    'an inactive student account must not receive absence notices');

  const attendanceSession = createSession('notify-admin');
  const attendanceCookie = sessionCookie(attendanceSession.token).split(';')[0];
  async function attendanceRequest(path, method, body) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { cookie: attendanceCookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    assert.equal(response.status, 200, `${method} ${path}: ${text}`);
    return text ? JSON.parse(text) : null;
  }
  const outboxCounts = () => ({
    emails: get(`SELECT COUNT(*) AS count FROM email_outbox
      WHERE tenant_id='notify-school' AND student_id='notify-student' AND kind='presence'`)?.count ?? 0,
    superAdminEmails: get(`SELECT COUNT(*) AS count FROM email_outbox
      WHERE tenant_id='notify-school' AND student_id='notify-student' AND kind='alerte-superadmin'`)?.count ?? 0,
    sms: get("SELECT COUNT(*) AS count FROM sms_outbox WHERE tenant_id='notify-school'")?.count ?? 0,
  });
  async function waitForOutbox(expected, message) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const actual = outboxCounts();
      if (actual.emails >= expected.emails && actual.sms >= expected.sms) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.deepEqual(outboxCounts(), expected, message);
  }
  let expectedOutbox = outboxCounts();
  const expectAttendanceNotice = async (message) => {
    expectedOutbox = {
      emails: expectedOutbox.emails + 3,
      superAdminEmails: expectedOutbox.superAdminEmails + 1,
      sms: expectedOutbox.sms + 1,
    };
    await waitForOutbox(expectedOutbox, message);
  };
  const routeMark = (status) => attendanceRequest('/api/attendance/mark', 'POST', {
    studentId: 'notify-student', date: '2026-11-02', session: 'Notification test', status,
  });

  const createdAttendance = await routeMark('present');
  assert.equal(createdAttendance.item.status, 'present');
  await expectAttendanceNotice('a new present movement emails the direction, parent and student plus one SMS attempt');
  await routeMark('present');
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(outboxCounts(), expectedOutbox, 're-saving an unchanged status must not send duplicate alerts');
  await routeMark('absent');
  await expectAttendanceNotice('changing a pointage to absent emails the direction and family and attempts one SMS');
  await attendanceRequest(`/api/attendance/${createdAttendance.item.id}`, 'PATCH', { status: 'retard' });
  await expectAttendanceNotice('correcting a pointage to late emails the direction and family and attempts one SMS');
  await attendanceRequest(`/api/attendance/${createdAttendance.item.id}`, 'PATCH', { status: 'excuse' });
  await expectAttendanceNotice('correcting a pointage to excused sends both required channels');
  await attendanceRequest(`/api/attendance/${createdAttendance.item.id}`, 'DELETE');
  await expectAttendanceNotice('deleting a pointage is reported to the family');

  run("UPDATE students SET card_code='SNA-26-NTFY01' WHERE id='notify-student'");
  const cardScan = (status) => attendanceRequest('/api/cards/scan', 'POST', {
    code: 'SNA-26-NTFY01', status, source: 'qr',
  });
  const firstCardScan = await cardScan('present');
  assert.equal(firstCardScan.attendance.status, 'present');
  await expectAttendanceNotice('a QR card scan sends both required channels');
  const repeatedCardScan = await cardScan('present');
  assert.equal(repeatedCardScan.alreadyMarked, true);
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.deepEqual(outboxCounts(), expectedOutbox, 're-scanning the same card status must not duplicate alerts');
  const changedCardScan = await cardScan('retard');
  assert.equal(changedCardScan.alreadyMarked, false);
  await expectAttendanceNotice('changing the status during a QR card scan sends both required channels');

  await notifyStaff({
    schoolId: 'notify-school', roles: ['admin', 'teacher', 'staff'], kind: 'presence',
    title: 'Résumé des absences automatiques', body: 'Vérification ciblée.',
    link: '/app/presences', email: false, permissionModule: 'attendance',
  });
  const staffRecipients = all(`SELECT user_id AS userId FROM notifications
    WHERE tenant_id='notify-school' AND title='Résumé des absences automatiques' ORDER BY user_id`)
    .map((row) => row.userId);
  assert.deepEqual(staffRecipients, ['notify-admin', 'notify-attendance-staff', 'notify-teacher'],
    'attendance summaries reach active authorized staff only');

  console.log('✓ Présences : e-mail/SMS famille, e-mail personnel et super-administration par événement; corrections, suppressions, QR et doublons vérifiés; cron sécurisé.');
} finally {
  await new Promise((resolve) => server.close(resolve));
}
