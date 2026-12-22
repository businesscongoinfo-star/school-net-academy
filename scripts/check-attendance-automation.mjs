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
const { setSetting } = await import('../server/settings.js');
const {
  applyDueAutomaticAbsences,
  attendancePeriodForSession,
  isFullDayAttendanceSession,
  attendanceAutomationConfig,
  attendanceTimeZoneOptions,
  saveAttendanceAutomationConfig,
  schoolLocalDate,
  schoolLocalTime,
  timeZonesForCountry,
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
addSchedule('schedule-holiday', 'Cours un jour de fermeture', 'class-main', null, '09:00', '10:00', 'Mardi');
addSchedule('schedule-sunday', 'Cours du dimanche', 'class-sunday', null, '09:00', '10:00', 'Dimanche');
run(`INSERT INTO school_calendar_events(id,school_id,kind,title,start_date,end_date,created_at,updated_at)
  VALUES('calendar-holiday','attendance-test','ferie','Jour férié','2026-11-03','2026-11-03',?,?)`, createdAt, createdAt);

run(`INSERT INTO attendance(id,student_id,class_id,date,session,status,school_id,created_at,updated_at)
  VALUES('att-afternoon-present','stu-present','class-main','2026-11-02','Après-midi','present','attendance-test',?,?)`,
createdAt, createdAt);
run(`INSERT INTO attendance(id,student_id,class_id,date,session,status,school_id,created_at,updated_at)
  VALUES('att-full-day-present','stu-full-day','class-main','2026-11-02','Journée','present','attendance-test',?,?)`,
createdAt, createdAt);
assert.deepEqual(timeZonesForCountry('CG'), ['Africa/Brazzaville'], 'Congo schools only offer their IANA timezone');
assert.equal(attendanceTimeZoneOptions('attendance-test').countryCode, 'CG');
assert.equal(attendanceAutomationConfig('attendance-test').timeZone, 'Africa/Brazzaville',
  'the default timezone follows the school country');
assert.equal(attendanceAutomationConfig('attendance-test').enabled, true,
  'automatic absences are enabled for schools with a timetable by default');
assert.equal(attendanceAutomationConfig('attendance-test').graceMinutes, 0,
  'the default threshold is the scheduled course start');
setSetting('attendance_automation:attendance-test', {
  enabled: false, graceMinutes: 15, timeZone: 'Africa/Brazzaville',
});
assert.equal(attendanceAutomationConfig('attendance-test').enabled, true,
  'legacy opt-in settings are migrated to the new automatic default');
assert.equal(attendanceAutomationConfig('attendance-test').graceMinutes, 0,
  'legacy settings use the new exact-start threshold');
assert.throws(() => saveAttendanceAutomationConfig('attendance-test', {
  enabled: true, graceMinutes: 15, timeZone: 'Pacific/Kiritimati',
}), /correspondant au pays/);
const justBeforeDefaultStart = applyDueAutomaticAbsences(new Date('2026-11-16T07:59:00.000Z'), 'worker-default-before');
assert.equal(justBeforeDefaultStart.created.length, 0, 'do not mark before the scheduled start');
const defaultStart = applyDueAutomaticAbsences(new Date('2026-11-16T08:00:00.000Z'), 'worker-default-start');
assert.deepEqual(defaultStart.created.map((item) => item.studentId), ['stu-full-day', 'stu-morning', 'stu-present'],
  'without a saved setup, the schedule automatically marks unpointed active students absent at course start');
assert.ok(defaultStart.created.every((item) => item.session === 'Avant-midi'));
assert.equal(get(`SELECT status FROM attendance WHERE id=?`, defaultStart.created[0].attendanceId)?.status, 'absent');
saveAttendanceAutomationConfig('attendance-test', {
  enabled: true, graceMinutes: 15, timeZone: 'Africa/Brazzaville',
});
saveAttendanceAutomationConfig('attendance-test', {
  enabled: true, graceMinutes: 7, timeZone: 'Africa/Brazzaville',
});
assert.equal(attendanceAutomationConfig('attendance-test').graceMinutes, 7,
  'each school can persist its own delay after the scheduled class start');
saveAttendanceAutomationConfig('attendance-test', {
  enabled: true, graceMinutes: 0, timeZone: 'Africa/Brazzaville',
});
assert.equal(attendanceAutomationConfig('attendance-test').graceMinutes, 0,
  'a school can choose to apply the threshold at the scheduled start');
saveAttendanceAutomationConfig('attendance-test', {
  enabled: true, graceMinutes: 15, timeZone: 'Africa/Brazzaville',
});
assert.throws(() => saveAttendanceAutomationConfig('attendance-test', {
  enabled: true, graceMinutes: 121, timeZone: 'Africa/Brazzaville',
}), /compris entre 0 et 120/);
assert.throws(() => saveAttendanceAutomationConfig('attendance-test', {
  enabled: true, graceMinutes: 1.5, timeZone: 'Africa/Brazzaville',
}), /compris entre 0 et 120/);

const beforeGrace = applyDueAutomaticAbsences(new Date('2026-11-02T08:14:00.000Z'), 'worker-before');
assert.equal(beforeGrace.created.length, 0, 'do not mark before the 15-minute grace period in school time');

const morning = applyDueAutomaticAbsences(new Date('2026-11-02T08:15:00.000Z'), 'worker-morning');
assert.deepEqual(morning.created.map((item) => item.studentId), ['stu-morning', 'stu-present'],
  'mark at the planned start plus grace, not at the scheduled end; ignore suspended students and full-day attendance');
assert.equal(morning.created.every((item) => item.session === 'Avant-midi'), true);
assert.equal(morning.claimed.length, 2, 'automatic marks are claimed for notification delivery');
assert.equal(applyDueAutomaticAbsences(new Date('2026-11-02T08:15:00.000Z'), 'worker-node-or-cron').created.length, 0,
  'repeated Node and cron runs must not create duplicate absences');

const beforeScopedStart = applyDueAutomaticAbsences(new Date('2026-11-02T09:14:00.000Z'), 'worker-scoped-before');
assert.equal(beforeScopedStart.created.length, 0);
const scoped = applyDueAutomaticAbsences(new Date('2026-11-02T09:15:00.000Z'), 'worker-scoped');
assert.deepEqual(scoped.created.map((item) => item.studentId), ['stu-matching'],
  'a schedule scoped to both class and program must not affect another program in that class');

const beforeAfternoon = applyDueAutomaticAbsences(new Date('2026-11-02T13:14:00.000Z'), 'worker-afternoon-before');
assert.equal(beforeAfternoon.created.length, 0);
const afternoon = applyDueAutomaticAbsences(new Date('2026-11-02T13:15:00.000Z'), 'worker-afternoon');
assert.deepEqual(afternoon.created.map((item) => item.studentId), ['stu-morning'],
  'an accented “Après-midi” presence suppresses only the matching period');
assert.equal(get(`SELECT status FROM attendance WHERE id='att-afternoon-present'`).status, 'present');
assert.equal(get(`SELECT status FROM attendance WHERE id='att-full-day-present'`).status, 'present');

const holiday = applyDueAutomaticAbsences(new Date('2026-11-03T23:59:00.000Z'), 'worker-holiday');
assert.equal(holiday.created.length, 0, 'no automatic absence on a school holiday, even when a course is scheduled');
assert.equal(applyDueAutomaticAbsences(new Date('2026-11-08T08:14:00.000Z'), 'worker-sunday-before').created.length, 0,
  'Sunday courses also respect the exact 15-minute threshold');
const sunday = applyDueAutomaticAbsences(new Date('2026-11-08T08:15:00.000Z'), 'worker-sunday');
assert.deepEqual(sunday.created.map((item) => item.studentId), ['stu-sunday'],
  'a scheduled Sunday course is processed, while unscheduled days remain untouched');
assert.equal(attendancePeriodForSession('Après-midi'), 'Après-midi');
assert.equal(attendancePeriodForSession('14:00'), 'Après-midi');
assert.equal(isFullDayAttendanceSession('Journée'), true);

addStudent('stu-custom-grace', 'class-main');
for (const studentId of ['stu-morning', 'stu-present', 'stu-full-day']) {
  run(`INSERT INTO attendance(id,student_id,class_id,date,session,status,school_id,created_at,updated_at)
    VALUES(?,?, 'class-main','2026-11-09','Avant-midi','present','attendance-test',?,?)`,
  `att-custom-grace-${studentId}`, studentId, createdAt, createdAt);
}
saveAttendanceAutomationConfig('attendance-test', {
  enabled: true, graceMinutes: 5, timeZone: 'Africa/Brazzaville',
});
assert.equal(attendanceAutomationConfig('attendance-test').graceMinutes, 5);
assert.equal(applyDueAutomaticAbsences(new Date('2026-11-09T08:04:00.000Z'), 'worker-custom-before').created.length, 0,
  'a five-minute school setting still waits until the configured threshold');
const customGrace = applyDueAutomaticAbsences(new Date('2026-11-09T08:05:00.000Z'), 'worker-custom');
assert.deepEqual(customGrace.created.map((item) => item.studentId), ['stu-custom-grace'],
  'an absent student is recorded exactly at the school-configured five-minute threshold');

saveAttendanceAutomationConfig('attendance-test', {
  enabled: false, graceMinutes: 0, timeZone: 'Africa/Brazzaville',
});
assert.equal(attendanceAutomationConfig('attendance-test').enabled, false,
  'a current, explicit school setting can still disable automatic absences');
assert.equal(applyDueAutomaticAbsences(new Date('2026-11-30T08:00:00.000Z'), 'worker-disabled').created.length, 0,
  'the scheduler respects a deliberate opt-out even when a scheduled course is due');

run("UPDATE tenants SET country='Kiribati', country_code='KI', currency='AUD' WHERE id='attendance-test'");
assert.equal(timeZonesForCountry('KI').includes('Pacific/Kiritimati'), true,
  'the multi-timezone country choice includes Kiritimati');
assert.equal(attendanceAutomationConfig('attendance-test').timeZone, 'Pacific/Tarawa',
  'changing a school country cannot retain a timezone belonging to its previous country');
saveAttendanceAutomationConfig('attendance-test', {
  enabled: false, graceMinutes: 15, timeZone: 'Pacific/Kiritimati',
});
const nearSchoolMidnight = new Date('2026-11-02T10:30:00.000Z');
assert.equal(schoolLocalDate('attendance-test', nearSchoolMidnight), '2026-11-03',
  'school-local attendance date must not roll over at the server UTC midnight');
assert.equal(schoolLocalTime('attendance-test', nearSchoolMidnight), '00:30',
  'card passage times use the school timezone even when automation is disabled');

console.log('✓ Présences : horaires planifiés, jours de cours, fuseau de l’établissement pour les dates et scans de carte.');
