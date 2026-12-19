import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-student-flow-'));
process.env.NODE_ENV = 'development';
process.env.EMAIL_CODE_TEST_BYPASS = '1';
process.env.DB_FILE = path.join(dir, 'school.sqlite');
process.env.SEED_DEMO = '1';
process.env.STUDENT_PORTAL_PILOT = '1';
delete process.env.STUDENT_PORTAL_ENABLED;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
process.env.OPENAI_API_KEY = '';
delete process.env.RENDER;
delete process.env.VERCEL;

const { app, ready } = await import('../server/app.js');
const { TUTOR_SYSTEM_PROMPT } = await import('../server/routes/tutor.js');
const { get, run, now } = await import('../server/db.js');
const { hashPassword, createSession, sessionCookie } = await import('../server/auth.js');
assert.match(TUTOR_SYSTEM_PROMPT, /ne donne jamais directement la réponse finale/i);
assert.match(TUTOR_SYSTEM_PROMPT, /une seule étape à la fois/i);
await ready;
const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const base = `http://127.0.0.1:${server.address().port}`;

async function call(route, { method = 'GET', body, cookie, expected } = {}) {
  const response = await fetch(`${base}/api${route}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const json = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
  if (expected !== undefined) assert.equal(response.status, expected, `${method} ${route}: ${JSON.stringify(json)}`);
  return { response, json, cookie: response.headers.get('set-cookie')?.split(';')[0] };
}

try {
  assert.equal(get("SELECT kind FROM tenants WHERE id='tnt_demo'")?.kind, 'mixte');
  const adminLogin = await call('/auth/login', { method: 'POST', body: { email: 'direction@schoolnet.academy', password: 'demo1234' }, expected: 200 });
  const adminCookie = adminLogin.cookie;
  assert.ok(adminCookie);
  const portalStatus = await call('/student-portal/status', { cookie: adminCookie, expected: 200 });
  assert.equal(portalStatus.json.enabled, true);

  const studentTotals = get(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN gender='F' THEN 1 ELSE 0 END) AS girls,
      SUM(CASE WHEN gender='M' THEN 1 ELSE 0 END) AS boys,
      SUM(CASE WHEN gender IS NULL OR trim(gender)='' THEN 1 ELSE 0 END) AS unknown
    FROM students WHERE school_id='tnt_demo'`);
  const studentDirectory = await call('/students', { cookie: adminCookie, expected: 200 });
  assert.deepEqual(studentDirectory.json.directoryStats, {
    total: studentTotals.total,
    actifs: get("SELECT COUNT(*) AS total FROM students WHERE school_id='tnt_demo' AND status='actif'").total,
    filles: studentTotals.girls,
    garcons: studentTotals.boys,
    nonRenseigne: studentTotals.unknown,
  }, 'les totaux démographiques couvrent tous les dossiers de l’établissement, sans dépendre des filtres');
  const girlDirectory = await call('/students?gender=F', { cookie: adminCookie, expected: 200 });
  assert.ok(girlDirectory.json.items.every((student) => student.gender === 'F'));
  assert.equal(girlDirectory.json.stats.total, studentTotals.girls);
  assert.equal(girlDirectory.json.directoryStats.total, studentTotals.total);

  const teacherTotals = get(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN gender='F' THEN 1 ELSE 0 END) AS women,
      SUM(CASE WHEN gender='M' THEN 1 ELSE 0 END) AS men,
      SUM(CASE WHEN gender IS NULL OR trim(gender)='' THEN 1 ELSE 0 END) AS unknown
    FROM teachers WHERE school_id='tnt_demo'`);
  const teacherDirectory = await call('/teachers', { cookie: adminCookie, expected: 200 });
  assert.deepEqual(teacherDirectory.json.directoryStats, {
    total: teacherTotals.total,
    actifs: get("SELECT COUNT(*) AS total FROM teachers WHERE school_id='tnt_demo' AND status='actif'").total,
    conge: get("SELECT COUNT(*) AS total FROM teachers WHERE school_id='tnt_demo' AND status='conge'").total,
    femmes: teacherTotals.women,
    hommes: teacherTotals.men,
    nonRenseigne: teacherTotals.unknown,
  }, 'les totaux démographiques enseignants couvrent tous les dossiers de l’établissement');
  const menDirectory = await call('/teachers?gender=M', { cookie: adminCookie, expected: 200 });
  assert.ok(menDirectory.json.items.every((teacher) => teacher.gender === 'M'));
  assert.equal(menDirectory.json.items.length, teacherTotals.men);
  assert.equal(menDirectory.json.directoryStats.total, teacherTotals.total);

  const imported = await call('/students/import', { method: 'POST', cookie: adminCookie, expected: 201, body: {
    rows: [{ firstName: 'Noémie', lastName: 'Importée', gender: 'F', studentType: 'etudiant', studentEmail: 'noemie.import@example.test' }],
    notify: false,
  } });
  assert.equal(imported.json.created, 1);
  const importedStudent = imported.json.students[0];
  assert.equal(importedStudent.studentEmail, 'noemie.import@example.test');
  assert.ok(get('SELECT student_id FROM student_invitations WHERE student_id=?', importedStudent.id),
    'l’import CSV universitaire prépare une invitation quand le portail pilote est actif');

  // L'étudiant universitaire reçoit son propre email et un lien d'activation ;
  // l'adresse du tuteur n'ouvre pas un second espace parent à sa place.
  const created = await call('/students', { method: 'POST', cookie: adminCookie, expected: 201, body: {
    firstName: 'Aline', lastName: 'Étudiante', gender: 'F', birthDate: '2004-02-12', classId: '',
    guardianName: 'Parent Test', guardianPhone: '+242060000000', guardianEmail: 'family-student@example.test',
    studentEmail: 'aline.student@example.test', address: '', status: 'actif', notes: '',
    studentType: 'etudiant', programId: '', academicLevel: 'L1', photo: '', photoThumb: '',
  } });
  const studentId = created.json.student.id;
  assert.equal(created.json.parentAccess, null);
  assert.ok(get('SELECT card_code FROM students WHERE id=?', studentId)?.card_code,
    'une carte est émise dans la transaction de création de la fiche étudiant');
  assert.equal(created.json.card.cardCode, get('SELECT card_code FROM students WHERE id=?', studentId).card_code,
    'l’aperçu de la carte nouvellement créée est renvoyé avec l’inscription');
  const universityCard = await call(`/cards/${studentId}`, { cookie: adminCookie, expected: 200 });
  assert.ok(universityCard.json.card.cardCode);
  assert.ok(universityCard.json.card.issuedAt);
  assert.equal(created.json.studentAccess.email, 'aline.student@example.test');
  assert.equal(created.json.studentAccess.deliveryStatus, 'echec', 'absence de fournisseur mail visible pour la direction');
  const activationMail = get("SELECT subject,status,student_id,html,text_body FROM email_outbox WHERE kind='acces-etudiant' AND student_id=? ORDER BY created_at DESC LIMIT 1", created.json.student.id);
  assert.equal(activationMail.subject, 'Activez votre espace étudiant — School Net Academy');
  assert.equal(activationMail.student_id, created.json.student.id);
  assert.equal(activationMail.html, null, 'le jeton ne doit pas persister dans le HTML de la boîte mail');
  assert.equal(activationMail.text_body, null, 'le jeton ne doit pas persister dans le texte de la boîte mail');
  const activationToken = new URL(created.json.studentAccess.link, base).searchParams.get('token');
  assert.equal(activationToken.length, 64);
  assert.equal(get("SELECT id FROM users WHERE lower(email)='family-student@example.test'"), null);

  const announcement = await call('/announcements', { method: 'POST', cookie: adminCookie, expected: 201, body: {
    title: 'Information universitaire', body: 'Cette annonce est visible aux étudiants uniquement.', audience: 'eleves', status: 'publie',
  } });
  assert.ok(announcement.json.announcement.id);
  const course = await call('/courses', { method: 'POST', cookie: adminCookie, expected: 201, body: {
    title: 'Analyse universitaire', subject: 'Mathématiques', level: 'L1', status: 'publie',
    lessonsCount: 1, durationHours: 1, description: 'Cours de vérification du portail.',
  } });
  const courseId = course.json.course.id;
  run(`INSERT INTO course_lessons(id,course_id,school_id,title,kind,duration_minutes,position,status,resource_url,summary,live_at,meeting_url,created_at,updated_at)
    VALUES(?,?,?,?,?,45,1,'publie',?,?,NULL,NULL,?,?)`,
  'lesson-flow', courseId, 'tnt_demo', 'Première leçon', 'lecon', 'https://example.test/lesson.pdf', 'Ressource publiée.', now(), now());
  const liveAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  run(`INSERT INTO course_lessons(id,course_id,school_id,title,kind,duration_minutes,position,status,resource_url,summary,live_at,meeting_url,created_at,updated_at)
    VALUES(?,?,?,?,?,45,2,'publie',NULL,?,?,?,?,?)`,
  'lesson-flow-live', courseId, 'tnt_demo', 'Séance en direct', 'live', 'Séance planifiée.', liveAt,
  'https://meet.example.test/course-room', now(), now());

  const invitation = await call('/student-portal/invitation-info', { method: 'POST', body: { token: activationToken }, expected: 200 });
  assert.equal(invitation.json.invitation.email, 'aline.student@example.test');
  await call('/student-portal/activation', { method: 'POST', body: { token: activationToken, password: 'Etudiant-Securise-2026!' }, expected: 201 });
  await call('/student-portal/activation', { method: 'POST', body: { token: activationToken, password: 'Etudiant-Securise-2026!' }, expected: 400 });
  const studentLogin = await call('/auth/login', { method: 'POST', body: { email: 'aline.student@example.test', password: 'Etudiant-Securise-2026!' }, expected: 200 });
  const studentCookie = studentLogin.cookie;
  assert.equal(studentLogin.json.user.role, 'student');
  run('UPDATE tenants SET paid_until=? WHERE id=?', new Date(Date.now() + 86400000).toISOString(), 'tnt_demo');
  const tutorStatus = await call('/learning/tutor/status', { cookie: studentCookie, expected: 200 });
  assert.deepEqual(tutorStatus.json, { configured: false, entitled: true },
    'un étudiant authentifié et rattaché peut consulter le statut du tuteur');
  await call('/learning/tutor/question', {
    method: 'POST', cookie: studentCookie, expected: 503,
    body: { question: 'Aide-moi à comprendre cette équation.', language: 'fr', consent: true },
  });
  await call('/students', { cookie: studentCookie, expected: 403 });

  const issuedCard = await call(`/cards/${studentId}/issue`, { method: 'POST', cookie: adminCookie, expected: 200 });
  await call('/cards/scan', {
    method: 'POST', cookie: studentCookie, expected: 403,
    body: { code: issuedCard.json.card.cardCode, status: 'present', source: 'nfc' },
  });

  const portal = await call('/student-portal/me', { cookie: studentCookie, expected: 200 });
  assert.equal(portal.json.student.id, studentId);
  assert.equal(portal.json.tutorAvailable, true,
    'le portail étudiant n’affiche le tuteur que si le module de cours est activé');
  assert.ok(portal.json.courses.some((item) => item.id === courseId));
  assert.ok(portal.json.lessons.some((item) => item.id === 'lesson-flow'));
  const scheduledLesson = portal.json.lessons.find((item) => item.id === 'lesson-flow-live');
  assert.equal(scheduledLesson.kind, 'live');
  assert.equal(scheduledLesson.liveAt, liveAt);
  assert.equal(scheduledLesson.meetingUrl, 'https://meet.example.test/course-room');
  assert.ok(portal.json.announcements.some((item) => item.id === announcement.json.announcement.id));

  // Document privé : le fichier n'est lisible qu'au titulaire du dossier.
  const pdf = Buffer.from('%PDF-1.4\nSchool Net test document\n');
  const upload = await call(`/student-portal/students/${studentId}/documents`, {
    method: 'POST', cookie: adminCookie, expected: 201,
    body: { title: 'Attestation de test', kind: 'attestation', fileName: 'attestation.pdf', data: `data:application/pdf;base64,${pdf.toString('base64')}` },
  });
  const docId = upload.json.document.id;
  assert.ok((await call('/student-portal/me', { cookie: studentCookie, expected: 200 })).json.documents.some((doc) => doc.id === docId));
  const downloaded = await fetch(`${base}/api/student-portal/documents/${docId}`, { headers: { cookie: studentCookie } });
  assert.equal(downloaded.status, 200);
  assert.equal((await downloaded.arrayBuffer()).byteLength, pdf.length);
  const largePdf = Buffer.concat([Buffer.from('%PDF-1.4\\n'), Buffer.alloc(900 * 1024, 0x20)]);
  const largeUpload = await call(`/student-portal/students/${studentId}/documents`, {
    method: 'POST', cookie: adminCookie, expected: 201,
    body: { title: 'Document volumineux de test', kind: 'autre', fileName: 'large.pdf', data: `data:application/pdf;base64,${largePdf.toString('base64')}` },
  });
  assert.equal(largeUpload.json.document.size, largePdf.length, 'upload >1 Mo JSON accepté jusqu’à la limite annoncée');

  // Un parent et un étudiant partagent une fiche familiale, mais jamais le même fil.
  const stamp = now();
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
       VALUES('parent_flow','parent.flow@example.test',?,'Parent Flow','parent','tnt_demo','tnt_demo','actif',?,?)`,
  hashPassword('Parent-Flow-2026!'), stamp, stamp);
  run('UPDATE students SET guardian_user_id=? WHERE id=?', 'parent_flow', studentId);
  const parentLogin = await call('/auth/login', { method: 'POST', body: { email: 'parent.flow@example.test', password: 'Parent-Flow-2026!' }, expected: 200 });
  const parentDirectory = await call('/students', { cookie: parentLogin.cookie, expected: 200 });
  assert.equal(parentDirectory.json.directoryStats.total, 1,
    'les statistiques accessibles au parent restent limitées aux enfants qui lui sont rattachés');
  assert.equal(parentDirectory.json.directoryStats.filles, 1);
  const familyThread = await call('/messages', { method: 'POST', cookie: parentLogin.cookie, expected: 201, body: {
    subject: 'Question familiale privée', category: 'sante', studentId, body: 'Message réservé au parent et à l’établissement.',
  } });
  const familyThreadId = familyThread.json.thread.id;
  assert.ok((await call('/messages', { cookie: parentLogin.cookie, expected: 200 })).json.items.some((item) => item.id === familyThreadId));
  assert.ok(!(await call('/messages', { cookie: studentCookie, expected: 200 })).json.items.some((item) => item.id === familyThreadId));
  await call(`/messages/${familyThreadId}`, { cookie: studentCookie, expected: 404 });

  // La messagerie conserve les fils de l'élève et notifie l'établissement.
  const createdThread = await call('/messages', { method: 'POST', cookie: studentCookie, expected: 201, body: {
    subject: 'Question sur le cours', category: 'scolarite', body: 'Pouvez-vous préciser la première ressource ?',
  } });
  const threadId = createdThread.json.thread.id;
  const adminInbox = await call('/messages', { cookie: adminCookie, expected: 200 });
  assert.ok(adminInbox.json.items.some((item) => item.id === threadId));
  await call(`/messages/${threadId}/messages`, { method: 'POST', cookie: adminCookie, expected: 201, body: { body: 'La ressource est disponible dans votre cours.' } });
  const studentThread = await call(`/messages/${threadId}`, { cookie: studentCookie, expected: 200 });
  assert.ok(studentThread.json.messages.some((item) => item.body.includes('disponible dans votre cours')));
  await call('/students', { cookie: studentCookie, expected: 403 });
  await call('/dashboard', { cookie: studentCookie, expected: 403 });
  await call('/courses', { cookie: studentCookie, expected: 403 });
  await call('/platform', { cookie: studentCookie, expected: 403 });

  // Un deuxième étudiant du même établissement ne voit ni le fil ni le fichier.
  const otherCreated = await call('/students', { method: 'POST', cookie: adminCookie, expected: 201, body: {
    firstName: 'Basile', lastName: 'Étudiant', gender: 'M', studentEmail: 'basile.student@example.test',
    guardianEmail: '', status: 'actif', studentType: 'etudiant', academicLevel: 'L1',
  } });
  const suspendedToken = new URL(otherCreated.json.studentAccess.link, base).searchParams.get('token');
  await call(`/students/${otherCreated.json.student.id}`, { method: 'PATCH', cookie: adminCookie, expected: 200, body: { status: 'suspendu' } });
  assert.equal(get('SELECT student_id FROM student_invitations WHERE student_id=?', otherCreated.json.student.id), null,
    'la suspension révoque le lien même si la fiche est réactivée ensuite');
  assert.equal((await call('/student-portal/invitation-info', { method: 'POST', body: { token: suspendedToken }, expected: 200 })).json.invitation, null);
  const reactivated = await call(`/students/${otherCreated.json.student.id}`, { method: 'PATCH', cookie: adminCookie, expected: 200, body: { status: 'actif' } });
  assert.equal(reactivated.json.student.student_type, 'etudiant', 'un PATCH du statut ne réinitialise pas le type étudiant');
  const otherToken = new URL(reactivated.json.studentAccess.link, base).searchParams.get('token');
  assert.notEqual(otherToken, suspendedToken);
  await call('/student-portal/activation', { method: 'POST', body: { token: suspendedToken, password: 'Etudiant-Securise-2026!' }, expected: 400 });
  await call('/student-portal/activation', { method: 'POST', body: { token: otherToken, password: 'Etudiant-Securise-2026!' }, expected: 201 });
  const otherLogin = await call('/auth/login', { method: 'POST', body: { email: 'basile.student@example.test', password: 'Etudiant-Securise-2026!' }, expected: 200 });
  assert.deepEqual((await call('/messages', { cookie: otherLogin.cookie, expected: 200 })).json.items, []);
  await call(`/messages/${threadId}`, { cookie: otherLogin.cookie, expected: 404 });
  const otherDocument = await fetch(`${base}/api/student-portal/documents/${docId}`, { headers: { cookie: otherLogin.cookie } });
  assert.equal(otherDocument.status, 404);

  // Test inter-établissement : une session étudiante liée à une autre université
  // ne peut lire ni le premier étudiant, ni les documents/messages de son école.
  const timestamp = now();
  run(`INSERT INTO tenants(id,name,kind,country,country_code,currency,status,paid_until,created_at,updated_at)
       VALUES('tenant_other_flow','Autre université','universite','Congo','CG','XAF','actif','2099-01-01',?,?)`, timestamp, timestamp);
  run(`INSERT INTO students(id,matricule,first_name,last_name,gender,status,student_type,academic_level,student_email,school_id,tenant_id,enrolled_at,created_at,updated_at)
       VALUES('student_other_flow','FLOW-OTHER-2026','Mireille','Autre','F','actif','etudiant','L1','mireille@example.test','tenant_other_flow','tenant_other_flow','2026-01-01',?,?)`, timestamp, timestamp);
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
       VALUES('user_other_flow','mireille@example.test',?,'Mireille Autre','student','tenant_other_flow','tenant_other_flow','actif',?,?)`,
  hashPassword('Etudiant-Autre-2026!'), timestamp, timestamp);
  run(`INSERT INTO student_accounts(student_id,user_id,school_id,created_at) VALUES('student_other_flow','user_other_flow','tenant_other_flow',?)`, timestamp);
  const otherSchoolSession = createSession('user_other_flow');
  const otherSchoolCookie = sessionCookie(otherSchoolSession.token).split(';')[0];
  await call('/student-portal/me', { cookie: otherSchoolCookie, expected: 200 });
  await call(`/messages/${threadId}`, { cookie: otherSchoolCookie, expected: 404 });
  const crossDoc = await fetch(`${base}/api/student-portal/documents/${docId}`, { headers: { cookie: otherSchoolCookie } });
  assert.equal(crossDoc.status, 404);

  // L'inscription ordinaire de lycée conserve l'ouverture de l'espace parent.
  const schoolStudent = await call('/students', { method: 'POST', cookie: adminCookie, expected: 201, body: {
    firstName: 'Élève', lastName: 'Lycée', gender: 'M', studentType: 'eleve', guardianEmail: 'parent-lycee@example.test',
  } });
  assert.equal(schoolStudent.json.studentAccess, null);
  assert.equal(schoolStudent.json.parentAccess.email, 'parent-lycee@example.test');
  assert.equal(get("SELECT role FROM users WHERE lower(email)='parent-lycee@example.test'")?.role, 'parent');
  assert.ok(get('SELECT card_code FROM students WHERE id=?', schoolStudent.json.student.id)?.card_code,
    'une carte est émise pour les inscriptions scolaires même quand l’accès parent est ouvert');
  assert.ok(schoolStudent.json.card.cardCode,
    'la carte est renvoyée avec la création même si l’accès parent est ouvert');
  const schoolCard = await call(`/cards/${schoolStudent.json.student.id}`, { cookie: adminCookie, expected: 200 });
  assert.ok(schoolCard.json.card.cardCode);
  assert.ok(schoolCard.json.card.issuedAt);

  console.log('✓ Parcours HTTP étudiant : inscription, invitation à usage unique, activation, cours, annonces, documents, messages, refus des anciennes API, isolement entre étudiants/établissements et parcours parent conservé.');
} finally {
  await new Promise((resolve) => server.close(resolve));
  const { closeDatabase } = await import('../server/db.js');
  closeDatabase();
  fs.rmSync(dir, { recursive: true, force: true });
}
