#!/usr/bin/env node
/**
 * Vérifie l'espace pays d'un ministère sur une base temporaire :
 * - enregistrement d'un établissement avec administrateur invité par lien sécurisé (sans mot de passe) ;
 * - numéros d'arrêté uniques par pays, distribution en lot tout-ou-rien ;
 * - suspension motivée et réactivation, effet réel sur l'accès ;
 * - consultation des élèves et enseignants sans coordonnées des familles ;
 * - examens nationaux et annonces : brouillon, publication, lecture publique limitée au publié ;
 * - droits : un rôle sans permission ne programme rien ; le périmètre d'unité est respecté.
 * Aucun e-mail ni SMS n'est envoyé (fournisseurs désactivés).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-ministry-country-'));
process.env.NODE_ENV = 'development';
process.env.SEED_DEMO = '0';
process.env.SESSION_MODE = 'stateless';
process.env.SESSION_SECRET = 'ministry-country-check-secret-2026';
process.env.DB_FILE = path.join(tempDir, 'ministry-country.db');
process.env.DATA_DIR = tempDir;
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.SUPABASE_SECRET_KEY = '';
process.env.MAIL_PROVIDER = 'none';

let failures = 0;
const pass = (label) => console.log(`  ✔ ${label}`);
const assert = (condition, label) => {
  if (condition) pass(label);
  else { failures += 1; console.error(`  ✖ ${label}`); }
};
const expectStatus = async (fn, status) => {
  try { await fn(); return false; } catch (error) { return error.status === status; }
};

const db = await import('../server/db.js');
db.migrate();
const { get, all, run, now } = db;
const ministries = await import('../server/ministries.js');
const country = await import('../server/ministryCountry.js');
const { accessState } = await import('../server/platform.js');
const reportProfiles = await import('../server/reportProfiles.js');

const addSchool = (id, name, countryCode, countryName) => {
  const ts = now();
  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan, created_at, updated_at)
       VALUES (?, ?, 'ecole', 'ecole', ?, ?, 'FCFA', ?, '+242000000', 'actif', 'essentiel', ?, ?)`,
  id, name, countryName, countryCode, `${id}@ecole.test`, ts, ts);
};

try {
  console.log('Espace pays : établissements existants et périmètre');
  addSchool('tnt_mc_a', 'Lycée Alpha', 'CG', 'Congo');
  addSchool('tnt_mc_b', 'Collège Bêta', 'CG', 'Congo');
  addSchool('tnt_mc_x', 'École Gamma', 'CD', 'RD Congo');
  const space = ministries.createMinistry({ countryCode: 'CG', name: 'Ministère de l’Éducation', contactEmail: 'contact@min.test' });
  const spaceScope = ministries.platformScope(space.id);
  const unit = ministries.createUnit(spaceScope, { name: 'Direction de l’enseignement privé' }, {});
  ministries.linkSchool(spaceScope, unit.id, 'tnt_mc_a', {});

  const ts = now();
  const member = (id, unitId, roleId = null) => run(
    `INSERT INTO users (id, email, password_hash, name, role, title, created_at, updated_at, status, must_change_password, ministry_id, ministry_unit_id, ministry_role_id)
     VALUES (?, ?, '!invitation', ?, 'staff', 'Membre', ?, ?, 'actif', 0, ?, ?, ?)`,
    id, `${id}@min.test`, id, ts, ts, space.id, unitId, roleId,
  );
  member('usr_mc_head', null, ministries.headRoleId(space.id));
  const readerRole = ministries.createRole(spaceScope, { label: 'Lecteur', unitId: null, permissions: [] }, {});
  member('usr_mc_reader', null, readerRole.id);
  const unitRole = ministries.createRole(spaceScope, { label: 'Dir. privé', unitId: unit.id, permissions: ['gerer_etablissements', 'examens_nationaux', 'annonces_pays'] }, {});
  member('usr_mc_unit', unit.id, unitRole.id);
  const head = ministries.scopeOf({ id: 'usr_mc_head', ministryId: space.id });
  const reader = ministries.scopeOf({ id: 'usr_mc_reader', ministryId: space.id });
  const unitUser = ministries.scopeOf({ id: 'usr_mc_unit', ministryId: space.id });

  assert(head.permissions.includes('examens_nationaux') && head.permissions.includes('annonces_pays'), 'le Responsable reçoit les nouvelles permissions (rôle intégré mis à jour)');
  assert(ministries.dashboard(head).schools.length === 2, 'le pays voit ses deux établissements validés (tnt_mc_x exclu)');
  assert(country.dossierList(unitUser).map((s) => s.id).join() === 'tnt_mc_a', 'un ministère ne voit que son établissement lié');

  const { verifyPassword } = await import('../server/auth.js');
  assert(verifyPassword('’invitation', '!invitation') === false && verifyPassword('!invitation', '!invitation') === false, 'le mot de passe de service « !invitation » ne permet aucune connexion');

  console.log('Enregistrement d’un établissement et de son administrateur');
  const registered = await country.registerEstablishment(head, {
    name: 'Lycée Nouveau', email: 'contact@nouveau.test', phone: '+242060000001', city: 'Pointe-Noire',
    adminName: 'Directeur Nouveau', adminEmail: 'direction@nouveau.test', arreteNumber: 'AR-2026-014',
    arreteDate: '2026-09-01', arreteAuthority: 'Direction départementale', unitId: null,
  }, {});
  const newId = registered.school.id;
  const newTenant = get('SELECT * FROM tenants WHERE id = ?', newId);
  assert(newTenant.country_code === 'CG' && newTenant.status === 'essai', 'l’établissement est enregistré au pays de l’espace, en essai');
  assert(newTenant.arrete_number === 'AR-2026-014' && newTenant.arrete_date === '2026-09-01', 'le numéro et la date d’arrêté sont enregistrés');
  const adminRow = get('SELECT * FROM users WHERE lower(email) = ?', 'direction@nouveau.test');
  assert(adminRow?.role === 'admin' && adminRow.tenant_id === newId, 'l’administrateur est rattaché à l’établissement');
  assert(adminRow?.password_hash === '!invitation', 'aucun mot de passe n’est fixé à l’inscription');
  assert(Boolean(get('SELECT 1 AS x FROM access_links WHERE user_id = ?', adminRow.id)), 'un lien d’accès sécurisé est émis pour l’administrateur');
  assert(await expectStatus(() => country.registerEstablishment(head, { name: 'Autre', adminName: 'Autre Nom', adminEmail: 'direction@nouveau.test' }, {}), 400), 'un courriel déjà utilisé est refusé');
  assert(await expectStatus(() => country.registerEstablishment(head, { name: 'Doublon', adminName: 'Doublon Nom', adminEmail: 'doublon@nouveau.test', arreteNumber: 'ar-2026-014' }, {}), 409), 'un numéro d’arrêté déjà attribué dans le pays est refusé (sans casse)');
  assert(await expectStatus(() => country.registerEstablishment(reader, { name: 'Refusé', adminName: 'Refusé Nom', adminEmail: 'refuse@nouveau.test' }, {}), 403), 'un lecteur n’enregistre pas d’établissement');
  const unitRegistered = await country.registerEstablishment(unitUser, { name: 'Lycée Unité', adminName: 'Chef Unité', adminEmail: 'chef@unite.test', arreteNumber: 'AR-2026-020' }, {});
  assert(get('SELECT unit_id FROM ministry_unit_schools WHERE tenant_id = ?', unitRegistered.school.id)?.unit_id === unit.id, 'un ministère enregistre dans son propre ministère');
  assert(await expectStatus(() => country.registerEstablishment(unitUser, { name: 'Hors', adminName: 'Hors Nom', adminEmail: 'hors@unite.test', unitId: 'mnu_inconnu_1' }, {}), 403), 'un ministère ne rattache pas à une autre unité');

  console.log('Numéros d’arrêté : unicité et lot');
  country.updateDossier(head, 'tnt_mc_a', { arreteNumber: 'AR-2026-001', arreteDate: '2026-01-15' }, {});
  assert(get('SELECT arrete_number FROM tenants WHERE id = ?', 'tnt_mc_a').arrete_number === 'AR-2026-001', 'un numéro d’arrêté est attribué à un établissement');
  assert(await expectStatus(() => country.updateDossier(head, 'tnt_mc_b', { arreteNumber: 'AR-2026-001' }, {}), 409), 'le même numéro ne peut pas être donné à un second établissement du pays');
  assert(await expectStatus(() => country.updateDossier(head, 'tnt_mc_b', { arreteDate: '2026-13-40' }, {}), 400), 'une date d’arrêté invalide est refusée');
  assert(await expectStatus(() => country.updateDossier(unitUser, 'tnt_mc_x', { name: 'Piratage' }, {}), 404), 'un établissement d’un autre pays est introuvable');
  const before = get('SELECT COUNT(*) AS n FROM tenants WHERE arrete_number = ?', 'AR-2026-002')?.n ?? 0;
  assert(await expectStatus(() => country.distributeArretes(head, [
    { tenantId: 'tnt_mc_b', arreteNumber: 'AR-2026-002', arreteDate: '2026-02-01' },
    { tenantId: 'tnt_mc_x', arreteNumber: 'AR-2026-003' },
  ], {}), 404), 'un lot qui contient un établissement hors périmètre est entièrement refusé');
  assert(await expectStatus(() => country.distributeArretes(head, [
    { tenantId: 'tnt_mc_b', arreteNumber: 'AR-2026-002' },
    { tenantId: newId, arreteNumber: 'ar-2026-002' },
  ], {}), 409), 'un doublon dans le lot est refusé');
  assert((get('SELECT COUNT(*) AS n FROM tenants WHERE arrete_number = ?', 'AR-2026-002')?.n ?? 0) === before, 'aucune ligne du lot refusé n’est enregistrée');
  const batch = country.distributeArretes(head, [
    { tenantId: 'tnt_mc_b', arreteNumber: 'AR-2026-002', arreteDate: '2026-02-01', arreteAuthority: 'Direction' },
    { tenantId: newId, arreteNumber: 'AR-2026-003' },
  ], {});
  assert(batch.updated === 2, 'un lot valide attribue tous ses numéros');
  assert(await expectStatus(() => country.distributeArretes(reader, [{ tenantId: 'tnt_mc_b', arreteNumber: 'AR-9' }], {}), 403), 'un lecteur ne distribue pas de numéros d’arrêté');

  console.log('Suspension motivée et réactivation');
  assert(await expectStatus(() => country.setEstablishmentStatus(head, 'tnt_mc_b', { status: 'suspendu', reason: '' }, {}), 400), 'une suspension sans motif est refusée');
  country.setEstablishmentStatus(head, 'tnt_mc_b', { status: 'suspendu', reason: 'Dossier incomplet' }, {});
  assert(accessState(get('SELECT * FROM tenants WHERE id = ?', 'tnt_mc_b')).blocked === true, 'un établissement suspendu est bloqué');
  assert(Boolean(get("SELECT 1 AS x FROM audit_log WHERE action = 'ministere.etablissement_suspendu' AND entity_id = ?", 'tnt_mc_b')), 'la suspension est au journal avec son motif');
  country.setEstablishmentStatus(head, 'tnt_mc_b', { status: 'actif' }, {});
  assert(accessState(get('SELECT * FROM tenants WHERE id = ?', 'tnt_mc_b')).blocked === false, 'la réactivation rétablit l’accès');

  console.log('Dossier, élèves et enseignants (sans coordonnées des familles)');
  run(`INSERT INTO students (id, matricule, first_name, last_name, gender, status, student_type, guardian_name, guardian_phone, guardian_email, school_id, tenant_id, created_at, updated_at)
       VALUES ('stu_mc_1', 'MC-001', 'Awa', 'Mbemba', 'F', 'actif', 'eleve', 'Parent', '+242069999999', 'parent@famille.test', 'tnt_mc_a', 'tnt_mc_a', ?, ?)`, now(), now());
  run(`INSERT INTO students (id, matricule, first_name, last_name, gender, status, student_type, school_id, tenant_id, created_at, updated_at)
       VALUES ('stu_mc_2', 'MC-002', 'Jean', 'Ondongo', 'M', 'suspendu', 'eleve', 'tnt_mc_a', 'tnt_mc_a', ?, ?)`, now(), now());
  const dossier = country.dossierDetail(head, 'tnt_mc_a');
  assert(dossier.counts.students.total === 2 && dossier.counts.students.actif === 1, 'le dossier compte les élèves par statut');
  assert(dossier.arrete.number === 'AR-2026-001', 'le dossier affiche le numéro d’arrêté');
  const list = country.dossierStudents(head, 'tnt_mc_a', { q: 'mbem' });
  assert(list.items.length === 1 && list.items[0].lastName === 'Mbemba', 'la recherche d’élève fonctionne');
  assert(!JSON.stringify(list).includes('+242069999999') && !JSON.stringify(list).includes('parent@famille.test'), 'les coordonnées des familles ne sortent pas');
  assert(await expectStatus(() => country.dossierStudents(unitUser, 'tnt_mc_b', {}), 404), 'les élèves d’un établissement hors ministère restent introuvables');
  assert(country.dossierTeachers(head, 'tnt_mc_a').items.every((t) => !('email' in t) && !('phone' in t)), 'les enseignants sont listés sans coordonnées personnelles');

  console.log('Examens nationaux');
  const exam = country.createNationalExam(head, {
    title: 'Baccalauréat — épreuve de mathématiques', sessionLabel: 'Session 2027', level: 'Terminale',
    examDate: '2027-06-14', startTime: '08:00', durationMinutes: 240, centreIds: ['tnt_mc_a', newId],
  }, {});
  assert(exam.status === 'brouillon' && exam.publishedAt === null, 'un examen est créé en brouillon');
  assert(await expectStatus(() => country.createNationalExam(head, { title: 'Centre étranger', sessionLabel: 'S', examDate: '2027-06-15', centreIds: ['tnt_mc_x'] }, {}), 400), 'un centre hors pays est refusé');
  assert(await expectStatus(() => country.createNationalExam(head, { title: 'Date fausse', sessionLabel: 'S', examDate: '2027-02-30' }, {}), 400), 'une date d’examen impossible est refusée');
  assert(await expectStatus(() => country.createNationalExam(reader, { title: 'Refusé', sessionLabel: 'S', examDate: '2027-06-15' }, {}), 403), 'un lecteur ne programme pas d’examen');
  assert(country.listNationalExams(head).length === 1 && country.publicCountryPublications('CG').exams.length === 0, 'un examen en brouillon n’est pas public');
  country.updateNationalExam(head, exam.id, { status: 'publie' }, {});
  const pub = country.publicCountryPublications('CG');
  assert(pub.exams.length === 1 && pub.exams[0].examDate === '2027-06-14', 'un examen publié devient visible du public');
  assert(!('centreIds' in pub.exams[0]) && !JSON.stringify(pub).includes('tnt_mc_a'), 'le public ne voit pas les centres d’examen');
  country.updateNationalExam(head, exam.id, { status: 'annule' }, {});
  assert(country.publicCountryPublications('CG').exams.length === 0, 'un examen annulé disparaît du public');

  console.log('Annonces du pays');
  const ann = country.createCountryAnnouncement(head, { title: 'Rentrée scolaire 2027', body: 'La rentrée est fixée au 1er octobre 2027 pour tous les établissements.' }, {});
  assert(ann.status === 'brouillon', 'une annonce est créée en brouillon');
  assert(country.publicCountryPublications('CG').announcements.length === 0, 'une annonce en brouillon n’est pas publique');
  assert(await expectStatus(() => country.createCountryAnnouncement(head, { title: 'Court', body: 'trop' }, {}), 400), 'une annonce trop courte est refusée');
  country.updateCountryAnnouncement(head, ann.id, { status: 'publie' }, {});
  assert(country.publicCountryPublications('CG').announcements[0]?.title === 'Rentrée scolaire 2027', 'une annonce publiée est visible du public');
  assert(await expectStatus(() => country.createCountryAnnouncement(reader, { title: 'Refusée', body: 'Texte suffisamment long.' }, {}), 403), 'un lecteur ne publie pas d’annonce');
  assert(country.createNationalExam(unitUser, { title: 'Examen unité', sessionLabel: 'S', examDate: '2027-06-20', centreIds: ['tnt_mc_a'] }, {}).id !== undefined, 'un ministère avec la permission programme un examen dans son périmètre');
  assert(await expectStatus(() => country.createNationalExam(unitUser, { title: 'Centre hors unité', sessionLabel: 'S', examDate: '2027-06-20', centreIds: [newId] }, {}), 400), 'un ministère ne place pas un examen dans un établissement d’une autre unité');
  assert(reportProfiles.countryProfile('CG') !== undefined, 'le module des bulletins reste disponible');

  console.log('Inscription des élèves et étudiants');
  const reg = await country.registerStudent(head, 'tnt_mc_a', { firstName: 'Claire', lastName: 'Ngoma', gender: 'F', birthDate: '2011-03-04', guardianName: 'Père Ngoma', guardianPhone: '+242065555555', guardianEmail: 'famille.ngoma@test.cg' }, {});
  assert(/^SNA-\d{4}-\d+$/.test(reg.student.matricule) || reg.student.matricule.startsWith('SNA-'), 'l’élève reçoit un matricule national');
  const regRow = get('SELECT * FROM students WHERE id = ?', reg.student.id);
  assert(regRow.school_id === 'tnt_mc_a' && regRow.tenant_id === 'tnt_mc_a' && regRow.status === 'actif', 'l’élève est rattaché à l’établissement et actif');
  assert(Boolean(regRow.card_code), 'une carte élève est émise à l’inscription');
  assert(Boolean(get("SELECT 1 AS x FROM users WHERE role = 'parent' AND lower(email) = ?", 'famille.ngoma@test.cg')), 'le compte parent est créé pour un élève');
  assert(await expectStatus(() => country.registerStudent(head, 'tnt_mc_a', { firstName: 'Sans', lastName: 'Tuteur', gender: 'M' }, {}), 400), 'un élève sans e-mail de tuteur est refusé');
  assert(await expectStatus(() => country.registerStudent(head, 'tnt_mc_x', { firstName: 'Hors', lastName: 'Pays', guardianEmail: 'x@test.cg' }, {}), 404), 'un établissement hors pays est refusé');
  assert(await expectStatus(() => country.registerStudent(reader, 'tnt_mc_a', { firstName: 'Lec', lastName: 'Teur', guardianEmail: 'y@test.cg' }, {}), 403), 'un lecteur n’inscrit pas d’élève');
  const etu = await country.registerStudent(head, 'tnt_mc_a', { firstName: 'Didier', lastName: 'Etudiant', studentType: 'etudiant' }, {});
  assert(etu.student.studentType === 'etudiant', 'un étudiant s’inscrit sans tuteur');
  assert(await expectStatus(() => country.setStudentStatus(head, reg.student.id, { status: 'suspendu', reason: 'ab' }, {}), 400), 'une suspension d’élève sans motif suffisant est refusée');
  country.setStudentStatus(head, reg.student.id, { status: 'suspendu', reason: 'Absence prolongée' }, {});
  assert(get('SELECT status FROM students WHERE id = ?', reg.student.id).status === 'suspendu', 'le statut de l’élève est mis à jour');
  assert(await expectStatus(() => country.setStudentStatus(unitUser, reg.student.id, { status: 'actif' }, {}), 403), 'un rôle sans « gerer_inscriptions » ne modifie pas le statut d’un élève');
  country.setStudentStatus(head, reg.student.id, { status: 'actif' }, {});

  console.log('Cartes des membres du ministère');
  const card = country.issueMemberCard(head, 'usr_mc_reader', {}, {});
  assert(/^MIN-\d{2}-[0-9A-F]{8}$/.test(card.cardCode), 'un membre reçoit un code de carte');
  assert(country.issueMemberCard(head, 'usr_mc_reader', {}, {}).cardCode === card.cardCode, 'réémettre sans renouveler conserve le même code');
  assert(country.issueMemberCard(head, 'usr_mc_reader', { reissue: true }, {}).cardCode !== card.cardCode, 'le renouvellement change le code');
  const current = get('SELECT ministry_card_code AS c FROM users WHERE id = ?', 'usr_mc_reader').c;
  assert(country.publicMemberCard(current)?.ministry === 'Ministère de l’Éducation', 'la vérification publique affiche le ministère');
  assert(country.publicMemberCard(current)?.name === 'usr_mc_reader' && !JSON.stringify(country.publicMemberCard(current)).includes('@'), 'la vérification publique ne livre pas d’e-mail');
  assert(country.publicMemberCard('MIN-26-00000000') === null && country.publicMemberCard('n’importe quoi') === null, 'un code inconnu ou mal formé ne renvoie rien');
  assert(await expectStatus(() => country.issueMemberCard(unitUser, 'usr_mc_reader', {}, {}), 403), 'un rôle sans « gerer_membres » n’émet aucune carte');
  assert(country.memberCards(unitUser).every((m) => m.unitName === 'Direction de l’enseignement privé' || m.unitName === null || m.unitName === undefined), 'la liste des cartes reste dans l’unité');

  console.log('Journal d’audit');
  const actions = all("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'ministere.%'").map((r) => r.action);
  assert(['ministere.etablissement_enregistre', 'ministere.arrete_attribue', 'ministere.etablissement_suspendu', 'ministere.examen_cree', 'ministere.annonce_creee']
    .every((a) => actions.includes(a)), 'les actions de l’espace pays sont tracées');
} catch (error) {
  failures += 1;
  console.error(error);
} finally {
  db.closeDatabase();
  fs.rmSync(tempDir, { recursive: true, force: true });
}

if (failures) {
  console.error(`\n${failures} contrôle(s) en échec.`);
  process.exit(1);
}
console.log('\n✓ Espace pays vérifié : dossiers, arrêtés, enregistrement, suspension, examens, annonces et droits.');
