import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { studentIdentity, studentPortalSnapshot } from '../server/studentPortal.js';
const db = new DatabaseSync(':memory:');
const weekday = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', timeZone: 'Africa/Brazzaville' }).format(new Date());
const today = weekday.charAt(0).toUpperCase() + weekday.slice(1);
db.exec(`CREATE TABLE users(id TEXT,role TEXT,status TEXT,tenant_id TEXT);
 CREATE TABLE tenants(id TEXT,name TEXT,kind TEXT,institution_type TEXT);
 CREATE TABLE students(id TEXT,school_id TEXT,first_name TEXT,last_name TEXT,matricule TEXT,academic_level TEXT,class_id TEXT,program_id TEXT,student_type TEXT,status TEXT);
 CREATE TABLE classes(id TEXT,school_id TEXT,name TEXT,level TEXT);
 CREATE TABLE programs(id TEXT,school_id TEXT,name TEXT);
 CREATE TABLE schedules(id TEXT,school_id TEXT,day TEXT,program_id TEXT,class_id TEXT,title TEXT,start_time TEXT,end_time TEXT,kind TEXT,room TEXT);
 CREATE TABLE student_accounts(student_id TEXT,user_id TEXT,school_id TEXT,login_id TEXT);
 CREATE TABLE courses(id TEXT,school_id TEXT,title TEXT,subject TEXT,level TEXT,description TEXT,status TEXT);
 CREATE TABLE course_lessons(id TEXT,course_id TEXT,school_id TEXT,title TEXT,kind TEXT,duration_minutes INTEGER,summary TEXT,resource_url TEXT,status TEXT,position INTEGER,live_at TEXT,meeting_url TEXT);
 CREATE TABLE announcements(id TEXT,school_id TEXT,title TEXT,body TEXT,category TEXT,published_at TEXT,created_at TEXT,status TEXT,audience TEXT);
 CREATE TABLE student_portal_documents(id TEXT,student_id TEXT,school_id TEXT,title TEXT,kind TEXT,file_name TEXT,mime TEXT,size INTEGER,created_at TEXT);
 CREATE TABLE fee_plans(id TEXT,school_id TEXT,name TEXT);
 CREATE TABLE invoices(id TEXT,reference TEXT,currency TEXT,net_minor INTEGER,paid_minor INTEGER,status TEXT,due_date TEXT,notes TEXT,plan_id TEXT,student_id TEXT,school_id TEXT,created_at TEXT);
 CREATE TABLE invoice_items(id TEXT,invoice_id TEXT,label TEXT,amount_minor INTEGER,paid_minor INTEGER,due_date TEXT,position INTEGER);
 CREATE TABLE payments(id TEXT,reference TEXT,type TEXT,amount INTEGER,amount_minor INTEGER,currency TEXT,due_date TEXT,student_id TEXT,school_id TEXT,status TEXT,invoice_id TEXT,created_at TEXT);
 CREATE TABLE payment_allocations(id TEXT,payment_id TEXT,invoice_id TEXT);
 CREATE TABLE student_access_overrides(id TEXT,school_id TEXT,student_id TEXT,reason TEXT,valid_until TEXT,created_at TEXT,created_by TEXT,revoked_at TEXT);
 INSERT INTO tenants(id,name,kind,institution_type) VALUES ('u1','Université 1','universite',NULL),('u2','Institut 2','ecole','institut'),('u3','Centre 3','ecole','centre_formation'),('s1','École 1','ecole','ecole');
 INSERT INTO users VALUES ('a','student','actif','u1'),('b','student','actif','u1'),('c','student','actif','u2'),('d','student','actif','u3'),('school-user','student','actif','s1'),('school-child','student','actif','s1'),('parent','parent','actif','u1');
 INSERT INTO programs VALUES ('p1','u1','Programme 1'),('p2','u1','Programme 2'),('p3','u2','Programme 3'),('p4','u3','Programme 4');
 INSERT INTO students VALUES ('sa','u1','A','A','a','L1',NULL,'p1','etudiant','actif'),('sb','u1','B','B','b','L2',NULL,'p2','etudiant','actif'),('sc','u2','C','C','c','L1',NULL,'p3','etudiant','actif'),('sd','u3','D','D','d','L1',NULL,'p4','etudiant','actif'),('ss','s1','School','Student','s','L1',NULL,NULL,'etudiant','actif'),('sch','s1','School','Child','s-child','6e',NULL,NULL,'eleve','actif');
 INSERT INTO student_accounts VALUES ('sa','a','u1',NULL),('sb','b','u1',NULL),('sc','c','u2',NULL),('sd','d','u3',NULL),('ss','school-user','s1',NULL),('sch','school-child','s1','ELEVE-s-child');
 INSERT INTO courses VALUES ('c1','u1','C1','Math','L1','','publie'),('c2','u1','C2','Math','L2','','publie'),('draft','u1','Draft','Math','L1','','brouillon'),('other','u2','Other','Math','L1','','publie');
 INSERT INTO course_lessons VALUES
 ('l1','c1','u1','Lesson','lecon',20,'','https://example.test/doc','publie',1,NULL,NULL),
 ('l2','c1','u1','Draft','lecon',20,'','https://example.test','brouillon',2,NULL,NULL),
 ('l3','c1','u1','Unsafe','lecon',20,'','javascript:alert(1)','publie',3,NULL,NULL),
 ('l4','other','u2','Other','lecon',20,'','https://example.test','publie',1,NULL,NULL),
 ('l5','c1','u1','Live','live',45,'Live summary',NULL,'publie',4,'2027-01-01T10:30:00.000Z','https://meet.google.com/test'),
 ('l6','c1','u1','Unsafe meeting','live',45,'',NULL,'publie',5,'2027-01-01T11:30:00.000Z','javascript:alert(1)');
 INSERT INTO announcements VALUES ('all','u1','All','OK','annonce',NULL,'2026','publie','tous'),('students','u1','Students','OK','annonce',NULL,'2026','publie','eleves'),('parents','u1','Parents','secret','annonce',NULL,'2026','publie','parents'),('draft','u1','Draft','secret','annonce',NULL,'2026','brouillon','eleves'),('other','u2','Other','secret','annonce',NULL,'2026','publie','eleves');
 INSERT INTO student_portal_documents VALUES ('doc-a','sa','u1','Relevé','releve','releve.pdf','application/pdf',100,'2026-01-01'),('doc-b','sb','u1','Autre','autre','autre.pdf','application/pdf',200,'2026-01-01');`);
db.prepare('INSERT INTO schedules VALUES(?,?,?,?,?,?,?,?,?,?)').run('schedule-a','u1',today,'p1',null,'Cours de programme','09:00','10:00','Cours','A-1');
db.prepare('INSERT INTO schedules VALUES(?,?,?,?,?,?,?,?,?,?)').run('schedule-b','u1',today,'p2',null,'Cours privé','10:00','11:00','TD','B-2');
db.prepare('INSERT INTO schedules VALUES(?,?,?,?,?,?,?,?,?,?)').run('schedule-c','u2',today,'p3',null,'Autre établissement','11:00','12:00','Cours','C-3');
const a = studentPortalSnapshot(db,'a');
assert.equal(a.student.id,'sa');
assert.equal(a.today,today);
assert.deepEqual(a.todaySchedule.map(x=>x.id),['schedule-a']);
assert.deepEqual(studentPortalSnapshot(db,'b').todaySchedule.map(x=>x.id),['schedule-b']);
assert.deepEqual(studentPortalSnapshot(db,'c').todaySchedule.map(x=>x.id),['schedule-c']);
assert.equal(studentPortalSnapshot(db,'d').student.id,'sd', 'le type descriptif centre_formation active le portail sur kind=ecole');
assert.equal(studentIdentity(db,'school-user'),null, 'un profil universitaire dans une école ordinaire sans habilitation ne donne pas accès au portail');
assert.equal(studentIdentity(db,'school-child')?.id,'sch', 'un compte explicitement lié à une fiche d’élève scolaire peut ouvrir son espace');
assert.equal(studentPortalSnapshot(db,'school-child').student.schoolName,'École 1');
assert.equal(studentPortalSnapshot(db,'school-child').student.studentType,'eleve');
assert.deepEqual(a.courses.map(x=>x.id),['c1']);
assert.deepEqual(a.lessons.map(x=>x.id),['l1','l3','l5','l6']);
assert.equal(a.lessons[1].resourceUrl,null);
assert.equal(a.lessons[2].kind,'live');
assert.equal(a.lessons[2].liveAt,'2027-01-01T10:30:00.000Z');
assert.equal(a.lessons[2].meetingUrl,'https://meet.google.com/test');
assert.equal(a.lessons[3].meetingUrl,null);
assert.deepEqual(a.announcements.map(x=>x.id).sort(),['all','students']);
assert.deepEqual(a.documents.map(x=>x.id),['doc-a']);
assert.deepEqual(studentPortalSnapshot(db,'b').documents.map(x=>x.id),['doc-b']);
assert.deepEqual(studentPortalSnapshot(db,'b').courses.map(x=>x.id),['c2']);
assert.deepEqual(studentPortalSnapshot(db,'c').courses.map(x=>x.id),['other']);
assert.equal(studentPortalSnapshot(db,'parent'),null);

// Les frais scolaires/examens bloquent les cours et le calendrier; cantine
// seule est facultative, et une dérogation temporaire rétablit l'accès.
const accessDate = '2026-11-01';
db.prepare(`INSERT INTO invoices(id,reference,currency,net_minor,paid_minor,status,due_date,notes,student_id,school_id,created_at)
  VALUES(?,?,?,?,?,'emise',NULL,NULL,?,?,?)`).run('inv-access','INV-ACCESS','XAF',12000,0,'sa','u1','2026-10-01');
db.prepare(`INSERT INTO invoice_items(id,invoice_id,label,amount_minor,paid_minor,due_date,position)
  VALUES(?,?,?,?,0,NULL,?)`).run('item-tuition','inv-access','Scolarité du semestre',10000,1);
db.prepare(`INSERT INTO invoice_items(id,invoice_id,label,amount_minor,paid_minor,due_date,position)
  VALUES(?,?,?,?,0,NULL,?)`).run('item-exam','inv-access','Frais d’examen final',1000,2);
db.prepare(`INSERT INTO invoice_items(id,invoice_id,label,amount_minor,paid_minor,due_date,position)
  VALUES(?,?,?,?,0,NULL,?)`).run('item-canteen','inv-access','Cantine facultative',1000,3);
const blockedPortal = studentPortalSnapshot(db,'a',{ today: accessDate });
assert.equal(blockedPortal.financialAccess.allowed,false);
assert.equal(blockedPortal.financialAccess.status,'impaye');
assert.deepEqual(blockedPortal.financialAccess.categories,['examen','scolarite']);
assert.deepEqual(blockedPortal.financialAccess.fees.map((fee)=>fee.balanceMinor),[1000,10000]);
assert.deepEqual(blockedPortal.courses,[]);
assert.deepEqual(blockedPortal.lessons,[]);
assert.deepEqual(blockedPortal.todaySchedule,[]);
db.prepare(`INSERT INTO student_access_overrides(id,school_id,student_id,reason,valid_until,created_at,created_by,revoked_at)
  VALUES('override-access','u1','sa','Paiement confirmé à vérifier','2026-11-04','2026-11-01','admin',NULL)`).run();
const overriddenPortal = studentPortalSnapshot(db,'a',{ today: accessDate });
assert.equal(overriddenPortal.financialAccess.allowed,true);
assert.equal(overriddenPortal.financialAccess.status,'derogation');
assert.deepEqual(overriddenPortal.courses.map((course)=>course.id),['c1']);
db.prepare("UPDATE student_access_overrides SET revoked_at='2026-11-02' WHERE id='override-access'").run();
db.prepare("UPDATE invoices SET paid_minor=net_minor WHERE id='inv-access'").run();
const paidPortal = studentPortalSnapshot(db,'a',{ today: accessDate });
assert.equal(paidPortal.financialAccess.allowed,true);
assert.equal(paidPortal.financialAccess.status,'a_jour');
assert.deepEqual(paidPortal.courses.map((course)=>course.id),['c1']);

db.exec("UPDATE students SET academic_level=NULL WHERE id='sa'; INSERT INTO courses VALUES ('blank','u1','Blank','Math','','','publie')");
assert.deepEqual(studentPortalSnapshot(db,'a').courses, []);
db.exec("UPDATE students SET status='suspendu' WHERE id='sa'");
assert.equal(studentPortalSnapshot(db,'a'),null);
db.exec("UPDATE students SET status='actif',school_id='u2' WHERE id='sa'");
assert.equal(studentPortalSnapshot(db,'a'),null);
db.close();
console.log('✓ Snapshot étudiant : établissement, niveau, emploi du temps, publication, ressources HTTPS, documents et suspension.');
