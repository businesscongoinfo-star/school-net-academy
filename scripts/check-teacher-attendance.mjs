import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.EMAIL_CODE_TEST_BYPASS = '1';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
process.env.SESSION_SECRET = 'teacher-attendance-check-secret';
delete process.env.VERCEL;
delete process.env.STUDENT_PORTAL_ENABLED;

const { app, ready } = await import('../server/app.js');
await ready;
const { run, get, migrate } = await import('../server/db.js');
const { hashPassword } = await import('../server/auth.js');
const timestamp = new Date().toISOString();
const schoolId = 'teacher-attendance-school';
const otherSchoolId = 'teacher-attendance-other-school';

function addSchool(id, name) {
  run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,created_at,updated_at)
    VALUES(?,?,'ecole','ecole','Congo','CG','XAF','actif',?,?)`, id, name, timestamp, timestamp);
}
addSchool(schoolId, 'École de test');
addSchool(otherSchoolId, 'Autre école de test');

function addUser(id, role, staffRole = null, tenantId = schoolId) {
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,staff_role,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,'actif',?,?,?)`,
  id, `${id}@example.test`, hashPassword(`Strong-${id}-2026!`), id, role, tenantId, tenantId,
  staffRole, timestamp, timestamp);
}
addUser('attendance-admin', 'admin');
addUser('attendance-teacher', 'teacher');
addUser('attendance-other-teacher', 'teacher');
addUser('attendance-supervisor', 'staff', 'surveillant');
addUser('attendance-accountant', 'staff', 'comptable');
addUser('attendance-other-admin', 'admin', null, otherSchoolId);
addUser('attendance-foreign-teacher', 'teacher', null, otherSchoolId);

function addTeacher(id, userId, firstName, lastName, tenantId = schoolId) {
  run(`INSERT INTO teachers(id,first_name,last_name,email,subject,status,school_id,user_id,employee_number,created_at,updated_at)
    VALUES(?,?,?,?,'Mathématiques','actif',?,?,?,?,?)`,
  id, firstName, lastName, `${userId}@example.test`, tenantId, userId, `ENS-${id}`, timestamp, timestamp);
}
addTeacher('teacher-main', 'attendance-teacher', 'Amina', 'Mbemba');
addTeacher('teacher-other', 'attendance-other-teacher', 'Paul', 'Nsona');
addTeacher('teacher-foreign', 'attendance-foreign-teacher', 'Sarah', 'Ikoko', otherSchoolId);
run("UPDATE teachers SET card_code='TCH-26-FOREIGN' WHERE id='teacher-foreign'");

run(`CREATE TABLE teacher_leave_requests (
  id TEXT PRIMARY KEY, school_id TEXT NOT NULL,
  teacher_id TEXT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('conge','absence')),
  start_date TEXT NOT NULL, end_date TEXT NOT NULL, reason TEXT,
  status TEXT NOT NULL DEFAULT 'en_attente', decision_note TEXT, decided_by TEXT,
  decided_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
)`);
run(`INSERT INTO teacher_leave_requests
  (id,school_id,teacher_id,kind,start_date,end_date,reason,status,created_at,updated_at)
  VALUES ('legacy-teacher-leave',?,'teacher-main','conge','2020-01-02','2020-01-03',
    'Demande historique','refuse',?,?)`, schoolId, timestamp, timestamp);
migrate();
assert.equal(get(`SELECT user_id AS userId FROM personnel_leave_requests WHERE id='legacy-teacher-leave'`)?.userId,
  'attendance-teacher', 'legacy teacher leave requests are carried into the personnel workflow');
run(`INSERT INTO personnel_leave_requests
  (id,school_id,user_id,teacher_id,kind,start_date,end_date,reason,status,created_at,updated_at)
  VALUES('foreign-school-leave',?,?,?,'conge','2026-11-10','2026-11-12','Autre école','en_attente',?,?)`,
otherSchoolId, 'attendance-foreign-teacher', 'teacher-foreign', timestamp, timestamp);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

async function login(id) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: `${id}@example.test`, password: `Strong-${id}-2026!` }),
  });
  assert.equal(response.status, 200, `login failed for ${id}: ${response.status} ${await response.clone().text()}`);
  return response.headers.get('set-cookie').split(';')[0];
}

async function request(path, cookie, method = 'GET', body) {
  const response = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: { Cookie: cookie, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => null);
  return { response, payload };
}

try {
  const admin = await login('attendance-admin');
  const teacher = await login('attendance-teacher');
  const otherTeacher = await login('attendance-other-teacher');
  const supervisor = await login('attendance-supervisor');
  const accountant = await login('attendance-accountant');
  const otherAdmin = await login('attendance-other-admin');

  const ownSchoolTeam = await request('/attendance/team', admin);
  assert.equal(ownSchoolTeam.response.status, 200);
  assert.equal(ownSchoolTeam.payload.teachers.some((item) => item.id === 'teacher-foreign'), false,
    'the attendance register must not expose teachers from another school');
  const otherSchoolTeam = await request('/attendance/team', otherAdmin);
  assert.equal(otherSchoolTeam.response.status, 200);
  assert.deepEqual(otherSchoolTeam.payload.teachers.map((item) => item.id), ['teacher-foreign'],
    'each school sees only its own teacher register');
  const ownSchoolLeaves = await request('/attendance/team/leaves', admin);
  assert.equal(ownSchoolLeaves.payload.items.some((item) => item.id === 'foreign-school-leave'), false,
    'leave requests are isolated to the administrator’s school');
  const otherSchoolLeaves = await request('/attendance/team/leaves', otherAdmin);
  assert.deepEqual(otherSchoolLeaves.payload.items.map((item) => item.id), ['foreign-school-leave']);
  const crossSchoolScan = await request('/attendance/team/scan', supervisor, 'POST', {
    code: 'TCH-26-FOREIGN', action: 'arrivee', source: 'qr',
  });
  assert.equal(crossSchoolScan.response.status, 404, 'a staff member cannot scan a card from another school');
  const crossSchoolDecision = await request('/attendance/team/leaves/foreign-school-leave', admin, 'PATCH', { status: 'approuve' });
  assert.equal(crossSchoolDecision.response.status, 404, 'a school administrator cannot decide another school’s leave');

  const issued = await request('/teachers/teacher-main/card', admin, 'POST', {});
  assert.equal(issued.response.status, 200, JSON.stringify(issued.payload));
  const cardCode = issued.payload.teacher.cardCode;
  assert.match(cardCode, /^TCH-\d{2}-[A-F0-9]{8}$/);
  assert.ok(issued.payload.teacher.cardIssuedAt);

  const publicVerificationResponse = await fetch(`${baseUrl}/api/verify/teacher/${encodeURIComponent(cardCode)}`);
  assert.equal(publicVerificationResponse.status, 200);
  assert.equal(publicVerificationResponse.headers.get('cache-control'), 'no-store');
  assert.match(publicVerificationResponse.headers.get('x-robots-tag') ?? '', /noindex/i);
  const publicVerification = await publicVerificationResponse.json();
  assert.equal(publicVerification.verified, true);
  assert.equal(publicVerification.reason, 'valid');
  assert.equal(publicVerification.card.name, 'Amina Mbemba');
  assert.equal(publicVerification.card.employeeNumber, 'ENS-teacher-main');
  assert.equal(publicVerification.school.name, 'École de test');
  for (const sensitive of ['email', 'phone', 'address', 'salary', 'idNumber']) {
    assert.equal(Object.hasOwn(publicVerification.card, sensitive), false, `public staff verification hides ${sensitive}`);
  }
  const unknownTeacherCard = await fetch(`${baseUrl}/api/verify/teacher/TCH-26-UNKNOWN`);
  assert.equal(unknownTeacherCard.status, 404);
  assert.equal((await unknownTeacherCard.json()).card, undefined);

  const selfData = await request('/attendance/team', teacher);
  assert.equal(selfData.response.status, 200, JSON.stringify(selfData.payload));
  assert.equal(selfData.payload.self.id, 'teacher-main');
  assert.equal(selfData.payload.self.cardCode, cardCode);
  assert.equal(selfData.payload.canScan, false);

  const selfArrival = await request('/attendance/team/self', teacher, 'POST', {
    action: 'arrivee', code: cardCode, source: 'qr',
  });
  assert.equal(selfArrival.response.status, 200, JSON.stringify(selfArrival.payload));
  assert.equal(selfArrival.payload.record.source, 'qr');
  assert.equal(selfArrival.payload.record.teacherId, 'teacher-main');

  const duplicate = await request('/attendance/team/self', teacher, 'POST', {
    action: 'arrivee', code: cardCode, source: 'barcode',
  });
  assert.equal(duplicate.response.status, 200);
  assert.equal(duplicate.payload.alreadyMarked, true, 'one arrival per teacher and local day');

  const wrongSelfCard = await request('/attendance/team/self', otherTeacher, 'POST', {
    action: 'arrivee', code: cardCode, source: 'qr',
  });
  assert.equal(wrongSelfCard.response.status, 403, 'teachers cannot sign another person’s badge');

  const urlScan = await request('/attendance/team/scan', supervisor, 'POST', {
    code: `https://school.example/app/presences-equipe?badge=${encodeURIComponent(cardCode)}`,
    action: 'depart', source: 'nfc',
  });
  assert.equal(urlScan.response.status, 200, JSON.stringify(urlScan.payload));
  assert.equal(urlScan.payload.record.action, 'depart');
  assert.equal(urlScan.payload.record.source, 'nfc');

  const unauthorizedScan = await request('/attendance/team/scan', accountant, 'POST', {
    code: cardCode, action: 'arrivee', source: 'qr',
  });
  assert.equal(unauthorizedScan.response.status, 403, 'unprivileged staff cannot scan attendance cards');

  const today = get('SELECT date FROM teacher_attendance WHERE teacher_id=? ORDER BY action LIMIT 1', 'teacher-main').date;
  const requestLeave = await request('/attendance/team/leaves', teacher, 'POST', {
    kind: 'conge', startDate: today, endDate: today, reason: 'Rendez-vous familial',
  });
  assert.equal(requestLeave.response.status, 201, JSON.stringify(requestLeave.payload));
  const otherSchoolCannotReview = await request(`/attendance/team/leaves/${requestLeave.payload.id}`, otherAdmin, 'PATCH', { status: 'approuve' });
  assert.equal(otherSchoolCannotReview.response.status, 404, 'a different school’s administrator cannot decide this request');
  const list = await request('/attendance/team/leaves', admin);
  assert.equal(list.response.status, 200);
  assert.equal(list.payload.items[0].status, 'en_attente');
  const decision = await request(`/attendance/team/leaves/${requestLeave.payload.id}`, admin, 'PATCH', { status: 'approuve' });
  assert.equal(decision.response.status, 200, JSON.stringify(decision.payload));
  const blockedPointage = await request('/attendance/team/self', teacher, 'POST', { action: 'depart' });
  assert.equal(blockedPointage.response.status, 409, 'an approved leave blocks teacher attendance for its date');
  const statusOnLeave = await request('/attendance/team', admin);
  assert.equal(statusOnLeave.payload.teachers.find((item) => item.id === 'teacher-main').status, 'conge');
  const publicCardOnLeave = await fetch(`${baseUrl}/api/verify/teacher/${encodeURIComponent(cardCode)}`);
  const publicCardOnLeaveBody = await publicCardOnLeave.json();
  assert.equal(publicCardOnLeaveBody.verified, false);
  assert.equal(publicCardOnLeaveBody.reason, 'on_leave');

  const staffTeamView = await request('/attendance/team', accountant);
  assert.equal(staffTeamView.response.status, 200, 'a staff member without the attendance module can still access the HR workspace');
  assert.equal(staffTeamView.payload.teachers.length, 0, 'ordinary staff cannot view the teacher attendance register');
  assert.equal(staffTeamView.payload.canScan, false);
  const staffLeave = await request('/attendance/team/leaves', accountant, 'POST', {
    kind: 'absence', startDate: today, endDate: today, reason: 'Démarche administrative',
  });
  assert.equal(staffLeave.response.status, 201, JSON.stringify(staffLeave.payload));
  const ownStaffLeaves = await request('/attendance/team/leaves', accountant);
  assert.equal(ownStaffLeaves.response.status, 200);
  assert.equal(ownStaffLeaves.payload.canRequest, true);
  assert.equal(ownStaffLeaves.payload.canReview, false);
  assert.equal(ownStaffLeaves.payload.items.length, 1);
  assert.equal(ownStaffLeaves.payload.items[0].requesterName, 'attendance-accountant');
  const staffCannotSeeTeacherLeave = await request('/attendance/team/leaves', otherTeacher);
  assert.equal(staffCannotSeeTeacherLeave.response.status, 200);
  assert.equal(staffCannotSeeTeacherLeave.payload.items.length, 0, 'requests remain private to their submitter and direction');
  const supervisorCannotDecide = await request(`/attendance/team/leaves/${staffLeave.payload.id}`, supervisor, 'PATCH', { status: 'approuve' });
  assert.equal(supervisorCannotDecide.response.status, 403, 'only school direction decides personnel leave');
  const approvedStaffLeave = await request(`/attendance/team/leaves/${staffLeave.payload.id}`, admin, 'PATCH', { status: 'approuve' });
  assert.equal(approvedStaffLeave.response.status, 200, JSON.stringify(approvedStaffLeave.payload));
  const staffLeaveAfterDecision = await request('/attendance/team/leaves', accountant);
  assert.equal(staffLeaveAfterDecision.payload.items[0].status, 'approuve');
  const staffCannotCancelApproved = await request(`/attendance/team/leaves/${staffLeave.payload.id}`, accountant, 'DELETE');
  assert.equal(staffCannotCancelApproved.response.status, 409);

  const calendarEvent = await request('/attendance/team/calendar', admin, 'POST', {
    kind: 'ferie', title: 'Jour de test', startDate: today, endDate: today,
  });
  assert.equal(calendarEvent.response.status, 201, JSON.stringify(calendarEvent.payload));
  const calendar = await request(`/attendance/team/calendar?from=${today}`, supervisor);
  assert.equal(calendar.response.status, 200);
  assert.equal(calendar.payload.items.some((item) => item.id === calendarEvent.payload.id), true);
  const eventCreateDenied = await request('/attendance/team/calendar', supervisor, 'POST', {
    kind: 'vacances', title: 'Non autorisé', startDate: today, endDate: today,
  });
  assert.equal(eventCreateDenied.response.status, 403, 'only an administrator can manage school closures');

  const audit = get(`SELECT action FROM audit_log WHERE school_id=? AND entity_id=?`, schoolId, requestLeave.payload.id);
  assert.ok(audit, 'leave requests must be audited');
  console.log('✓ Personnel : vérification publique des QR enseignants, pointage enseignant et scan surveillant, unicité quotidienne, congés approuvés, calendrier et droits d’accès.');
} finally {
  await new Promise((resolve) => server.close(resolve));
}
