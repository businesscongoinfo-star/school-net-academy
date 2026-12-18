import assert from 'node:assert/strict';

// This focused check exercises the scheduler against the real migrated schema
// without touching a developer's database or sending any notifications.
process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
delete process.env.STUDENT_PORTAL_ENABLED;
delete process.env.STUDENT_PORTAL_PILOT;
delete process.env.VERCEL;

const { migrate, run, get } = await import('../server/db.js');
const {
  applyDueAutomaticAbsences,
  attendancePeriodForSession,
  isFullDayAttendanceSession,
  saveAttendanceAutomationConfig,
} = await import('../server/attendanceAutomation.js');

migrate();
const createdAt = '2026-11-01T00:00:00.000Z';
run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,created_at,updated_at)
  VALUES('attendance-test','Établissement test','ecole','ecole','Congo','CG','XAF','actif',?,?)`, createdAt, createdAt);
for (const [id, name] of [
  ['class-main', 'Classe principale'], ['class-scoped', 'Classe avec filière'], ['class-sunday', 'Classe du dimanche'],
]) {
  run(`INSERT INTO classes(id,name,level,created_at,updated_at,school_id) VALUES(?,?, 'L1',?,?,?)`,
    id, name, createdAt, createdAt, 'attendance-test');
}
for (const [id, name, code] of [['program-a', 'Filière A', 'A'], ['program-b', 'Filière B', 'B']]) {
  run(`INSERT INTO programs(id,name,code,created_at,updated_at,school_id) VALUES(?,?,?,?,?,?)`,
    id, name, code, createdAt, createdAt, 'attendance-test');
}

function addStudent(id, classId, programId = null, status = 'actif') {
  run(`INSERT INTO students(id,matricule,first_name,last_name,gender,status,student_type,class_id,program_id,school_id,created_at,updated_at)
    VALUES(?,?,?,'Test','F',?,'eleve',?,?,?,?,?)`,
  id, `SNA-${id.toUpperCase()}`, id, status, classId, programId, 'attendance-test', createdAt, createdAt);
}
addStudent('stu-morning', 'class-main');
addStudent('stu-present', 'class-main');
addStudent('stu-full-day', 'class-main');
addStudent('stu-suspended', 'class-main', null, 'suspendu');
addStudent('stu-matching', 'class-scoped', 'program-a');
addStudent('stu-other-program', 'class-scoped', 'program-b');
addStudent('stu-sunday', 'class-sunday');

function addSchedule(id, title, classId, programId, startTime, endTime, day = 'Lundi') {
  run(`INSERT INTO schedules(id,title,class_id,program_id,day,start_time,end_time,kind,school_id,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,'Cours','attendance-test',?,?)`,
  id, title, classId, programId, day, startTime, endTime, createdAt, createdAt);
}
addSchedule('schedule-morning', 'Cours du matin', 'class-main', null, '09:00', '12:00');
addSchedule('schedule-scoped', 'Cours de filière', 'class-scoped', 'program-a', '10:00', '11:00');
addSchedule('schedule-afternoon', 'Cours de l’après-midi', 'class-main', null, '14:00', '16:00');
addSchedule('schedule-sunday', 'Cours du dimanche', 'class-sunday', null, '09:00', '10:00', 'Dimanche');

run(`INSERT INTO attendance(id,student_id,class_id,date,session,status,school_id,created_at,updated_at)
  VALUES('att-afternoon-present','stu-present','class-main','2026-11-02','Après-midi','present','attendance-test',?,?)`,
createdAt, createdAt);
run(`INSERT INTO attendance(id,student_id,class_id,date,session,status,school_id,created_at,updated_at)
  VALUES('att-full-day-present','stu-full-day','class-main','2026-11-02','Journée','present','attendance-test',?,?)`,
createdAt, createdAt);
saveAttendanceAutomationConfig('attendance-test', {
  enabled: true, graceMinutes: 15, timeZone: 'UTC',
});
assert.throws(() => saveAttendanceAutomationConfig('attendance-test', {
  enabled: true, graceMinutes: 14, timeZone: 'UTC',
}), /fixé à 15 minutes/);

const beforeGrace = applyDueAutomaticAbsences(new Date('2026-11-02T09:14:00.000Z'), 'worker-before');
assert.equal(beforeGrace.created.length, 0, 'do not mark before the 15-minute grace period');

const morning = applyDueAutomaticAbsences(new Date('2026-11-02T09:15:00.000Z'), 'worker-morning');
assert.deepEqual(morning.created.map((item) => item.studentId), ['stu-morning', 'stu-present'],
  'mark at the planned start plus grace, not at the scheduled end; ignore suspended students and full-day attendance');
assert.equal(morning.created.every((item) => item.session === 'Avant-midi'), true);
assert.equal(morning.claimed.length, 2, 'automatic marks are claimed for notification delivery');
assert.equal(applyDueAutomaticAbsences(new Date('2026-11-02T09:15:00.000Z'), 'worker-node-or-cron').created.length, 0,
  'repeated Node and cron runs must not create duplicate absences');

const beforeScopedStart = applyDueAutomaticAbsences(new Date('2026-11-02T10:14:00.000Z'), 'worker-scoped-before');
assert.equal(beforeScopedStart.created.length, 0);
const scoped = applyDueAutomaticAbsences(new Date('2026-11-02T10:15:00.000Z'), 'worker-scoped');
assert.deepEqual(scoped.created.map((item) => item.studentId), ['stu-matching'],
  'a schedule scoped to both class and program must not affect another program in that class');

const beforeAfternoon = applyDueAutomaticAbsences(new Date('2026-11-02T14:14:00.000Z'), 'worker-afternoon-before');
assert.equal(beforeAfternoon.created.length, 0);
const afternoon = applyDueAutomaticAbsences(new Date('2026-11-02T14:15:00.000Z'), 'worker-afternoon');
assert.deepEqual(afternoon.created.map((item) => item.studentId), ['stu-morning'],
  'an accented “Après-midi” presence suppresses only the matching period');
assert.equal(get(`SELECT status FROM attendance WHERE id='att-afternoon-present'`).status, 'present');
assert.equal(get(`SELECT status FROM attendance WHERE id='att-full-day-present'`).status, 'present');

const unscheduledDay = applyDueAutomaticAbsences(new Date('2026-11-03T23:59:00.000Z'), 'worker-no-schedule');
assert.equal(unscheduledDay.created.length, 0, 'no absence on a day with no scheduled course');
assert.equal(applyDueAutomaticAbsences(new Date('2026-11-08T09:14:00.000Z'), 'worker-sunday-before').created.length, 0,
  'Sunday courses also respect the exact 15-minute threshold');
const sunday = applyDueAutomaticAbsences(new Date('2026-11-08T09:15:00.000Z'), 'worker-sunday');
assert.deepEqual(sunday.created.map((item) => item.studentId), ['stu-sunday'],
  'a scheduled Sunday course is processed, while unscheduled days remain untouched');
assert.equal(attendancePeriodForSession('Après-midi'), 'Après-midi');
assert.equal(attendancePeriodForSession('14:00'), 'Après-midi');
assert.equal(isFullDayAttendanceSession('Journée'), true);

console.log('✓ Automatisation des absences : début prévu + 15 min, séances planifiées seulement, pointages existants, statut actif, portée classe/filière et accents.');
