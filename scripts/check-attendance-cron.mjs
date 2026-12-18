import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
delete process.env.STUDENT_PORTAL_ENABLED;
process.env.STUDENT_PORTAL_PILOT = '1';
delete process.env.VERCEL;
delete process.env.ATTENDANCE_CRON_SECRET;
delete process.env.CRON_SECRET;

const { app, ready } = await import('../server/app.js');
await ready;
const { run, all } = await import('../server/db.js');
const { saveNotificationSettings } = await import('../server/settings.js');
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
saveNotificationSettings({ absence: { email: false, sms: false, whatsapp: false } }, 'notify-school');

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
  assert.deepEqual(familyRecipients, ['notify-parent', 'notify-student-account'],
    'automatic absence alerts reach the linked parent and active university account');
  await notifyAttendance({
    studentId: 'notify-student-suspended', status: 'absent', date: '2026-11-02',
    session: 'Avant-midi', schoolId: 'notify-school', includeStudent: true,
  });
  assert.equal(all(`SELECT id FROM notifications WHERE user_id='notify-student-suspended'`).length, 0,
    'an inactive student account must not receive absence notices');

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

  console.log('✓ Cron des absences : Bearer requis, tâche inactive sans établissement, notifications réservées au parent, au compte étudiant actif et au personnel habilité.');
} finally {
  await new Promise((resolve) => server.close(resolve));
}
