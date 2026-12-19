import assert from 'node:assert/strict';

// Exercise the new history routes through Express with a fresh, isolated DB.
process.env.NODE_ENV = 'test';
process.env.EMAIL_CODE_TEST_BYPASS = '1';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
process.env.STUDENT_PORTAL_PILOT = '1';
process.env.SESSION_SECRET = 'student-history-check-secret';
delete process.env.STUDENT_PORTAL_ENABLED;
delete process.env.VERCEL;

const { app, ready } = await import('../server/app.js');
await ready;
const { run } = await import('../server/db.js');
const { hashPassword } = await import('../server/auth.js');
const timestamp = new Date().toISOString();

run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,created_at,updated_at)
  VALUES('history-school','Université de test','universite','universite','Congo','CG','XAF','actif',?,?)`, timestamp, timestamp);
run(`INSERT INTO faculties(id,name,code,created_at,updated_at,school_id)
  VALUES('history-faculty','Sciences','SCI',?,?,'history-school')`, timestamp, timestamp);
run(`INSERT INTO programs(id,faculty_id,name,code,degree,duration_years,total_credits,tuition_fee,status,created_at,updated_at,school_id)
  VALUES('history-program','history-faculty','Informatique','INF','Licence',3,180,600000,'ouverte',?,?,'history-school')`, timestamp, timestamp);
run(`INSERT INTO students(id,matricule,first_name,last_name,gender,birth_date,guardian_name,guardian_phone,guardian_email,address,status,student_type,student_email,program_id,academic_level,enrolled_at,school_id,tenant_id,created_at,updated_at)
  VALUES('history-student','SNA-HIST-001','Amina','Test','F','2003-04-05','Parent Test','+242060000000','parent@example.test','Brazzaville','actif','etudiant','amina@example.test','history-program','L1','2026-09-01','history-school','history-school',?,?)`, timestamp, timestamp);

function addUser(id, email, role, password) {
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
    VALUES(?,?,?,?,?,'history-school','history-school','actif',?,?)`,
  id, email, hashPassword(password), `${role} test`, role, timestamp, timestamp);
}
addUser('history-student-user', 'amina@example.test', 'student', 'StudentHistory2026!');
addUser('history-unlinked-user', 'unlinked@example.test', 'student', 'UnlinkedHistory2026!');
addUser('history-admin', 'admin@example.test', 'admin', 'AdminHistory2026!');
addUser('history-teacher', 'teacher@example.test', 'teacher', 'TeacherHistory2026!');
run(`INSERT INTO student_accounts(student_id,user_id,school_id,created_at)
  VALUES('history-student','history-student-user','history-school',?)`, timestamp);

run(`INSERT INTO grades(id,student_id,subject,term,score,max_score,coefficient,comment,created_at,updated_at,school_id,kind,weight,evaluated_at)
  VALUES('history-grade','history-student','Mathématiques','S1',16,20,2,'Bon travail',?,?,'history-school','devoir',1,'2026-10-01')`, timestamp, timestamp);
run(`INSERT INTO attendance(id,student_id,program_id,date,session,status,created_at,updated_at,school_id)
  VALUES('history-attendance','history-student','history-program','2026-10-02','Après-midi','present',?,?,'history-school')`, timestamp, timestamp);
run(`INSERT INTO payments(id,reference,student_id,amount,currency,type,method,status,paid_at,term,note,created_at,updated_at,school_id)
  VALUES('history-payment','PAY-HIST-001','history-student',25000,'XAF','Inscription','cash','paye','2026-09-02','2026','Inscription réglée',?,?,'history-school')`, timestamp, timestamp);

const pdfBase64 = Buffer.from('%PDF-1.4\nStudent history test\n%%EOF').toString('base64');
const pdfSize = Buffer.from(pdfBase64, 'base64').length;
run(`INSERT INTO student_portal_documents(id,student_id,school_id,title,kind,file_name,mime,size,data,created_by,created_at)
  VALUES('portal-original','history-student','history-school','Relevé étudiant','releve','releve.pdf','application/pdf',?,'data:application/pdf;base64,'||?,'history-admin',?)`, pdfSize, pdfBase64, timestamp);
run(`INSERT INTO admissions(id,reference,student_name,level,guardian_name,status,submitted_at,created_at,updated_at,school_id)
  VALUES('history-admission','ADM-HIST-001','Amina Test','L1','Parent Test','inscrite',?,?,?,'history-school')`, timestamp, timestamp, timestamp);
run(`INSERT INTO admission_documents(id,admission_id,school_id,student_id,kind,label,file_name,mime,size,data,created_at)
  VALUES('admission-original','history-admission','history-school','history-student','identite','Carte étudiante','carte.pdf','application/pdf',?,'data:application/pdf;base64,'||?,?)`, pdfSize, pdfBase64, timestamp);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;

async function login(email, password) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  assert.equal(response.status, 200, `login failed for ${email}: ${response.status}`);
  return response.headers.get('set-cookie').split(';')[0];
}

try {
  const studentCookie = await login('amina@example.test', 'StudentHistory2026!');
  const selfResponse = await fetch(`${baseUrl}/api/student-portal/history`, { headers: { Cookie: studentCookie } });
  assert.equal(selfResponse.status, 200);
  assert.equal(selfResponse.headers.get('cache-control'), 'no-store');
  const self = await selfResponse.json();
  assert.equal(self.student.matricule, 'SNA-HIST-001');
  assert.equal(self.grades.length, 1);
  assert.equal(self.attendance.length, 1);
  assert.equal(self.payments.length, 1);
  assert.equal(self.documents.length, 2);
  assert.deepEqual(self.documents.map((document) => document.source).sort(), ['admission', 'portail_etudiant']);
  assert.equal(self.permissions.canViewFinance, true);
  assert.equal(self.permissions.canViewDocuments, true);

  const studentOriginal = await fetch(`${baseUrl}/api/student-portal/documents/admission-original`, {
    headers: { Cookie: studentCookie },
  });
  assert.equal(studentOriginal.status, 200);
  assert.equal(studentOriginal.headers.get('content-type'), 'application/pdf');
  assert.equal(studentOriginal.headers.get('cache-control'), 'private, no-store');

  const unlinkedCookie = await login('unlinked@example.test', 'UnlinkedHistory2026!');
  const unlinked = await fetch(`${baseUrl}/api/student-portal/history`, { headers: { Cookie: unlinkedCookie } });
  assert.equal(unlinked.status, 403, 'a student role without a linked active record must not read a dossier');

  const adminCookie = await login('admin@example.test', 'AdminHistory2026!');
  const adminResponse = await fetch(`${baseUrl}/api/students/history-student/history`, { headers: { Cookie: adminCookie } });
  assert.equal(adminResponse.status, 200);
  const admin = await adminResponse.json();
  assert.equal(admin.permissions.canViewDocuments, true);
  assert.equal(admin.permissions.canViewFinance, true);
  assert.equal(admin.documents.length, 2);
  const adminOriginal = await fetch(`${baseUrl}/api/students/history-student/documents/admission-original`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminOriginal.status, 200);
  assert.equal(adminOriginal.headers.get('content-type'), 'application/pdf');

  const teacherCookie = await login('teacher@example.test', 'TeacherHistory2026!');
  const teacherHistoryResponse = await fetch(`${baseUrl}/api/students/history-student/history`, {
    headers: { Cookie: teacherCookie },
  });
  assert.equal(teacherHistoryResponse.status, 200);
  const teacherHistory = await teacherHistoryResponse.json();
  assert.equal(teacherHistory.permissions.canViewFinance, false);
  assert.equal(teacherHistory.permissions.canViewDocuments, false);
  assert.equal(teacherHistory.payments.length, 0);
  assert.equal(teacherHistory.documents.length, 0);
  const teacherOriginal = await fetch(`${baseUrl}/api/students/history-student/documents/admission-original`, {
    headers: { Cookie: teacherCookie },
  });
  assert.equal(teacherOriginal.status, 403, 'teachers must not retrieve personal originals');

  console.log('✓ Dossier étudiant : accès autonome lié, historique scolaire et financier, inventaire et originaux séparés; enseignants sans données financières ni documents.');
} finally {
  await new Promise((resolve) => server.close(resolve));
}
