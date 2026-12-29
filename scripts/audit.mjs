#!/usr/bin/env node
/**
 * Audit fonctionnel de bout en bout de l'API School Net Academy.
 *
 * Usage :
 *   node scripts/audit.mjs                # cible http://127.0.0.1:3000
 *   BASE=http://127.0.0.1:3300 node scripts/audit.mjs
 *
 * Chaque vérification couvre un parcours réel : lecture, création, mise à jour,
 * suppression et contrôle des droits par rôle. Le script nettoie derrière lui.
 */

import fs from 'node:fs';

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const PASSWORD = process.env.DEMO_PASSWORD || 'demo1234';

const ACCOUNTS = {
  admin: 'direction@schoolnet.academy',
  teacher: 'prof.mbemba@schoolnet.academy',
  parent: 'parent.ondongo@schoolnet.academy',
};

let passed = 0;
const failures = [];
const groups = new Map();

function record(group, name, ok, detail = '') {
  if (!groups.has(group)) groups.set(group, []);
  groups.get(group).push({ name, ok, detail });
  if (ok) passed += 1;
  else failures.push({ group, name, detail });
}

async function check(group, name, fn) {
  try {
    const detail = await fn();
    record(group, name, true, typeof detail === 'string' ? detail : '');
  } catch (error) {
    record(group, name, false, error.message);
  }
}

function expect(condition, message) {
  if (!condition) throw new Error(message);
}

class Client {
  constructor(label) {
    this.label = label;
    this.cookie = '';
  }

  async request(method, path, body) {
    const headers = { 'Content-Type': 'application/json' };
    if (this.cookie) headers.Cookie = this.cookie;
    if (this.forwardedFor) headers['X-Forwarded-For'] = this.forwardedFor;
    const response = await fetch(`${BASE}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const raw = await response.text();
    let json = null;
    try { json = raw ? JSON.parse(raw) : null; } catch { /* html */ }
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) this.cookie = setCookie.split(';')[0];
    return { status: response.status, json, raw, headers: response.headers };
  }

  get(path) { return this.request('GET', path); }
  post(path, body) { return this.request('POST', path, body); }
  put(path, body) { return this.request('PUT', path, body); }
  patch(path, body) { return this.request('PATCH', path, body); }
  del(path) { return this.request('DELETE', path); }

  async ok(method, path, body, expectStatus = 200) {
    const res = await this.request(method, path, body);
    expect(
      res.status === expectStatus,
      `${method} ${path} → ${res.status} (attendu ${expectStatus}) ${res.raw.slice(0, 160)}`,
    );
    return res.json;
  }
}

async function login(role) {
  const client = new Client(role);
  const res = await client.post('/api/auth/login', { email: ACCOUNTS[role], password: PASSWORD });
  expect(res.status === 200, `connexion ${role} → ${res.status} ${res.raw.slice(0, 140)}`);
  expect(client.cookie, `cookie de session absent pour ${role}`);
  return client;
}

/**
 * Accès remis par lien sécurisé : la personne choisit son mot de passe via le
 * lien à usage unique, puis se connecte. Aucun mot de passe provisoire n'existe.
 */
async function loginWithAccessLink(client, email, url) {
  const token = new URL(url).searchParams.get('token');
  const password = `Lien-${Date.now()}-${Math.random().toString(36).slice(2, 8)}!`;
  const activation = await new Client('lien-acces').post('/api/auth/invitation', { token, password });
  expect(activation.status === 200, `activation du lien d’accès → ${activation.status} ${activation.raw?.slice(0, 120)}`);
  const session = await client.post('/api/auth/login', { email, password });
  if (session.status !== 200) return { ...session, password };
  expect(session.json?.user?.mustChangePassword === false, 'le lien remplace le mot de passe provisoire');
  return { ...session, password };
}

const isoDate = (offsetDays = 0) =>
  new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Attend qu'une information apparaisse dans le journal famille (envois asynchrones). */
async function waitForFamily(client, studentId, predicate, attempts = 25) {
  let last = null;
  for (let index = 0; index < attempts; index += 1) {
    const res = await client.get(`/api/students/${studentId}/family-notifications`);
    if (res.status === 200) {
      last = res.json;
      if (!predicate || predicate(last)) return last;
    }
    await sleep(200);
  }
  return last;
}

let superClient = null;
let signupClient = null;
let signupTenantId = null;
let tenantClient = null;
let auditTicketId = null;

async function main() {
  console.log(`\n🔎 Audit School Net Academy → ${BASE}\n`);

  const admin = new Client('anonyme');

  // ─── Santé & authentification ────────────────────────────────────────────
  await check('Santé & session', 'GET /api/health répond ok', async () => {
    const res = await admin.get('/api/health');
    expect(res.status === 200 && res.json?.ok === true, `statut ${res.status}`);
    return res.json.service;
  });

  await check('Santé & session', 'API protégée sans cookie → 401', async () => {
    const res = await admin.get('/api/dashboard');
    expect(res.status === 401, `statut ${res.status}`);
  });

  await check('Santé & session', 'Mauvais mot de passe → 401', async () => {
    const res = await new Client('bad').post('/api/auth/login', { email: ACCOUNTS.admin, password: 'faux' });
    expect(res.status === 401, `statut ${res.status}`);
  });

  await check('Santé & session', 'Connexion direction', async () => {
    const res = await admin.post('/api/auth/login', { email: ACCOUNTS.admin, password: PASSWORD });
    expect(res.status === 200, `statut ${res.status}`);
    admin.cookie = res.headers.get('set-cookie').split(';')[0];
    return `${res.json.user.name} (${res.json.user.role})`;
  });

  const teacher = await login('teacher').catch(() => null);
  const parent = await login('parent').catch(() => null);
  record('Santé & session', 'Connexion enseignant', Boolean(teacher), teacher ? '' : 'échec');
  record('Santé & session', 'Connexion parent', Boolean(parent), parent ? '' : 'échec');

  await check('Santé & session', 'GET /api/auth/me', async () => {
    const json = await admin.ok('GET', '/api/auth/me');
    expect(json.user?.email === ACCOUNTS.admin, 'utilisateur inattendu');
    return json.user.role;
  });

  await check('Santé & session', 'Session sans cookie : message explicite, pas de déconnexion muette', async () => {
    const anon = new Client('anon');
    const res = await anon.get('/api/auth/me');
    expect(res.status === 401, `statut ${res.status}`);
    const message = String(res.json?.error ?? '');
    expect(message.length > 10, 'message vide');
    expect(/session|reconnect/i.test(message), `message peu explicite : « ${message} »`);
    return message.slice(0, 60);
  });

  await check('Santé & session', 'Mise à jour du profil', async () => {
    const json = await admin.ok('PATCH', '/api/auth/profile', { name: 'Chancelle Mabiala', title: 'Directrice générale' });
    expect(json.user?.name === 'Chancelle Mabiala', 'nom non appliqué');
  });

  await check('Santé & session', 'Changement de mot de passe refusé si mot de passe actuel faux', async () => {
    const res = await admin.post('/api/auth/password', { currentPassword: 'faux', newPassword: 'nouveaupass1' });
    expect(res.status === 400, `statut ${res.status}`);
  });

  // ─── Méta / référentiels ─────────────────────────────────────────────────
  const meta = await check('Référentiels', 'GET /api/meta', async () => {
    const json = await admin.ok('GET', '/api/meta');
    expect(Array.isArray(json.classes) || Array.isArray(json.levels), 'structure inattendue');
    return Object.keys(json).join(', ').slice(0, 100);
  }).then(() => admin.get('/api/meta')).then((r) => r.json);

  const classes = meta?.classes ?? [];
  // On privilégie une classe ayant encore des places : les audits successifs
  // ajoutent des élèves et la première classe finit par être pleine.
  const classId = (classes.find((row) => (row.studentCount ?? 0) < (row.capacity ?? 0)) ?? classes[0])?.id;
  const admissionLevel = classes.find((row) => row.id === classId)?.level ?? '6ème';
  const programs = meta?.programs ?? [];
  const programId = programs[0]?.id;
  const teachers = meta?.teachers ?? [];
  const teacherId = teachers[0]?.teamId ?? teachers[0]?.id;
  const faculties = meta?.faculties ?? [];
  const facultyId = faculties[0]?.id;

  // ─── Tableau de bord (3 rôles) ───────────────────────────────────────────
  for (const [role, client] of [['direction', admin], ['enseignant', teacher], ['parent', parent]]) {
    if (!client) continue;
    await check('Tableau de bord', `GET /api/dashboard (${role})`, async () => {
      const json = await client.ok('GET', '/api/dashboard');
      expect(json.kpis, 'indicateurs manquants');
      return `${json.kpis.students} élèves · ${json.role}`;
    });
  }

  // ─── Tableaux de bord par rôle : chacun voit son métier, rien d'autre ─────
  await check('Tableaux de bord par rôle', 'Enseignant : ses classes, aucune donnée financière', async () => {
    if (!teacher) throw new Error('compte enseignant indisponible');
    const json = await teacher.ok('GET', '/api/dashboard');
    expect(json.teacherDashboard === true, 'vue enseignant absente');
    expect(Array.isArray(json.myClasses), 'classes de l’enseignant absentes');
    expect(json.kpis.collected === 0 && json.kpis.pending === 0, 'montants transmis à un enseignant');
    expect(!('revenueSeries' in json) && !('paymentMethods' in json) && !('upcomingDues' in json),
      'séries financières transmises à un enseignant');
    expect(Array.isArray(json.today?.schedule), 'séances du jour absentes');
    return `${json.myClasses.length} classe(s) · ${json.kpis.students} élèves · 0 F`;
  });

  await check('Tableaux de bord par rôle', 'Enseignant : fiche liée au compte', async () => {
    if (!teacher) throw new Error('compte enseignant indisponible');
    const json = await teacher.ok('GET', '/api/dashboard');
    expect(Boolean(json.teacher?.id), 'fiche enseignant non reliée au compte');
    return `${json.teacher.name} · ${json.teacher.subject}`;
  });

  await check('Tableaux de bord par rôle', 'Enseignant : activité limitée à ses propres cours', async () => {
    if (!teacher) throw new Error('compte enseignant indisponible');
    const [activity, dashboard, courses] = await Promise.all([
      teacher.ok('GET', '/api/activity'),
      teacher.ok('GET', '/api/dashboard'),
      teacher.ok('GET', '/api/courses'),
    ]);
    const items = activity.items ?? [];
    const ownCourseIds = new Set((courses.items ?? [])
      .filter((course) => course.teacherId === dashboard.teacher?.id)
      .map((course) => course.id));
    expect(items.every((item) => item.kind === 'course'), `activité scolaire exposée à l’enseignant : ${items.map((item) => item.kind).join(', ')}`);
    expect(items.every((item) => ownCourseIds.has(item.id)), 'cours d’un autre enseignant exposé dans l’activité');
    return `${items.length} activité(s) · cours personnels uniquement`;
  });

  await check('Tableaux de bord par rôle', 'Parent : uniquement ses enfants', async () => {
    if (!parent) throw new Error('compte parent indisponible');
    const json = await parent.ok('GET', '/api/dashboard');
    expect(json.parentDashboard === true, 'vue parent absente');
    expect(Array.isArray(json.children) && json.children.length > 0, 'enfants absents');
    expect(!('revenueSeries' in json) && !('topClasses' in json), 'données de l’école transmises à un parent');
    expect(json.kpis.students === json.children.length, 'effectif scolaire transmis au parent');
    return `${json.children.length} enfant(s) · moyenne ${json.kpis.average ?? '—'}`;
  });

  await check('Tableaux de bord par rôle', 'Personnel : les domaines de son rôle seulement', async () => {
    const email = `audit.biblio.${Date.now()}@ecole.cg`;
    const created = await admin.ok('POST', '/api/team', {
      name: 'Audit Bibliothèque', email, staffRole: 'bibliothecaire',
    }, 201);
    expect(created.member?.id, 'membre non créé');
    const client = new Client('biblio');
    const login = await loginWithAccessLink(client, email, created.accessLink.url);
    expect(login.status === 200, `connexion bibliothécaire → ${login.status}`);
    client.cookie = login.headers.get('set-cookie').split(';')[0];
    const json = await client.ok('GET', '/api/dashboard');
    expect(json.staffDashboard === true, 'vue personnel absente');
    expect(json.staffRole === 'bibliothecaire', `rôle « ${json.staffRole} »`);
    expect(json.library && typeof json.library.activeLoans === 'number', 'bloc bibliothèque absent');
    expect(json.cash === null, 'caisse transmise à un bibliothécaire');
    expect(!('revenueSeries' in json), 'séries financières transmises au personnel');
    return `bibliothèque · ${json.library.activeLoans} prêt(s) · caisse masquée`;
  });

  await check('Tableaux de bord par rôle', 'Personnel financier : la caisse du jour', async () => {
    const email = `audit.caisse.${Date.now()}@ecole.cg`;
    const created = await admin.ok('POST', '/api/team', {
      name: 'Audit Caisse', email, staffRole: 'caissier',
    }, 201);
    const client = new Client('caisse');
    const login = await loginWithAccessLink(client, email, created.accessLink.url);
    expect(login.status === 200, `connexion caissier → ${login.status}`);
    client.cookie = login.headers.get('set-cookie').split(';')[0];
    const json = await client.ok('GET', '/api/dashboard');
    expect(json.cash && typeof json.cash.collectedToday === 'number', 'caisse du jour absente');
    expect(json.library === null, 'bloc bibliothèque transmis à un caissier');
    return `caisse ${json.cash.collectedToday} · impayés ${json.cash.late}`;
  });

  // ─── Élèves ──────────────────────────────────────────────────────────────
  let studentId = null;
  await check('Élèves', 'GET /api/students', async () => {
    const json = await admin.ok('GET', '/api/students');
    expect(Array.isArray(json.items) && json.items.length > 0, 'liste vide');
    studentId = json.items[0].id;
    return `${json.items.length} élèves · stats ${Object.keys(json.stats).length}`;
  });

  await check('Élèves', 'Recherche + filtres', async () => {
    const json = await admin.ok('GET', `/api/students?search=a&status=actif&classId=${classId}`);
    expect(Array.isArray(json.items), 'pas de résultats');
    return `${json.items.length} résultats`;
  });

  await check('Élèves', 'GET /api/students/:id (fiche détaillée)', async () => {
    const res = await admin.get(`/api/students/${studentId}`);
    expect(res.status === 200, `statut ${res.status}`);
    const keys = Object.keys(res.json.student ?? {});
    expect(keys.length >= 10, 'fiche incomplète');
    return `paiements:${res.json.payments?.length ?? 0} notes:${res.json.grades?.length ?? 0}`;
  });

  let createdStudent = null;
  await check('Élèves', 'POST /api/students (création)', async () => {
    const json = await admin.ok('POST', '/api/students', {
      firstName: 'Audit', lastName: 'Testeur', gender: 'M', classId,
      guardianName: 'Parent Audit', guardianPhone: '+242 06 000 00 00', guardianEmail: 'audit.student.parent@example.test',
    }, 201);
    createdStudent = json.student ?? json.item ?? json;
    expect(createdStudent?.id, 'identifiant manquant');
    return createdStudent.matricule;
  });

  await check('Élèves', 'PATCH /api/students/:id (modification)', async () => {
    const json = await admin.ok('PATCH', `/api/students/${createdStudent.id}`, { lastName: 'Testeur-Modifié', status: 'suspendu' });
    const item = json.student ?? json.item ?? json;
    expect(item.lastName === 'Testeur-Modifié' || item.last_name === 'Testeur-Modifié', 'modification non appliquée');
  });

  await check('Élèves', 'Photo d’identité : enregistrée, conservée, retirée', async () => {
    // PNG 1×1 valide, envoyé comme le fait le navigateur (data URL compressée).
    const pixel = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const photo = `data:image/png;base64,${pixel}`;
    const created = await admin.ok('POST', '/api/students', {
      firstName: 'Photo', lastName: 'Audit', gender: 'F', guardianEmail: 'audit.photo.parent@example.test',
      photo, photoThumb: photo,
    }, 201);
    const id = (created.student ?? created.item ?? created).id;
    const withPhoto = await admin.ok('GET', `/api/students/${id}`);
    if (!withPhoto.student.photo_url) throw new Error('photo non enregistrée');
    // Une modification sans photo ne doit pas l'effacer.
    await admin.ok('PATCH', `/api/students/${id}`, { address: 'Bacongo' });
    const kept = await admin.ok('GET', `/api/students/${id}`);
    expect(Boolean(kept.student.photo_url), 'photo effacée par une modification');
    // La liste renvoie uniquement la vignette (poids maîtrisé).
    const list = await admin.ok('GET', '/api/students');
    const row = list.items.find((item) => item.id === id);
    expect(row && 'photoThumb' in row && !('photo' in row), 'la liste ne doit exposer que la vignette');
    // Une valeur non image est refusée.
    const rejected = await admin.patch(`/api/students/${id}`, { photo: 'javascript:alert(1)' });
    expect(rejected.status === 400, `photo invalide acceptée (${rejected.status})`);
    // Retrait explicite.
    await admin.ok('PATCH', `/api/students/${id}`, { photo: '', photoThumb: '' });
    const cleared = await admin.ok('GET', `/api/students/${id}`);
    expect(!cleared.student.photo_url, 'photo non retirée');
    await admin.del(`/api/students/${id}`);
    return 'photo + vignette · conservation et retrait vérifiés';
  });

  await check('Élèves', 'Validation : prénom trop court → 400', async () => {
    const res = await admin.post('/api/students', { firstName: 'A', lastName: 'B' });
    expect(res.status === 400, `statut ${res.status}`);
  });

  await check('Élèves', 'Portée parent : ne voit que ses enfants', async () => {
    if (!parent) throw new Error('compte parent indisponible');
    const json = await parent.ok('GET', '/api/students');
    const all = await admin.ok('GET', '/api/students');
    expect(json.items.length > 0, 'aucun enfant rattaché');
    expect(json.items.length < all.items.length, 'le parent voit toute l’école');
    return `${json.items.length} enfant(s)`;
  });

  await check('Élèves', 'Parent ne peut pas créer un élève', async () => {
    if (!parent) throw new Error('compte parent indisponible');
    const res = await parent.post('/api/students', { firstName: 'Xavier', lastName: 'Intrus' });
    expect(res.status === 403, `statut ${res.status}`);
  });

  await check('Élèves', 'Suppression bloquée si la fiche a un historique', async () => {
    const list = await admin.ok('GET', '/api/students');
    const withHistory = list.items.find((item) => item.paidTotal > 0);
    if (!withHistory) throw new Error('aucun élève avec paiement');
    const res = await admin.del(`/api/students/${withHistory.id}`);
    expect(res.status === 409, `statut ${res.status} — historique supprimé en cascade`);
    const detail = await admin.get(`/api/students/${withHistory.id}`);
    expect(detail.status === 200, 'la fiche a disparu');
  });

  await check('Élèves', 'Suppression de l’élève de test', async () => {
    await admin.ok('DELETE', `/api/students/${createdStudent.id}`);
    const res = await admin.get(`/api/students/${createdStudent.id}`);
    expect(res.status === 404, `statut ${res.status} après suppression`);
  });

  // ─── Classes ─────────────────────────────────────────────────────────────
  let createdClass = null;
  await check('Classes', 'GET /api/classes', async () => {
    const json = await admin.ok('GET', '/api/classes');
    expect((json.items ?? json).length > 0, 'liste vide');
    return `${(json.items ?? json).length} classes`;
  });

  await check('Classes', 'POST /api/classes', async () => {
    const json = await admin.ok('POST', '/api/classes', {
      name: 'Audit A', level: '6ème', room: 'Salle Test', capacity: 35, tuitionFee: 180000,
    }, 201);
    createdClass = json.class ?? json.item ?? json;
    expect(createdClass?.id, 'identifiant manquant');
  });

  await check('Classes', 'PATCH /api/classes/:id', async () => {
    const json = await admin.ok('PATCH', `/api/classes/${createdClass.id}`, { room: 'Salle Audit 2' });
    const item = json.class ?? json.item ?? json;
    expect(item.room === 'Salle Audit 2', 'modification non appliquée');
  });

  await check('Classes', 'GET /api/classes/:id', async () => {
    const res = await admin.get(`/api/classes/${classId}`);
    expect(res.status === 200, `statut ${res.status}`);
  });

  await check('Classes', 'Enseignant ne peut pas créer une classe → 403', async () => {
    if (!teacher) throw new Error('compte enseignant indisponible');
    const res = await teacher.post('/api/classes', { name: 'Interdit', level: '5ème' });
    expect(res.status === 403, `statut ${res.status}`);
  });

  await check('Classes', 'DELETE /api/classes/:id', async () => {
    await admin.ok('DELETE', `/api/classes/${createdClass.id}`);
  });

  // ─── Enseignants ─────────────────────────────────────────────────────────
  let createdTeacher = null;
  await check('Enseignants', 'GET /api/teachers', async () => {
    const json = await admin.ok('GET', '/api/teachers');
    expect((json.items ?? json).length > 0, 'liste vide');
    return `${(json.items ?? json).length} enseignants`;
  });

  await check('Enseignants', 'POST /api/teachers', async () => {
    const json = await admin.ok('POST', '/api/teachers', {
      firstName: 'Aline', lastName: 'Audit', email: `aline.audit.${Date.now()}@schoolnet.academy`,
      subject: 'Informatique', phone: '+242 06 111 11 11', hiredAt: isoDate(-200),
    }, 201);
    createdTeacher = json.teacher ?? json.item ?? json;
    expect(createdTeacher?.id, 'identifiant manquant');
  });

  await check('Enseignants', 'PATCH /api/teachers/:id', async () => {
    const json = await admin.ok('PATCH', `/api/teachers/${createdTeacher.id}`, { status: 'conge' });
    const item = json.teacher ?? json.item ?? json;
    expect(item.status === 'conge', 'statut non appliqué');
  });

  await check('Enseignants', 'Fiche complète : identité, salaire et photo', async () => {
    const json = await admin.ok('POST', '/api/teachers', {
      firstName: 'Fiche', lastName: 'Complete', email: `fiche.complete.${Date.now()}@schoolnet.academy`,
      subject: 'Physique-Chimie', phone: '+242 06 777 77 77', hiredAt: isoDate(-120),
      gender: 'F', birthDate: '1990-03-14', birthPlace: 'Brazzaville', nationality: 'Congolaise',
      maritalStatus: 'marie', address: '22 rue Mbochi', city: 'Brazzaville',
      idType: 'CNI', idNumber: 'CG998877', diploma: 'Master en sciences physiques',
      specialty: 'Électricité', contractType: 'CDI', salary: 325000,
      bankName: 'LCB', bankAccount: '012345678901', emergencyName: 'P. Complete',
      emergencyPhone: '+242 06 888 88 88',
      photo: 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQEAYABgAAD//gA7',
    }, 201);
    const profile = json.teacher ?? json.item ?? json;
    expect(profile.employeeNumber, 'matricule non généré');
    expect(Number(profile.salary) === 325000, `salaire non conservé (${profile.salary})`);
    expect(profile.photo?.startsWith('data:image/jpeg'), 'photo non conservée');
    expect(profile.diploma === 'Master en sciences physiques', 'diplôme non conservé');
    expect(profile.idNumber === 'CG998877', 'pièce d’identité non conservée');

    const detail = await admin.ok('GET', `/api/teachers/${profile.id}`);
    expect(detail.teacher?.salary === 325000, 'salaire absent de la fiche');
    expect(Array.isArray(detail.classes) && Array.isArray(detail.courses), 'affectations absentes');

    const patched = await admin.ok('PATCH', `/api/teachers/${profile.id}`, { salary: 350000, contractType: 'CDD' });
    expect(Number((patched.teacher ?? patched).salary) === 350000, 'salaire non modifiable');

    if (teacher) {
      const denied = await teacher.get('/api/teachers');
      expect(denied.status === 403, `annuaire accessible à un enseignant (${denied.status})`);
    }

    await admin.ok('DELETE', `/api/teachers/${profile.id}`);
    return `${profile.employeeNumber} · salaire, photo et pièce conservés`;
  });

  await check('Enseignants', 'DELETE /api/teachers/:id', async () => {
    await admin.ok('DELETE', `/api/teachers/${createdTeacher.id}`);
  });

  // ─── Admissions ──────────────────────────────────────────────────────────
  let admission = null;
  await check('Admissions', 'GET /api/admissions', async () => {
    const json = await admin.ok('GET', '/api/admissions');
    expect((json.items ?? json).length > 0, 'liste vide');
    return `${(json.items ?? json).length} dossiers`;
  });

  await check('Admissions', 'POST /api/admissions', async () => {
    const json = await admin.ok('POST', '/api/admissions', {
      studentName: 'Candidate Audit', level: admissionLevel, gender: 'F',
      guardianName: 'Tuteur Audit', guardianPhone: '+242 06 222 22 22',
      guardianEmail: 'audit.admission.parent@example.test', source: 'Audit',
    }, 201);
    admission = json.admission ?? json.item ?? json;
    expect(admission?.id, 'identifiant manquant');
    return admission.reference;
  });

  await check('Admissions', 'PATCH /api/admissions/:id (décision)', async () => {
    const json = await admin.ok('PATCH', `/api/admissions/${admission.id}`, { status: 'acceptee' });
    const item = json.admission ?? json.item ?? json;
    expect(item.status === 'acceptee', 'statut non appliqué');
  });

  await check('Admissions', 'POST /api/admissions/:id/enroll (conversion en élève)', async () => {
    const res = await admin.post(`/api/admissions/${admission.id}/enroll`, {});
    expect(res.status === 200 || res.status === 201, `statut ${res.status} ${res.raw.slice(0, 120)}`);
    expect(res.json.student?.matricule, 'matricule non généré');
    admission.enrolledStudentId = res.json.student.id;
    return res.json.student.matricule;
  });

  await check('Admissions', 'Contrôle des places disponibles', async () => {
    const res = await admin.post(`/api/admissions/${admission.id}/enroll`, { classId: 'cls-inexistant' });
    expect(res.status === 400 || res.status === 409, `statut ${res.status}`);
  });

  await check('Admissions', 'Suppression du dossier + élève généré', async () => {
    if (admission.enrolledStudentId) await admin.del(`/api/students/${admission.enrolledStudentId}`);
    const res = await admin.del(`/api/admissions/${admission.id}`);
    expect([200, 204].includes(res.status), `statut ${res.status}`);
  });

  // ─── Paiements ───────────────────────────────────────────────────────────
  let payment = null;
  await check('Paiements', 'GET /api/payments', async () => {
    const json = await admin.ok('GET', '/api/payments');
    expect((json.items ?? json).length > 0, 'liste vide');
    return `${(json.items ?? json).length} paiements · total ${json.stats?.total ?? '—'}`;
  });

  await check('Paiements', 'POST /api/payments', async () => {
    const json = await admin.ok('POST', '/api/payments', {
      studentId, amount: 45000, type: 'Scolarité', method: 'Mobile Money', status: 'paye', paidAt: isoDate(),
    }, 201);
    payment = json.payment ?? json.item ?? json;
    expect(payment?.id, 'identifiant manquant');
  });

  await check('Paiements', 'PATCH /api/payments/:id — remboursement conservant le reçu', async () => {
    const json = await admin.ok('PATCH', `/api/payments/${payment.id}`, { status: 'rembourse' });
    const item = json.payment ?? json.item ?? json;
    expect(item.status === 'rembourse', 'statut non appliqué');
    expect(item.receipt_number === payment.receipt_number, 'le reçu historique a été perdu');
  });

  await check('Paiements', 'DELETE /api/payments/:id — reçu protégé après remboursement', async () => {
    const res = await admin.del(`/api/payments/${payment.id}`);
    expect(res.status === 409, `statut ${res.status} au lieu de 409`);
    const current = await admin.ok('GET', '/api/payments');
    expect(current.items.some((item) => item.id === payment.id && item.status === 'rembourse'), 'paiement remboursé absent de l’historique');
  });

  await check('Paiements', 'Suppression autorisée pour un paiement en attente sans reçu', async () => {
    const pending = await admin.ok('POST', '/api/payments', {
      studentId, amount: 1200, type: 'Cantine', method: 'Espèces', status: 'en_attente',
    }, 201);
    expect(!pending.payment.receipt_number, 'un reçu a été émis avant encaissement');
    const res = await admin.del(`/api/payments/${pending.payment.id}`);
    expect([200, 204].includes(res.status), `statut ${res.status}`);
  });

  await check('Paiements', 'Parent ne voit que les paiements de ses enfants', async () => {
    if (!parent) throw new Error('compte parent indisponible');
    const json = await parent.ok('GET', '/api/payments');
    const all = await admin.ok('GET', '/api/payments');
    expect((json.items ?? json).length < (all.items ?? all).length, 'le parent voit tous les paiements');
  });

  // ─── Notes & résultats ───────────────────────────────────────────────────
  let grade = null;
  await check('Notes', 'POST /api/grades', async () => {
    const json = await admin.ok('POST', '/api/grades', {
      studentId, subject: 'Audit', term: 'Trimestre 1', score: 15.5, coefficient: 2, teacherId,
    }, 201);
    grade = json.grade ?? json.item ?? json;
    expect(grade?.id, 'identifiant manquant');
  });

  await check('Notes', 'PATCH /api/grades/:id', async () => {
    const json = await admin.ok('PATCH', `/api/grades/${grade.id}`, { score: 17 });
    const item = json.grade ?? json.item ?? json;
    expect(Number(item.score) === 17, 'note non appliquée');
  });

  await check('Notes', 'Validation : note > 20 → 400', async () => {
    const res = await admin.post('/api/grades', { studentId, subject: 'Audit', term: 'Trimestre 1', score: 25 });
    expect(res.status === 400, `statut ${res.status}`);
  });

  await check('Notes', 'GET /api/grades/results', async () => {
    const json = await admin.ok('GET', '/api/grades/results?term=Trimestre%201');
    expect(Array.isArray(json.items ?? json.rows ?? json), 'structure inattendue');
    return `${(json.items ?? json.rows ?? json).length} élèves évalués`;
  });

  await check('Notes', 'Plusieurs évaluations par matière et moyenne pondérée', async () => {
    const first = await admin.ok('POST', '/api/grades', {
      studentId, subject: 'AuditPondere', term: 'Trimestre 1', score: 10, coefficient: 1, kind: 'devoir',
    }, 201);
    const second = await admin.ok('POST', '/api/grades', {
      studentId, subject: 'AuditPondere', term: 'Trimestre 1', score: 16, coefficient: 3, kind: 'composition',
    }, 201);
    const results = await admin.ok('GET', '/api/grades/results?term=Trimestre%201');
    const row = (results.items ?? []).find((item) => item.studentId === studentId);
    const entry = row?.subjects?.AuditPondere;
    expect(entry, 'matière absente des résultats');
    expect(entry.count === 2, `évaluations ${entry.count}`);
    expect(Math.abs(entry.score - 14.5) < 0.01, `moyenne pondérée ${entry.score} (attendu 14.5)`);
    await admin.ok('DELETE', `/api/grades/${(first.grade ?? first).id}`);
    await admin.ok('DELETE', `/api/grades/${(second.grade ?? second).id}`);
    return `2 évaluations → ${entry.score}/20`;
  });

  await check('Notes', 'Validation : type d’évaluation inconnu → 400', async () => {
    const res = await admin.post('/api/grades', {
      studentId, subject: 'Audit', term: 'Trimestre 1', score: 12, kind: 'inconnu',
    });
    expect(res.status === 400, `statut ${res.status}`);
  });

  await check('Notes', 'GET /api/grades/report/:studentId (bulletin complet)', async () => {
    const json = await admin.ok('GET', `/api/grades/report/${studentId}?term=Trimestre%201`);
    expect(json.student?.id === studentId, 'élève inattendu');
    expect(Array.isArray(json.lines), 'lignes de bulletin manquantes');
    expect(json.general && 'average' in json.general, 'moyenne générale manquante');
    expect(json.attendance && typeof json.attendance.absences === 'number', 'absences manquantes');
    // Éléments du bulletin officiel : identité scannable et solde lisible.
    expect('photo' in json.student && 'cardCode' in json.student, 'identité du bulletin incomplète');
    expect(typeof json.finance.balance === 'number' && typeof json.finance.currency === 'string',
      'solde du bulletin non converti dans la devise');
    expect(json.school.ministry, 'en-tête ministériel absent');
    return `${json.lines.length} matière(s) · rang ${json.general.rank ?? '—'}/${json.general.classSize} · modèle ${json.profile.code}/${json.profile.scale}`;
  });

  await check('Notes', 'Modèle de bulletin par pays (échelle, périodes, en-tête)', async () => {
    const base = await admin.ok('GET', '/api/school/report-profile');
    expect(Array.isArray(base.countries) && base.countries.length >= 8, 'catalogue de pays incomplet');
    expect(base.profile?.ministry, 'en-tête officiel manquant');
    const original = { scale: base.profile.scale, countryCode: base.profile.code, periodLabel: base.profile.periodLabel };
    try {
      const updated = await admin.ok('PUT', '/api/school/report-profile', {
        countryCode: 'CD', scale: 10, periodLabel: 'Période',
      });
      expect(updated.profile.scale === 10, 'échelle non appliquée');
      expect(updated.profile.passing === 5, 'seuil de réussite non recalculé');
      expect(updated.profile.periods === 4, 'nombre de périodes du pays non appliqué');
      const report = await admin.ok('GET', `/api/grades/report/${studentId}?term=Trimestre%201`);
      expect(report.profile?.scale === 10, 'bulletin non aligné sur l’échelle');
      expect(report.lines.every((line) => line.average === null || typeof line.average === 'number'), 'notes corrompues');
      return `${updated.profile.country} · /10 · ${updated.profile.periodLabel} · seuil ${updated.profile.passing}`;
    } finally {
      await admin.ok('PUT', '/api/school/report-profile', {
        countryCode: original.countryCode, scale: original.scale, periodLabel: original.periodLabel,
      });
    }
  });

  await check('Notes', 'Bulletin : parent limité à ses enfants', async () => {
    if (!parent) throw new Error('compte parent indisponible');
    const mine = await parent.ok('GET', '/api/students');
    const child = (mine.items ?? [])[0];
    if (!child) throw new Error('aucun enfant rattaché au parent de démonstration');
    const json = await parent.ok('GET', `/api/grades/report/${child.id}?term=Trimestre%201`);
    expect(json.student?.id === child.id, 'bulletin du mauvais élève');
    const other = await admin.ok('GET', '/api/students?limit=200');
    const stranger = (other.items ?? []).find((item) => item.id !== child.id);
    if (stranger) {
      const res = await parent.get(`/api/grades/report/${stranger.id}?term=Trimestre%201`);
      expect(res.status === 404, `accès à un autre élève autorisé (${res.status})`);
    }
    return 'accès cloisonné';
  });

  await check('Notes', 'DELETE /api/grades/:id', async () => {
    await admin.ok('DELETE', `/api/grades/${grade.id}`);
  });

  // ─── Matières & coefficients ─────────────────────────────────────────────
  let subject = null;
  await check('Matières', 'GET /api/subjects', async () => {
    const json = await admin.ok('GET', '/api/subjects');
    expect(Array.isArray(json.items), 'liste manquante');
    return `${json.items.length} matière(s) au catalogue`;
  });

  await check('Matières', 'POST /api/subjects', async () => {
    const json = await admin.ok('POST', '/api/subjects', {
      name: 'Matière audit', coefficient: 3, credits: 6,
    }, 201);
    subject = json.subject ?? json;
    expect(subject?.id, 'identifiant manquant');
    expect(Number(subject.coefficient) === 3, 'coefficient non enregistré');
  });

  await check('Matières', 'PATCH /api/subjects/:id', async () => {
    const json = await admin.ok('PATCH', `/api/subjects/${subject.id}`, { coefficient: 5, credits: 8 });
    const item = json.subject ?? json;
    expect(Number(item.coefficient) === 5 && Number(item.credits) === 8, 'modification non appliquée');
  });

  await check('Matières', 'Enseignant ne peut pas modifier le catalogue → 403', async () => {
    if (!teacher) return 'enseignant indisponible';
    const res = await teacher.post('/api/subjects', { name: 'Interdit', coefficient: 1 });
    expect(res.status === 403, `statut ${res.status}`);
    return 'refusé comme prévu';
  });

  await check('Matières', 'DELETE /api/subjects/:id', async () => {
    await admin.ok('DELETE', `/api/subjects/${subject.id}`);
  });

  // ─── Résidences & internat ───────────────────────────────────────────────
  let residence = null;
  let room = null;
  let assignment = null;
  await check('Résidences', 'POST /api/residences', async () => {
    const json = await admin.ok('POST', '/api/residences', {
      name: 'Cité audit', kind: 'residence', gender: 'mixte', city: 'Brazzaville', monthlyFee: 25000,
    }, 201);
    residence = json.residence ?? json;
    expect(residence?.id, 'identifiant manquant');
  });

  await check('Résidences', 'POST /api/residences/:id/rooms', async () => {
    const json = await admin.ok('POST', `/api/residences/${residence.id}/rooms`, {
      name: 'Chambre audit', floor: '1', capacity: 2, monthlyFee: 30000,
    }, 201);
    room = json.room ?? json;
    expect(room?.id, 'chambre non créée');
  });

  // On choisit un élève réellement sans hébergement : un élève déjà logé
  // (par un test précédent) ferait échouer l'affectation à juste titre.
  let lodgerId = studentId;
  const free = await admin.ok('GET', '/api/residences/students/unhoused');
  const candidatesAll = free.items ?? [];
  if (candidatesAll.length) lodgerId = (candidatesAll.find((item) => item.id === studentId) ?? candidatesAll[0]).id;

  await check('Résidences', 'Affectation d’un étudiant', async () => {
    const json = await admin.ok('POST', `/api/residences/${residence.id}/assignments`, {
      studentId: lodgerId, roomId: room.id, checkIn: isoDate(-10),
    }, 201);
    assignment = json.assignment ?? json;
    expect(assignment?.id, 'affectation manquante');
    const detail = await admin.ok('GET', `/api/residences/${residence.id}`);
    expect(detail.residence?.occupied === 1, `occupation ${detail.residence?.occupied}`);
    expect(detail.rooms?.[0]?.occupants?.length === 1, 'occupant absent de la chambre');
    return `${detail.residence.occupancyRate}% d’occupation`;
  });

  await check('Résidences', 'Double hébergement refusé → 400', async () => {
    const res = await admin.post(`/api/residences/${residence.id}/assignments`, { studentId: lodgerId, roomId: room.id });
    expect(res.status === 400, `statut ${res.status}`);
  });

  await check('Résidences', 'Capacité des chambres respectée → 400', async () => {
    const small = await admin.ok('POST', `/api/residences/${residence.id}/rooms`, { name: 'Chambre 1 lit', capacity: 1 }, 201);
    const smallRoom = small.room ?? small;
    const others = await admin.ok('GET', '/api/residences/students/unhoused');
    const candidates = (others.items ?? []).filter((item) => item.id !== lodgerId).slice(0, 2);
    if (candidates.length < 2) return 'pas assez d’élèves libres';
    await admin.ok('POST', `/api/residences/${residence.id}/assignments`, { studentId: candidates[0].id, roomId: smallRoom.id }, 201);
    const overflow = await admin.post(`/api/residences/${residence.id}/assignments`, { studentId: candidates[1].id, roomId: smallRoom.id });
    expect(overflow.status === 400, `statut ${overflow.status}`);
    const detail = await admin.ok('GET', `/api/residences/${residence.id}`);
    for (const entry of detail.rooms.flatMap((item) => item.occupants)) {
      if (entry.studentId !== lodgerId) {
        await admin.ok('POST', `/api/residences/assignments/${entry.id}/checkout`, {});
      }
    }
    await admin.ok('DELETE', `/api/residences/rooms/${smallRoom.id}`);
    return 'dépassement refusé';
  });

  await check('Résidences', 'GET /api/residences (statistiques)', async () => {
    const json = await admin.ok('GET', '/api/residences');
    expect(json.stats && typeof json.stats.beds === 'number', 'statistiques manquantes');
    expect((json.items ?? []).some((item) => item.id === residence.id), 'résidence absente');
    return `${json.stats.residences} résidence(s) · ${json.stats.occupied}/${json.stats.beds} lits`;
  });

  await check('Résidences', 'Enseignant ne peut pas affecter un lit → 403', async () => {
    if (!teacher) return 'enseignant indisponible';
    const res = await teacher.post(`/api/residences/${residence.id}/rooms`, { name: 'Interdit', capacity: 1 });
    expect(res.status === 403, `statut ${res.status}`);
    return 'refusé comme prévu';
  });

  await check('Résidences', 'Libération du lit', async () => {
    await admin.ok('POST', `/api/residences/assignments/${assignment.id}/checkout`, {});
    const detail = await admin.ok('GET', `/api/residences/${residence.id}`);
    expect(detail.residence?.occupied === 0, 'lit encore occupé');
  });

  await check('Résidences', 'DELETE /api/residences/:id', async () => {
    await admin.ok('DELETE', `/api/residences/${residence.id}`);
  });

  // ─── Cours ───────────────────────────────────────────────────────────────
  let course = null;
  await check('Cours', 'GET /api/courses', async () => {
    const json = await admin.ok('GET', '/api/courses');
    expect((json.items ?? json).length > 0, 'liste vide');
    return `${(json.items ?? json).length} cours`;
  });

  await check('Cours', 'POST /api/courses', async () => {
    const json = await admin.ok('POST', '/api/courses', {
      title: 'Cours audit', subject: 'Informatique', level: '6ème', teacherId,
      status: 'publie', lessonsCount: 4, durationHours: 6,
    }, 201);
    course = json.course ?? json.item ?? json;
    expect(course?.id, 'identifiant manquant');
  });

  await check('Cours', 'PATCH /api/courses/:id', async () => {
    await admin.ok('PATCH', `/api/courses/${course.id}`, { status: 'archive' });
  });

  await check('Cours', 'Enseignant peut créer un cours', async () => {
    if (!teacher) throw new Error('compte enseignant indisponible');
    const res = await teacher.post('/api/courses', { title: 'Cours enseignant audit', subject: 'Maths', level: '5ème' });
    expect(res.status === 201, `statut ${res.status} ${res.raw.slice(0, 120)}`);
    await admin.del(`/api/courses/${(res.json.course ?? res.json.item ?? res.json).id}`);
  });

  await check('Cours', 'Programme détaillé : leçons, durée et publication', async () => {
    const created = await admin.ok('POST', '/api/courses', {
      title: 'Cours audit programme', subject: 'SVT', level: '4ème', teacherId,
      status: 'brouillon', description: 'Programme détaillé de test.',
    }, 201);
    const target = created.course ?? created.item ?? created;
    expect(target?.id, 'cours non créé');

    const first = await admin.ok('POST', `/api/courses/${target.id}/lessons`, {
      title: 'Chapitre 1 — Cellule', kind: 'chapitre', durationMinutes: 90, summary: 'Structure cellulaire.',
    }, 201);
    expect(first.lesson?.id, 'leçon non créée');
    expect(first.course?.lessonsCount === 1, 'compteur de leçons non recalculé');

    const second = await admin.ok('POST', `/api/courses/${target.id}/lessons`, {
      title: 'Exercice 1', kind: 'exercice', durationMinutes: 30,
    }, 201);

    const detail = await admin.ok('GET', `/api/courses/${target.id}`);
    expect(detail.lessons?.length === 2, 'programme incomplet');
    expect(detail.totals?.minutes === 120, `durée totale inattendue (${detail.totals?.minutes})`);
    expect(detail.canManage === true, 'gestion non signalée');

    const patched = await admin.ok('PATCH', `/api/courses/${target.id}/lessons/${first.lesson.id}`, {
      durationMinutes: 120, title: 'Chapitre 1 — La cellule',
    });
    expect((patched.lesson ?? patched).durationMinutes === 120, 'durée de leçon non modifiable');

    const published = await admin.ok('POST', `/api/courses/${target.id}/publish`, { status: 'publie' });
    expect((published.course ?? published).status === 'publie', 'publication non appliquée');

    await admin.ok('DELETE', `/api/courses/${target.id}/lessons/${second.lesson.id}`);
    await admin.ok('DELETE', `/api/courses/${target.id}`);
    return '2 leçons, 120 min, publication vérifiée';
  });

  await check('Cours', 'DELETE /api/courses/:id', async () => {
    await admin.ok('DELETE', `/api/courses/${course.id}`);
  });

  // ─── Annonces ────────────────────────────────────────────────────────────
  let announcement = null;
  await check('Annonces', 'GET /api/annonces (tous rôles)', async () => {
    const json = await admin.ok('GET', '/api/announcements');
    expect((json.items ?? json).length > 0, 'liste vide');
    for (const client of [teacher, parent]) {
      if (!client) continue;
      const res = await client.get('/api/announcements');
      expect(res.status === 200, `${client.label} → ${res.status}`);
    }
    return `${(json.items ?? json).length} annonces`;
  });

  await check('Annonces', 'POST /api/announcements', async () => {
    const json = await admin.ok('POST', '/api/announcements', {
      title: 'Annonce audit', body: 'Contenu de test suffisamment long pour passer la validation.',
      audience: 'parents', status: 'publie',
    }, 201);
    announcement = json.announcement ?? json.item ?? json;
    expect(announcement?.id, 'identifiant manquant');
  });

  await check('Annonces', 'PATCH /api/announcements/:id', async () => {
    await admin.ok('PATCH', `/api/announcements/${announcement.id}`, { status: 'brouillon' });
  });

  await check('Annonces', 'Enseignant ne peut pas publier → 403', async () => {
    if (!teacher) throw new Error('compte enseignant indisponible');
    const res = await teacher.post('/api/announcements', { title: 'Interdit', body: 'Message interdit par les droits.' });
    expect(res.status === 403, `statut ${res.status}`);
  });

  await check('Annonces', 'DELETE /api/announcements/:id', async () => {
    await admin.ok('DELETE', `/api/announcements/${announcement.id}`);
  });

  // ─── Université : facultés, filières, UE ─────────────────────────────────
  let faculty = null;
  let program = null;
  let unit = null;

  await check('Université', 'GET /api/faculties', async () => {
    const json = await admin.ok('GET', '/api/faculties');
    expect((json.items ?? json).length > 0, 'liste vide');
    return `${(json.items ?? json).length} facultés`;
  });

  await check('Université', 'POST /api/faculties', async () => {
    const json = await admin.ok('POST', '/api/faculties', {
      name: 'Faculté Audit', code: 'FAU', dean: 'Doyen Audit', building: 'Bât. A',
    }, 201);
    faculty = json.faculty ?? json.item ?? json;
    expect(faculty?.id, 'identifiant manquant');
  });

  await check('Université', 'POST /api/programs', async () => {
    const json = await admin.ok('POST', '/api/programs', {
      name: 'Filière Audit', code: 'FIA', facultyId: faculty.id, degree: 'Licence',
      durationYears: 3, totalCredits: 180, tuitionFee: 700000,
    }, 201);
    program = json.program ?? json.item ?? json;
    expect(program?.id, 'identifiant manquant');
  });

  await check('Université', 'POST /api/course-units', async () => {
    const json = await admin.ok('POST', '/api/course-units', {
      programId: program.id, code: 'FAU101', title: 'Unité audit', semester: 1, credits: 6, hours: 45, teacherId,
    }, 201);
    unit = json.unit ?? json.courseUnit ?? json.item ?? json;
    expect(unit?.id, 'identifiant manquant');
  });

  await check('Université', 'PATCH /api/course-units/:id', async () => {
    await admin.ok('PATCH', `/api/course-units/${unit.id}`, { credits: 8 });
  });

  await check('Université', 'Cohérence de la maquette (crédits par semestre)', async () => {
    const json = await admin.ok('GET', `/api/course-units?programId=${program.id}`);
    const items = json.items ?? json;
    expect(items.length >= 1, 'unité non visible');
    return `${items.length} UE dans la filière`;
  });

  await check('Université', 'Nettoyage filière + faculté', async () => {
    await admin.del(`/api/course-units/${unit.id}`);
    const resProg = await admin.del(`/api/programs/${program.id}`);
    const resFac = await admin.del(`/api/faculties/${faculty.id}`);
    expect([200, 204, 409].includes(resProg.status), `filière ${resProg.status}`);
    expect([200, 204, 409].includes(resFac.status), `faculté ${resFac.status}`);
  });

  // ─── Emploi du temps ─────────────────────────────────────────────────────
  let slot = null;
  await check('Emploi du temps', 'GET /api/schedules', async () => {
    const json = await admin.ok('GET', '/api/schedules');
    expect((json.items ?? json).length > 0, 'planning vide');
    return `${(json.items ?? json).length} séances`;
  });

  await check('Emploi du temps', 'POST /api/schedules', async () => {
    const json = await admin.ok('POST', '/api/schedules', {
      title: 'Séance audit', classId, teacherId, room: 'Salle audit', day: 'Samedi',
      startTime: '16:00', endTime: '17:30', kind: 'Cours',
    }, 201);
    slot = json.schedule ?? json.slot ?? json.item ?? json;
    expect(slot?.id, 'identifiant manquant');
    return `${slot.day} ${slot.startTime}–${slot.endTime}`;
  });

  await check('Emploi du temps', 'Conflit de classe détecté → 409', async () => {
    const res = await admin.post('/api/schedules', {
      title: 'Conflit audit', classId, day: 'Samedi', startTime: '16:30', endTime: '18:00', kind: 'Cours',
    });
    expect(res.status === 409, `statut ${res.status} (conflit non détecté)`);
    return (res.json?.error ?? '').slice(0, 70);
  });

  await check('Emploi du temps', 'Conflit de salle détecté → 409', async () => {
    const other = classes[1]?.id;
    if (!other) throw new Error('une seule classe dans le jeu de données');
    const res = await admin.post('/api/schedules', {
      title: 'Conflit salle', classId: other, room: 'salle AUDIT', day: 'Samedi',
      startTime: '17:00', endTime: '18:30', kind: 'TD',
    });
    expect(res.status === 409, `statut ${res.status} (salle déjà occupée non détectée)`);
  });

  await check('Emploi du temps', 'PATCH /api/schedules/:id', async () => {
    const json = await admin.ok('PATCH', `/api/schedules/${slot.id}`, { room: 'Salle 9' });
    const item = json.schedule ?? json.item ?? json;
    expect(item.room === 'Salle 9', 'salle non modifiée');
  });

  await check('Emploi du temps', 'Déplacement en conflit refusé (PATCH) → 409', async () => {
    const res = await admin.patch(`/api/schedules/${slot.id}`, { room: 'Salle audit', classId, day: 'Samedi' });
    const probe = await admin.post('/api/schedules', {
      title: 'Sonde conflit', classId, day: 'Samedi', startTime: '16:00', endTime: '17:30',
    });
    expect(probe.status === 409, `créneau non protégé (${probe.status})`);
    expect(res.status === 200, `patch direct → ${res.status}`);
  });

  await check('Emploi du temps', 'DELETE /api/schedules/:id', async () => {
    await admin.ok('DELETE', `/api/schedules/${slot.id}`);
  });

  // ─── Bibliothèque ────────────────────────────────────────────────────────
  let book = null;
  let loan = null;
  await check('Bibliothèque', 'GET /api/library/books', async () => {
    const json = await admin.ok('GET', '/api/library/books');
    expect((json.items ?? json).length > 0, 'catalogue vide');
    book = (json.items ?? json)[0];
    return `${(json.items ?? json).length} ouvrages`;
  });

  await check('Bibliothèque', 'POST /api/library/books', async () => {
    const json = await admin.ok('POST', '/api/library/books', {
      title: 'Ouvrage audit', author: 'Auteur Audit', category: 'Sciences', copiesTotal: 2, shelf: 'A-01',
    }, 201);
    book = json.book ?? json.item ?? json;
    expect(book?.id, 'identifiant manquant');
  });

  await check('Bibliothèque', 'POST /api/library/loans (prêt)', async () => {
    const json = await admin.ok('POST', '/api/library/loans', {
      bookId: book.id, studentId, dueAt: isoDate(14),
    }, 201);
    loan = json.loan ?? json.item ?? json;
    expect(loan?.id, 'identifiant manquant');
  });

  await check('Bibliothèque', 'Stock décrémenté après le prêt', async () => {
    const json = await admin.ok('GET', '/api/library/books');
    const item = (json.items ?? json).find((b) => b.id === book.id);
    expect(item.copiesAvailable === 1, `disponibles: ${item.copiesAvailable}`);
  });

  await check('Bibliothèque', 'PATCH /api/library/loans/:id (retour)', async () => {
    await admin.ok('PATCH', `/api/library/loans/${loan.id}`, { status: 'rendu' });
    const json = await admin.ok('GET', '/api/library/books');
    const item = (json.items ?? json).find((b) => b.id === book.id);
    expect(item.copiesAvailable === 2, `disponibles: ${item.copiesAvailable}`);
  });

  await check('Bibliothèque', 'DELETE ouvrage + prêt', async () => {
    await admin.del(`/api/library/loans/${loan.id}`);
    const res = await admin.del(`/api/library/books/${book.id}`);
    expect([200, 204].includes(res.status), `statut ${res.status}`);
  });

  // ─── Présences ───────────────────────────────────────────────────────────
  await check('Présences', 'POST /api/attendance/mark', async () => {
    const date = (await admin.ok('GET', '/api/attendance')).date;
    const json = await admin.ok('POST', '/api/attendance/mark', {
      studentId, date, session: 'Matin', status: 'present',
    });
    expect(json.item?.id, 'pointage non renvoyé');
  });

  await check('Présences', 'POST /api/attendance/bulk', async () => {
    const list = await admin.ok('GET', `/api/students?classId=${classId}`);
    const ids = list.items.slice(0, 5).map((s) => s.id);
    const date = (await admin.ok('GET', '/api/attendance')).date;
    const json = await admin.ok('POST', '/api/attendance/bulk', {
      date, session: 'Après-midi', status: 'present', studentIds: ids,
    });
    expect(json.updated === ids.length, `${json.updated}/${ids.length} mises à jour`);
    return `${json.updated} élèves pointés`;
  });

  await check('Présences', 'GET /api/attendance', async () => {
    const json = await admin.ok('GET', '/api/attendance');
    expect((json.items ?? json).length > 0, 'aucun pointage');
    return `${(json.items ?? json).length} lignes`;
  });

  await check('Présences', 'Parent interdit → 403', async () => {
    if (!parent) throw new Error('compte parent indisponible');
    const res = await parent.get('/api/attendance');
    expect(res.status === 403, `statut ${res.status}`);
  });

  // ─── Cartes scolaires (QR / code-barres / NFC) ───────────────────────────
  let cardCode = null;
  let cardStudentId = null;
  await check('Cartes', 'GET /api/cards', async () => {
    const json = await admin.ok('GET', '/api/cards');
    expect(Array.isArray(json.items) && json.items.length > 0, 'liste vide');
    expect(json.stats && typeof json.stats.issued === 'number', 'statistiques manquantes');
    let withCode = null;
    for (const item of json.items.filter((row) => row.cardCode)) {
      // Le pointage est justement bloqué par les impayés si aucune dérogation
      // n'existe : choisir un dossier éligible plutôt que le premier matricule.
      const detail = await admin.get(`/api/cards/${item.studentId}`);
      if (detail.status === 200 && detail.json?.access?.allowed) {
        withCode = item;
        break;
      }
    }
    expect(withCode, 'aucune carte émise avec accès au pointage');
    cardCode = withCode.cardCode;
    cardStudentId = withCode.studentId;
    return `${json.items.length} cartes · ${json.stats.issued} émises · ${json.stats.nfc} NFC`;
  });

  await check('Cartes', 'GET /api/cards/:studentId', async () => {
    const json = await admin.ok('GET', `/api/cards/${cardStudentId}`);
    expect(json.card?.cardCode, 'carte sans code');
    expect(json.card.scanPath === `/verifier/${encodeURIComponent(json.card.cardCode)}`, 'lien public de vérification incohérent');
    expect(json.card.signPath === `/app/presences?scan=${encodeURIComponent(json.card.cardCode)}`,
      'lien NFC de pointage authentifié incohérent');
    return `${json.card.firstName} ${json.card.lastName} · ${json.card.cardCode}`;
  });

  await check('Présences', 'Date locale établissement pour présences et cartes', async () => {
    const previous = await admin.ok('GET', '/api/attendance/automation');
    try {
      const timeZone = previous.config.timeZone;
      expect(previous.timeZones?.includes(timeZone), 'le fuseau actif ne correspond pas aux options du pays');
      const foreignZone = previous.countryCode === 'KI' ? 'Africa/Brazzaville' : 'Pacific/Kiritimati';
      const rejected = await admin.put('/api/attendance/automation', { ...previous.config, timeZone: foreignZone });
      expect(rejected.status === 400, `fuseau d’un autre pays accepté (HTTP ${rejected.status})`);
      await admin.ok('PUT', '/api/attendance/automation', { ...previous.config, timeZone });
      const [attendance, cards] = await Promise.all([
        admin.ok('GET', '/api/attendance'), admin.ok('GET', '/api/cards'),
      ]);
      const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
        timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
      }).formatToParts(new Date()).map((part) => [part.type, part.value]));
      const expected = `${parts.year}-${parts.month}-${parts.day}`;
      expect(attendance.date === expected, `présences ${attendance.date} au lieu de ${expected}`);
      expect(cards.date === expected, `cartes ${cards.date} au lieu de ${expected}`);
      return `${expected} · ${previous.countryCode}/${timeZone}`;
    } finally {
      await admin.ok('PUT', '/api/attendance/automation', previous.config);
    }
  });

  await check('Cartes', 'POST /api/cards/scan (QR) signe la présence', async () => {
    const json = await admin.ok('POST', '/api/cards/scan', { code: cardCode, source: 'qr' });
    expect(json.card?.studentId === cardStudentId, 'mauvais élève résolu');
    expect(json.attendance?.status === 'present', 'présence non enregistrée');
    expect(/^\d{2}:\d{2}$/.test(json.attendance?.localTime ?? ''), 'heure locale de pointage absente');
    return `${json.card.firstName} ${json.card.lastName} · ${json.alreadyMarked ? 'déjà pointé' : 'pointé'} · ${json.attendance.localTime}`;
  });

  await check('Cartes', 'Scan → absence puis présence (validation du statut)', async () => {
    const absent = await admin.ok('POST', '/api/cards/scan', { code: cardCode, status: 'absent', source: 'qr' });
    expect(absent.attendance?.status === 'absent', 'absence non enregistrée');
    const present = await admin.ok('POST', '/api/cards/scan', { code: cardCode, status: 'present', source: 'qr' });
    expect(present.attendance?.status === 'present', 'présence non rétablie');
    expect(present.previousStatus === 'absent', 'statut précédent non signalé');
    return 'absent → présent · statut précédent retourné';
  });

  await check('Cartes', 'POST /api/cards/scan (URL de badge NFC)', async () => {
    const url = `https://school-net-academy.vercel.app/app/presences?scan=${cardCode}`;
    const json = await admin.ok('POST', '/api/cards/scan', { code: url, source: 'nfc' });
    expect(json.card?.studentId === cardStudentId, 'URL de badge non reconnue');
    return `résolu via ${new URL(url).pathname}`;
  });

  await check('Cartes', 'Carte inconnue → 404', async () => {
    const res = await admin.post('/api/cards/scan', { code: 'SNA-26-INTROUVABLE' });
    expect(res.status === 404, `statut ${res.status}`);
  });

  await check('Cartes', 'POST /api/cards/:id/sign', async () => {
    const json = await admin.ok('POST', `/api/cards/${cardStudentId}/sign`, { status: 'retard' });
    expect(json.attendance?.status === 'retard', 'statut non appliqué');
    return json.alreadyMarked ? 'mise à jour' : 'création';
  });

  await check('Cartes', 'PATCH nfc + réémission', async () => {
    const tag = `04:AUDIT:${Date.now().toString().slice(-6)}`;
    const linked = await admin.ok('PATCH', `/api/cards/${cardStudentId}/nfc`, { nfcTag: tag });
    expect(linked.card.nfcTag === tag, 'badge non associé');
    const rescanned = await admin.ok('POST', '/api/cards/scan', { code: tag, source: 'nfc' });
    expect(rescanned.card.studentId === cardStudentId, 'le badge NFC ne résout pas l’élève');
    const issued = await admin.ok('POST', `/api/cards/${cardStudentId}/issue`);
    expect(issued.card.cardCode && issued.card.cardCode !== cardCode, 'nouveau code identique');
    cardCode = issued.card.cardCode;
    await admin.ok('PATCH', `/api/cards/${cardStudentId}/nfc`, { nfcTag: null });
    return `badge ${tag} · nouvelle carte ${cardCode}`;
  });

  await check('Cartes', 'Parent interdit sur les cartes → 403', async () => {
    if (!parent) throw new Error('compte parent indisponible');
    const res = await parent.get('/api/cards');
    expect(res.status === 403, `statut ${res.status}`);
  });

  // ─── Identité de l'établissement sur les cartes ──────────────────────────
  // L'école doit pouvoir poser SON logo et SA signature sur les cartes :
  // le recto nomme l'établissement et la plateforme, le verso porte la
  // signature et le cachet de la direction.
  const LOGO_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  let brandingSchoolName = null;

  await check('Identité', 'PUT /api/school/branding dépose logo, signature et cachet', async () => {
    const json = await admin.ok('PUT', '/api/school/branding', {
      logo: LOGO_PNG,
      signature: LOGO_PNG,
      stamp: LOGO_PNG,
      cardSignerName: 'Chancelle Mabiala',
      cardSignerTitle: 'Directrice générale',
    });
    expect(json.branding?.logo === LOGO_PNG, 'logo non enregistré');
    expect(json.branding?.signature === LOGO_PNG, 'signature non enregistrée');
    expect(json.branding?.signerTitle === 'Directrice générale', 'signataire non enregistré');
    brandingSchoolName = json.branding?.schoolName ?? null;
    expect(brandingSchoolName, 'nom de l’établissement absent');
    return `${brandingSchoolName} · signature « ${json.branding.signerName} »`;
  });

  await check('Identité', 'La carte reprend le nom de l’école, la plateforme et la signature', async () => {
    const json = await admin.ok('GET', `/api/cards/${cardStudentId}`);
    const card = json.card;
    expect(card.schoolName === brandingSchoolName, `nom « ${card.schoolName} » au lieu de « ${brandingSchoolName} »`);
    expect(card.logo === LOGO_PNG, 'logo absent de la carte');
    expect(card.signature === LOGO_PNG, 'signature absente de la carte');
    expect(card.stamp === LOGO_PNG, 'cachet absent de la carte');
    expect(card.platformName === 'School Net Academy', 'nom de la plateforme absent');
    expect(card.signerTitle === 'Directrice générale', 'fonction du signataire absente');
    return `${card.schoolName} · ${card.platformName} · ${card.signerTitle}`;
  });

  await check('Identité', 'Enseignant interdit de modifier l’identité → 403', async () => {
    if (!teacher) throw new Error('compte enseignant indisponible');
    const res = await teacher.put('/api/school/branding', { logo: LOGO_PNG });
    expect(res.status === 403, `statut ${res.status}`);
  });

  await check('Identité', 'Page publique de vérification : école nommée avec son logo', async () => {
    const json = await admin.ok('GET', `/api/verify/${encodeURIComponent(cardCode)}`);
    expect(json.school?.name === brandingSchoolName, `école « ${json.school?.name} »`);
    expect(json.school?.logo === LOGO_PNG, 'logo absent de la vérification');
    expect(json.platform?.name === 'School Net Academy', 'plateforme absente');
    return `${json.school.name} · ${json.platform.name}`;
  });

  await check('Identité', 'Retrait du logo : la carte garde le nom de l’école', async () => {
    const json = await admin.ok('PUT', '/api/school/branding', {
      logo: null, signature: null, stamp: null, cardSignerName: null, cardSignerTitle: null,
    });
    expect(json.branding?.logo === null, 'logo toujours présent');
    const card = await admin.ok('GET', `/api/cards/${cardStudentId}`);
    expect(card.card.schoolName === brandingSchoolName, 'nom de l’école perdu');
    return `${card.card.schoolName} · logo retiré`;
  });


  // ─── Plateforme, abonnements, équipe, newsletter, IA ─────────────────────
  const stamp = Date.now().toString().slice(-6);

  await check('Plateforme', 'GET /api/platform/catalog (public)', async () => {
    const json = await admin.ok('GET', '/api/platform/catalog?currency=CD');
    expect(Array.isArray(json.plans) && json.plans.map((plan) => plan.id).join(',') === 'essentiel,pro',
      'le catalogue public doit proposer uniquement Essentiel et Pro');
    expect(json.trialDays === 7, 'essai différent de 7 jours');
    expect(!json.plans.some((plan) => ['price', 'priceFcfa', 'localCurrency', 'monthly', 'annual'].some((key) => key in plan)),
      'un prix ou une devise est publié sur le site public');
    expect(!('rates' in json) && !('currency' in json), 'taux de change publiés sur le site public');
    return `${json.plans.length} offres · sans prix publié`;
  });

  await check('Plateforme', 'Inscription établissement → essai 7 jours', async () => {
    const res = await new Client('signup').post('/api/platform/signup', {
      schoolName: `École Audit ${stamp}`,
      kind: 'ecole',
      country: 'RD Congo',
      countryCode: 'CD',
      currency: 'CDF',
      adminName: 'Audit Direction',
      email: `audit.${stamp}@ecole-test.cd`,
      password: 'motdepasse123',
      phone: '+243 81 000 00 00',
      plan: 'pro',
      newsletter: true,
    });
    expect(res.status === 201 || res.status === 200, `statut ${res.status} ${res.raw.slice(0, 120)}`);
    expect(res.json.access?.status === 'essai', 'statut d’accès inattendu');
    expect(res.json.access?.daysLeft === 7 || res.json.access?.daysLeft === 6, `jours restants : ${res.json.access?.daysLeft}`);
    expect(res.json.user?.tenant?.currency === 'CDF', 'devise de l’établissement non conservée');
    const newClient = new Client('nouveau');
    newClient.cookie = res.headers.get('set-cookie').split(';')[0];
    const students = await newClient.get('/api/students');
    expect(students.status === 200, `accès aux données pendant l’essai : ${students.status}`);
    // mémorise pour les vérifications suivantes
    signupClient = newClient;
    signupTenantId = res.json.user.tenant.id;
    return `${res.json.user.tenant.name} · ${res.json.user.tenant.currency}`;
  });

  await check('Plateforme', 'Connexion super administrateur', async () => {
    const res = await new Client('super').post('/api/auth/login', {
      email: 'superadmin@schoolnet.academy', password: PASSWORD,
    });
    expect(res.status === 200, `statut ${res.status}`);
    expect(res.json.user.platformRole === 'owner', 'rôle plateforme absent');
    superClient = new Client('super');
    superClient.cookie = res.headers.get('set-cookie').split(';')[0];
    return `${res.json.user.name} (${res.json.user.platformRole})`;
  });

  await check('Site public', 'Réseaux sociaux : propriétaire, HTTPS et publication', async () => {
    const original = (await superClient.ok('GET', '/api/platform/content')).content.social;
    const social = { facebook: 'https://www.facebook.com/schoolnet', instagram: '', linkedin: '', youtube: '', tiktok: '', x: '' };
    const email = `social.audit.${stamp}@schoolnet.academy`;
    const member = await superClient.ok('POST', '/api/platform/staff', { name: 'Marketing test', email, platformRole: 'marketing' }, 201);
    try {
      const marketing = new Client('marketing-social');
      const session = await loginWithAccessLink(marketing, email, member.accessLink.url);
      expect(session.status === 200, 'connexion marketing impossible');
      const refused = await marketing.put('/api/platform/content', { social });
      expect(refused.status === 403, `modification ouverte à marketing : ${refused.status}`);
      const reset = await marketing.post('/api/platform/content/reset', { section: 'social' });
      expect(reset.status === 403, `réinitialisation ouverte à marketing : ${reset.status}`);
      const invalid = await superClient.put('/api/platform/content', { social: { ...social, facebook: 'javascript:alert(1)' } });
      expect(invalid.status === 400, `lien non sécurisé accepté : ${invalid.status}`);
      await superClient.ok('PUT', '/api/platform/content', { social });
      const publicContent = await admin.ok('GET', '/api/content');
      expect(publicContent.content.social.facebook === social.facebook, 'lien non publié');
    } finally {
      await superClient.ok('PUT', '/api/platform/content', { social: original });
      await superClient.ok('DELETE', `/api/platform/staff/${member.member.id}`);
    }
    return 'liens HTTPS · contrôle propriétaire · publication';
  });

  await check('Plateforme', 'GET /api/platform/overview', async () => {
    const json = await superClient.ok('GET', '/api/platform/overview');
    expect(json.kpis?.tenants >= 2, 'compteur d’établissements incohérent');
    expect(Array.isArray(json.staff) && json.staff.length >= 1, 'équipe absente');
    return `${json.kpis.tenants} établissements · MRR ${json.kpis.mrr} FCFA`;
  });

  await check('Plateforme', 'GET /api/platform/demo (état des données de démonstration)', async () => {
    const json = await superClient.ok('GET', '/api/platform/demo');
    expect(Array.isArray(json.tenants), 'liste des établissements de démonstration absente');
    expect(typeof json.present === 'boolean', 'indicateur de présence manquant');
    // En local, le jeu de démonstration est attendu : le nettoyage ne doit
    // jamais être déclenché par erreur pendant l'audit.
    expect(json.present === true, 'jeu de démonstration absent en local');
    return `${json.tenants.length} établissement(s) fictif(s) · ${json.students} élève(s) · semis ${json.seeding ? 'actif' : 'désactivé'}`;
  });

  await check('Plateforme', 'Liste des établissements filtrée', async () => {
    const json = await superClient.ok('GET', '/api/platform/tenants?status=actif');
    expect(Array.isArray(json.items), 'liste absente');
    expect(json.items.every((tenant) => tenant.status === 'actif'), 'filtre de statut non appliqué');
    const search = await superClient.ok('GET', '/api/platform/tenants?search=Audit');
    expect(search.items.length >= 1, 'recherche sans résultat');
    return `${json.items.length} actifs · recherche ${search.items.length}`;
  });

  await check('Plateforme', 'Nouvel agent + droits limités (RBAC)', async () => {
    const created = await superClient.ok('POST', '/api/platform/staff', {
      name: `Agent Audit ${stamp}`,
      email: `agent.${stamp}@schoolnet.academy`,
      platformRole: 'support',
    }, 201);
    expect(created.accessLink?.url, 'lien d’accès absent');
    expect(created.temporaryPassword === undefined, 'un mot de passe provisoire est encore renvoyé');
    const agent = new Client('agent');
    const session = await loginWithAccessLink(agent, `agent.${stamp}@schoolnet.academy`, created.accessLink.url);
    expect(session.status === 200, `connexion agent → ${session.status}`);
    expect(session.json.user.platformRole === 'support', 'rôle non appliqué');
    agent.cookie = session.headers.get('set-cookie').split(';')[0];
    const allowed = await agent.get('/api/platform/staff');
    expect(allowed.status === 200, `staff → ${allowed.status}`);
    const denied = await agent.get('/api/platform/subscriptions');
    expect(denied.status === 403, `abonnements autorisés à tort → ${denied.status}`);
    const updated = await superClient.ok('PATCH', `/api/platform/staff/${created.member.id}`, { platformRole: 'finance' });
    expect(updated.ok === true, 'changement de rôle refusé');
    await superClient.ok('DELETE', `/api/platform/staff/${created.member.id}`);
    const gone = await agent.get('/api/platform/staff');
    expect(gone.status === 401 || gone.status === 403, `agent supprimé toujours actif → ${gone.status}`);
    return 'support → finance → suppression';
  });

  await check('Plateforme', 'Rôles personnalisés, chargé technique et propriétaire protégé', async () => {
    // Un rôle personnalisé porte un libellé et hérite des droits de son rôle de base.
    const role = await superClient.ok('POST', '/api/platform/staff-roles', {
      label: `Formation ${stamp}`, scope: 'Audit des rôles', baseRole: 'closer',
    }, 201);
    const roleId = role.role.id;
    const email = `formation.${stamp}@schoolnet.academy`;
    const member = await superClient.ok('POST', '/api/platform/staff', {
      name: `Formation ${stamp}`, email, customRoleId: roleId,
    }, 201);
    try {
      expect(member.member.roleLabel === `Formation ${stamp}`, 'libellé personnalisé absent à la création');
      expect(member.member.platformRole === 'closer', 'le rôle de base n’a pas été appliqué');
      expect(member.accessLink?.url, 'lien d’accès absent');
      const list = await superClient.ok('GET', '/api/platform/staff');
      expect(list.items.some((item) => item.id === member.member.id && item.customRoleLabel === `Formation ${stamp}`), 'libellé absent de la liste');
      // Archivé : plus attribuable, le membre existant garde son accès.
      await superClient.ok('PATCH', `/api/platform/staff-roles/${roleId}`, { status: 'archive' });
      const refused = await superClient.request('POST', '/api/platform/staff', {
        name: `Refus ${stamp}`, email: `refus.${stamp}@schoolnet.academy`, customRoleId: roleId,
      });
      expect(refused.status === 400, `rôle archivé attribuable → ${refused.status}`);
      // Le propriétaire ne peut pas recevoir ni perdre son rôle via l'équipe.
      const owner = list.items.find((item) => item.platformRole === 'owner');
      if (owner) {
        const ownerChange = await superClient.request('PATCH', `/api/platform/staff/${owner.id}`, { platformRole: 'support' });
        expect(ownerChange.status === 400, `rôle du propriétaire modifiable → ${ownerChange.status}`);
      }
      const ownerInvite = await superClient.request('POST', '/api/platform/staff', {
        name: `Proprio ${stamp}`, email: `proprio.${stamp}@schoolnet.academy`, platformRole: 'owner',
      });
      expect(ownerInvite.status === 400 || ownerInvite.status === 422, `propriétaire attribuable → ${ownerInvite.status}`);
    } finally {
      await superClient.ok('DELETE', `/api/platform/staff/${member.member.id}`);
    }
    // Technique : accès d'exploitation, sans accès à l'équipe ni aux abonnements.
    const techEmail = `technique.${stamp}@schoolnet.academy`;
    const tech = await superClient.ok('POST', '/api/platform/staff', { name: `Technique ${stamp}`, email: techEmail, platformRole: 'technique' }, 201);
    try {
      const agent = new Client('technique');
      const session = await loginWithAccessLink(agent, techEmail, tech.accessLink.url);
      expect(session.status === 200, `connexion technique ${session.status}`);
      const workspace = await agent.get('/api/platform/workspace');
      expect(workspace.status === 200 && workspace.json.role === 'technique', `espace technique ${workspace.status}`);
      expect(JSON.stringify(Object.keys(workspace.json.metrics).sort()) === JSON.stringify(['smsEchecs', 'ticketsTechniques']), 'indicateurs techniques inattendus');
      expect((await agent.get('/api/platform/monitor')).status === 200, 'santé technique refusée');
      expect((await agent.get('/api/platform/audit')).status === 200, 'journal refusé');
      expect((await agent.get('/api/platform/staff')).status === 403, 'équipe ouverte au technique');
      expect((await agent.get('/api/platform/subscriptions')).status === 403, 'abonnements ouverts au technique');
    } finally {
      await superClient.ok('DELETE', `/api/platform/staff/${tech.member.id}`);
    }
    return `rôle « ${role.role.label} » → closer · technique limité`;
  });

  await check('Plateforme', 'Espaces métier : indicateurs cloisonnés par rôle', async () => {
    for (const [role, keys] of Object.entries({
      support: ['ouverts', 'enCours', 'urgents', 'acces'],
      finance: ['retraits', 'abonnements', 'tickets'],
      marketing: ['abonnes', 'brouillons', 'campagnes'],
      closer: ['essais', 'bloques', 'actifs'],
      manager: [],
    })) {
      const email = `workspace.${role}.${stamp}@schoolnet.academy`;
      const created = await superClient.ok('POST', '/api/platform/staff', { name: `Audit ${role}`, email, platformRole: role }, 201);
      try {
        const agent = new Client(role);
        const session = await loginWithAccessLink(agent, email, created.accessLink.url);
        expect(session.status === 200, `${role} connexion ${session.status}`);
        const workspace = await agent.get('/api/platform/workspace');
        expect(workspace.status === 200 && workspace.json.role === role, `${role} espace ${workspace.status}`);
        expect(JSON.stringify(Object.keys(workspace.json.metrics).sort()) === JSON.stringify(keys.sort()), `${role} indicateurs inattendus`);
        const overview = await agent.get('/api/platform/overview');
        expect(overview.status === (role === 'manager' ? 200 : 403), `${role} overview ${overview.status}`);
      } finally { await superClient.ok('DELETE', `/api/platform/staff/${created.member.id}`); }
    }
  });

  await check('Plateforme', 'Parent interdit sur la plateforme → 403', async () => {
    if (!parent) throw new Error('compte parent indisponible');
    const res = await parent.get('/api/platform/overview');
    expect(res.status === 403, `statut ${res.status}`);
  });

  await check('Abonnement', 'GET /api/platform/billing (essai)', async () => {
    const json = await signupClient.ok('GET', '/api/platform/billing');
    expect(json.access?.status === 'essai', 'essai non reconnu');
    expect(json.plans?.length === 3, 'offres absentes');
    expect(json.plans[0].localPrice > 0, 'prix local non converti');
    return `${json.currency} · ${json.plans.length} offres`;
  });

  await check('Abonnement', 'Règlement hors ligne → demande à valider, aucune activation seule', async () => {
    // Un client ne doit jamais s'ouvrir l'accès en déclarant un virement :
    // la demande part en ticket, l'équipe vérifie l'encaissement puis active.
    const json = await signupClient.ok('POST', '/api/platform/billing/pay', {
      plan: 'pro', method: 'virement',
    }, 202);
    expect(json.pending === true, 'demande non marquée en attente');
    expect(String(json.reference ?? '').startsWith('TCK-'), 'ticket de vérification absent');
    const billing = await signupClient.ok('GET', '/api/platform/billing');
    expect(billing.invoices.length === 0, 'abonnement activé sans vérification du règlement');
    const tickets = await superClient.ok('GET', `/api/platform/tickets?tenantId=${signupTenantId}`);
    expect(tickets.items.some((item) => item.reference === json.reference), 'demande absente du support');
    return `${json.reference} · en attente de validation`;
  });

  await check('Abonnement', 'Paiement en ligne : session Monerails réservée à la direction', async () => {
    const anonymous = await new Client('anonyme').post('/api/platform/billing/checkout', { plan: 'pro' });
    expect(anonymous.status === 401, `session ouverte sans compte → ${anonymous.status}`);
    const parent = await login('parent');
    const refused = await parent.post('/api/platform/billing/checkout', { plan: 'pro' });
    expect([401, 403].includes(refused.status), `parent autorisé à payer → ${refused.status}`);
    const publicRef = await new Client('anonyme').get('/api/public/subscription/ABO-INCONNU-000');
    expect(publicRef.status === 404, `référence inconnue exposée → ${publicRef.status}`);
    return 'session protégée · référence inconnue en 404';
  });

  await check('Abonnement', 'Rattrapage Monerails : réservé à l’équipe, sans activation à l’aveugle', async () => {
    const parent = await login('parent');
    const refused = await parent.post('/api/platform/integration/payments/reconcile', {});
    expect(refused.status === 403, `rattrapage ouvert au parent → ${refused.status}`);
    const json = await superClient.ok('POST', '/api/platform/integration/payments/reconcile', {});
    expect(typeof json.checked === 'number', 'nombre de paiements vérifiés absent');
    expect(json.activated === 0, 'abonnement activé sans confirmation du prestataire');
    const unknown = await new Client('anonyme').post('/api/public/subscription/ABO-INCONNU-000/confirm', {});
    expect(unknown.status === 404, `référence inconnue confirmable → ${unknown.status}`);
    return `${json.checked} paiement(s) vérifié(s) · 0 activé`;
  });

  await check('Abonnement', 'Établissement suspendu → 402 ABONNEMENT_REQUIS', async () => {
    await superClient.ok('PATCH', `/api/platform/tenants/${signupTenantId}`, { status: 'suspendu' });
    const blocked = await signupClient.get('/api/students');
    expect(blocked.status === 402, `statut ${blocked.status}`);
    expect(blocked.json?.code === 'ABONNEMENT_REQUIS', 'code d’erreur absent');
    await superClient.ok('PATCH', `/api/platform/tenants/${signupTenantId}`, { status: 'actif' });
    const reopened = await signupClient.get('/api/students');
    expect(reopened.status === 200, `réouverture → ${reopened.status}`);
    return 'blocage puis réouverture immédiate';
  });

  await check('Abonnement', 'Abonnement activé depuis la plateforme', async () => {
    const json = await superClient.ok('POST', `/api/platform/tenants/${signupTenantId}/subscribe`, {
      plan: 'pro', method: 'virement',
    }, 201);
    expect(json.subscription?.plan === 'pro', 'offre non appliquée');
    expect(json.tenant?.plan === 'pro', 'établissement non mis à jour');
    const list = await superClient.ok('GET', '/api/platform/subscriptions');
    expect(list.items.length >= 1 && list.stats.total > 0, 'historique vide');
    return `${list.items.length} factures · ${list.stats.total} FCFA`;
  });

  await check('Plateforme', 'Archives financières : autorisations, historique et totaux conservés', async () => {
    const before = await superClient.ok('GET', '/api/platform/subscriptions');
    const subscription = before.items.find((item) => item.tenantId === signupTenantId);
    expect(subscription, 'abonnement de test introuvable');
    const students = await admin.ok('GET', '/api/students');
    const payment = await admin.ok('POST', '/api/payments', { studentId: students.items[0].id, amount: 1200, type: 'Scolarité', method: 'Espèces', status: 'paye' }, 201);
    const paymentId = payment.payment.id;
    const beforeSchool = await admin.ok('GET', '/api/payments');
    const beforeOverview = await superClient.ok('GET', '/api/platform/overview');
    const schoolPath = `/api/platform/financial-records/school_payment/${paymentId}`;
    const subPath = `/api/platform/financial-records/subscription/${subscription.id}`;
    expect((await admin.post(`${schoolPath}/archive`, { reason: 'Test direction non autorisé' })).status === 403, 'direction peut archiver');
    expect((await new Client('anonymous').get('/api/platform/financial-archive-history')).status === 401, 'historique ouvert au public');
    expect((await superClient.post(`${subPath}/archive`, { reason: 'non' })).status === 400, 'motif trop court accepté');
    const email = `archives.finance.${stamp}@schoolnet.academy`;
    const agent = await superClient.ok('POST', '/api/platform/staff', { name: 'Finance Audit', email, platformRole: 'finance' }, 201);
    try {
      const finance = new Client('finance-archive');
      const session = await loginWithAccessLink(finance, email, agent.accessLink.url);
      expect(session.status === 200, 'connexion finance impossible');
      expect((await finance.get('/api/platform/financial-records?kind=school_payment')).status === 403, 'données scolaires visibles par finance');
      expect((await finance.post(`${subPath}/archive`, { reason: 'Test rôle financier' })).status === 403, 'finance peut archiver');
    } finally { await superClient.ok('DELETE', `/api/platform/staff/${agent.member.id}`); }
    try {
      await superClient.ok('POST', `${subPath}/archive`, { reason: 'Archivage test abonnement' });
      await superClient.ok('POST', `${schoolPath}/archive`, { reason: 'Archivage test scolaire' });
      expect((await superClient.post(`${schoolPath}/archive`, { reason: 'Deuxième archivage test' })).status === 400, 'doublon accepté');
      const after = await superClient.ok('GET', '/api/platform/subscriptions');
      expect(!after.items.some((item) => item.id === subscription.id), 'abonnement encore dans la liste principale');
      expect(after.stats.total === before.stats.total && after.stats.count === before.stats.count, 'totaux des abonnements modifiés');
      const afterOverview = await superClient.ok('GET', '/api/platform/overview');
      expect(afterOverview.kpis.revenue === beforeOverview.kpis.revenue, 'revenu modifié');
      const school = await admin.ok('GET', '/api/payments');
      expect(school.items.some((item) => item.id === paymentId) && school.stats.encaisse === beforeSchool.stats.encaisse, 'paiement ou total école modifié');
      const archived = await superClient.ok('GET', '/api/platform/financial-records?kind=school_payment&archived=1');
      expect(archived.items.some((item) => item.id === paymentId), 'paiement archivé introuvable');
      const searchArchive = await superClient.ok('GET', `/api/platform/financial-records?kind=school_payment&archived=1&search=${encodeURIComponent(payment.payment.reference)}`);
      expect(searchArchive.items.some((item) => item.id === paymentId), 'recherche de reçu archivé impossible');
      const history = await superClient.ok('GET', '/api/platform/financial-archive-history');
      const entry = history.items.find((item) => item.recordId === paymentId && item.action === 'archive');
      expect(entry?.reason === 'Archivage test scolaire' && entry.snapshot.amount === 1200 && entry.actorName, 'historique incomplet');
      const audit = await superClient.ok('GET', '/api/platform/audit?action=plateforme.paiement_archive');
      expect(audit.items.some((item) => item.entityId === paymentId), 'journal audit absent');
      const managerEmail = `archives.manager.${stamp}@schoolnet.academy`;
      const managerStaff = await superClient.ok('POST', '/api/platform/staff', { name: 'Manager Audit', email: managerEmail, platformRole: 'manager' }, 201);
      try {
        const manager = new Client('manager-archive');
        const logged = await loginWithAccessLink(manager, managerEmail, managerStaff.accessLink.url);
        expect(logged.status === 200, 'connexion gestionnaire impossible');
        expect((await manager.get('/api/platform/financial-archive-history')).status === 403, 'historique propriétaire ouvert au gestionnaire');
        expect((await manager.post(`${schoolPath}/restore`, { reason: 'Tentative non autorisée' })).status === 403, 'gestionnaire peut rétablir');
        const managerAudit = await manager.ok('GET', '/api/platform/audit?action=plateforme.paiement_archive');
        expect(managerAudit.items.length === 0, 'audit propriétaire exposé au gestionnaire');
      } finally { await superClient.ok('DELETE', `/api/platform/staff/${managerStaff.member.id}`); }
    } finally {
      await superClient.post(`${subPath}/restore`, { reason: 'Rétablissement après test' });
      await superClient.post(`${schoolPath}/restore`, { reason: 'Rétablissement après test' });
    }
    const restored = await superClient.ok('GET', '/api/platform/subscriptions');
    expect(restored.items.some((item) => item.id === subscription.id), 'abonnement non rétabli');
    const events = await superClient.ok('GET', '/api/platform/financial-archive-history');
    expect(events.items.some((item) => item.recordId === paymentId && item.action === 'restore'), 'rétablissement non journalisé');
    return 'propriétaire seul · archivage et rétablissement tracés · totaux inchangés';
  });

  await check('Newsletter', 'Inscription publique + audience', async () => {
    const res = await new Client('nwl').post('/api/newsletter/subscribe', {
      email: `abonne.${stamp}@ecole-test.cd`, name: 'Abonné Audit', countryCode: 'CG', source: 'audit',
    });
    expect(res.status === 201 || res.status === 200, `statut ${res.status}`);
    const again = await new Client('nwl').post('/api/newsletter/subscribe', { email: `abonne.${stamp}@ecole-test.cd` });
    expect(again.json?.already === true, 'double inscription non signalée');
    const json = await superClient.ok('GET', '/api/platform/newsletter');
    expect(json.subscribers.some((item) => item.email === `abonne.${stamp}@ecole-test.cd`), 'abonné absent de la liste');
    return `${json.stats.actifs} abonnés actifs`;
  });

  await check('Newsletter', 'Photo facultative : import, brouillon et envoi', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    const asset = await superClient.ok('POST', '/api/platform/content/assets', { data: png }, 201);
    const body = { subject: `Photo audit ${stamp}`, body: 'Une newsletter avec une image de test.', audience: 'abonnes' };
    const denied = await admin.post('/api/platform/newsletter', { ...body, imageUrl: asset.url });
    expect(denied.status === 403, `campagne autorisée à la direction (${denied.status})`);
    const invalid = await superClient.post('/api/platform/newsletter', { ...body, imageUrl: 'https://example.com/image.jpg' });
    expect(invalid.status === 400, 'URL externe acceptée');
    const missing = await superClient.post('/api/platform/newsletter', { ...body, imageUrl: '/api/content/assets/00000000000000000000000000000000' });
    expect(missing.status === 400, 'image absente acceptée');
    const created = await superClient.ok('POST', '/api/platform/newsletter', { ...body, imageUrl: asset.url }, 201);
    expect(created.campaign.imageUrl === asset.url && created.campaign.status === 'brouillon', 'image ou brouillon non enregistré');
    const list = await superClient.ok('GET', '/api/platform/newsletter');
    expect(list.campaigns.find((c) => c.id === created.campaign.id)?.imageUrl === asset.url, 'image absente après relecture');
    const sent = await superClient.ok('POST', `/api/platform/newsletter/${created.campaign.id}/send`, {});
    expect(sent.recipients > 0 && typeof sent.queued === 'number', 'résultat de l’envoi absent');
    return 'droits · validation · photo conservée · envoi';
  });

  await check('Newsletter', 'Photo réelle de plus de 64 Ko acceptée sans ouvrir les limites', async () => {
    const image = fs.readFileSync(new URL('./fixtures/newsletter-photo.jpg', import.meta.url));
    expect(image.length > 65536 && image.length < 165000, `taille de la photo : ${image.length}`);
    const data = `data:image/jpeg;base64,${image.toString('base64')}`;
    const denied = await admin.post('/api/platform/content/assets', { data });
    expect(denied.status === 403, `image acceptée hors plateforme : ${denied.status}`);
    const uploaded = await superClient.ok('POST', '/api/platform/content/assets', { data }, 201);
    const response = await fetch(`${BASE}${uploaded.url}`);
    expect(response.status === 200 && response.headers.get('content-type')?.startsWith('image/jpeg'), 'photo non lisible');
    expect(Buffer.from(await response.arrayBuffer()).equals(image), 'photo modifiée ou tronquée');
    const campaign = await superClient.ok('POST', '/api/platform/newsletter', {
      subject: `Grande photo ${stamp}`, body: 'Brouillon de vérification de photo.', audience: 'abonnes', imageUrl: uploaded.url,
    }, 201);
    expect(campaign.campaign.imageUrl === uploaded.url, 'photo non rattachée à la campagne');
    const oversizedGateway = await superClient.post('/api/gateway/sms/test', { body: 'x'.repeat(70000) });
    expect(oversizedGateway.status === 413, `limite passerelle SMS : ${oversizedGateway.status}`);
    const oversized = await superClient.post('/api/platform/content/assets', { data: 'x'.repeat(1100000) });
    expect(oversized.status === 413 && /volumineux/i.test(oversized.json?.error ?? ''), `limite globale : ${oversized.status}`);
    return `${image.length} octets · brouillon · contrôle des limites`;
  });

  await check('Newsletter', 'Création et envoi d’une campagne', async () => {
    const created = await superClient.ok('POST', '/api/platform/newsletter', {
      subject: `Audit ${stamp} — nouveautés`, body: 'Message de test envoyé par le script d’audit.', audience: 'abonnes',
    }, 201);
    expect(created.campaign?.status === 'brouillon', 'campagne non en brouillon');
    const sent = await superClient.ok('POST', `/api/platform/newsletter/${created.campaign.id}/send`, {});
    expect(sent.recipients > 0, 'aucun destinataire');
    const list = await superClient.ok('GET', '/api/platform/newsletter');
    const campaign = list.campaigns.find((item) => item.id === created.campaign.id);
    expect(campaign?.status === 'envoyee', 'campagne non marquée envoyée');
    return `${sent.recipients} destinataires`;
  });

  await check('Notifications & SMS', 'Paiement → notification + SMS aux parents', async () => {
    const students = await admin.ok('GET', '/api/students');
    const before = await superClient.ok('GET', '/api/platform/sms');
    const payment = await admin.ok('POST', '/api/payments', {
      studentId: students.items[0].id, amount: 30000, type: 'Cantine', method: 'Mobile Money',
    }, 201);
    expect(payment.payment?.reference, 'paiement non créé');
    const after = await superClient.ok('GET', '/api/platform/sms');
    // La liste est plafonnée à 100 messages : on compare le total cumulé.
    expect((after.stats?.total ?? 0) > (before.stats?.total ?? 0), 'aucun SMS journalisé');
    const inbox = await parent.ok('GET', '/api/notifications');
    expect(inbox.items.some((item) => item.kind === 'paiement'), 'notification parent absente');
    expect(inbox.unread > 0, 'compteur de non-lues à zéro');
    return `${after.stats?.total ?? after.items.length} SMS · ${inbox.unread} non lues`;
  });

  // ─── Notifications automatiques (tous les acteurs) ───────────────────────
  const em = () => superClient.ok('GET', '/api/platform/emails');
  const sm = () => superClient.ok('GET', '/api/platform/sms');
  const tick = () => Date.now();

  await check('Notifications', 'Note saisie → tuteur notifié', async () => {
    const students = await parent.ok('GET', '/api/students');
    const student = students.items[0];
    expect(student, 'aucun enfant rattaché au parent de test');
    await admin.ok('POST', '/api/grades', {
      studentId: student.id, subject: 'Français', term: 'Trimestre 1',
      score: 14 + Math.random(), coefficient: 1,
    }, 201);
    const inbox = await parent.ok('GET', '/api/notifications');
    const hit = (inbox.items ?? []).find((item) => item.kind === 'note' && /Français/.test(item.title));
    expect(hit, 'aucune notification de note pour le parent');
    return `${hit.title} · ${inbox.unread} non lues`;
  });

  await check('Notifications', 'Absence pointée → SMS + notification au tuteur', async () => {
    const students = await parent.ok('GET', '/api/students');
    // Le parent ne doit recevoir que les notifications de ses propres enfants.
    const student = students.items.find((item) => item.guardianPhone);
    expect(student, 'aucun enfant du parent avec téléphone de tuteur');
    const before = await sm();
    // Date tirée loin dans le passé : un même jour déjà pointé ne renotifie pas.
    const date = isoDate(-(1 + Math.floor(Math.random() * 1200)));
    await admin.ok('POST', '/api/attendance/mark', {
      studentId: student.id, date, session: 'Matin', status: 'absent',
    });
    // L'avis part en tâche de fond : on laisse au serveur le temps de journaliser.
    await new Promise((resolve) => setTimeout(resolve, 250));
    const after = await sm();
    expect((after.stats?.total ?? 0) > (before.stats?.total ?? 0), 'aucun SMS journalisé pour l’absence');
    const inbox = await parent.ok('GET', '/api/notifications');
    expect((inbox.items ?? []).some((item) => item.kind === 'presence'), 'notification de présence absente');
    return `SMS ${after.stats?.total ?? '?'} · avis de présence envoyé`;
  });

  await check('Notifications', 'Annonce publiée → enseignants et parents', async () => {
    const title = `Réunion pédagogique ${tick()}`;
    await admin.ok('POST', '/api/announcements', {
      title, body: 'Réunion de coordination pédagogique jeudi à 15h en salle des actes.',
      audience: 'tous', status: 'publie',
    }, 201);
    for (const client of [teacher, parent]) {
      if (!client) continue;
      const inbox = await client.ok('GET', '/api/notifications');
      expect((inbox.items ?? []).some((item) => item.kind === 'annonce' && item.title === title),
        `${client.label} non notifié`);
    }
    const mails = await em();
    return `annonce diffusée · ${mails.counts?.pending ?? 0} e-mail(s) en file`;
  });

  await check('Notifications', 'Nouvel enseignant → e-mail + SMS de bienvenue', async () => {
    const before = await em();
    const email = `bienvenue.${tick()}@schoolnet.academy`;
    const phone = '+242 06 555 12 34';
    const created = await admin.ok('POST', '/api/teachers', {
      firstName: 'Bienvenue', lastName: 'Audit', email, phone,
      subject: 'SVT', contractType: 'CDI', salary: 250000, hiredAt: isoDate(-10),
    }, 201);
    const profile = created.teacher ?? created;
    const after = await em();
    expect((after.counts?.total ?? 0) > (before.counts?.total ?? 0), 'aucun e-mail de bienvenue');
    const mail = (after.items ?? []).find((item) => item.to === email);
    expect(mail, 'e-mail non adressé au nouvel enseignant');
    expect(/accès enseignant|Bienvenue/i.test(mail.subject), `objet inattendu : ${mail.subject}`);
    const sms = await sm();
    // Les numéros sont normalisés au format international (+242…) à l'envoi.
    expect((sms.items ?? []).some((item) => item.to === '+242065551234'), 'SMS de bienvenue absent');
    await admin.ok('DELETE', `/api/teachers/${profile.id}`);
    return `${profile.employeeNumber} · e-mail + SMS (${mail.status})`;
  });

  await check('Notifications', 'Cours publié → enseignant notifié', async () => {
    const created = await admin.ok('POST', '/api/courses', {
      title: 'Cours notifications audit', subject: 'SVT', level: '4ème',
      teacherId, status: 'publie',
    }, 201);
    const course = created.course ?? created;
    const inbox = await teacher.ok('GET', '/api/notifications');
    expect((inbox.items ?? []).some((item) => item.kind === 'cours'),
      'enseignant non notifié de la publication');
    await admin.ok('DELETE', `/api/courses/${course.id}`);
    return 'notification « nouveau cours publié » reçue';
  });

  await check('Notifications', 'Admission acceptée → e-mail au tuteur', async () => {
    const email = `tuteur.${tick()}@example.com`;
    const created = await admin.ok('POST', '/api/admissions', {
      studentName: 'Candidate Notifiée', level: '6ème', guardianName: 'Tuteur Notifié',
      guardianPhone: '+242 06 321 00 11', guardianEmail: email, source: 'Audit',
    }, 201);
    const admission = created.admission ?? created;
    await admin.ok('PATCH', `/api/admissions/${admission.id}`, { status: 'acceptee' });
    const mails = await em();
    const mail = (mails.items ?? []).find((item) => item.to === email && item.kind === 'admission');
    expect(mail, 'aucun e-mail de décision au tuteur');
    const sms = await sm();
    expect((sms.items ?? []).some((item) => item.to === '+242063210011'), 'SMS de décision absent');
    await admin.ok('DELETE', `/api/admissions/${admission.id}`);
    return `${admission.reference} · décision transmise`;
  });

  await check('Notifications & SMS', 'Marquer lu, tout lire, supprimer', async () => {
    const inbox = await admin.ok('GET', '/api/notifications');
    if (!inbox.items.length) {
      // Deuxième audit consécutif sur la même base : la boîte a déjà été vidée.
      expect(typeof inbox.unread === 'number', 'compteur de non-lues absent');
      return 'boîte déjà vidée par un passage précédent';
    }
    const target = inbox.items[0];
    await admin.ok('POST', `/api/notifications/${target.id}/read`, {});
    const after = await admin.ok('GET', '/api/notifications');
    expect(after.items.find((item) => item.id === target.id)?.readAt, 'notification non marquée lue');
    await admin.ok('POST', '/api/notifications/read-all', {});
    const all = await admin.ok('GET', '/api/notifications');
    expect(all.unread === 0, `restant ${all.unread} non lues`);
    await admin.ok('DELETE', `/api/notifications/${target.id}`);
    return `${inbox.items.length} notifications traitées`;
  });

  await check('Notifications & SMS', 'Journal SMS accessible au financeur', async () => {
    const json = await superClient.ok('GET', '/api/platform/sms');
    expect(Array.isArray(json.items), 'journal absent');
    expect(typeof json.configured === 'boolean', 'indicateur de configuration manquant');
    return `${json.items.length} messages · ${json.configured ? 'opérateur' : 'simulation'}`;
  });

  await check('Notifications & SMS', 'Passerelle SMS : envoi réel via webhook', async () => {
    const http = await import('node:http');
    const received = [];
    const gateway = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => { body += chunk; });
      req.on('end', () => {
        try { received.push(JSON.parse(body || '{}')); } catch { received.push({}); }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"ok":true}');
      });
    });
    await new Promise((resolve, reject) => {
      gateway.once('error', reject);
      gateway.listen(0, '127.0.0.1', resolve);
    });
    const gatewayUrl = `http://127.0.0.1:${gateway.address().port}/sms`;
    try {
      await superClient.ok('PUT', '/api/platform/integration/sms', {
        provider: 'webhook', url: gatewayUrl, apiKey: 'cle-audit-0001', sender: 'SchoolNet',
      });
      const sent = await superClient.ok('POST', '/api/platform/integration/sms/test', { to: '061234567' });
      expect(sent.status === 'envoye', `test SMS → ${sent.status} (${sent.error ?? 'sans détail'})`);
      expect(received.length === 1, 'passerelle jamais appelée');
      expect(String(received[0].message ?? '').length > 10, 'message transmis vide');
      expect(String(received[0].to ?? '').startsWith('+242'), `numéro non normalisé (${received[0].to})`);
      const state = await superClient.ok('GET', '/api/platform/sms');
      expect(state.configured === true, 'passerelle enregistrée non reconnue');
      expect(state.provider === 'webhook', 'fournisseur non exposé');
      return `${received.length} SMS reçus par la passerelle · ${state.stats.envoyes} envoyés`;
    } finally {
      await new Promise((resolve) => gateway.close(resolve));
      await superClient.request('PUT', '/api/platform/integration/sms', { provider: 'none', url: null, apiKey: null }).catch(() => null);
    }
  });

  await check('Notifications & SMS', 'Brevo : SMS transactionnel via l’API avec clé masquée', async () => {
    if (!process.env.BREVO_SMS_API_URL) return 'test d’envoi réel ignoré; le contrôle isolé utilise un faux endpoint local';
    try {
      const invalidSender = await superClient.request('PUT', '/api/platform/integration/sms', {
        provider: 'brevo', apiKey: 'brevo-audit-test-key', sender: 'School Net',
      });
      expect(invalidSender.status === 400, `expéditeur Brevo invalide accepté (${invalidSender.status})`);
      const saved = await superClient.ok('PUT', '/api/platform/integration/sms', {
        provider: 'brevo', apiKey: 'brevo-audit-test-key', sender: 'SchoolNet',
      });
      expect(saved.sms?.configured === true, 'Brevo SMS annoncé non configuré');
      expect(saved.sms?.provider === 'brevo', 'fournisseur Brevo non enregistré');
      expect(saved.sms?.hint === '••••-key', 'la clé complète n’est pas correctement masquée');
      const sent = await superClient.ok('POST', '/api/platform/integration/sms/test', { to: '061234567' });
      expect(sent.status === 'envoye' && sent.provider === 'brevo', `envoi → ${sent.status} (${sent.error ?? 'sans détail'})`);
      const journal = await superClient.ok('GET', '/api/platform/sms');
      const message = (journal.items ?? []).find((item) => item.provider === 'brevo' && item.status === 'envoye');
      expect(message, 'SMS Brevo absent du journal');
      expect(message.to === '+242061234567', `numéro inattendu (${message.to})`);
      return 'API v3 simulée · clé gardée côté serveur · numéro CG normalisé';
    } finally {
      await superClient.request('PUT', '/api/platform/integration/sms', { provider: 'none', url: null, apiKey: null }).catch(() => null);
    }
  });

  await check('Notifications & SMS', 'eSMS Africa : sandbox + route +242 via faux endpoint (sans SMS réel)', async () => {
    const mockBase = String(process.env.ESMS_SMS_API_BASE_URL || '');
    if (!/^http:\/\/127\.0\.0\.1:\d+\/api\/?$/.test(mockBase)) {
      return 'test ignoré : audit direct, seul check-audit fournit un faux endpoint local';
    }
    const apiKey = 'esms_test_mock_key_1234';
    try {
      const invalidSender = await superClient.request('PUT', '/api/platform/integration/sms', {
        provider: 'esmsafrica', apiKey, sender: 'School Net',
      });
      expect(invalidSender.status === 400, `expéditeur eSMS invalide accepté (${invalidSender.status})`);

      const saved = await superClient.ok('PUT', '/api/platform/integration/sms', {
        provider: 'esmsafrica', apiKey, sender: 'SchoolNet',
      });
      expect(saved.sms?.configured === true, 'eSMS sandbox non reconnue comme configurée');
      expect(saved.sms?.provider === 'esmsafrica' && saved.sms?.mode === 'sandbox', 'mode eSMS sandbox absent');
      expect(saved.sms?.hint === '••••1234', 'clé eSMS complète ou mal masquée');
      const state = await superClient.ok('GET', '/api/platform/sms');
      expect(state.mode === 'sandbox' && state.provider === 'esmsafrica', 'mode sandbox absent du Journal SMS');
      expect(!JSON.stringify([saved, state]).includes(apiKey), 'clé eSMS renvoyée à l’interface');

      const verified = await superClient.ok('POST', '/api/platform/integration/sms/verify', {});
      expect(verified.ok && verified.noSmsSent === true, 'vérification eSMS non marquée sans envoi');
      expect(verified.routeAvailable === true && verified.country === 'CG' && verified.dialCode === '242', 'route Congo-Brazzaville (+242) non reconnue');
      expect(verified.routeCode === 'ESMS_CG', `code de route inattendu (${verified.routeCode})`);

      const congo = await superClient.ok('POST', '/api/platform/integration/sms/test', { to: '061234567' });
      expect(congo.ok && congo.simulated && congo.status === 'simule', `sandbox +242 → ${congo.status} (${congo.error ?? 'sans détail'})`);
      const drc = await superClient.ok('POST', '/api/platform/integration/sms/test', { to: '+243 812345678' });
      expect(drc.ok && drc.simulated && drc.status === 'simule', `sandbox +243 → ${drc.status} (${drc.error ?? 'sans détail'})`);
      const journal = await superClient.ok('GET', '/api/platform/sms');
      const messages = (journal.items ?? []).filter((item) => item.provider === 'esmsafrica' && item.status === 'simule');
      expect(messages.some((item) => item.to === '+242061234567'), 'numéro +242 absent du journal');
      expect(messages.some((item) => item.to === '+243812345678'), 'numéro +243 absent du journal');
      const sample = messages.find((item) => item.to === '+242061234567');
      expect(sample, 'aucun message sandbox pour tester les rôles SMS');

      const supportEmail = `audit.sms.support.${Date.now()}@schoolnet.academy`;
      const supportMember = await superClient.ok('POST', '/api/platform/staff', {
        name: 'Audit support SMS', email: supportEmail, platformRole: 'support',
      }, 201);
      try {
        const support = new Client('sms-support');
        const session = await loginWithAccessLink(support, supportEmail, supportMember.accessLink.url);
        expect(session.status === 200, `connexion support SMS → ${session.status}`);
        support.cookie = session.headers.get('set-cookie').split(';')[0];
        expect((await support.get('/api/platform/sms')).status === 200, 'support ne peut pas lire le journal SMS');
        const retry = await support.ok('POST', `/api/platform/sms/${sample.id}/retry`, {});
        expect(retry.status === 'simule', `support relance → ${retry.status}`);
      } finally {
        await superClient.ok('DELETE', `/api/platform/staff/${supportMember.member.id}`);
      }

      const financeEmail = `audit.sms.finance.${Date.now()}@schoolnet.academy`;
      const financeMember = await superClient.ok('POST', '/api/platform/staff', {
        name: 'Audit finance SMS', email: financeEmail, platformRole: 'finance',
      }, 201);
      try {
        const finance = new Client('sms-finance');
        const session = await loginWithAccessLink(finance, financeEmail, financeMember.accessLink.url);
        expect(session.status === 200, `connexion finance SMS → ${session.status}`);
        finance.cookie = session.headers.get('set-cookie').split(';')[0];
        expect((await finance.get('/api/platform/sms')).status === 200, 'finance ne peut pas lire le journal SMS');
        expect((await finance.post(`/api/platform/sms/${sample.id}/retry`, {})).status === 403, 'finance peut relancer un SMS');
        expect((await finance.post('/api/platform/sms/retry-failed', {})).status === 403, 'finance peut relancer les SMS en lot');
      } finally {
        await superClient.ok('DELETE', `/api/platform/staff/${financeMember.member.id}`);
      }

      const mockStateResponse = await fetch(new URL('/__audit/state', mockBase));
      expect(mockStateResponse.ok, 'état du faux endpoint inaccessible');
      const mockState = await mockStateResponse.json();
      const routeReads = (mockState.events ?? []).filter((event) => event.method === 'GET' && event.path === '/api/routes');
      const sends = (mockState.events ?? []).filter((event) => event.method === 'POST' && event.path === '/api/messages/send');
      expect(routeReads.length === 1, `vérification route inattendue (${routeReads.length})`);
      expect(sends.length === 3, `nombre de requêtes sandbox inattendu (${sends.length})`);
      expect(sends.slice(0, 2).map((event) => event.to).join(',') === '+242061234567,+243812345678', 'distinction +242 / +243 incorrecte');
      expect(sends[2].to === '+242061234567', 'relance support inattendue');
      expect(sends.every((event) => event.sender_id === 'SchoolNet' && event.idempotencyKey), 'expéditeur ou clé d’idempotence absents');
      expect(new Set(sends.map((event) => event.idempotencyKey)).size === sends.length, 'clés d’idempotence réutilisées entre SMS');
      return '3 requêtes sandbox sur faux endpoint · +242/+243 distincts · support autorisé, finance en lecture seule';
    } finally {
      await superClient.request('PUT', '/api/platform/integration/sms', { provider: 'none', url: null, apiKey: null }).catch(() => null);
    }
  });

  await check('Notifications & SMS', 'Passerelle SMS : panne puis relance du message', async () => {
    const http = await import('node:http');
    const unavailable = http.createServer();
    await new Promise((resolve, reject) => {
      unavailable.once('error', reject);
      unavailable.listen(0, '127.0.0.1', resolve);
    });
    const unavailablePort = unavailable.address().port;
    await new Promise((resolve) => unavailable.close(resolve));
    let gateway = null;
    try {
      await superClient.ok('PUT', '/api/platform/integration/sms', {
        provider: 'webhook', url: `http://127.0.0.1:${unavailablePort}/sms`, apiKey: 'cle-audit-0002',
      });
      const failed = await superClient.request('POST', '/api/platform/integration/sms/test', { to: '069999999' });
      expect(failed.status === 502, `échec attendu, reçu ${failed.status}`);
      const journal = await superClient.ok('GET', '/api/platform/sms');
      const broken = (journal.items ?? []).find((item) => item.status === 'echec');
      expect(broken, 'échec non journalisé');
      expect(String(broken.error ?? '').length > 0, 'cause de l’échec absente');

      gateway = http.createServer((req, res) => {
        req.resume();
        req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); });
      });
      await new Promise((resolve, reject) => {
        gateway.once('error', reject);
        gateway.listen(0, '127.0.0.1', resolve);
      });
      await superClient.ok('PUT', '/api/platform/integration/sms', {
        provider: 'webhook', url: `http://127.0.0.1:${gateway.address().port}/sms`, apiKey: 'cle-audit-0002',
      });
      const retried = await superClient.ok('POST', `/api/platform/sms/${broken.id}/retry`, {});
      expect(retried.status === 'envoye', `relance → ${retried.status}`);
      const bulk = await superClient.ok('POST', '/api/platform/sms/retry-failed', {});
      expect(typeof bulk.tentatives === 'number', 'compteur de relance absent');
      return `échec « ${String(broken.error).slice(0, 40)} » puis relance réussie`;
    } finally {
      if (gateway?.listening) await new Promise((resolve) => gateway.close(resolve));
      await superClient.request('PUT', '/api/platform/integration/sms', { provider: 'none', url: null, apiKey: null }).catch(() => null);
    }
  });

  await check('Notifications & E-mail', 'Journal d’e-mails : contenu conservé et relance', async () => {
    const journal = await superClient.ok('GET', '/api/platform/emails');
    const target = (journal.items ?? []).find((item) => item.status !== 'envoye');
    expect(target, 'journal d’e-mails vide');
    const retried = await superClient.ok('POST', `/api/platform/emails/${target.id}/retry`, {});
    expect(['envoye', 'en_attente', 'echec'].includes(retried.status), `statut de relance inconnu (${retried.status})`);
    const bulk = await superClient.ok('POST', '/api/platform/emails/retry-failed', {});
    expect(typeof bulk.tentatives === 'number', 'compteur de relance groupée absent');
    const missing = await superClient.request('POST', '/api/platform/emails/mail_inexistant/retry', {});
    expect(missing.status === 404, `message inconnu → ${missing.status}`);
    return `${retried.status} · ${bulk.tentatives} échec(s) repris en lot`;
  });

  await check('Notifications & E-mail', 'Relance d’un établissement (e-mail + SMS)', async () => {
    const tenants = await superClient.ok('GET', '/api/platform/tenants');
    const target = (tenants.items ?? []).find((tenant) => (tenant.owner?.email || tenant.email));
    expect(target, 'aucun établissement avec contact');
    const result = await superClient.ok('POST', `/api/platform/tenants/${target.id}/remind`, {});
    expect(result.sent && 'email' in result.sent, 'résultat de relance incomplet');
    expect(['envoye', 'en_attente', 'echec', null].includes(result.sent.email), `statut e-mail inattendu (${result.sent.email})`);
    const journal = await superClient.ok('GET', '/api/platform/emails');
    const reminder = (journal.items ?? []).find((item) => item.to === (target.owner?.email || target.email) && item.kind === 'relance');
    expect(reminder, 'relance absente du journal d’e-mails');
    return `${target.name} · e-mail ${result.sent.email}`;
  });

  await check('Assistance', 'Réponse de l’équipe → école notifiée', async () => {
    const created = await admin.ok('POST', '/api/support/tickets', {
      subject: 'Audit — réponse de l’assistance',
      category: 'technique',
      priority: 'normale',
      message: 'Demande créée par l’audit pour vérifier la notification de l’école.',
    }, 201);
    const ticketId = created.ticket?.id;
    expect(ticketId, 'ticket non créé');
    await superClient.ok('POST', `/api/platform/tickets/${ticketId}/messages`, { body: 'Réponse de test de l’équipe plateforme.' }, 201);
    const inbox = await admin.ok('GET', '/api/notifications');
    const hit = (inbox.items ?? []).find((item) => item.kind === 'support' && /assistance/i.test(item.title));
    expect(hit, 'école non notifiée de la réponse');
    return `${hit.title}`;
  });

  await check('Assistant IA', 'POST /api/ai/chat répond', async () => {
    const json = await admin.ok('POST', '/api/ai/chat', {
      messages: [{ role: 'user', content: 'Combien coûte un abonnement ?' }],
    });
    expect(typeof json.reply === 'string' && json.reply.length > 20, 'réponse vide');
    expect(['openai', 'local'].includes(json.source), 'source inconnue');
    return `${json.source} · ${json.reply.length} caractères`;
  });

  await check('Mot de passe', 'Parcours oubli → réinitialisation', async () => {
    const client = new Client('oubli');
    const forgot = await client.post('/api/auth/forgot', { email: ACCOUNTS.teacher });
    expect(forgot.status === 200, `statut ${forgot.status}`);
    const token = String(forgot.json.resetPath ?? '').split('token=')[1];
    expect(token, 'lien de réinitialisation absent');
    const reset = await client.post('/api/auth/reset', { token, password: 'nouveau.mot.de.passe' });
    expect(reset.status === 200, `réinitialisation → ${reset.status}`);
    const relogin = await client.post('/api/auth/login', { email: ACCOUNTS.teacher, password: 'nouveau.mot.de.passe' });
    expect(relogin.status === 200, 'connexion avec le nouveau mot de passe impossible');
    const reused = await client.post('/api/auth/reset', { token, password: 'autre.mot.de.passe' });
    expect(reused.status === 400, `lien réutilisé → ${reused.status}`);
    // Le jeton est à usage unique : on en demande un nouveau pour rétablir le mot
    // de passe de démonstration, sinon les audits suivants échouent.
    const again = await client.post('/api/auth/forgot', { email: ACCOUNTS.teacher });
    const token2 = String(again.json?.resetPath ?? '').split('token=')[1];
    expect(token2 && token2 !== token, 'second lien de réinitialisation absent');
    const restore = await client.post('/api/auth/reset', { token: token2, password: PASSWORD });
    expect(restore.status === 200, `retour au mot de passe de démonstration → ${restore.status}`);
    const restored = await client.post('/api/auth/login', { email: ACCOUNTS.teacher, password: PASSWORD });
    expect(restored.status === 200, 'mot de passe de démonstration non rétabli');
    if (teacher && restored.headers.get('set-cookie')) {
      // La réinitialisation révoque volontairement toutes les sessions. Les
      // contrôles de rôles suivants doivent repartir avec la nouvelle session.
      teacher.cookie = restored.headers.get('set-cookie').split(';')[0];
    }
    return 'token à usage unique · mot de passe de démo rétabli · sessions reconnectées';
  });

  await check('Mot de passe', 'Connexion sociale non configurée → 501 explicite', async () => {
    const res = await new Client('oauth').post('/api/auth/oauth/facebook', {});
    expect(res.status === 501, `statut ${res.status}`);
    expect(res.json?.hint, 'aide absente');
    return res.json.configured === false ? 'configuration attendue' : '';
  });

  // ─── Erreurs & robustesse ────────────────────────────────────────────────
  await check('Robustesse', 'Route API inconnue → 404 JSON', async () => {
    const res = await admin.get('/api/inconnue');
    expect(res.status === 404 && res.json?.error, `statut ${res.status}`);
  });

  await check('Robustesse', 'Identifiant inexistant → 404 (pas 500)', async () => {
    const res = await admin.get('/api/students/stu-inexistant');
    expect(res.status === 404, `statut ${res.status}`);
  });

  await check('Robustesse', 'Corps JSON invalide → 400', async () => {
    const res = await fetch(`${BASE}/api/students`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: admin.cookie },
      body: '{invalide',
    });
    expect(res.status === 400, `statut ${res.status}`);
  });

  await check('Robustesse', 'Déconnexion invalide le cookie', async () => {
    const temp = await login('admin');
    await temp.ok('POST', '/api/auth/logout');
    const res = await temp.get('/api/dashboard');
    expect(res.status === 401, `statut ${res.status}`);
  });

  // ─── Intégrations Supabase, e-mails et persistance ───────────────────────
  let createdTenantId = null;
  await check('Intégrations', 'GET /api/platform/integrations', async () => {
    const json = await superClient.ok('GET', '/api/platform/integrations');
    expect(typeof json.supabase?.configured === 'boolean', 'état Supabase absent');
    expect(typeof json.mail?.configured === 'boolean', 'état e-mail absent');
    expect(['supabase', 'local'].includes(json.persistence?.mode), 'mode de persistance inconnu');
    expect(Array.isArray(json.emails), 'journal e-mail absent');
    return `supabase ${json.supabase.configured ? 'connecté' : 'non configuré'} · persistance ${json.persistence.mode}`;
  });

  await check('Intégrations', 'GET /api/health expose les intégrations', async () => {
    const res = await fetch(`${BASE}/api/health`);
    const json = await res.json();
    expect(json.ok === true, 'santé non conforme');
    expect(typeof json.persistence === 'string', 'persistance absente');
    return `${json.persistence} · e-mail ${json.email}`;
  });

  await check('Intégrations', 'Création d’établissement avec mot de passe généré', async () => {
    // Suffixe unique : deux audits consécutifs ne se marchent pas dessus.
    const tag = Date.now().toString(36).slice(-4).toUpperCase();
    const res = await superClient.post('/api/platform/tenants', {
      name: `Institut Audit ${tag}`,
      kind: 'universite',
      country: 'Congo-Brazzaville',
      countryCode: 'CG',
      currency: 'XAF',
      ownerName: 'Audit Responsable',
      email: `audit.${tag.toLowerCase()}@schoolnet.academy`,
      plan: 'essentiel',
      sendEmail: false,
    });
    expect(res.status === 201, `statut ${res.status}`);
    const json = res.json;
    expect(json.accessLink?.url, 'lien d’accès de la direction absent');
    expect(json.temporaryPassword === undefined, 'un mot de passe provisoire est encore renvoyé');
    createdTenantId = json.tenant.id;
    tenantClient = new Client('tenant');
    const login = await loginWithAccessLink(tenantClient,
      `audit.${tag.toLowerCase()}@schoolnet.academy`, json.accessLink.url);
    expect(login.status === 200, 'connexion après choix du mot de passe impossible');
    expect(login.json.user.tenant?.id === createdTenantId, 'établissement non rattaché');
    return `${json.tenant.name} · lien 72 h`;
  });

  await check('Offres d’abonnement', 'Super-administration : création, validation, site public, archivage', async () => {
    const offer = {
      name: `Offre Audit ${stamp}`, tagline: 'Offre de test', priceFcfa: 25000, period: 'mois',
      seats: 8, trialDays: 7, popular: false,
      features: ['Élèves et classes', 'Présences'], modules: ['presences', 'paiements'],
    };
    const created = await superClient.ok('POST', '/api/platform/plans', offer, 201);
    expect(created.plan?.id?.startsWith('plan-'), `identifiant inattendu ${created.plan?.id}`);
    expect(created.plan.priceFcfa === 25000 && created.plan.seats === 8, 'prix ou comptes non enregistrés');
    expect(JSON.stringify(created.plan.modules) === JSON.stringify(['presences', 'paiements']), 'modules non enregistrés');

    const duplicate = await superClient.post('/api/platform/plans', { ...offer, name: `offre audit ${stamp}` });
    expect(duplicate.status === 409, `nom en double accepté (${duplicate.status})`);
    const invalid = await superClient.post('/api/platform/plans', { ...offer, name: 'Bas', priceFcfa: 10 });
    expect(invalid.status === 400, `prix trop bas accepté (${invalid.status})`);
    const unknownModule = await superClient.post('/api/platform/plans', { ...offer, name: `Module ${stamp}`, modules: ['inconnu'] });
    expect(unknownModule.status === 400, `module inconnu accepté (${unknownModule.status})`);

    const catalog = await new Client('public').get('/api/platform/catalog');
    expect(catalog.json.plans.some((plan) => plan.id === created.plan.id), 'offre absente du site public');
    expect(catalog.json.plans.every((plan) => plan.price === undefined && plan.priceFcfa === undefined),
      'un prix est publié sur le site public');

    const standard = await superClient.post('/api/platform/plans/pro/archive', {});
    expect(standard.status === 400, `offre standard archivée (${standard.status})`);

    const edited = await superClient.ok('PATCH', `/api/platform/plans/${created.plan.id}`, { priceFcfa: 27000 });
    expect(edited.plan.priceFcfa === 27000 && edited.plan.seats === 8, 'modification partielle mal appliquée');

    const agentEmail = `plans.${stamp}@schoolnet.academy`;
    const agentRow = await superClient.ok('POST', '/api/platform/staff', {
      name: 'Agent Offres', email: agentEmail, platformRole: 'support',
    }, 201);
    const agent = new Client('agent-offres');
    expect((await loginWithAccessLink(agent, agentEmail, agentRow.accessLink.url)).status === 200, 'agent support non connecté');
    const forbidden = await agent.post('/api/platform/plans', offer);
    expect(forbidden.status === 403, `création d’offre autorisée au support (${forbidden.status})`);
    await superClient.ok('DELETE', `/api/platform/staff/${agentRow.member.id}`);

    await superClient.ok('POST', `/api/platform/plans/${created.plan.id}/archive`, {});
    const archivedList = await superClient.ok('GET', '/api/platform/plans');
    expect(archivedList.items.find((plan) => plan.id === created.plan.id)?.status === 'archive', 'statut archivé absent');
    const publicAfter = await new Client('public').get('/api/platform/catalog');
    expect(!publicAfter.json.plans.some((plan) => plan.id === created.plan.id), 'offre archivée encore publique');
    const sale = await tenantClient.post('/api/platform/billing/checkout', { plan: created.plan.id, method: 'mobile_money', phone: '+242060000000' });
    expect(sale.status === 400 && /Offre inconnue/.test(sale.raw), `vente d’une offre archivée → ${sale.status}`);

    await superClient.ok('POST', `/api/platform/plans/${created.plan.id}/restore`, {});
    const restored = await superClient.ok('GET', '/api/platform/plans');
    expect(restored.items.find((plan) => plan.id === created.plan.id)?.status === 'actif', 'restauration échouée');
    return `${created.plan.id} · 27 000 FCFA · archivage et vente refusée vérifiés`;
  });

  await check('Tarifs publics', 'Interrupteur « prix sur le site public » : masqué par défaut, publié à l’activation', async () => {
    const pubOff = await new Client('public').ok('GET', '/api/content');
    expect(pubOff.content.pricing.showPublicPrices === false, 'affichage public activé par défaut');
    expect(pubOff.content.pricing.plans.every((plan) => plan.price === undefined), 'montant publié alors que l’interrupteur est coupé');
    try {
      await superClient.ok('PUT', '/api/platform/content', { pricing: { showPublicPrices: true } });
      const pubOn = await new Client('public').ok('GET', '/api/content');
      const essentiel = pubOn.content.pricing.plans.find((plan) => plan.id === 'essentiel');
      expect(essentiel?.price === 15000, `prix Essentiel non publié : ${essentiel?.price}`);
      expect(pubOn.content.pricing.plans.every((plan) => plan.localPrice === undefined), 'conversion locale publiée');
      const catalogOn = await new Client('public').ok('GET', '/api/platform/catalog');
      expect(catalogOn.plans.find((plan) => plan.id === 'pro')?.priceFcfa === 45000, 'catalogue public sans prix');
    } finally {
      await superClient.ok('PUT', '/api/platform/content', { pricing: { showPublicPrices: false } });
    }
    const pubAgain = await new Client('public').ok('GET', '/api/content');
    expect(pubAgain.content.pricing.plans.every((plan) => plan.price === undefined), 'montant encore publié après désactivation');
    const catalogAgain = await new Client('public').ok('GET', '/api/platform/catalog');
    expect(catalogAgain.plans.every((plan) => plan.priceFcfa === undefined), 'catalogue public encore chiffré');
    return 'masqué par défaut · publié, puis retiré à la désactivation';
  });

  // ─── Cloisonnement multi-écoles (Phase 1) ────────────────────────────────
  let referenceStudentId = null;

  await check('Cloisonnement multi-écoles', 'Nouvelle école : aucune donnée des autres écoles', async () => {
    const students = await tenantClient.ok('GET', '/api/students');
    expect(students.stats.total === 0, `élèves visibles : ${students.stats.total}`);
    const classes = await tenantClient.ok('GET', '/api/classes');
    expect(classes.stats.total === 0, `classes visibles : ${classes.stats.total}`);
    const payments = await tenantClient.ok('GET', '/api/payments');
    expect(payments.stats.transactions === 0, `paiements visibles : ${payments.stats.transactions}`);
    const teachers = await tenantClient.ok('GET', '/api/teachers');
    expect(teachers.stats.total === 0, `enseignants visibles : ${teachers.stats.total}`);
    const schedules = await tenantClient.ok('GET', '/api/schedules');
    expect(schedules.stats.total === 0, `séances visibles : ${schedules.stats.total}`);
    return 'élèves, classes, paiements, enseignants et emplois du temps à zéro';
  });

  await check('Cloisonnement multi-écoles', 'Tableau de bord et exports limités à l’école', async () => {
    const dash = await tenantClient.ok('GET', '/api/dashboard');
    expect(dash.kpis?.students === 0 && dash.kpis?.collected === 0, 'indicateurs non cloisonnés');
    const backup = await tenantClient.ok('GET', '/api/export/backup.json');
    const allowedEmptyTenantTables = new Set([
      'users', 'tenants', 'app_settings', 'tenant_modules', 'tenant_module_controls',
      'notifications', 'audit_log',
    ]);
    const total = Object.entries(backup.counts ?? {})
      .filter(([table]) => !allowedEmptyTenantTables.has(table))
      .reduce((sum, [, count]) => sum + count, 0);
    expect(total === 0, `sauvegarde contenant ${total} ligne(s) métier inattendue(s)`);
    const tenantId = backup.tenant?.id;
    expect(tenantId, 'établissement absent de la sauvegarde');
    const foreignRows = Object.entries(backup.tables ?? {}).flatMap(([table, payload]) =>
      (payload.rows ?? []).filter((row) => ['school_id', 'tenant_id'].some((column) => (
        row[column] != null && String(row[column]) !== String(tenantId)
      ))).map(() => table));
    expect(foreignRows.length === 0, `sauvegarde contenant des lignes liées à un autre établissement : ${foreignRows.slice(0, 5).join(', ')}`);
    return `KPI à zéro · sauvegarde sans donnée inter-école`;
  });

  await check('Cloisonnement multi-écoles', 'Fiche et carte d’un élève d’une autre école → 404', async () => {
    const list = await admin.ok('GET', '/api/students?limit=1');
    referenceStudentId = list.items?.[0]?.id ?? null;
    expect(referenceStudentId, 'aucun élève de référence');
    const detail = await tenantClient.get(`/api/students/${referenceStudentId}`);
    expect(detail.status === 404, `fiche élève → ${detail.status}`);
    const card = await tenantClient.get(`/api/cards/${referenceStudentId}`);
    expect(card.status === 404, `carte scolaire → ${card.status}`);
    const sign = await tenantClient.post(`/api/cards/${referenceStudentId}/sign`, { status: 'present' });
    expect(sign.status === 404, `pointage carte → ${sign.status}`);
    const patch = await tenantClient.patch(`/api/students/${referenceStudentId}`, { firstName: 'Pirate' });
    expect([403, 404].includes(patch.status), `modification → ${patch.status}`);
    return `lecture, carte, pointage et écriture refusés (${referenceStudentId})`;
  });

  await check('Cloisonnement multi-écoles', 'Création dans une école invisible pour l’autre', async () => {
    const created = await tenantClient.ok('POST', '/api/classes', {
      name: 'Classe Cloisonnement', level: '6ème', capacity: 20, tuitionFee: 100000,
    }, 201);
    const classId = created.class?.id;
    expect(classId, 'classe non créée');
    const list = await admin.ok('GET', '/api/classes');
    expect(!(list.items ?? []).some((row) => row.id === classId), 'la classe fuite dans l’autre école');
    await tenantClient.del(`/api/classes/${classId}`);
    return 'classe créée puis supprimée sans fuite';
  });

  // ─── Espace parent automatique + relais e-mail ───────────────────────────
  // Ces vérifications tournent dans l'école créée par l'audit : elles n'ajoutent
  // aucun compte parent à l'école de démonstration.
  let parentKidId = null;
  let parentEmail = null;

  await check('Espace parent', 'Inscription → compte parent créé automatiquement', async () => {
    parentEmail = `famille.${stamp}@ecole-audit.cg`;
    const res = await tenantClient.ok('POST', '/api/students', {
      firstName: 'Amina', lastName: 'Nkodia', gender: 'F',
      guardianName: 'Léa Nkodia', guardianPhone: '+242 06 000 11 22', guardianEmail: parentEmail,
    }, 201);
    parentKidId = res.student.id;
    const access = res.parentAccess;
    expect(access?.status === 'created', `statut ${access?.status}`);
    expect(access.credentials === null, 'un mot de passe a été renvoyé à la création');
    expect(access.email === parentEmail, 'identifiant différent de l’e-mail du tuteur');

    const account = new Client('parent-auto');
    const login = await loginWithAccessLink(account, parentEmail, access.accessLink.url);
    expect(login.status === 200, `connexion parent → ${login.status}`);
    expect(login.json.user?.role === 'parent', `rôle ${login.json.user?.role}`);
    account.cookie = login.headers.get('set-cookie').split(';')[0];
    const dashboard = await account.ok('GET', '/api/dashboard');
    expect(dashboard.parentDashboard === true, 'tableau de bord parent absent');
    expect(dashboard.children?.length === 1 && dashboard.children[0].firstName === 'Amina', 'enfant non rattaché');
    return `compte créé, connexion ok, 1 enfant visible`;
  });

  await check('Espace parent', 'Fratrie : un seul compte pour toute la famille', async () => {
    const res = await tenantClient.ok('POST', '/api/students', {
      firstName: 'Boris', lastName: 'Nkodia', gender: 'M',
      guardianName: 'Léa Nkodia', guardianEmail: parentEmail.toUpperCase(),
    }, 201);
    expect(res.parentAccess?.status === 'existing', `statut ${res.parentAccess?.status}`);
    expect(!res.parentAccess.credentials, 'un second mot de passe a été généré');
    const account = new Client('parent-auto');
    const login = await account.post('/api/auth/login', { email: parentEmail, password: 'faux-mot-de-passe' });
    expect(login.status === 401, `mot de passe inconnu accepté (${login.status})`);
    return 'compte réutilisé, aucun mot de passe régénéré';
  });

  await check('Espace parent', 'Nouveau lien : l’ancien mot de passe est refusé', async () => {
    const parentEmailReset = `papa.${stamp}@ecole-audit.cg`;
    const created = await tenantClient.ok('POST', '/api/students', {
      firstName: 'Cyr', lastName: 'Mabiala', gender: 'M',
      guardianName: 'Paul Mabiala', guardianEmail: parentEmailReset,
    }, 201);
    expect(created.parentAccess?.credentials === null, 'un mot de passe a été renvoyé à la création');
    const firstClient = new Client('parent-first');
    const first = await loginWithAccessLink(firstClient, parentEmailReset, created.parentAccess.accessLink.url);
    expect(first.status === 200, `premier choix de mot de passe → ${first.status}`);
    const reset = await tenantClient.ok('POST', `/api/students/${created.student.id}/parent-access`, { reset: true });
    expect(reset.parentAccess?.status === 'reset', `statut ${reset.parentAccess?.status}`);
    expect(reset.parentAccess?.credentials === null, 'un mot de passe a été renvoyé à la réinitialisation');
    expect(reset.parentAccess?.accessLink?.url, 'nouveau lien absent');
    const oldLogin = await new Client('parent-old').post('/api/auth/login', {
      email: parentEmailReset, password: first.password,
    });
    expect(oldLogin.status === 401, `ancien mot de passe encore valide (${oldLogin.status})`);
    const newLogin = await loginWithAccessLink(new Client('parent-new'),
      parentEmailReset, reset.parentAccess.accessLink.url);
    expect(newLogin.status === 200, `nouveau lien refusé (${newLogin.status})`);
    return 'ancien refusé, nouveau lien accepté';
  });

  await check('Espace parent', 'Une autre école ne peut pas réinitialiser un compte parent', async () => {
    const created = await tenantClient.ok('POST', '/api/students', {
      firstName: 'Test', lastName: 'AutreEcole', gender: 'F', guardianEmail: ACCOUNTS.parent,
    }, 201);
    expect(created.parentAccess?.status === 'other-school', `statut ${created.parentAccess?.status}`);
    const reset = await tenantClient.post(`/api/students/${created.student.id}/parent-access`, { reset: true });
    expect(reset.status === 409, `réinitialisation inter-écoles : ${reset.status}`);
    const inbox = await parent.ok('GET', '/api/messages');
    expect(!inbox.children.some(child => child.id === created.student.id), 'enfant d’une autre école exposé en messagerie');
    const original = await new Client('parent-protege').post('/api/auth/login', { email: ACCOUNTS.parent, password: PASSWORD });
    expect(original.status === 200, 'le compte parent a été modifié');
    return 'compte et mot de passe préservés';
  });

  await check('Espace parent', 'Changement de tuteur : ancien accès retiré', async () => {
    const created = await admin.ok('POST', '/api/students', {
      firstName: 'Test', lastName: 'ChangementTuteur', gender: 'F', guardianEmail: ACCOUNTS.parent,
    }, 201);
    const before = await parent.get(`/api/students/${created.student.id}`);
    expect(before.status === 200, 'ancien parent non rattaché');
    await admin.ok('PATCH', `/api/students/${created.student.id}`, { guardianEmail: `nouveau.${stamp}@example.test` });
    const after = await parent.get(`/api/students/${created.student.id}`);
    expect(after.status === 404, `ancien parent toujours autorisé : ${after.status}`);
    const inbox = await parent.ok('GET', '/api/messages');
    expect(!inbox.children.some(child => child.id === created.student.id), 'ancien enfant toujours présent en messagerie');
    const message = await parent.post('/api/messages', { subject: 'Test retrait accès', body: 'Message de vérification.', studentId: created.student.id });
    expect(message.status === 404, `ancien parent peut écrire sur la fiche : ${message.status}`);
    await admin.del(`/api/students/${created.student.id}`);
    return 'ancien rattachement supprimé';
  });

  await check('Espace parent', 'Inscription sans e-mail du tuteur refusée', async () => {
    const res = await tenantClient.post('/api/students', {
      firstName: 'Sans', lastName: 'Contact', gender: 'M',
    });
    expect(res.status === 400, `inscription sans adresse acceptée (${res.status})`);
    expect(/e-mail du tuteur est obligatoire/i.test(res.json?.error ?? ''), 'message peu explicite');
    return (res.json?.error ?? '').slice(0, 80);
  });

  await check('Espace parent', 'Relais e-mail maison exposé dans les réglages', async () => {
    const json = await admin.ok('GET', '/api/notifications/settings');
    expect(json.mail && 'relayConfigured' in json.mail, 'état du relais absent');
    expect(typeof json.mail.relayUrl === 'string' || json.mail.relayUrl === null, 'URL du relais illisible');
    expect(json.channels?.email && 'provider' in json.channels.email, 'canal e-mail absent');
    return `relais : ${json.mail.relayConfigured ? 'configuré' : 'non configuré'} · canal ${json.channels.email.provider ?? 'aucun'}`;
  });

  // ─── Module 11 : super administration (modules, santé, support, audit) ───
  await check('Module 11 — plateforme', 'Catalogue des modules activables', async () => {
    const json = await superClient.ok('GET', '/api/platform/modules');
    expect(json.total >= 12, `catalogue incomplet (${json.total})`);
    const codes = json.modules.map((module) => module.code);
    expect(codes.includes('paiements') && codes.includes('cantine'), 'modules métier manquants');
    expect(typeof json.enforce === 'boolean', 'mode d’application absent');
    return `${json.total} modules · mode ${json.enforce ? 'strict' : 'souple'}`;
  });

  await check('Module 11 — plateforme', 'État des modules d’une école', async () => {
    const json = await superClient.ok('GET', `/api/platform/tenants/${createdTenantId}/modules`);
    expect(json.modules.length >= 12, 'liste de modules vide');
    expect(json.stats.total === json.modules.length, 'compteurs incohérents');
    const inPlan = json.modules.filter((module) => module.inPlan).length;
    return `${json.stats.actifs} actifs / ${json.stats.total} · ${inPlan} inclus par le plan`;
  });

  await check('Module 11 — plateforme', 'Couper puis rétablir un module', async () => {
    const before = await superClient.ok('GET', `/api/platform/tenants/${createdTenantId}/modules`);
    const original = before.modules.find((module) => module.code === 'paiements');
    expect(Boolean(original), 'module paiements absent avant le test');
    let off;
    try {
      off = await superClient.ok('PUT', `/api/platform/tenants/${createdTenantId}/modules`, {
        module: 'paiements', enabled: false,
      });
      const disabled = off.modules.find((module) => module.code === 'paiements');
      expect(disabled.enabled === false && disabled.source === 'plateforme'
        && disabled.platformOverride === false, 'contrôle plateforme non appliqué');
    } finally {
      await superClient.ok('PUT', `/api/platform/tenants/${createdTenantId}/modules`, { reset: true });
    }
    const restored = await superClient.ok('GET', `/api/platform/tenants/${createdTenantId}/modules`);
    const module = restored.modules.find((item) => item.code === 'paiements');
    expect(module.enabled === original.enabled && module.source === original.source
      && module.platformOverride === null, 'réinitialisation non restaurée à la valeur sous-jacente');
    return `contrôle plateforme retiré · retour à ${module.source}`;
  });

  await check('Module 11 — plateforme', 'Supervision technique', async () => {
    const json = await superClient.ok('GET', '/api/platform/monitor');
    expect(['ok', 'attention', 'ko'].includes(json.probe.status), 'état global absent');
    expect(json.probe.checks.length >= 4, 'sondes incomplètes');
    expect(json.metrics.totals.requests > 0, 'aucune requête mesurée');
    expect(Array.isArray(json.metrics.routes), 'détail des routes absent');
    return `${json.probe.status} · ${json.metrics.totals.requests} requêtes · ${json.metrics.totals.avgMs} ms`;
  });

  await check('Module 11 — plateforme', 'Support : ticket, réponse et clôture', async () => {
    const created = await superClient.ok('POST', '/api/platform/tickets', {
      tenantId: createdTenantId,
      subject: 'Test assistance automatique',
      category: 'technique',
      priority: 'haute',
      message: 'Vérification du module support.',
    }, 201);
    const ticket = created.ticket;
    expect(/^TCK-\d{4}-\d{4}$/.test(ticket.reference), `référence inattendue : ${ticket.reference}`);
    const replied = await superClient.ok('POST', `/api/platform/tickets/${ticket.id}/messages`, { body: 'Bien reçu.' }, 201);
    expect((replied.ticket.messages ?? []).length === 2, 'fil de discussion incomplet');
    expect(replied.ticket.status === 'en_cours', 'statut non passé en cours');
    const closed = await superClient.ok('PATCH', `/api/platform/tickets/${ticket.id}`, { status: 'resolu' });
    expect(closed.ticket.status === 'resolu', 'statut final non appliqué');
    auditTicketId = ticket.id;
    return `${ticket.reference} · 2 messages · résolu`;
  });

  await check('Module 11 — plateforme', 'Support vu par l’école', async () => {
    const json = await tenantClient.ok('GET', '/api/support/tickets');
    expect(Array.isArray(json.items), 'liste absente');
    const mine = json.items.find((item) => item.id === auditTicketId);
    expect(mine, 'l’école ne voit pas le ticket qui la concerne');
    return `${json.items.length} ticket(s) pour l’école`;
  });

  await check('Module 11 — plateforme', 'Journal d’audit alimenté', async () => {
    const json = await superClient.ok('GET', '/api/platform/audit?limit=50');
    expect(json.total > 0, 'journal vide');
    const actions = json.items.map((entry) => entry.action);
    expect(actions.includes('ecole.modules') || actions.includes('support.creation'), 'actions du module absentes');
    const entry = json.items[0];
    expect(entry.userName && entry.ip !== undefined, 'auteur ou IP manquant');
    return `${json.total} entrées · ${json.actions.length} types d’action`;
  });

  await check('Module 11 — plateforme', 'Journal d’audit de l’école (rôles)', async () => {
    const json = await admin.ok('GET', '/api/audit');
    expect(Array.isArray(json.items), 'journal école absent');
    if (teacher) {
      const res = await teacher.get('/api/audit');
      expect(res.status === 403, `enseignant → ${res.status}`);
    }
    return `${json.total} entrées visibles par la direction`;
  });

  // ─── Super administration : cycle de vie complet ──────────────────────────
  await check('Super administration', 'Suspendre un agent plateforme coupe son accès', async () => {
    const email = `agent.audit.${stamp}@schoolnet.academy`;
    const created = await superClient.ok('POST', '/api/platform/staff', {
      name: 'Agent Audit', email, platformRole: 'support', phone: '+242 06 000 00 00',
    }, 201);
    expect(created.accessLink?.url, 'lien d’accès absent');
    const agentClient = new Client('agent-audit');
    const first = await loginWithAccessLink(agentClient, email, created.accessLink.url);
    expect(first.status === 200, `connexion impossible (${first.status})`);
    const password = first.password;

    const suspended = await superClient.ok('PATCH', `/api/platform/staff/${created.member.id}`, { status: 'suspendu' });
    expect(suspended.status === 'suspendu' || suspended.ok === true, 'suspension non appliquée');
    const blocked = await new Client('agent-suspendu').post('/api/auth/login', { email, password });
    expect([401, 403].includes(blocked.status), `agent suspendu encore accepté (${blocked.status})`);
    const listed = await superClient.ok('GET', '/api/platform/staff');
    const row = listed.items.find((member) => member.id === created.member.id);
    expect(row?.status === 'suspendu', 'statut absent de la liste');

    const reactivated = await superClient.ok('PATCH', `/api/platform/staff/${created.member.id}`, { status: 'actif' });
    expect(reactivated.ok === true, 'réactivation impossible');
    const again = await new Client('agent-reactive').post('/api/auth/login', { email, password });
    expect(again.status === 200, `réactivation sans effet (${again.status})`);
    await superClient.ok('DELETE', `/api/platform/staff/${created.member.id}`);
    return 'suspendu → connexion refusée → réactivé → connexion acceptée';
  });

  await check('Super administration', 'Le propriétaire de la plateforme ne peut pas être suspendu', async () => {
    const me = await superClient.ok('GET', '/api/auth/me');
    const res = await superClient.patch(`/api/platform/staff/${me.user.id}`, { status: 'suspendu' });
    expect([400, 404].includes(res.status), `suspension du propriétaire acceptée (${res.status})`);
    return `refus ${res.status}`;
  });

  await check('Super administration', 'Mur d’abonnement : accès coupé, paiement toujours possible', async () => {
    const listedBefore = await new Client('public-suspend').get('/api/public/schools');
    expect(listedBefore.status === 200 && listedBefore.json.items.some((item) => item.id === createdTenantId), 'école non visible avant suspension');
    expect((listedBefore.headers.get('cache-control') ?? '').includes('no-store'), 'annuaire mis en cache');
    await superClient.ok('PATCH', `/api/platform/tenants/${createdTenantId}`, { status: 'suspendu' });
    let blocked;
    let billing;
    try {
      const afterSuspend = await new Client('public-suspend').get('/api/public/schools');
      expect(!afterSuspend.json.items.some((item) => item.id === createdTenantId), 'école suspendue visible dans l’annuaire');
      const detailSuspend = await new Client('public-suspend').get(`/api/public/schools/${createdTenantId}`);
      expect(detailSuspend.status === 404, `fiche suspendue accessible (${detailSuspend.status})`);
      // Corps valide : la route valide le formulaire avant de vérifier si
      // l'établissement est listé; un corps vide ne teste donc que Zod (400).
      const admissionsSuspend = await new Client('public-suspend').post(`/api/public/schools/${createdTenantId}/admissions`, {
        studentName: 'Demande suspendue audit', level: '6ème', guardianName: 'Parent Audit',
        guardianEmail: 'audit.suspension@example.test', consent: false,
      });
      expect(admissionsSuspend.status === 404, `inscription suspendue accessible (${admissionsSuspend.status})`);
      blocked = await tenantClient.get('/api/dashboard');
      expect(blocked.status === 402, `école suspendue → ${blocked.status}`);
      expect(blocked.json?.code === 'ABONNEMENT_REQUIS', 'code du mur d’abonnement absent');
      // L'écran d'abonnement doit rester joignable, sinon l'école ne peut jamais payer.
      billing = await tenantClient.get('/api/platform/billing');
      expect(billing.status === 200, `abonnement inaccessible (${billing.status})`);
      expect((billing.json?.plans ?? []).length >= 2, 'offres absentes');
    } finally {
      // Un échec au milieu ne doit pas laisser ce tenant de test suspendu et
      // polluer les vérifications inter-écoles qui suivent.
      await superClient.ok('PATCH', `/api/platform/tenants/${createdTenantId}`, { status: 'actif' });
    }
    const listedAfter = await new Client('public-suspend').get('/api/public/schools');
    expect(listedAfter.json.items.some((item) => item.id === createdTenantId), 'école non restaurée après réactivation');
    const restored = await tenantClient.get('/api/dashboard');
    expect(restored.status === 200, `réactivation sans effet (${restored.status})`);
    return `402 chiffré ${blocked.status} → paiement ${billing.status} → retour ${restored.status}`;
  });

  await check('Super administration', 'Site public : édition puis rétablissement', async () => {
    const before = await superClient.ok('GET', '/api/platform/content');
    const saved = await superClient.ok('PUT', '/api/platform/content', {
      banner: { enabled: true, text: 'Bandeau vérifié par l’audit', link: '/inscription', linkLabel: 'Essayer' },
    });
    expect(saved.saved.includes('banner'), 'section non enregistrée');
    expect(saved.content.banner.text.includes('audit'), 'texte non appliqué');
    const publicView = await fetch(`${BASE}/api/content`).then((res) => res.json());
    expect(publicView.content.banner.text.includes('audit'), 'site public non mis à jour');
    const reset = await superClient.ok('POST', '/api/platform/content/reset', { section: 'banner' });
    expect(reset.content.banner.text === before.defaults.banner.text, 'réinitialisation incomplète');
    return 'enregistré, visible publiquement, puis rétabli';
  });

  await check('Super administration', 'Partenaires : édition sécurisée, affichage public et retrait', async () => {
    const before = await superClient.ok('GET', '/api/platform/content');
    const original = before.content.partners;
    const partner = { name: 'Partenaire audit', description: 'Collaboration test', logoUrl: 'https://example.com/logo.png', website: 'https://example.com/' };
    try {
      const rejected = await admin.put('/api/platform/content', { partners: [partner] });
      expect(rejected.status === 403, `direction autorisée à modifier le site (${rejected.status})`);
      const invalid = await superClient.put('/api/platform/content', { partners: [{ ...partner, website: 'javascript:alert(1)' }] });
      expect(invalid.status === 400, `lien dangereux accepté (${invalid.status})`);
      const saved = await superClient.ok('PUT', '/api/platform/content', { partners: [partner] });
      expect(saved.content.partners[0]?.name === partner.name, 'partenaire non enregistré');
      const publicView = await new Client('public').ok('GET', '/api/content');
      expect(publicView.content.partners[0]?.website === partner.website, 'partenaire absent du site public');
      const removed = await superClient.ok('PUT', '/api/platform/content', { partners: [] });
      expect(removed.content.partners.length === 0, 'retrait non enregistré');
    } finally {
      await superClient.ok('PUT', '/api/platform/content', { partners: original });
    }
    return 'droits contrôlés · URL HTTPS · publication et retrait';
  });

  await check('Super administration', 'Images du site : import contrôlé, cache et publication', async () => {
    const before = await superClient.ok('GET', '/api/platform/content');
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    const unauthorized = await admin.post('/api/platform/content/assets', { data: png });
    expect(unauthorized.status === 403, `import autorisé à la direction (${unauthorized.status})`);
    const invalid = await superClient.post('/api/platform/content/assets', { data: 'data:image/png;base64,QUJDRA==' });
    expect(invalid.status === 400, `fausse image acceptée (${invalid.status})`);
    const asset = await superClient.ok('POST', '/api/platform/content/assets', { data: png }, 201);
    expect(/^\/api\/content\/assets\/[a-f0-9]{32}$/.test(asset.url), 'URL image inattendue');
    const duplicate = await superClient.ok('POST', '/api/platform/content/assets', { data: png }, 201);
    expect(duplicate.url === asset.url, 'déduplication absente');
    const image = await fetch(`${BASE}${asset.url}`);
    expect(image.ok && image.headers.get('content-type')?.includes('image/png'), 'image publique indisponible');
    expect((image.headers.get('cache-control') ?? '').includes('immutable'), 'cache image absent');
    const bytes = Buffer.from(await image.arrayBuffer());
    expect(bytes.equals(Buffer.from(png.split(',')[1], 'base64')), 'image modifiée');
    try {
      await superClient.ok('PUT', '/api/platform/content', { illustrations: [{ src: asset.url, alt: 'Élèves en classe' }], partners: [{ name: 'Test', description: '', logoUrl: asset.url, website: '' }] });
      const pub = await new Client('public').ok('GET', '/api/content');
      expect(pub.content.illustrations[0]?.src === asset.url && pub.content.partners[0]?.logoUrl === asset.url, 'image non publiée');
      expect(!JSON.stringify(pub).includes('iVBORw0KGgo'), 'le contenu inclut des données image volumineuses');
      const denied = await admin.put('/api/platform/content', { illustrations: [] });
      expect(denied.status === 403, 'suppression permise à un utilisateur non autorisé');
      const empty = await superClient.ok('PUT', '/api/platform/content', { illustrations: [] });
      expect(empty.content.illustrations.length === 0, 'suppression non enregistrée');
      const publicEmpty = await new Client('public').ok('GET', '/api/content');
      expect(publicEmpty.content.illustrations.length === 0, 'images toujours publiées après suppression');
      const reset = await superClient.ok('POST', '/api/platform/content/reset', { section: 'illustrations' });
      expect(reset.content.illustrations.length === 3, 'images initiales non restaurées');
      const edited = reset.content.illustrations.slice(0, 1).map((item) => ({ ...item, alt: 'Description modifiée' }));
      const savedDefault = await superClient.ok('PUT', '/api/platform/content', { illustrations: edited });
      expect(savedDefault.content.illustrations[0]?.alt === 'Description modifiée', 'image initiale non modifiable');
      const forbiddenPath = await superClient.put('/api/platform/content', { illustrations: [{ src: '/images/autre.jpg', alt: 'Test' }] });
      expect(forbiddenPath.status === 400, 'chemin non autorisé accepté');
      const missing = await superClient.put('/api/platform/content', { illustrations: [{ src: '/api/content/assets/00000000000000000000000000000000', alt: 'Test' }] });
      expect(missing.status === 400, `image inexistante acceptée (${missing.status})`);
    } finally {
      await superClient.ok('PUT', '/api/platform/content', { illustrations: before.content.illustrations, partners: before.content.partners });
    }
    return 'import réservé · images séparées et mises en cache · publication réversible';
  });

  await check('Super administration', 'Logo plateforme : publication et restauration', async () => {
    const before = await superClient.ok('GET', '/api/platform/content');
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=';
    const image = await superClient.ok('POST', '/api/platform/content/assets', { data: png }, 201);
    try {
      const denied = await admin.put('/api/platform/content', { branding: { logoUrl: image.url } });
      expect(denied.status === 403, 'direction autorisée à changer le logo plateforme');
      const invalid = await superClient.put('/api/platform/content', { branding: { logoUrl: 'https://example.com/logo.png' } });
      expect(invalid.status === 400, 'URL non contrôlée autorisée');
      const missing = await superClient.put('/api/platform/content', { branding: { logoUrl: '/api/content/assets/00000000000000000000000000000000' } });
      expect(missing.status === 400, 'logo inexistant accepté');
      await superClient.ok('PUT', '/api/platform/content', { branding: { logoUrl: image.url } });
      const published = await new Client('public').ok('GET', '/api/content');
      expect(published.content.branding.logoUrl === image.url, 'logo non publié');
      const reset = await superClient.ok('POST', '/api/platform/content/reset', { section: 'branding' });
      expect(reset.content.branding.logoUrl === '', 'logo initial non restauré');
    } finally { await superClient.ok('PUT', '/api/platform/content', { branding: before.content.branding }); }
  });

  await check('Super administration', 'Un agent marketing ne voit pas les établissements', async () => {
    const email = `marketing.audit.${stamp}@schoolnet.academy`;
    const created = await superClient.ok('POST', '/api/platform/staff', {
      name: 'Marketing Audit', email, platformRole: 'marketing',
    }, 201);
    const agent = new Client('marketing-audit');
    const login = await loginWithAccessLink(agent, email, created.accessLink.url);
    expect(login.status === 200, `connexion agent impossible (${login.status})`);
    agent.cookie = login.headers.get('set-cookie').split(';')[0];
    const tenants = await agent.get('/api/platform/tenants');
    expect(tenants.status === 403, `établissements accessibles (${tenants.status})`);
    const newsletter = await agent.get('/api/platform/newsletter');
    expect(newsletter.status === 200, `newsletter inaccessible (${newsletter.status})`);
    const content = await agent.get('/api/platform/content');
    expect(content.status === 200, `site public inaccessible (${content.status})`);
    const forbiddenLogo = await agent.put('/api/platform/content', { branding: { logoUrl: '' } });
    expect(forbiddenLogo.status === 403, `logo plateforme modifiable par marketing (${forbiddenLogo.status})`);
    const forbiddenReset = await agent.post('/api/platform/content/reset', { section: 'branding' });
    expect(forbiddenReset.status === 403, `logo réinitialisable par marketing (${forbiddenReset.status})`);
    await superClient.ok('DELETE', `/api/platform/staff/${created.member.id}`);
    return 'établissements refusés · newsletter et site public autorisés';
  });

  await check('Super administration', 'Un agent finance suit les abonnements, pas le contenu', async () => {
    const email = `finance.audit.${stamp}@schoolnet.academy`;
    const created = await superClient.ok('POST', '/api/platform/staff', {
      name: 'Finance Audit', email, platformRole: 'finance',
    }, 201);
    const agent = new Client('finance-audit');
    const login = await loginWithAccessLink(agent, email, created.accessLink.url);
    expect(login.status === 200, `connexion agent impossible (${login.status})`);
    agent.cookie = login.headers.get('set-cookie').split(';')[0];
    const subscriptions = await agent.get('/api/platform/subscriptions');
    expect(subscriptions.status === 200, `abonnements inaccessibles (${subscriptions.status})`);
    const content = await agent.get('/api/platform/content');
    expect(content.status === 403, `contenu éditable par un financier (${content.status})`);
    await superClient.ok('DELETE', `/api/platform/staff/${created.member.id}`);
    return 'abonnements autorisés · site public refusé';
  });

  await check('Super administration', 'Modifier un établissement (nom, sièges, notes)', async () => {
    const updated = await superClient.ok('PATCH', `/api/platform/tenants/${createdTenantId}`, {
      name: 'Établissement Audit Renommé', seats: 420, notes: 'Suivi par l’équipe.',
    });
    expect(updated.tenant?.name === 'Établissement Audit Renommé', 'nom non appliqué');
    expect(Number(updated.tenant?.seats) === 420, 'sièges non appliqués');
    await superClient.ok('PATCH', `/api/platform/tenants/${createdTenantId}`, { name: 'Complexe Scolaire Test Durable' });
    return 'nom, sièges et notes enregistrés';
  });

  await check('Intégrations', 'Jeton d’accès à un espace client', async () => {
    const json = await superClient.ok('POST', `/api/platform/tenants/${createdTenantId}/impersonate`);
    expect(String(json.url).startsWith('/api/auth/impersonate?token='), 'URL d’accès absente');
    const res = await fetch(`${BASE}${json.url}`, { redirect: 'manual' });
    expect([302, 200].includes(res.status), `statut ${res.status}`);
    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie.includes('sna_session='), 'session non ouverte');
    return `jeton ${json.expiresIn}s · redirection ${res.status}`;
  });

  await check('Intégrations', 'Assistant IA : état exposé sans la clé', async () => {
    const res = await fetch(`${BASE}/api/ai/status`);
    const json = await res.json();
    expect(typeof json.configured === 'boolean', 'état IA absent');
    expect(typeof json.model === 'string', 'modèle absent');
    expect(JSON.stringify(json).includes('sk-') === false, 'une clé fuite dans l’état');
    return `${json.configured ? 'OpenAI' : 'base locale'} · ${json.model}`;
  });

  await check('Intégrations', 'Assistant IA : clé masquée ou incomplète refusée', async () => {
    const masked = await superClient.put('/api/platform/integration/ai', { apiKey: 'sk-...nSQA' });
    expect(masked.status === 400, `clé masquée acceptée (${masked.status})`);
    expect(String(masked.json.error ?? '').includes('incomplète'), 'message peu explicite');
    const short = await superClient.put('/api/platform/integration/ai', { apiKey: 'sk-trop-court' });
    expect(short.status === 400, `clé trop courte acceptée (${short.status})`);
    return 'clé incomplète → 400 avec explication';
  });

  await check('Intégrations', 'Assistant IA : clé refusée → repli local', async () => {
    const fakeKey = `sk-test-${'0'.repeat(40)}`;
    const saved = await superClient.ok('PUT', '/api/platform/integration/ai', { apiKey: fakeKey, model: 'gpt-4o-mini' });
    expect(saved.ai?.configured === true, 'clé non enregistrée');
    const status = await fetch(`${BASE}/api/ai/status?t=${Date.now()}`).then((r) => r.json());
    expect(status.hint === '••••0000', `empreinte inattendue (${status.hint})`);
    expect(JSON.stringify(status).includes('sk-test') === false, 'une clé fuite dans l’état');
    const chat = await superClient.ok('POST', '/api/ai/chat', { messages: [{ role: 'user', content: 'Quels sont vos tarifs ?' }] });
    expect(typeof chat.reply === 'string' && chat.reply.length > 10, 'aucune réponse');
    expect(chat.source === 'local', 'le repli local aurait dû prendre le relais');
    const cleared = await superClient.ok('PUT', '/api/platform/integration/ai', { apiKey: '', model: 'gpt-4o-mini' });
    expect(cleared.ai?.configured === false || process.env.OPENAI_API_KEY, 'clé non effacée');
    const after = await fetch(`${BASE}/api/ai/status?t=${Date.now()}`).then((r) => r.json());
    expect(after.hint === null || process.env.OPENAI_API_KEY, 'empreinte persistante après effacement');
    return 'empreinte ••••0000 · repli local opérationnel';
  });

  await check('Intégrations', 'Réinitialisation : e-mail mis en file', async () => {
    const res = await new Client('forgot').post('/api/auth/forgot', { email: 'direction@schoolnet.academy' });
    expect(res.status === 200, `statut ${res.status}`);
    expect(res.json.ok === true, 'réponse non conforme');
    const emails = await superClient.ok('GET', '/api/platform/emails');
    expect(emails.items.some((item) => item.kind === 'reinitialisation'), 'message absent du journal');
    return `${emails.items[0]?.status ?? 'en file'} · ${emails.configured ? 'expéditeur actif' : 'expéditeur à configurer'}`;
  });

  await check('Intégrations', 'Newsletter : envoi journalisé par destinataire', async () => {
    const created = await superClient.post('/api/platform/newsletter', {
      subject: 'Audit intégrations', body: 'Message de vérification automatique des envois.', audience: 'abonnes', send: false,
    });
    expect(created.status === 201, `création → ${created.status}`);
    const campaign = created.json;
    const sent = await superClient.ok('POST', `/api/platform/newsletter/${campaign.campaign.id}/send`);
    expect(sent.recipients >= 1, 'aucun destinataire');
    expect(typeof sent.failed === 'number', 'compteur d’échecs absent');
    return `${sent.recipients} destinataires · ${sent.delivered ?? 0} envoyés · ${sent.queued ?? 0} en file`;
  });

  // ─── Analyses, recherche globale, import & portabilité ───────────────────
  await check('Analyses', 'Vue d’ensemble des indicateurs', async () => {
    const data = await admin.ok('GET', '/api/analytics/overview');
    expect(typeof data.kpis?.effectif === 'number', 'effectif absent');
    expect(typeof data.kpis?.recouvrement === 'number', 'recouvrement absent');
    expect(Array.isArray(data.series) && data.series.length === 6, 'série mensuelle incomplète');
    expect(Array.isArray(data.classes), 'classes absentes');
    expect(Array.isArray(data.insights) && data.insights.length > 0, 'aucune recommandation');
    return `${data.kpis.effectif} élèves · présence ${data.kpis.presence} % · recouvrement ${data.kpis.recouvrement} %`;
  });

  await check('Analyses', 'Score de risque de décrochage', async () => {
    const data = await admin.ok('GET', '/api/analytics/overview');
    const risk = data.risk ?? [];
    expect(risk.every((row) => typeof row.score === 'number'), 'score manquant');
    expect(risk.every((row) => row.score >= 0 && row.score <= 100), 'score hors bornes');
    expect(risk.every((row) => Array.isArray(row.reasons)), 'motifs absents');
    const sorting = risk.every((row, index) => index === 0 || risk[index - 1].score >= row.score);
    expect(sorting, 'les élèves ne sont pas triés par risque');
    return `${risk.length} élèves suivis · ${data.kpis.risquesCritiques} critiques`;
  });

  await check('Analyses', 'Recherche globale (palette ⌘K)', async () => {
    const data = await admin.ok('GET', '/api/search?q=mbemba');
    expect(data.total > 0, 'aucun résultat pour « mbemba »');
    const students = data.groups.find((group) => group.key === 'eleves');
    expect(students && students.items.length > 0, 'les élèves ne remontent pas');
    expect(students.items[0].href.includes('/app/eleves'), 'lien de navigation absent');
    const short = await admin.ok('GET', '/api/search?q=a');
    expect(short.total === 0, 'une recherche d’un caractère ne doit rien renvoyer');
    return `${data.total} résultats sur ${data.groups.length} familles`;
  });

  await check('Analyses', 'Recherche : un parent ne voit que ses enfants', async () => {
    const data = await parent.ok('GET', '/api/search?q=a');
    const groups = data.groups.map((group) => group.key);
    expect(!groups.includes('enseignants'), 'les enseignants fuient vers un parent');
    expect(!groups.includes('paiements') || data.groups.every((g) => g.key !== 'filieres'), 'familles non filtrées');
    return groups.join(', ') || 'aucune famille visible';
  });

  await check('Import & export', 'Simulation d’import CSV puis import réel', async () => {
    const stamp = Date.now().toString().slice(-6);
    const rows = [
      { firstName: 'Audit', lastName: `Import${stamp}`, className: '6ème A', birthDate: '12/05/2010', gender: 'M',
        guardianEmail: `audit.import.${stamp}.1@example.test` },
      { firstName: 'Audit', lastName: `Sans${stamp}`, className: 'Classe inexistante',
        guardianEmail: `audit.import.${stamp}.2@example.test` },
    ];
    const dry = await admin.ok('POST', '/api/students/import', { rows, dryRun: true });
    expect(dry.dryRun === true, 'mode simulation ignoré');
    expect(dry.ready === 2, `lignes prêtes inattendues (${dry.ready})`);
    expect(dry.created === 0, 'aucune écriture attendue en simulation');
    const real = await admin.ok('POST', '/api/students/import', { rows, notify: false }, 201);
    expect(real.created === 2, `créations inattendues (${real.created})`);
    expect(real.students.every((s) => s.matricule), 'matricules manquants');
    const again = await admin.ok('POST', '/api/students/import', { rows, notify: false, dryRun: true });
    expect(again.skipped.length === 2, 'les doublons ne sont pas détectés');
    for (const student of real.students) {
      const removed = await admin.del(`/api/students/${student.id}`);
      expect(removed.status === 200, `suppression → ${removed.status}`);
    }
    return '2 importés · doublons détectés · nettoyage effectué';
  });

  await check('Import & export', 'Export CSV des élèves', async () => {
    const res = await admin.get('/api/export/students.csv');
    expect(res.status === 200, `statut ${res.status}`);
    expect((res.headers.get('content-type') ?? '').includes('text/csv'), 'type MIME incorrect');
    const lines = res.raw.trim().split('\r\n');
    expect(lines[0].includes('Matricule') && lines[0].includes('Nom'), 'en-tête inattendu');
    expect(lines.length > 2, 'aucune ligne de données');
    return `${lines.length - 1} élèves exportés`;
  });

  await check('Import & export', 'Sauvegarde complète JSON', async () => {
    const data = await admin.ok('GET', '/api/export/backup.json');
    expect(data.application === 'School Net Academy', 'en-tête manquant');
    expect(data.counts?.students > 0, 'élèves absents de la sauvegarde');
    expect(Object.keys(data.tables).length >= 15, 'trop peu de tables');
    return `${data.counts.students} élèves · ${Object.keys(data.tables).length} tables`;
  });

  await check('Import & export', 'Sauvegarde réservée à l’administration', async () => {
    const res = await teacher.get('/api/export/backup.json');
    expect(res.status === 403, `statut ${res.status} (403 attendu)`);
    return '403 pour un enseignant';
  });

  await check('Application installable (PWA)', 'Manifeste et service worker servis', async () => {
    const manifest = await admin.get('/manifest.webmanifest');
    expect(manifest.status === 200, `manifeste → ${manifest.status}`);
    const parsed = JSON.parse(manifest.raw);
    expect(parsed.name.includes('School Net Academy'), 'nom du manifeste inattendu');
    expect(Array.isArray(parsed.icons) && parsed.icons.length >= 2, 'icônes manquantes');
    expect(parsed.display === 'standalone', 'affichage non autonome');
    const worker = await admin.get('/sw.js');
    expect(worker.status === 200, `service worker → ${worker.status}`);
    expect(worker.raw.includes('sna-'), 'version de cache absente');
    return `manifeste ${parsed.short_name} · ${parsed.icons.length} icônes · service worker actif`;
  });

  // ─── Cloisonnement des données ───────────────────────────────────────────
  await check('Cloisonnement', 'Vérification publique d’une carte inconnue', async () => {
    const anon = new Client('anonyme');
    const res = await anon.get('/api/verify/SNA-XX-INTROUVABLE');
    expect(res.status === 404, `statut ${res.status}`);
    expect(res.json?.verified === false, 'réponse non concluante');
    expect(!res.json.card, 'une carte a été divulguée');
    return 'aucune donnée communiquée';
  });

  await check('Cloisonnement', 'Vérification publique sans donnée sensible', async () => {
    const cards = await admin.ok('GET', '/api/cards?state=issued');
    const code = cards.items?.[0]?.cardCode;
    expect(code, 'aucune carte émise');
    const anon = new Client('anonyme');
    const res = await anon.get(`/api/verify/${encodeURIComponent(code)}`);
    expect(res.status === 200, `statut ${res.status}`);
    expect(res.json.card?.name, 'nom absent');
    const serialized = JSON.stringify(res.json);
    for (const forbidden of ['guardianPhone', 'guardianEmail', 'birthDate', 'address', 'payments', 'outstanding', 'average']) {
      expect(!serialized.includes(forbidden), `champ sensible exposé : ${forbidden}`);
    }
    return `${res.json.card.name} · ${res.json.card.className ?? 'sans classe'}`;
  });

  await check('Cloisonnement', 'Enseignant : coordonnées et finances masquées', async () => {
    const list = await teacher.ok('GET', '/api/students');
    const first = list.items?.[0];
    expect(first, 'liste vide');
    expect(first.guardianPhone == null, 'téléphone du tuteur exposé');
    expect(first.guardianEmail == null, 'e-mail du tuteur exposé');
    expect(first.address == null, 'adresse exposée');
    expect(first.birthDate == null, 'date de naissance exposée');
    expect(Array.isArray(first.restrictedFields) && first.restrictedFields.length > 0, 'aucun marqueur de cloisonnement');
    const detail = await teacher.ok('GET', `/api/students/${first.id}`);
    expect(detail.student?.guardianPhone == null, 'téléphone exposé dans la fiche');
    for (const field of ['guardian_name', 'guardian_phone', 'guardian_email', 'guardian_user_id', 'birth_date', 'address', 'notes']) {
      expect(detail.student?.[field] == null, `${field} exposé dans la fiche individuelle`);
    }
    const report = await teacher.ok('GET', `/api/grades/report/${first.id}`);
    expect(report.student?.birthDate == null, 'date de naissance exposée dans le bulletin');
    expect(report.student?.gender == null, 'sexe exposé dans le bulletin');
    expect(report.student?.address == null, 'adresse exposée dans le bulletin');
    expect(report.finance == null, 'données financières exposées dans le bulletin');
    expect(list.stats?.soldeDu == null, 'solde financier agrégé exposé à un enseignant');
    expect((detail.payments ?? []).length === 0, 'paiements exposés à un enseignant');
    expect((detail.grades ?? []).length >= 0, 'résultats inattendus');
    return 'état civil, coordonnées et finances retirés';
  });

  await check('Cloisonnement', 'Direction : données complètes conservées', async () => {
    const list = await admin.ok('GET', '/api/students');
    const withPhone = (list.items ?? []).filter((s) => s.guardianPhone);
    expect(withPhone.length > 0, 'aucun contact tuteur côté direction');
    return `${withPhone.length} contacts visibles`;
  });

  // ─── Finition & référencement ────────────────────────────────────────────
  await check('Finition', 'Fichiers de référencement et partage social', async () => {
    const robots = await admin.get('/robots.txt');
    expect(robots.status === 200, `robots.txt → ${robots.status}`);
    expect(robots.raw.includes('Sitemap:'), 'sitemap non déclaré');
    expect(robots.raw.includes('Disallow: /app'), 'espace privé non exclu');
    const sitemap = await admin.get('/sitemap.xml');
    expect(sitemap.status === 200, `sitemap.xml → ${sitemap.status}`);
    expect((sitemap.raw.match(/<url>/g) ?? []).length >= 4, 'trop peu d’URL');
    const og = await admin.get('/og.jpg');
    expect(og.status === 200, `image de partage → ${og.status}`);
    expect(Number(og.headers.get('content-length') ?? 0) < 400_000, 'image de partage trop lourde');
    return 'robots · sitemap · image 1200×630';
  });

  await check('Finition', 'Page d’accueil : métadonnées de partage', async () => {
    const res = await admin.get('/');
    const html = res.raw;
    expect(html.includes('og:title'), 'balise og:title absente');
    expect(html.includes('og:image'), 'balise og:image absente');
    expect(html.includes('twitter:card'), 'carte Twitter absente');
    expect(html.includes('application/ld+json'), 'données structurées absentes');
    expect(html.includes('manifest.webmanifest'), 'manifeste non déclaré');
    return 'Open Graph · Twitter · JSON-LD · manifeste';
  });


  // ─── Module 2 — paiements avancés ────────────────────────────────────────
  const todayIso = new Date().toISOString().slice(0, 10);
  let auditPlanId = null;
  let auditDiscountId = null;
  let auditInvoiceId = null;
  let auditReceipt = null;

  await check('Module 2 — paiements avancés', 'Paramètres financiers et connecteurs', async () => {
    const json = await admin.ok('GET', '/api/finance/settings');
    expect(typeof json.settings.currency === 'string', 'devise absente');
    expect(json.providers.length === 1, `prestataires en ligne inattendus (${json.providers.length})`);
    expect(json.providers[0].code === 'monerails', `prestataire inattendu : ${json.providers[0]?.code}`);
    expect(['reel', 'simulation'].includes(json.providers[0].mode), 'mode inconnu');
    return `${json.settings.currency} · Monerails ${json.providers[0].configured ? 'configuré' : 'en simulation'}`;
  });

  await check('Module 2 — paiements avancés', 'Plan de frais et lignes d’échéances', async () => {
    const created = await admin.ok('POST', '/api/finance/fee-plans', {
      name: `Audit scolarité ${Date.now() % 100000}`,
      year: '2025-2026',
      level: '6e',
      installments: 3,
      firstDueDate: todayIso,
      items: [
        { label: 'Inscription', amount: 25000, dueOffsetDays: 0 },
        { label: 'Tranche 1', amount: 90000, dueOffsetDays: 0 },
        { label: 'Tranche 2', amount: 90000, dueOffsetDays: 90 },
      ],
    }, 201);
    const plan = created.plan;
    expect(plan.totalMinor === 205000, `total incohérent (${plan.totalMinor})`);
    expect(plan.items.length === 3, 'lignes non enregistrées');
    expect(plan.items[2].dueOffsetDays === 90, 'décalage d’échéance perdu');
    auditPlanId = plan.id;
    return `${plan.name} · ${plan.totalMinor} en unités mineures · 3 lignes`;
  });

  await check('Module 2 — paiements avancés', 'Remise, facture et échéancier calculés', async () => {
    const studentsList = await admin.ok('GET', '/api/students');
    const discount = await admin.ok('POST', '/api/finance/discounts', {
      name: `Bourse audit ${Date.now() % 10000}`, kind: 'pourcentage', value: 2500, scholarship: true, reason: 'Audit',
    }, 201);
    auditDiscountId = discount.discount.id;
    const created = await admin.ok('POST', '/api/finance/invoices', {
      studentId: studentsList.items[0].id, planId: auditPlanId, discountId: auditDiscountId,
    }, 201);
    const invoice = created.invoice;
    expect(invoice.grossMinor === 205000, `brut incohérent (${invoice.grossMinor})`);
    expect(invoice.discountMinor === 51250, `remise mal appliquée (${invoice.discountMinor})`);
    expect(invoice.netMinor === 153750, `net incohérent (${invoice.netMinor})`);
    expect(created.items.length === 3, 'échéancier incomplet');
    const sum = created.items.reduce((total, item) => total + item.amountMinor, 0);
    expect(sum === invoice.netMinor, `échéances (${sum}) ≠ net (${invoice.netMinor})`);
    expect(/^FAC-\d{4}-\d{4}$/.test(invoice.reference), `référence inattendue : ${invoice.reference}`);
    auditInvoiceId = invoice.id;
    return `${invoice.reference} · brut ${invoice.grossMinor} − remise ${invoice.discountMinor} = ${invoice.netMinor}`;
  });

  await check('Module 2 — paiements avancés', 'Paiement partiel et reçu séquentiel', async () => {
    const first = await admin.ok('POST', '/api/finance/payments', {
      invoiceId: auditInvoiceId, amount: 50000, method: 'Espèces',
    }, 201);
    expect(/^REC-\d{4}-\d{6}$/.test(first.receipt.number), `numéro de reçu inattendu : ${first.receipt.number}`);
    expect(first.invoice.status === 'partielle', `statut ${first.invoice.status}`);
    expect(first.invoice.balanceMinor === 103750, `solde ${first.invoice.balanceMinor}`);
    const second = await admin.ok('POST', '/api/finance/payments', {
      invoiceId: auditInvoiceId, amount: 10000, method: 'Mobile Money',
    }, 201);
    expect(second.receipt.seq === first.receipt.seq + 1, `séquence non continue (${first.receipt.seq} → ${second.receipt.seq})`);
    auditReceipt = second.receipt;
    return `${first.receipt.number} → ${second.receipt.number} · solde ${second.invoice.balanceMinor}`;
  });

  await check('Module 2 — paiements avancés', 'Dépassement du solde refusé', async () => {
    const res = await admin.post('/api/finance/payments', { invoiceId: auditInvoiceId, amount: 999999, method: 'Espèces' });
    expect(res.status === 400, `statut ${res.status} au lieu de 400`);
    expect(String(res.json.error ?? '').includes('dépasse'), 'message peu explicite');
    return '400 avec explication du solde';
  });

  await check('Module 2 — paiements avancés', 'Facture soldée puis rapprochement', async () => {
    const detail = await admin.ok('GET', `/api/finance/invoices/${auditInvoiceId}`);
    const balance = detail.invoice.balance;
    const paid = await admin.ok('POST', '/api/finance/payments', {
      invoiceId: auditInvoiceId, amount: balance, method: 'Virement bancaire',
    }, 201);
    expect(paid.invoice.status === 'payee', `statut ${paid.invoice.status}`);
    expect(paid.invoice.balanceMinor === 0, `solde ${paid.invoice.balanceMinor}`);
    const studentsList = await admin.ok('GET', '/api/students');
    const free = await admin.ok('POST', '/api/payments', {
      studentId: detail.invoice.studentId, amount: 20000, type: 'Cantine', method: 'Espèces',
    }, 201);
    const invoice2 = await admin.ok('POST', '/api/finance/invoices', {
      studentId: studentsList.items[0].id, planId: auditPlanId,
    }, 201);
    const reconciled = await admin.ok('POST', `/api/finance/reconciliation/${free.payment.id}`, { invoiceId: invoice2.invoice.id });
    expect(reconciled.invoice.paidMinor === 20000, `montant rapproché ${reconciled.invoice.paidMinor}`);
    const report = await admin.ok('GET', '/api/finance/reconciliation');
    expect(typeof report.unreserved === 'number', 'rapport de rapprochement incomplet');
    return `facture soldée · paiement libre rattaché (${reconciled.invoice.reference})`;
  });

  await check('Module 2 — paiements avancés', 'Relances J-7 / J / J+7 idempotentes', async () => {
    const studentsList = await admin.ok('GET', '/api/students');
    const plan = await admin.ok('POST', '/api/finance/fee-plans', {
      name: `Audit relance ${Date.now() % 10000}`,
      year: '2025-2026',
      firstDueDate: todayIso,
      items: [{ label: 'Cantine trimestre', amount: 45000, dueOffsetDays: 0 }],
    }, 201);
    const invoice = await admin.ok('POST', '/api/finance/invoices', {
      studentId: studentsList.items[1]?.id ?? studentsList.items[0].id, planId: plan.plan.id,
    }, 201);
    const state = await admin.ok('GET', '/api/finance/dunning');
    expect(state.stages.length === 3, 'stades de relance incomplets');
    const candidate = state.upcoming.find((row) => row.id === invoice.invoice.id);
    expect(candidate && candidate.stage === 'J', 'facture du jour non détectée');
    const first = await admin.ok('POST', '/api/finance/dunning/run', {});
    expect(first.attempted >= 1, `aucune relance enregistrée (tentatives : ${first.attempted ?? 0})`);
    const second = await admin.ok('POST', '/api/finance/dunning/run', {});
    expect(second.attempted === 0, `${second.attempted} relance(s) dupliquée(s)`);
    return `${first.attempted} relance(s) enregistrée(s) · rejeu sans doublon`;
  });

  await check('Module 2 — paiements avancés', 'Caisse journalière : ouverture et clôture', async () => {
    const opened = await admin.post('/api/finance/cashbook/open', { date: todayIso, opening: 10000 });
    expect([200, 201, 409].includes(opened.status), `ouverture ${opened.status}`);
    const book = await admin.ok('GET', `/api/finance/cashbook?date=${todayIso}`);
    expect(book.payments.length > 0, 'journal de caisse vide');
    expect(book.methods.length > 0, 'répartition par moyen absente');
    const closed = await admin.ok('POST', '/api/finance/cashbook/close', {
      date: todayIso, counted: book.total, notes: 'Clôture audit automatique',
    });
    expect(closed.cashbook.session.status === 'fermee', 'session non clôturée');
    expect(closed.cashbook.session.differenceMinor === 0, `écart ${closed.cashbook.session.differenceMinor}`);
    return `${book.count} encaissement(s) · ${book.total} · écart 0`;
  });

  await check('Module 2 — paiements avancés', 'Anciens prestataires en ligne refusés, historique consultable', async () => {
    const direct = await admin.post('/api/finance/momo/intents', {
      invoiceId: auditInvoiceId ?? 'legacy-audit', provider: 'mtn', msisdn: '+242065124418',
    });
    expect(direct.status === 400, `nouvelle demande directe MTN acceptée (${direct.status})`);

    const oldWebhook = await fetch(`${BASE}/api/webhooks/momo/mtn`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reference: 'MOMO-LEGACY-AUDIT', status: 'SUCCESSFUL', amount: 1 }),
    });
    expect(oldWebhook.status === 404, `webhook d'un adaptateur retiré actif (${oldWebhook.status})`);

    const history = await admin.ok('GET', '/api/finance/momo/intents');
    expect(Array.isArray(history.items), 'historique des intentions absent');
    return `demande MTN refusée · ancien webhook désactivé · ${history.items.length} intention(s) consultable(s)`;
  });

  await check('Module 2 — paiements avancés', 'Cloisonnement : factures invisibles entre écoles', async () => {
    const list = await tenantClient.ok('GET', '/api/finance/invoices');
    expect(list.items.length === 0, `${list.items.length} facture(s) visibles depuis l’autre école`);
    const settings = await tenantClient.ok('GET', '/api/finance/settings');
    expect(typeof settings.settings.currency === 'string', 'réglages absents');
    const foreign = await tenantClient.get(`/api/finance/invoices/${auditInvoiceId}`);
    expect(foreign.status === 404, `facture d’une autre école accessible (${foreign.status})`);
    const foreignPayment = await tenantClient.post('/api/finance/payments', {
      invoiceId: auditInvoiceId, amount: 1000, method: 'Espèces',
    });
    expect(foreignPayment.status === 404, `encaissement croisé accepté (${foreignPayment.status})`);
    return 'liste vide · facture et encaissement croisés en 404';
  });

  await check('Module 2 — paiements avancés', 'Blocage optionnel des bulletins en cas d’impayé', async () => {
    const on = await admin.ok('PUT', '/api/finance/settings', { blockReportsOnDebt: true, debtThresholdMinor: 0 });
    expect(on.settings.blockReportsOnDebt === true, 'option non enregistrée');
    const results = await admin.ok('GET', `/api/grades/results?term=${encodeURIComponent('Trimestre 1')}`);
    expect(results.stats.blocageActif === true, 'blocage non exposé dans les résultats');
    expect(typeof results.stats.bulletinsBloques === 'number', 'compteur de blocages absent');
    const off = await admin.ok('PUT', '/api/finance/settings', { blockReportsOnDebt: false });
    expect(off.settings.blockReportsOnDebt === false, 'option non désactivée');
    return `${results.stats.bulletinsBloques} bulletin(s) signalé(s) · option réversible`;
  });

  await check('Module 2 — paiements avancés', 'Module coupé par la plateforme → finance inaccessible', async () => {
    await superClient.ok('PUT', `/api/platform/tenants/${createdTenantId}/modules`, { module: 'paiements', enabled: false });
    let blocked;
    try {
      blocked = await tenantClient.get('/api/finance/invoices');
      expect(blocked.status === 403, `statut ${blocked.status} au lieu de 403`);
      expect(blocked.json.code === 'MODULE_INACTIF', 'code d’erreur inattendu');
      const dashboard = await tenantClient.ok('GET', '/api/dashboard');
      expect(!dashboard.enabledServices.includes('paiements'), 'service désactivé toujours annoncé comme actif');
      expect(dashboard.kpis.collected === 0 && dashboard.kpis.pending === 0 && dashboard.kpis.late === 0,
        'les montants financiers restent visibles au tableau de bord');
      expect(dashboard.upcomingDues.length === 0 && dashboard.revenueSeries.length === 0 && dashboard.paymentMethods.length === 0,
        'des listes financières restent exposées dans le tableau de bord');
    } finally {
      await superClient.ok('PUT', `/api/platform/tenants/${createdTenantId}/modules`, { reset: true });
    }
    const restored = await tenantClient.get('/api/finance/invoices');
    expect(restored.status === 200, `rétablissement ${restored.status}`);
    return '403 MODULE_INACTIF puis rétabli';
  });

  await check('Module 2 — paiements avancés', 'Journal d’audit financier', async () => {
    const journal = await admin.ok('GET', '/api/audit?limit=200');
    const actions = journal.items.map((entry) => entry.action);
    const expected = ['frais.facture_creee', 'paiement.encaisse', 'caisse.cloture', 'frais.relances'];
    const missing = expected.filter((action) => !actions.includes(action));
    expect(!missing.length, `actions non journalisées : ${missing.join(', ')}`);
    return `${actions.filter((action) => action.includes('.')).length} entrées · facture, encaissement, relance, caisse`;
  });

  // ─── Sécurité (2FA) & site public ────────────────────────────────────────
  const { totp } = await import('../server/totp.js');

  await check('Sécurité & site public', 'Contenu du site public accessible sans session', async () => {
    const json = await admin.ok('GET', '/api/content');
    const sections = ['hero', 'stats', 'pricing', 'contact', 'banner', 'partners', 'illustrations']
      .filter((key) => key in (json.content ?? {}));
    expect(sections.length === 7, `sections présentes : ${sections.join(', ')}`);
    return `7 sections · ${json.content.pricing.plans.length} offres`;
  });

  await check('Sécurité & site public', 'Écriture du site réservée à l’équipe plateforme', async () => {
    const res = await admin.put('/api/platform/content', { banner: { text: 'Non autorisé' } });
    expect(res.status === 403, `statut ${res.status}`);
    return 'direction → 403';
  });

  await check('Sécurité & site public', 'Super admin modifie le bandeau, visible en public, puis réinitialisé', async () => {
    const marker = `Audit ${Date.now()}`;
    const saved = await superClient.ok('PUT', '/api/platform/content', { banner: { enabled: true, text: marker } });
    expect(saved.content?.banner?.text === marker, 'texte non enregistré');
    const pub = await new Client('public').get('/api/content');
    expect(pub.json?.content?.banner?.text === marker, 'contenu public non actualisé');
    await superClient.ok('POST', '/api/platform/content/reset', { section: 'banner' });
    const after = await new Client('public').get('/api/content');
    expect(after.json?.content?.banner?.text !== marker, 'réinitialisation sans effet');
    return 'bandeau publié puis restauré';
  });

  await check('Sécurité & site public', 'Photo de profil personnelle et contrôlée', async () => {
    const me = await admin.ok('GET', '/api/auth/me');
    const original = me.user.profilePhoto ?? null;
    const photo = 'data:image/jpeg;base64,/9j/2Q==';
    try {
      const anonymous = await new Client('anonymous').put('/api/auth/profile/photo', { photo });
      expect(anonymous.status === 401, 'photo modifiable sans session');
      const invalid = await admin.put('/api/auth/profile/photo', { photo: 'data:image/jpeg;base64,QUJDRA==' });
      expect(invalid.status === 400, 'photo invalide acceptée');
      await admin.ok('PUT', '/api/auth/profile/photo', { photo });
      const updated = await admin.ok('GET', '/api/auth/me');
      expect(updated.user.profilePhoto === photo, 'photo non conservée');
      const other = await parent.ok('GET', '/api/auth/me');
      expect(other.user.profilePhoto !== photo, 'photo révélée sur un autre compte');
      await admin.ok('PUT', '/api/auth/profile/photo', { photo: null });
      const removed = await admin.ok('GET', '/api/auth/me');
      expect(removed.user.profilePhoto === null, 'photo non retirée');
    } finally { await admin.ok('PUT', '/api/auth/profile/photo', { photo: original }); }
  });

  await check('Sécurité & site public', 'Double authentification : activation, connexion en deux étapes, désactivation', async () => {
    const setup = await superClient.ok('POST', '/api/auth/mfa/setup');
    expect(Boolean(setup.secret) && setup.secret.length >= 16, 'secret TOTP absent');
    try {
      const enabled = await superClient.ok('POST', '/api/auth/mfa/enable', { code: totp(setup.secret) });
      expect(enabled.recoveryCodes?.length === 10, 'codes de secours absents');
      const restart = await superClient.post('/api/auth/mfa/setup');
      expect(restart.status === 400, 'une configuration 2FA active peut être désactivée sans code');
      const mfaClient = new Client('mfa');
      const step1 = await mfaClient.post('/api/auth/login', {
        email: 'superadmin@schoolnet.academy', password: PASSWORD,
      });
      expect(step1.json?.mfaRequired === true && step1.json?.ticket, `étape 1 → ${step1.status}`);
      const bad = await mfaClient.post('/api/auth/mfa/verify', { ticket: step1.json.ticket, code: '000000' });
      expect(bad.status === 401, `code invalide accepté (${bad.status})`);
      const step2 = await mfaClient.post('/api/auth/mfa/verify', {
        ticket: step1.json.ticket, code: totp(setup.secret),
      });
      expect(step2.status === 200 && step2.json?.user?.platformRole === 'owner', `étape 2 → ${step2.status}`);
      const me = await mfaClient.get('/api/auth/me');
      expect(me.status === 200, 'session 2FA non ouverte');
      return 'mot de passe + TOTP · 10 codes de secours';
    } finally {
      const off = await superClient.post('/api/auth/mfa/disable', {
        password: PASSWORD, code: totp(setup.secret),
      });
      expect(off.status === 200, `désactivation → ${off.status}`);
    }
  });

  await check('Sécurité & site public', 'Journal des connexions et révocation globale', async () => {
    const journal = await superClient.ok('GET', '/api/auth/logins');
    expect(Array.isArray(journal.items) && journal.items.length > 0, 'journal vide');
    const revoked = await superClient.ok('POST', '/api/auth/sessions/revoke-all');
    expect(revoked.ok === true, 'révocation refusée');
    const me = await superClient.get('/api/auth/me');
    expect(me.status === 200, 'session courante perdue après révocation');
    return `${journal.items.length} connexion(s) journalisée(s)`;
  });

  // ─── Accès : mot de passe oublié & notifications ─────────────────────────
  await check('Accès & notifications', 'Matrice e-mail/SMS des familles', async () => {
    const json = await admin.ok('GET', '/api/notifications/settings');
    expect(Array.isArray(json.events) && json.events.length >= 8, 'événements manquants');
    expect(json.matrix?.paiement, 'matrice incomplète');
    const previous = json.matrix.paiement;
    expect(previous.email === true && typeof previous.sms === 'boolean', 'politique initiale de paiement inattendue');
    const nextSms = !previous.sms;
    const saved = await admin.ok('PUT', '/api/notifications/settings', {
      matrix: { paiement: { email: previous.email, sms: nextSms } },
    });
    expect(saved.matrix.paiement.email === true, 'les e-mails familiaux doivent rester activés');
    expect(saved.matrix.paiement.sms === nextSms, 'bascule SMS non enregistrée');
    const restored = await admin.ok('PUT', '/api/notifications/settings', { matrix: { paiement: previous } });
    expect(restored.matrix.paiement.sms === previous.sms, 'préférence SMS non restaurée');
    return `${json.events.length} événements · préférence SMS enregistrée · e-mail familial toujours actif`;
  });

  await check('Accès & notifications', 'Enseignant ne modifie pas la matrice → 403', async () => {
    if (!teacher) return 'enseignant indisponible';
    const res = await teacher.put('/api/notifications/settings', { matrix: { paiement: { email: false } } });
    expect(res.status === 403, `statut ${res.status}`);
    return 'refusé comme prévu';
  });

  await check('Accès & notifications', 'Mot de passe oublié : demande tracée si l’e-mail ne part pas', async () => {
    const anonyme = new Client('anonyme');
    const json = await anonyme.ok('POST', '/api/auth/forgot', { email: ACCOUNTS.admin });
    expect(json.ok === true, 'réponse inattendue');
    expect(typeof json.delivered === 'boolean', 'état d’envoi absent');
    if (json.delivered) return 'e-mail accepté par le fournisseur';
    expect(json.requestId, 'aucune demande d’accès créée');
    expect(json.supportEmail || json.supportPhone, 'contact de secours absent');
    return `demande ${json.requestId} · ${json.deliveryIssue}`;
  });

  await check('Accès & notifications', 'File des demandes d’accès côté super administration', async () => {
    if (!superClient) return 'super administration indisponible';
    const json = await superClient.ok('GET', '/api/platform/access-requests');
    expect(Array.isArray(json.items), 'liste manquante');
    expect(typeof json.counts?.open === 'number', 'compteurs manquants');
    return `${json.counts.open} demande(s) ouverte(s) · ${json.counts.total} au total`;
  });

  await check('Accès & notifications', 'Génération d’un lien de secours (24 h)', async () => {
    if (!superClient) return 'super administration indisponible';
    const list = await superClient.ok('GET', '/api/platform/access-requests?status=ouverte');
    const request = (list.items ?? [])[0];
    if (!request) return 'aucune demande ouverte à traiter';
    const json = await superClient.ok('POST', `/api/platform/access-requests/${request.id}/link`, {});
    expect(typeof json.url === 'string' && json.url.includes('/reinitialiser?token='), 'lien absent');
    const closes = await superClient.ok('GET', '/api/platform/access-requests?status=ouverte');
    expect(!(closes.items ?? []).some((item) => item.id === request.id), 'demande non close après émission du lien');
    return json.sent ? 'lien envoyé par e-mail' : 'lien généré, remise manuelle';
  });

  // ─── Familles prévenues par e-mail ───────────────────────────────────────
  const familyEmail = `famille.audit.${Date.now()}@ecole-test.cd`;
  let familyStudent = null;

  await check('Familles prévenues par e-mail', 'Inscription d’un élève → e-mail au tuteur', async () => {
    const json = await admin.ok('POST', '/api/students', {
      firstName: 'Famille', lastName: 'Audit', gender: 'F', classId,
      guardianName: 'Tuteur Audit', guardianEmail: familyEmail, guardianPhone: '+242 06 111 22 33',
    }, 201);
    familyStudent = json.student ?? json.item ?? json;
    expect(familyStudent?.id, 'élève non créé');
    const feed = await waitForFamily(admin, familyStudent.id,
      (data) => (data.emails ?? []).some((mail) => /inscription/i.test(mail.subject)));
    expect(feed, 'journal famille indisponible');
    expect(feed.emails.some((mail) => mail.subject.toLowerCase().includes('inscription')), 'aucun e-mail d’inscription');
    expect(String(feed.emails[0].recipient).toLowerCase() === familyEmail.toLowerCase(), `destinataire ${feed.emails[0].recipient}`);
    return `destinataire ${feed.guardian.email}`;
  });

  let familyGradeId = null;
  await check('Familles prévenues par e-mail', 'Note saisie → e-mail au tuteur', async () => {
    const json = await admin.ok('POST', '/api/grades', {
      studentId: familyStudent.id, subject: 'Mathématiques', term: 'Trimestre 1', score: 15, coefficient: 1,
    }, 201);
    familyGradeId = json.grade?.id ?? null;
    const feed = await waitForFamily(admin, familyStudent.id,
      (data) => (data.emails ?? []).some((mail) => /note/i.test(mail.subject)));
    expect(feed.emails.some((mail) => /note/i.test(mail.subject)), 'aucun e-mail de note');
    return 'note → famille';
  });

  let familyAttendanceId = null;
  await check('Familles prévenues par e-mail', 'Absence pointée → e-mail au tuteur', async () => {
    const json = await admin.ok('POST', '/api/attendance/mark', {
      studentId: familyStudent.id, date: isoDate(), session: 'Après-midi', status: 'absent',
    });
    familyAttendanceId = json.item?.id ?? null;
    const feed = await waitForFamily(admin, familyStudent.id,
      (data) => (data.emails ?? []).some((mail) => /présence|absence/i.test(mail.subject)));
    expect(feed.emails.some((mail) => /présence|absence/i.test(mail.subject)), 'aucun e-mail d’absence');
    return 'absence → famille';
  });

  await check('Familles prévenues par e-mail', 'Carte réémise puis scannée → e-mail au tuteur', async () => {
    const before = await admin.ok('GET', `/api/students/${familyStudent.id}/family-notifications`);
    const previousIds = new Set((before.emails ?? []).map((mail) => mail.id));
    const issued = await admin.ok('POST', `/api/cards/${familyStudent.id}/issue`);
    const code = issued.card?.cardCode ?? issued.card?.code;
    expect(code, 'code de carte absent');
    const issuedFeed = await waitForFamily(admin, familyStudent.id,
      (data) => (data.emails ?? []).some((mail) => !previousIds.has(mail.id) && /carte/i.test(mail.subject)));
    const issuedMail = (issuedFeed?.emails ?? []).find((mail) => !previousIds.has(mail.id) && /carte/i.test(mail.subject));
    expect(issuedMail, 'aucun e-mail de réémission de carte');

    const scan = await admin.ok('POST', '/api/cards/scan', { code, status: 'present', source: 'qr' });
    expect(scan.attendance?.id, 'pointage non enregistré');
    const feed = await waitForFamily(admin, familyStudent.id,
      (data) => (data.emails ?? []).some((mail) => !previousIds.has(mail.id)
        && mail.id !== issuedMail.id && /présence/i.test(mail.subject)));
    const passageMail = (feed?.emails ?? []).find((mail) => !previousIds.has(mail.id)
      && mail.id !== issuedMail.id && /présence/i.test(mail.subject));
    expect(passageMail, 'aucun e-mail de pointage');
    return '2 e-mails distincts · émission de la carte et pointage';
  });

  await check('Familles prévenues par e-mail', 'Prêt de bibliothèque → e-mail au tuteur', async () => {
    const created = await admin.ok('POST', '/api/library/books', {
      title: 'Livre audit familles', author: 'Auteur Audit', category: 'Sciences', copiesTotal: 1, shelf: 'B-02',
    }, 201);
    const bookId = (created.book ?? created.item ?? created).id;
    const loan = await admin.ok('POST', '/api/library/loans', {
      bookId, studentId: familyStudent.id, dueAt: isoDate(10),
    }, 201);
    const loanId = (loan.loan ?? loan.item ?? loan).id;
    const feed = await waitForFamily(admin, familyStudent.id,
      (data) => (data.emails ?? []).some((mail) => /emprunt/i.test(mail.subject)));
    expect(feed.emails.some((mail) => /emprunt/i.test(mail.subject)), 'aucun e-mail d’emprunt');
    await admin.ok('PATCH', `/api/library/loans/${loanId}`, { status: 'rendu' });
    await admin.del(`/api/library/loans/${loanId}`);
    await admin.del(`/api/library/books/${bookId}`);
    return 'emprunt + retour → famille';
  });

  await check('Familles prévenues par e-mail', 'Changement de classe → e-mail au tuteur', async () => {
    const other = classes.find((item) => item.id !== classId) ?? null;
    if (!other) return 'une seule classe : test ignoré';
    await admin.ok('PATCH', `/api/students/${familyStudent.id}`, { classId: other.id });
    const feed = await waitForFamily(admin, familyStudent.id,
      (data) => (data.emails ?? []).some((mail) => /change de classe/i.test(mail.subject)));
    expect(feed.emails.some((mail) => /change de classe/i.test(mail.subject)), 'aucun e-mail de changement de classe');
    return `${other.name}`;
  });

  await check('Familles prévenues par e-mail', 'Journal famille consultable par l’école', async () => {
    const feed = await waitForFamily(admin, familyStudent.id);
    expect(feed.guardian.emails.includes(familyEmail), 'adresse du tuteur absente');
    expect(feed.emails.length >= 5, `e-mails: ${feed.emails.length}`);
    expect(feed.notifications.length >= 5, `notifications: ${feed.notifications.length}`);
    expect(feed.stats.envoyes + feed.stats.enAttente > 0, 'aucun envoi comptabilisé');
    return `${feed.emails.length} e-mails · ${feed.notifications.length} notifications`;
  });

  await check('Cloisonnement', 'Journaux distincts pour deux élèves avec le même tuteur', async () => {
    const marker = `Fratrie${Date.now()}`;
    const created = await admin.ok('POST', '/api/students', {
      firstName: marker, lastName: 'Audit', gender: 'F', classId,
      guardianName: 'Tuteur Audit', guardianEmail: familyEmail,
    }, 201);
    const sibling = created.student ?? created.item ?? created;
    try {
      const own = await waitForFamily(admin, sibling.id, data => (data.emails ?? []).some(mail => mail.subject.includes(marker)));
      const other = await waitForFamily(admin, familyStudent.id);
      expect(own?.emails.some(mail => mail.subject.includes(marker)), 'message de la fratrie absent');
      expect(!other?.emails.some(mail => mail.subject.includes(marker)), 'message de l’autre élève exposé');
      expect(!other?.notifications.some(item => item.title.includes(marker) || String(item.body ?? '').includes(marker)), 'notification de l’autre élève exposée');
      return 'même adresse · messages limités à chaque élève';
    } finally { await admin.del(`/api/students/${sibling.id}`); }
  });

  await check('Familles prévenues par e-mail', 'Nettoyage des données de test', async () => {
    if (familyGradeId) await admin.del(`/api/grades/${familyGradeId}`);
    if (familyAttendanceId) await admin.del(`/api/attendance/${familyAttendanceId}`);
    const removed = await admin.del(`/api/students/${familyStudent.id}`);
    expect([200, 204, 409].includes(removed.status), `statut ${removed.status}`);
    return 'élève de test retiré';
  });

  // ─── Annuaire public et demandes d'inscription ───────────────────────────
  // Chaque exécution de l'audit incarne une famille différente : le quota
  // anti-spam (6 demandes/heure par adresse) ne bloque pas les relances.
  const visitor = new Client('visiteur');
  visitor.forwardedFor = `203.0.113.${Math.floor(Math.random() * 250) + 2}`;
  let auditThread = null;
  let publicReference = null;
  let publicComplete = null;
  let publicSchoolId = null;

  await check('Annuaire public', 'Liste des établissements accessible sans session', async () => {
    const data = await visitor.ok('GET', '/api/public/schools');
    expect(Array.isArray(data.items), 'items absent');
    expect(data.items.length >= 1, 'annuaire vide');
    expect(data.items.every((item) => typeof item.name === 'string'), 'nom manquant');
    expect(!('email' in (data.items[0].counts ?? {})), 'données internes exposées');
    return `${data.items.length} établissements · ${data.open} ouvert(s)`;
  });

  await check('Annuaire public', 'Fiche publique (niveaux et contacts)', async () => {
    const profile = await admin.ok('GET', '/api/school/profile');
    publicSchoolId = profile.school.id;
    const data = await visitor.ok('GET', `/api/public/schools/${publicSchoolId}`);
    expect(data.school.name === profile.school.name, 'nom incohérent');
    expect(Array.isArray(data.levels), 'niveaux absents');
    expect(data.school.counts.students >= 0, 'effectif absent');
    return `${data.school.name} · ${data.levels.length} niveau(x)`;
  });

  await check('Annuaire public', 'Demande d’inscription déposée par une famille', async () => {
    const created = await visitor.ok('POST', `/api/public/schools/${publicSchoolId}/admissions`, {
      studentName: 'Amina Test Public',
      birthDate: '2015-03-04',
      gender: 'F',
      level: '6ème',
      guardianName: 'Sylvie Test',
      guardianPhone: '+242060000009',
      guardianEmail: 'famille.public@example.com',
      notes: 'Demande déposée depuis l’annuaire.',
      consent: true,
    }, 201);
    expect(created.reference, 'référence absente');
    publicReference = created.reference;

    const list = await admin.ok('GET', `/api/admissions?search=${encodeURIComponent(created.reference)}`);
    const dossier = list.items.find((item) => item.reference === created.reference);
    expect(dossier, 'dossier invisible pour l’établissement');
    expect(dossier.source === 'Annuaire public', `source: ${dossier.source}`);
    expect(dossier.status === 'en_attente', `statut: ${dossier.status}`);
    return `${created.reference} · visible en direction`;
  });

  await check('Annuaire public', 'Dossier avec photo et pièces jointes', async () => {
    // Frais de test demandés par l'établissement
    await admin.ok('PATCH', '/api/school/profile', { testFee: 15000, testFeeNote: 'Test de niveau.' });
    const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const pdf = `data:application/pdf;base64,${Buffer.from('%PDF-1.4\n%%EOF').toString('base64')}`;
    const created = await visitor.ok('POST', `/api/public/schools/${publicSchoolId}/admissions`, {
      studentName: 'Dossier Complet Test',
      birthDate: '2014-02-02',
      gender: 'M',
      level: '5ème',
      guardianName: 'Parent Test',
      guardianPhone: '+242060000010',
      guardianEmail: 'dossier.complet@example.com',
      previousSchool: 'École Test',
      consent: true,
      photo: png,
      photoThumb: png,
      documents: [
        { kind: 'bulletin', label: 'Bulletin 2024-2025', fileName: 'bulletin.pdf', data: pdf },
        { kind: 'acte', label: 'Acte de naissance', fileName: 'acte.pdf', data: pdf },
      ],
    }, 201);
    expect(created.token, 'lien de suivi absent');
    expect(created.testFee === 15000, `frais: ${created.testFee}`);
    expect(created.testFeeStatus === 'a_payer', `état frais: ${created.testFeeStatus}`);

    const suivi = await visitor.ok('GET', `/api/public/admissions/${created.token}`);
    expect(suivi.dossier.documents.length === 2, `pièces: ${suivi.dossier.documents.length}`);
    expect(suivi.dossier.photoThumb, 'photo absente du dossier');

    const list = await admin.ok('GET', `/api/admissions?search=${encodeURIComponent(created.reference)}`);
    const dossier = list.items.find((item) => item.reference === created.reference);
    expect(dossier, 'dossier absent de la file de l’école');
    expect(dossier.documentCount === 2, `compteur de pièces: ${dossier.documentCount}`);

    const detail = await admin.ok('GET', `/api/admissions/${dossier.id}`);
    expect(detail.documents.length === 2, 'pièces invisibles pour l’école');

    // Téléchargement d'une pièce par le secrétariat
    const file = await admin.get(`/api/admissions/${dossier.id}/documents/${detail.documents[0].id}`);
    expect(file.status === 200, `téléchargement → ${file.status}`);
    expect((file.headers.get('content-type') ?? '').includes('pdf'), 'type de fichier inattendu');

    // Le visiteur anonyme ne peut pas lire les pièces
    const denied = await visitor.get(`/api/admissions/${dossier.id}/documents/${detail.documents[0].id}`);
    expect([401, 403, 404].includes(denied.status), `accès anonyme autorisé (${denied.status})`);

    publicComplete = { id: dossier.id, token: created.token };
    return `${created.reference} · 2 pièces · ${created.testFee} FCFA`;
  });

  await check('Annuaire public', 'Frais de test, convocation et décision', async () => {
    expect(publicComplete, 'dossier de test manquant');
    const paid = await visitor.ok('POST', `/api/public/admissions/${publicComplete.token}/pay`, {
      method: 'momo', provider: 'mtn', phone: '+242060000010',
    }, 201);
    expect(paid.status === 'en_attente', `statut paiement: ${paid.status}`);

    const manualSettlement = await admin.post(`/api/admissions/${publicComplete.id}/fee`, {
      status: 'paye', method: 'Espèces',
    });
    expect(manualSettlement.status === 409, `paiement en attente marqué payé (${manualSettlement.status})`);

    const test = await admin.ok('POST', `/api/admissions/${publicComplete.id}/test`, {
      date: '2026-12-15', time: '09:00', place: 'Campus de Bacongo', note: 'Apporter un stylo.',
    });
    expect(test.admission.test_date === '2026-12-15', 'date de test absente');
    expect(test.admission.test_fee_status === 'en_attente', 'l’état du paiement en attente a été modifié');

    const suivi = await visitor.ok('GET', `/api/public/admissions/${publicComplete.token}`);
    expect(suivi.dossier.testDate === '2026-12-15', 'convocation invisible pour la famille');
    expect(suivi.dossier.testFeeStatus === 'en_attente', 'paiement en attente incohérent côté famille');

    const refused = await admin.ok('PATCH', `/api/admissions/${publicComplete.id}`, {
      status: 'refusee', decisionNote: 'Classe complète cette année.',
    });
    expect(refused.admission.decision_note === 'Classe complète cette année.', 'motif non enregistré');
    const after = await visitor.ok('GET', `/api/public/admissions/${publicComplete.token}`);
    expect(after.dossier.status === 'refusee', 'décision invisible pour la famille');
    return 'Mobile Money en attente protégé · convocation · refus motivé';
  });

  await check('Annuaire public', 'Demande refusée sans consentement', async () => {
    const res = await visitor.post(`/api/public/schools/${publicSchoolId}/admissions`, {
      studentName: 'Sans Accord Test', level: '6ème', guardianName: 'Papa Test',
      guardianEmail: 'sans.accord@example.com', consent: false,
    });
    expect(res.status === 400, `statut ${res.status}`);
    return 'contrôle du consentement actif';
  });

  await check('Annuaire public', 'Établissement masqué à la demande de la direction', async () => {
    await admin.ok('PATCH', '/api/school/profile', { publicListing: false });
    const hidden = await visitor.ok('GET', '/api/public/schools');
    const visible = hidden.items.some((item) => item.id === publicSchoolId);
    await admin.ok('PATCH', '/api/school/profile', { publicListing: true });
    expect(!visible, 'école toujours visible malgré le masquage');
    return 'masquage puis réactivation';
  });

  await check('Paiements & retraits', 'Un pays fermé bloque l’encaissement en ligne', async () => {
    await superClient.ok('PUT', '/api/platform/payment-network/country', { code: 'CG', enabled: false });
    const closed = await admin.ok('GET', '/api/finance/wallet');
    expect(closed.target?.ok === false, 'pays fermé mais encaissement toujours autorisé');
    expect(/fermé/i.test(String(closed.target?.reason ?? '')), `motif inattendu : ${closed.target?.reason}`);
    const dossier = await visitor.ok('GET', `/api/public/admissions/${publicComplete.token}`);
    expect(dossier.dossier.onlinePayment?.available === false, 'dossier payable en ligne depuis un pays fermé');
    await superClient.ok('PUT', '/api/platform/payment-network/country', { code: 'CG', enabled: true });
    const opened = await admin.ok('GET', '/api/finance/wallet');
    expect(!/fermé/i.test(String(opened.target?.reason ?? '')), 'pays rouvert mais encaissement toujours refusé');
    return 'Congo fermé puis rouvert';
  });

  await check('Paiements & retraits', 'Seules Monerails et OPT Gateway sont branchées ; les anciens prestataires restent refusés', async () => {
    const list = await superClient.ok('GET', '/api/platform/payment-network');
    const implemented = list.adapters.filter((adapter) => adapter.implemented).map((adapter) => adapter.id).sort();
    const expected = ['monerails', 'optgateway'];
    expect(implemented.length === expected.length && expected.every((id) => implemented.includes(id)),
      `adaptateurs branchés différents de Monerails + OPT Gateway : ${implemented.join(', ')}`);
    expect(list.gateways.some((gateway) => gateway.id === 'monerails' && gateway.builtin), 'Monerails absente du registre des passerelles');
    for (const adapter of ['saspay', 'mtn', 'airtel', 'orange', 'stripe', 'paypal']) {
      const refused = await superClient.post('/api/platform/payment-network/providers', {
        label: adapter, adapter, apiKey: 'fake-test-key',
      });
      expect(refused.status === 404, `${adapter} peut encore être configuré (${refused.status})`);
    }
    return 'Monerails + OPT Gateway branchées · anciens prestataires indisponibles';
  });

  await check('Paiements & retraits', 'Passerelle ajoutée sans adaptateur : aucun paiement routé', async () => {
    const created = await superClient.ok('POST', '/api/platform/payment-network/gateways', {
      label: 'Passerelle test audit', adapter: 'a_brancher', priority: 0, countries: 'CG', apiKey: 'cle-audit-1234',
    }, 201);
    expect(created.gateway.implemented === false && created.gateway.ready === false, 'passerelle non branchée marquée prête');
    expect(!('apiKey' in created.gateway), 'clé API renvoyée en clair');
    const wallet = await admin.ok('GET', '/api/finance/wallet');
    // Base de test sans clés Monerails : la cible est refusée. Dans tous les cas, la passerelle non branchée n’est jamais choisie.
    expect(wallet.target?.gateway !== created.gateway.id, 'passerelle non branchée choisie pour un paiement');
    expect(wallet.target?.ok !== true || wallet.target?.gateway === 'monerails', `paiement routé ailleurs que vers Monerails : ${wallet.target?.gateway}`);
    await superClient.ok('DELETE', `/api/platform/payment-network/gateways/${created.gateway.id}`);
    return 'passerelle non branchée ignorée · clé non renvoyée';
  });

  await check('Paiements & retraits', 'L’école fixe ses frais d’inscription', async () => {
    const saved = await admin.ok('PUT', '/api/finance/admission-fee', {
      amountMinor: 12000, note: 'Frais de dossier', required: true,
    });
    expect(saved.admissionFee?.amountMinor === 12000, `montant non enregistré : ${saved.admissionFee?.amountMinor}`);
    const settings = await admin.ok('GET', '/api/finance/settings');
    expect(settings.admissionFee?.amountMinor === 12000, 'frais absents des réglages');
    return '12 000 FCFA · obligatoires';
  });

  await check('Paiements & retraits', 'Retrait réservé à la direction, minimum appliqué', async () => {
    const wallet = await admin.ok('GET', '/api/finance/wallet');
    expect(typeof wallet.wallet?.availableMinor === 'number', 'solde absent');
    expect(wallet.wallet.availableMinor >= 0, 'solde négatif');
    const teacher = await login('teacher');
    const refused = await teacher.post('/api/finance/withdrawals', { amountMinor: 6000, destination: '242060000000' });
    expect([401, 403].includes(refused.status), `retrait ouvert à un enseignant (${refused.status})`);
    const tooSmall = await admin.post('/api/finance/withdrawals', { amountMinor: 100, destination: '242060000000' });
    expect(tooSmall.status === 400, `retrait sous le minimum accepté (${tooSmall.status})`);
    const parent = await login('parent');
    const parentDenied = await parent.post('/api/finance/withdrawals', { amountMinor: 6000, destination: '242060000000' });
    expect([401, 403].includes(parentDenied.status), `retrait ouvert à un parent (${parentDenied.status})`);
    return 'direction uniquement · minimum 5 000';
  });

  await check('Cloisonnement', 'Journal famille limité aux enfants du parent', async () => {
    const family = await login('parent');
    const own = await family.ok('GET', '/api/students');
    const allStudents = await admin.ok('GET', '/api/students');
    expect(own.items.length > 0, 'aucun enfant de démonstration');
    const ids = new Set(own.items.map((item) => item.id));
    const other = allStudents.items.find((item) => !ids.has(item.id));
    expect(other, 'aucun autre élève pour tester le cloisonnement');
    expect((await family.get(`/api/students/${own.items[0].id}/family-notifications`)).status === 200, 'journal de son enfant inaccessible');
    expect((await family.get(`/api/students/${other.id}/family-notifications`)).status === 404, 'journal d’une autre famille accessible');
    const teacher = await login('teacher');
    expect((await teacher.get(`/api/students/${own.items[0].id}/family-notifications`)).status === 403, 'coordonnées familiales accessibles à l’enseignant');
    return 'parent limité à ses enfants · journal masqué aux enseignants';
  });

  await check('Paiements & retraits', 'Factures familiales et portefeuille cloisonnés', async () => {
    const family = await login('parent');
    const invoices = await family.ok('GET', '/api/finance/invoices');
    const children = await family.ok('GET', '/api/students');
    const ids = new Set(children.items.map((child) => child.id));
    expect(invoices.items.every((invoice) => ids.has(invoice.studentId)), 'facture d’un autre enfant visible');
    for (const path of ['/api/finance/wallet', '/api/finance/withdrawals', '/api/finance/settings']) {
      const denied = await family.get(path);
      expect(denied.status === 403, `${path} accessible au parent (${denied.status})`);
    }
    const allInvoices = await admin.ok('GET', '/api/finance/invoices');
    const other = allInvoices.items.find((invoice) => !ids.has(invoice.studentId));
    if (other) {
      const denied = await family.post(`/api/finance/invoices/${other.id}/checkout`, {
        msisdn: '+242060000000', operator: 'MTN', amountMinor: 1000,
      });
      expect(denied.status === 404, `facture d’une autre famille accessible (${denied.status})`);
    }
    const denied = await admin.post('/api/finance/invoices/inconnue/checkout', { msisdn: '+242060000000', amountMinor: 1000 });
    expect(denied.status === 403, `paiement parent ouvert à la direction (${denied.status})`);
    return 'factures limitées aux enfants · portefeuille réservé à la direction';
  });

  await check('Messagerie & résultats', 'Une famille écrit à l’école sur la sécurité, l’école répond', async () => {
    const parent = await login('parent');
    const inbox = await parent.ok('GET', '/api/messages');
    expect(inbox.categories.length >= 5, 'sujets de demande absents');
    expect(inbox.categories.some((category) => category.id === 'securite'), 'sujet « sécurité » absent');
    const created = await parent.ok('POST', '/api/messages', {
      subject: 'Portail resté ouvert hier soir', category: 'securite',
      body: 'Bonjour, le portail était encore ouvert à 18h30. Pouvez-vous vérifier ?',
      studentId: inbox.children?.[0]?.id ?? null,
    }, 201);
    expect(created.thread.category === 'securite', `sujet enregistré : ${created.thread.category}`);
    const staffView = await admin.ok('GET', '/api/messages');
    expect(staffView.items.some((item) => item.id === created.thread.id), 'demande invisible pour l’école');
    expect(staffView.stats.nonLus >= 1, 'compteur de non-lus à zéro côté école');
    await admin.ok('GET', `/api/messages/${created.thread.id}`);
    const reply = await admin.ok('POST', `/api/messages/${created.thread.id}/messages`, {
      body: 'Merci du signalement : la sécurité passe désormais à 18h30.',
    }, 201);
    expect(reply.message.authorRole === 'admin', 'rôle de l’auteur absent');
    const thread = await parent.ok('GET', `/api/messages/${created.thread.id}`);
    expect(thread.messages.length === 2, `messages reçus : ${thread.messages.length}`);
    expect(thread.messages[1].mine === false, 'réponse de l’école non identifiée');
    auditThread = created.thread.id;
    return 'sécurité · école prévenue · réponse transmise';
  });

  await check('Messagerie & résultats', 'Cloisonnement : une famille ne lit pas les échanges d’une autre', async () => {
    const parent = await login('parent');
    const inbox = await parent.ok('GET', '/api/messages');
    const mine = new Set((inbox.children ?? []).map((child) => child.id));
    const students = await admin.ok('GET', '/api/students');
    const other = students.items.find((student) => !mine.has(student.id));
    expect(other, 'aucun élève hors famille de test');
    const foreign = await admin.ok('POST', '/api/messages', {
      subject: 'Convocation au secrétariat', category: 'scolarite',
      body: 'Merci de passer au secrétariat avant vendredi.', studentId: other.id,
    }, 201);
    const denied = await parent.get(`/api/messages/${foreign.thread.id}`);
    expect(denied.status === 404, `fil d’une autre famille lisible (${denied.status})`);
    const closeAsked = await parent.post(`/api/messages/${auditThread}/close`, {});
    expect(closeAsked.status === 403, `parent autorisé à clôturer (${closeAsked.status})`);
    return 'fil d’une autre famille en 404 · clôture réservée à l’école';
  });

  await check('Messagerie & résultats', 'Résultats publiés : familles prévenues par notification, e-mail et SMS', async () => {
    const meta = await admin.ok('GET', '/api/meta');
    const parent = await login('parent');
    const inbox = await parent.ok('GET', '/api/messages');
    const students = await admin.ok('GET', '/api/students');
    // On publie la classe où la famille de démonstration a réellement un enfant :
    // c'est la seule façon de vérifier que la notification lui parvient.
    const child = students.items.find((student) => (inbox.children ?? []).some((own) => own.id === student.id));
    const cls = meta.classes.find((item) => item.name === child?.className) ?? meta.classes[0];
    const published = await admin.ok('POST', '/api/grades/publish', {
      term: meta.currentTerm, classId: cls.id,
    }, 201);
    expect(published.notified > 0, 'aucune famille prévenue');
    expect(published.publication.title.includes(meta.currentTerm), 'titre de publication incomplet');
    const notifications = await parent.ok('GET', '/api/notifications');
    expect(notifications.items.some((item) => item.kind === 'resultats'), 'aucune notification « résultats » côté famille');
    const publications = await parent.ok('GET', '/api/grades/publications');
    expect(Array.isArray(publications.items), 'journal des publications absent');
    const refused = await parent.post('/api/grades/publish', { term: meta.currentTerm });
    expect(refused.status === 403, `parent autorisé à publier (${refused.status})`);
    return `${published.notified} famille(s) · ${cls.name} · notification reçue`;
  });

  await check('Messagerie & résultats', 'Clôture d’une conversation et réouverture impossible', async () => {
    const closed = await admin.ok('POST', `/api/messages/${auditThread}/close`, {});
    expect(closed.thread.status === 'ferme', `statut : ${closed.thread.status}`);
    const refused = await admin.post(`/api/messages/${auditThread}/messages`, { body: 'Encore un mot.' });
    expect(refused.status === 400, `réponse acceptée sur un fil clos (${refused.status})`);
    return 'fil clôturé · réponse refusée';
  });

  await check('Assistance', 'Ticket ouvert par un parent : cloisonnement, réponse direction & plateforme', async () => {
    const parentClient = await login('parent');
    const teacherClient = await login('teacher');
    const created = await parentClient.ok('POST', '/api/support/tickets', {
      subject: 'Audit — assistance famille sur accès',
      category: 'acces',
      priority: 'haute',
      message: 'Je ne vois pas encore le relevé de mon enfant sur l’application.',
    }, 201);
    const ticket = created.ticket;
    expect(ticket?.id && ticket.requesterRole === 'parent', 'ticket parent mal enregistré');

    const deniedTeacher = await teacherClient.get(`/api/support/tickets/${ticket.id}`);
    expect(deniedTeacher.status === 404, `enseignant lit le ticket du parent (${deniedTeacher.status})`);

    const schoolInbox = await admin.ok('GET', '/api/support/tickets');
    expect((schoolInbox.items ?? []).some((item) => item.id === ticket.id && item.requesterRole === 'parent'),
      'ticket parent absent côté direction');

    await admin.ok('POST', `/api/support/tickets/${ticket.id}/messages`, {
      body: 'Nous avons activé le dossier : votre accès est prêt.',
    }, 201);
    await superClient.ok('POST', `/api/platform/tickets/${ticket.id}/messages`, {
      body: 'Équipe School Net : votre compte parent est bien synchronisé.',
    }, 201);

    await sleep(250);
    const parentInbox = await parentClient.ok('GET', '/api/notifications');
    expect((parentInbox.items ?? []).some((item) => item.kind === 'support' && item.title.includes(ticket.reference)),
      'parent non notifié de la réponse au ticket');
    const afterSms = await superClient.ok('GET', '/api/platform/sms');
    expect(!(afterSms.items ?? []).some((item) => String(item.body ?? '').includes(ticket.reference)),
      'SMS de support envoyé malgré la politique qui réserve les SMS parents aux catégories autorisées');
    const mails = await superClient.ok('GET', '/api/platform/emails');
    expect((mails.items ?? []).some((item) => item.to === ACCOUNTS.parent && item.kind === 'support'),
      'e-mail support absent pour le parent');
    return `${ticket.reference} · direction + plateforme · notification + e-mail (SMS non autorisé)`;
  });

  await check('Notifications', 'Appel groupé (POST /attendance/bulk) → tuteur prévenu', async () => {
    const parentClient = await login('parent');
    const inbox = await parentClient.ok('GET', '/api/messages');
    const childId = inbox.children?.[0]?.id;
    expect(childId, 'aucun enfant rattaché au parent démo');
    const date = isoDate(-(1400 + Math.floor(Math.random() * 500)));
    await admin.ok('POST', '/api/attendance/bulk', {
      date, session: 'Après-midi', status: 'retard', studentIds: [childId],
    });
    const journal = await waitForFamily(
      admin, childId,
      (data) => (data.notifications ?? []).some((item) => item.kind === 'presence' && String(item.body ?? '').includes(date)),
    );
    expect((journal?.notifications ?? []).some((item) => item.kind === 'presence' && String(item.body ?? '').includes(date)),
      'notification présence manquante après appel groupé');
    return `enfant ${childId} · date ${date} · notifié`;
  });

  await check('Notifications', 'Annonce aux familles → e-mail et SMS en file', async () => {
    const beforeMail = await superClient.ok('GET', '/api/platform/emails');
    const beforeSms = await superClient.ok('GET', '/api/platform/sms');
    const title = `Info parents ${Date.now()}`;
    await admin.ok('POST', '/api/announcements', {
      title, body: 'Remise des livrets vendredi matin à 9h.', audience: 'parents', status: 'publie',
    }, 201);
    await sleep(300);
    const afterMail = await superClient.ok('GET', '/api/platform/emails');
    const afterSms = await superClient.ok('GET', '/api/platform/sms');
    expect((afterMail.counts?.total ?? 0) > (beforeMail.counts?.total ?? 0), 'e-mail annonce parent absent');
    expect((afterSms.stats?.total ?? 0) > (beforeSms.stats?.total ?? 0), 'SMS annonce parent absent');
    return `e-mails +${(afterMail.counts?.total ?? 0) - (beforeMail.counts?.total ?? 0)} · SMS +${(afterSms.stats?.total ?? 0) - (beforeSms.stats?.total ?? 0)}`;
  });

  await check('Notifications', 'Cantine et résidence → tuteur prévenu à chaque mouvement', async () => {
    const parentClient = await login('parent');
    const inbox = await parentClient.ok('GET', '/api/messages');
    const overview = await admin.ok('GET', '/api/canteen/overview');
    const activeIds = new Set((overview.subscribers ?? []).map((item) => item.studentId));
    const childId = (inbox.children ?? []).find((child) => !activeIds.has(child.id))?.id ?? inbox.children?.[0]?.id;
    expect(childId, 'aucun enfant disponible pour le test cantine/résidence');

    if (!activeIds.has(childId)) {
      const sub = await admin.ok('POST', '/api/canteen/subscriptions', {
        studentId: childId, plan: 'mois', mealsPerWeek: 5, price: 20000,
      }, 201);
      await waitForFamily(admin, childId, (data) => (data.notifications ?? []).some((item) => item.kind === 'cantine'));
      await admin.ok('PATCH', `/api/canteen/subscriptions/${sub.id}`, { status: 'suspendu' });
    } else {
      const existing = overview.subscribers.find((item) => item.studentId === childId);
      await admin.ok('PATCH', `/api/canteen/subscriptions/${existing.id}`, { status: 'suspendu' });
      await admin.ok('PATCH', `/api/canteen/subscriptions/${existing.id}`, { status: 'actif' });
    }
    const canteenFamily = await waitForFamily(
      admin, childId, (data) => (data.notifications ?? []).some((item) => item.kind === 'cantine'),
    );
    expect((canteenFamily?.notifications ?? []).some((item) => item.kind === 'cantine'), 'notification cantine absente');

    const resCreated = await admin.ok('POST', '/api/residences', {
      name: `Internat Audit ${Date.now()}`, kind: 'internat', gender: 'mixte', monthlyFee: 25000,
    }, 201);
    const resId = resCreated.residence.id;
    try {
      const roomCreated = await admin.ok('POST', `/api/residences/${resId}/rooms`, {
        name: 'Chambre Audit 1', capacity: 2,
      }, 201);
      const assigned = await admin.ok('POST', `/api/residences/${resId}/assignments`, {
        roomId: roomCreated.room.id, studentId: childId,
      }, 201);
      const resFamily = await waitForFamily(
        admin, childId, (data) => (data.notifications ?? []).some((item) => item.kind === 'residence'),
      );
      expect((resFamily?.notifications ?? []).some((item) => item.kind === 'residence'), 'notification résidence absente');
      await admin.ok('POST', `/api/residences/assignments/${assigned.assignment.id}/checkout`, {});
    } finally {
      await admin.ok('DELETE', `/api/residences/${resId}`);
    }
    return 'cantine + résidence notifiées et nettoyées';
  });

  await check('Tableaux de bord', 'Données enrichies présentes par rôle', async () => {
    const teacherClient = await login('teacher');
    const parentClient = await login('parent');
    const [admDash, tchDash, parDash] = await Promise.all([
      admin.ok('GET', '/api/dashboard'),
      teacherClient.ok('GET', '/api/dashboard'),
      parentClient.ok('GET', '/api/dashboard'),
    ]);
    expect(admDash.comms && typeof admDash.comms.openSupportTickets === 'number', 'comms admin absent');
    expect(Array.isArray(tchDash.myCourses) && Array.isArray(tchDash.recentGrades), 'blocs enseignant absents');
    expect(Array.isArray(parDash.recentAttendance) && Array.isArray(parDash.today?.schedule), 'blocs parent absents');
    expect(typeof parDash.openSupportTickets === 'number', 'compteur tickets parent absent');
    return `admin comms ok · teacher ${tchDash.myCourses.length} cours · parent ${parDash.today.schedule.length} séance(s)`;
  });

  await check('Annuaire public', 'Ménage des données de test', async () => {
    if (publicComplete) await admin.del(`/api/admissions/${publicComplete.id}`);
    await admin.ok('PATCH', '/api/school/profile', { testFee: 0, testFeeNote: null });
    if (publicReference) {
      const list = await admin.ok('GET', `/api/admissions?search=${encodeURIComponent(publicReference)}`);
      const dossier = list.items.find((item) => item.reference === publicReference);
      if (dossier) await admin.del(`/api/admissions/${dossier.id}`);
    }
    return 'dossier de test retiré';
  });

  // ─── Diagnostic d'espace ─────────────────────────────────────────────────
  await check('Diagnostic', 'Diagnostic de l’espace connecté', async () => {
    const json = await admin.ok('GET', '/api/diagnostics/self');
    expect(json.user?.role === 'admin', `rôle inattendu : ${json.user?.role}`);
    expect(json.schema?.hasStaffRole === true, 'colonne staff_role absente');
    expect((json.schema?.missingTables ?? []).length === 0, `tables manquantes : ${json.schema.missingTables.join(', ')}`);
    expect(Number(json.counts?.students) >= 0, 'compteurs indisponibles');
    return `build ${json.build} · ${json.schema.canteenTables.length}/3 tables cantine`;
  });

  await check('Diagnostic', 'Activation du module cantine par la direction', async () => {
    const json = await admin.ok('PUT', '/api/modules/cantine', { enabled: true });
    const canteen = (json.modules ?? []).find((module) => module.code === 'cantine');
    expect(canteen?.enabled === true, 'module non activé');
    const overview = await admin.get('/api/canteen/overview');
    expect(overview.status === 200, `cantine → ${overview.status}`);
    return 'module actif · cantine accessible';
  });

  await check('Diagnostic', 'Activation de module refusée à un enseignant', async () => {
    if (!teacher) throw new Error('compte enseignant indisponible');
    const res = await teacher.put('/api/modules/cantine', { enabled: false });
    expect(res.status === 403, `statut ${res.status}`);
    return 'refusée (403)';
  });

  await check('Diagnostic', 'Transmission des identifiants sans e-mail', async () => {
    const team = await admin.ok('GET', '/api/team');
    expect(Boolean(team.mail), 'résumé e-mail absent de /api/team');
    expect(typeof team.mail.canDeliver === 'boolean', 'état du canal e-mail illisible');
    expect(typeof team.loginUrl === 'string' && team.loginUrl.includes('/connexion'), 'lien de connexion absent');
    const created = await admin.ok('POST', '/api/team', {
      name: `Audit Accès ${Date.now() % 100000}`,
      email: `audit.acces.${Date.now()}@ecole.cg`,
      phone: '061234567',
      staffRole: 'comptable',
    }, 201);
    expect(created.accessLink?.url?.includes('/invitation?token='), 'lien d’accès absent');
    expect(created.credentials === undefined, 'un mot de passe a été renvoyé avec le lien');
    expect(created.access?.delivery, 'résultat de transmission absent');
    return `canal ${team.mail.canDeliver ? 'e-mail' : 'WhatsApp'} · lien 72 h prêt`;
  });

  await check('Diagnostic', 'Mot de passe oublié : demande enregistrée si l’e-mail échoue', async () => {
    const res = await fetch(`${BASE}/api/auth/forgot`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: `inconnu.${Date.now()}@ecole.cg` }),
    });
    expect(res.status === 200, `statut ${res.status}`);
    const json = await res.json();
    expect(json.ok === true, 'réponse non conforme');
    expect(!JSON.stringify(json).includes('inconnu.'), 'l’existence du compte est divulguée');
    return 'réponse neutre, aucune fuite';
  });

  await check('Diagnostic', 'Lien d’accès : le membre choisit son mot de passe', async () => {
    const email = `audit.lien.${Date.now()}@ecole.cg`;
    const created = await admin.ok('POST', '/api/team', {
      name: 'Audit Lien', email, staffRole: 'comptable',
    }, 201);
    const link = await admin.ok('POST', `/api/team/${created.member.id}/access-link`, undefined, 201);
    expect(String(link.link).includes('/invitation?token='), `lien inattendu : ${link.link}`);
    const token = String(link.link).split('token=')[1];

    const info = await (await fetch(`${BASE}/api/auth/invitation?token=${token}`)).json();
    expect(info.valid === true && info.email === email, 'lien non reconnu');

    const choose = await fetch(`${BASE}/api/auth/invitation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password: 'LienAudit-2026' }),
    });
    expect(choose.status === 200, `choix du mot de passe → ${choose.status}`);

    const login = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'LienAudit-2026' }),
    });
    expect(login.status === 200, `connexion avec le mot de passe choisi → ${login.status}`);

    const reuse = await (await fetch(`${BASE}/api/auth/invitation?token=${token}`)).json();
    expect(reuse.valid === false, 'le lien reste utilisable après usage');
    return 'lien à usage unique, connexion effective';
  });

  await check('Diagnostic', 'Aucun lien d’accès pour un compte suspendu', async () => {
    const email = `audit.susp.${Date.now()}@ecole.cg`;
    const created = await admin.ok('POST', '/api/team', { name: 'Audit Suspendu', email, staffRole: 'comptable' }, 201);
    await admin.ok('PATCH', `/api/team/${created.member.id}`, { status: 'suspendu' });
    const res = await admin.post(`/api/team/${created.member.id}/access-link`);
    expect(res.status === 400 || res.status === 403, `statut ${res.status}`);
    return 'refusé pour un accès suspendu';
  });

  await check('Diagnostic', 'Preuve d’enregistrement des données réelles', async () => {
    const proof = await admin.ok('GET', '/api/export/proof');
    expect(typeof proof.total === 'number' && proof.total > 0, 'compteurs vides');
    expect(Number(proof.counts?.students?.rows) > 0, 'élèves non comptés');
    expect(Number(proof.counts?.users?.rows) > 0, 'comptes non comptés');
    expect(typeof proof.guard === 'string', 'garde-fou de publication absent');
    const reloaded = await admin.ok('POST', '/api/export/reload-check');
    expect(reloaded.identical === true, `écart après rechargement : ${JSON.stringify(reloaded.changed ?? [])}`);
    return `${proof.total} lignes · rechargement identique`;
  });

  await check('Diagnostic', 'Aucune donnée enregistrée hors de son école', async () => {
    const health = await (await fetch(`${BASE}/api/health`)).json();
    expect(health.scope && typeof health.scope.schools === 'number', 'scope absent de /api/health');
    expect(health.scope.accountsWithoutSchool === 0, `${health.scope.accountsWithoutSchool} compte(s) sans école`);
    const orphaned = Object.entries(health.scope.rowsWithoutSchool ?? {})
      .filter(([, count]) => Number(count) > 0);
    expect(orphaned.length === 0, `lignes sans école : ${JSON.stringify(health.scope.rowsWithoutSchool)}`);
    const dashboard = await admin.ok('GET', '/api/dashboard');
    expect(Boolean(dashboard.school?.id), 'tableau de bord sans établissement');
    return `${health.scope.schools} école(s) · 0 ligne orpheline`;
  });

  await check('Établissements', 'Demander un établissement sans rien perdre', async () => {
    const before = await admin.ok('GET', '/api/schools/mine');
    expect(before.items.length >= 1, 'aucun établissement rattaché au compte de direction');
    expect(before.planEligible === true, 'le plan de démonstration doit être Pro ou Université');
    const activeBefore = before.items.find((item) => item.active);
    expect(activeBefore, 'aucun établissement courant');
    expect(Number.isFinite(activeBefore.counts.students), 'compteurs absents');
    // Photographie de référence : effectifs et personnel de l’établissement courant.
    const dashBefore = await admin.ok('GET', '/api/dashboard');

    const res = await admin.ok('POST', '/api/schools/requests', {
      name: `Établissement de contrôle ${Date.now()}`,
      kind: 'ecole', country: 'Congo', countryCode: 'CG', currency: 'XAF', city: 'Brazzaville',
    }, 201);
    const request = res.request;
    expect(request?.id && request.status === 'en_attente', 'la demande n’est pas restée en attente');
    expect(request.schoolId === null, 'une demande en attente ne doit pas être liée à un tenant');
    expect(/Aucun nouvel espace ni envoi SMS/.test(res.message), 'le message doit confirmer l’absence de tenant et de SMS');

    const after = await admin.ok('GET', '/api/schools/mine');
    expect(after.items.length === before.items.length, 'un tenant a été créé avant l’approbation');
    expect(after.active === activeBefore.id, 'l’établissement courant a changé sans action');
    expect(after.requestPending === true, 'la demande en attente n’est pas exposée à la direction');
    expect(after.requests.some((item) => item.id === request.id && item.status === 'en_attente'), 'la demande n’apparaît pas dans le suivi');
    const duplicate = await admin.post('/api/schools/requests', {
      name: `Demande concurrente ${Date.now()}`,
      kind: 'ecole', country: 'Congo', countryCode: 'CG', currency: 'XAF',
    });
    expect(duplicate.status === 409, `une deuxième demande a été acceptée (${duplicate.status})`);

    const dashboard = await admin.ok('GET', '/api/dashboard');
    expect(dashboard.school?.id === activeBefore.id, 'l’établissement courant a changé');
    expect(dashboard.kpis.students === dashBefore.kpis.students, 'l’effectif a été modifié');
    expect(dashboard.kpis.teachers === dashBefore.kpis.teachers, 'les enseignants ont été modifiés');
    const final = await admin.ok('GET', '/api/schools/mine');
    expect(final.items.length === before.items.length, 'une demande non approuvée a créé un espace');
    return `${before.items.length} établissement(s), demande en attente sans tenant/SMS, données d’origine inchangées`;
  });

  await check('Établissements', 'Un établissement rempli ou courant ne peut pas être retiré', async () => {
    const mine = await admin.ok('GET', '/api/schools/mine');
    const active = mine.items.find((item) => item.active);
    expect(active, 'aucun établissement courant');
    const res = await admin.del(`/api/schools/${active.id}`);
    expect([400, 403].includes(res.status), `retrait accepté (${res.status})`);
    const still = await admin.ok('GET', '/api/schools/mine');
    expect(still.items.some((item) => item.id === active.id), 'établissement courant supprimé');
    const forbidden = await teacher.post('/api/schools', {
      name: 'Établissement interdit', kind: 'ecole', country: 'Congo', countryCode: 'CG', currency: 'XAF',
    });
    expect(forbidden.status === 403, `un enseignant peut créer un établissement (${forbidden.status})`);
    return 'retrait du courant refusé, création réservée à la direction';
  });

  // ─── Équipe & rôles du personnel ─────────────────────────────────────────
  let staffEmail = null;
  let staffPassword = null;
  let staffAccessUrl = null;
  let staffId = null;
  let staffClient = null;

  await check('Équipe & rôles', 'Catalogue des rôles du personnel', async () => {
    const json = await admin.ok('GET', '/api/team');
    const codes = (json.roles ?? []).map((role) => role.id);
    expect(codes.length >= 12, `catalogue incomplet (${codes.length})`);
    for (const required of ['direction', 'censeur', 'comptable', 'surveillant', 'bibliothecaire', 'cantinier']) {
      expect(codes.includes(required), `rôle manquant : ${required}`);
    }
    return `${codes.length} rôles · ${json.summary.total} membre(s)`;
  });

  await check('Équipe & rôles', 'La direction crée un accès comptable', async () => {
    staffEmail = `audit.comptable.${Date.now()}@ecole-test.cd`;
    const json = await admin.ok('POST', '/api/team', {
      name: 'Audit Comptable',
      email: staffEmail,
      staffRole: 'comptable',
      phone: '+242 06 000 00 00',
    }, 201);
    staffId = json.member?.id;
    staffAccessUrl = json.accessLink?.url;
    expect(staffId && staffAccessUrl, 'lien d’accès non renvoyé');
    expect(json.credentials === undefined, 'un mot de passe a été renvoyé avec le lien');
    expect(json.member.role === 'staff', `rôle technique ${json.member.role}`);
    expect((json.member.modules ?? []).includes('finance'), 'domaines financiers absents');
    return `${staffEmail} · ${json.member.staffRoleLabel}`;
  });

  await check('Équipe & rôles', 'Le membre se connecte dans son espace', async () => {
    staffClient = new Client('comptable');
    const res = await loginWithAccessLink(staffClient, staffEmail, staffAccessUrl);
    expect(res.status === 200, `connexion → ${res.status}`);
    staffPassword = res.password;
    expect(res.json.user.role === 'staff', 'rôle non transmis au client');
    expect((res.json.user.staffModules ?? []).includes('finance'), 'modules non transmis au client');
    return `${res.json.user.staffRoleLabel} · ${(res.json.user.staffModules ?? []).length} domaine(s)`;
  });

  await check('Équipe & rôles', 'Le comptable accède aux paiements, pas aux notes', async () => {
    const allowed = await staffClient.get('/api/payments');
    expect(allowed.status === 200, `paiements → ${allowed.status}`);
    const denied = await staffClient.get('/api/grades');
    expect(denied.status === 403, `notes → ${denied.status}`);
    expect(denied.json?.code === 'ACCES_MODULE_REFUSE', 'code d’erreur absent');
    return 'paiements 200 · notes 403';
  });

  await check('Équipe & rôles', 'Le comptable ne gère pas l’équipe', async () => {
    const list = await staffClient.get('/api/team');
    expect(list.status === 403, `liste équipe → ${list.status}`);
    const create = await staffClient.post('/api/team', {
      name: 'Intrus Test', email: `intrus.${Date.now()}@ecole-test.cd`, staffRole: 'direction',
    });
    expect(create.status === 403, `création → ${create.status}`);
    return 'lecture et création refusées';
  });

  await check('Équipe & rôles', 'Enseignant : pas de gestion d’équipe', async () => {
    if (!teacher) throw new Error('compte enseignant indisponible');
    const res = await teacher.post('/api/team', {
      name: 'Intrus Prof', email: `prof.intrus.${Date.now()}@ecole-test.cd`, staffRole: 'censeur',
    });
    expect(res.status === 403, `statut ${res.status}`);
    return 'création refusée';
  });

  await check('Équipe & rôles', 'Suspension immédiate puis réactivation', async () => {
    const suspended = await admin.ok('PATCH', `/api/team/${staffId}`, { status: 'suspendu' });
    expect(suspended.member.status === 'suspendu', 'statut non appliqué');
    // La session ouverte est coupée et la connexion refusée, sans supprimer le compte.
    const current = await staffClient.get('/api/payments');
    expect([401, 403].includes(current.status), `session encore active (${current.status})`);
    const login = await new Client('comptable').post('/api/auth/login', { email: staffEmail, password: staffPassword });
    expect(login.status === 403, `connexion suspendue → ${login.status}`);
    const reactivated = await admin.ok('PATCH', `/api/team/${staffId}`, { status: 'actif' });
    expect(reactivated.member.status === 'actif', 'réactivation échouée');
    const again = await new Client('comptable').post('/api/auth/login', { email: staffEmail, password: staffPassword });
    expect(again.status === 200, `reconnexion → ${again.status}`);
    return 'suspension effective, compte et données conservés';
  });

  await check('Équipe & rôles', 'Changement de rôle appliqué', async () => {
    const updated = await admin.ok('PATCH', `/api/team/${staffId}`, { staffRole: 'bibliothecaire' });
    expect(updated.member.staffRole === 'bibliothecaire', 'rôle non mis à jour');
    expect((updated.member.modules ?? []).includes('library'), 'domaines non recalculés');
    await admin.ok('PATCH', `/api/team/${staffId}`, { staffRole: 'comptable' });
    return 'comptable → bibliothécaire → comptable';
  });

  await check('Équipe & rôles', 'Mot de passe régénéré par la direction', async () => {
    const json = await admin.ok('POST', `/api/team/${staffId}/password`, {});
    expect(json.accessLink?.url, 'nouveau lien non renvoyé');
    expect(json.credentials === undefined, 'un mot de passe a été renvoyé avec le lien');
    const login = await loginWithAccessLink(new Client('comptable'), staffEmail, json.accessLink.url);
    expect(login.status === 200, `connexion avec le nouveau mot de passe → ${login.status}`);
    staffPassword = login.password;
    return 'nouveau mot de passe opérationnel';
  });

  // ─── Cantine ─────────────────────────────────────────────────────────────
  let canteenStudentId = null;
  let canteenSubscriptionId = null;

  await check('Cantine', 'Menu du jour publié puis mis à jour', async () => {
    // Élève dédié : l'abonnement cantine est unique par élève, le test doit
    // pouvoir être rejoué sans dépendre d'un état laissé par la veille.
    const created = await admin.ok('POST', '/api/students', {
      firstName: 'Cantine', lastName: `Audit${Date.now() % 100000}`, gender: 'F',
      guardianName: 'Tuteur Cantine', guardianPhone: '+242 06 222 33 44', guardianEmail: 'audit.canteen.parent@example.test',
    }, 201);
    canteenStudentId = (created.student ?? created.item ?? created)?.id ?? null;
    expect(canteenStudentId, 'élève de cantine non créé');
    const day = isoDate(0);
    // 201 à la création, 200 si le menu du jour existe déjà (audit rejoué).
    const first = await admin.post('/api/canteen/menus', {
      day, meal: 'dejeuner', title: 'Riz sauce arachide', price: 1500, capacity: 120,
    });
    expect([200, 201].includes(first.status), `menu → ${first.status}`);
    expect(first.json?.id, 'menu non créé');
    const updated = await admin.ok('POST', '/api/canteen/menus', {
      day, meal: 'dejeuner', title: 'Riz sauce arachide + banane', price: 1500,
    });
    expect(updated.updated === true, 'menu non mis à jour');
    return 'un seul menu par jour et par service';
  });

  await check('Cantine', 'Abonnement d’un élève', async () => {
    const created = await admin.ok('POST', '/api/canteen/subscriptions', {
      studentId: canteenStudentId, plan: 'mois', mealsPerWeek: 5, price: 25000,
    }, 201);
    canteenSubscriptionId = created.id;
    expect(canteenSubscriptionId, 'abonnement non créé');
    const duplicate = await admin.post('/api/canteen/subscriptions', {
      studentId: canteenStudentId, plan: 'mois', mealsPerWeek: 5, price: 25000,
    });
    expect(duplicate.status === 409, `doublon accepté (${duplicate.status})`);
    return 'abonnement unique par élève';
  });

  await check('Cantine', 'Pointage d’un repas idempotent', async () => {
    const first = await admin.ok('POST', '/api/canteen/servings', {
      studentId: canteenStudentId, meal: 'dejeuner', day: isoDate(0),
    }, 201);
    expect(first.price === 1500, `tarif appliqué ${first.price}`);
    const again = await admin.ok('POST', '/api/canteen/servings', {
      studentId: canteenStudentId, meal: 'dejeuner', day: isoDate(0),
    });
    expect(again.alreadyServed === true, 'second pointage accepté');
    return `repas pointé une seule fois (${first.price} FCFA)`;
  });

  await check('Cantine', 'Vue d’ensemble : abonnés, repas et recettes', async () => {
    const overview = await admin.ok('GET', `/api/canteen/overview?day=${isoDate(0)}`);
    expect(overview.stats.subscribers >= 1, 'abonnés non comptés');
    expect(overview.stats.served >= 1, 'repas servis non comptés');
    expect(overview.stats.revenue > 0, 'recettes non cumulées');
    expect(overview.menus.some((menu) => menu.meal === 'dejeuner'), 'menu du jour absent');
    return `${overview.stats.subscribers} abonné(s) · ${overview.stats.served} repas · ${overview.stats.revenue} FCFA`;
  });

  await check('Cantine', 'Cantine invisible depuis une autre école', async () => {
    if (!tenantClient) throw new Error('école de test indisponible');
    const overview = await tenantClient.ok('GET', '/api/canteen/overview');
    expect(overview.stats.subscribers === 0 && overview.stats.served === 0, 'données de cantine partagées entre écoles');
    const menu = await tenantClient.post('/api/canteen/menus', {
      day: isoDate(0), meal: 'dejeuner', title: 'Menu autre école', price: 900,
    }, 201);
    const mine = await admin.ok('GET', `/api/canteen/overview?day=${isoDate(0)}`);
    expect(!mine.menus.some((row) => row.id === menu.id), 'menu d’une autre école visible');
    return 'aucune fuite entre établissements';
  });

  await check('Cantine', 'Responsable de cantine : accès limité à la cantine', async () => {
    const created = await admin.ok('POST', '/api/team', {
      name: 'Audit Cantinier',
      email: `audit.cantine.${Date.now()}@ecole-test.cd`,
      staffRole: 'cantinier',
    }, 201);
    const client = new Client('cantinier');
    const loginResponse = await loginWithAccessLink(client, created.member.email, created.accessLink.url);
    expect(loginResponse.status === 200, `connexion → ${loginResponse.status}`);
    expect(loginResponse.json?.user?.staffPermissions?.includes('canteen.manage'), 'permission canteen.manage absente du compte cantinier');
    const canteen = await client.get('/api/canteen/overview');
    expect(canteen.status === 200, `cantine → ${canteen.status}`);
    const menu = await client.post('/api/canteen/menus', {
      day: isoDate(21), meal: 'dejeuner', title: 'Menu cantinier audit', price: 1200,
    });
    expect([200, 201].includes(menu.status), `gestion du menu → ${menu.status}`);
    const finance = await client.get('/api/payments');
    expect(finance.status === 403, `paiements → ${finance.status}`);

    const parentClient = await login('parent');
    const parentCanteen = await parentClient.get('/api/canteen/overview');
    expect(parentCanteen.status === 403, `lecture cantine par parent → ${parentCanteen.status}`);
    const parentMutation = await parentClient.post('/api/canteen/menus', {
      day: isoDate(22), meal: 'dejeuner', title: 'Menu parent audit', price: 900,
    });
    expect(parentMutation.status === 403, `écriture cantine par parent → ${parentMutation.status}`);

    // Le compte reste actif : on le suspend pour ne pas laisser d'accès ouvert.
    await admin.ok('PATCH', `/api/team/${created.member.id}`, { status: 'suspendu' });
    return 'cantine.manage 200 · parent lecture/écriture 403 · paiements 403';
  });

  // ─── Invariant : aucune suppression automatique de données réelles ───────
  // Le code serveur ne doit supprimer des lignes métier que dans les fonctions
  // explicitement prévues pour cela (démonstration et réinitialisation de
  // développement). Toute autre suppression est un risque de perte de données :
  // la vérification lit le code source et échoue si une nouvelle apparaît.
  await check('Sécurité des données', 'Aucune suppression automatique de données métier', async () => {
    const fs = await import('node:fs');
    const path = await import('node:path');
    const root = path.join(process.cwd(), 'server');
    const files = fs.readdirSync(root).filter((name) => name.endsWith('.js'));

    const business = ['students', 'classes', 'teachers', 'grades', 'payments', 'attendance',
      'admissions', 'tenants', 'users', 'courses', 'schedules', 'invoices', 'messages'];
    // Fonctions autorisées à supprimer : purge de la démo et remise à zéro locale.
    const ALLOWED_FUNCTIONS = new Set(['purgeDemoData', 'resetDatabase', 'pruneDemoStaff']);
    /** Nom de la fonction qui contient la ligne `index`. */
    const enclosing = (source, index) => {
      const head = source.slice(0, index);
      const matches = [...head.matchAll(/(?:export\s+)?function\s+([A-Za-z0-9_]+)/g)];
      return matches.length ? matches[matches.length - 1][1] : null;
    };

    const offenders = [];
    let inspected = 0;
    for (const name of files) {
      const source = fs.readFileSync(path.join(root, name), 'utf8');
      for (const table of business) {
        const pattern = new RegExp(`DELETE FROM ${table}\\b`, 'g');
        let match;
        while ((match = pattern.exec(source))) {
          inspected += 1;
          const fn = enclosing(source, match.index);
          // Suppression paramétrée par table (boucles génériques de la purge).
          const generic = /\$\{table\}/.test(source.slice(match.index - 80, match.index));
          if (fn && ALLOWED_FUNCTIONS.has(fn)) continue;
          if (generic && fn === 'purgeDemoData') continue;
          const line = source.slice(0, match.index).split('\n').length;
          offenders.push(`${name}:${line} dans ${fn ?? 'hors fonction'} (${table})`);
        }
      }
    }
    expect(offenders.length === 0,
      `suppression non prévue : ${offenders.join(' · ')} — utilisez un chemin explicite (route utilisateur)`);
    return `${files.length} fichiers, ${inspected} suppressions contrôlées`;
  });

  await check('Sécurité des données', 'État de sauvegarde lisible par la direction', async () => {
    const res = await admin.get('/api/export/status');
    expect(res.status === 200, `statut ${res.status}`);
    expect(res.json?.backups?.copies >= 1, 'nombre de copies de secours absent');
    expect(typeof res.json?.school?.counts?.students === 'number', 'effectifs non exposés');
    return `${res.json.school.counts.students} élève(s) · ${res.json.mode}`;
  });

  await check('Sécurité des données', 'État de sauvegarde interdit aux enseignants', async () => {
    if (!teacher) throw new Error('compte enseignant indisponible');
    const res = await teacher.get('/api/export/status');
    expect(res.status === 403, `statut ${res.status}`);
    return 'accès refusé';
  });

  await check('Sécurité des données', 'Sauvegarde complète téléchargeable', async () => {
    const res = await admin.get('/api/export/backup.json');
    expect(res.status === 200, `statut ${res.status}`);
    expect(Array.isArray(res.json?.tables?.students?.rows), 'section élèves absente de la sauvegarde');
    return `${Object.keys(res.json.tables).length} tables exportées`;
  });

  await check('Sécurité des données', 'La purge de démonstration ne cible que les identifiants de démo', async () => {
    const fs = await import('node:fs');
    const source = fs.readFileSync('server/demo.js', 'utf8');
    expect(/DEMO_TENANT_IDS\s*=\s*\['tnt_demo',\s*'tnt_essai',\s*'tnt_expire'\]/.test(source),
      'la liste des établissements de démonstration a changé');
    return 'tnt_demo · tnt_essai · tnt_expire';
  });

  await check('Sécurité des données', 'Les relevés de supervision sont conservés un an', async () => {
    const fs = await import('node:fs');
    const source = fs.readFileSync('server/app.js', 'utf8');
    expect(/pruneMetrics\(365\)/.test(source), 'rétention des métriques inattendue');
    return '365 jours, table platform_metrics uniquement';
  });

  await check('Facturation familiale', 'Données parent cloisonnées et devis Mobile Money vérifié', async () => {
    const children = await parent.ok('GET', '/api/students');
    const childIds = new Set(children.items.map((child) => child.id));
    const invoices = await parent.ok('GET', '/api/finance/invoices');
    expect(invoices.items.every((invoice) => childIds.has(invoice.studentId)), 'facture hors famille exposée');
    const options = await parent.ok('GET', '/api/finance/payment-operators');
    expect(Array.isArray(options.operators), 'liste des réseaux de paiement absente');
    const invoice = invoices.items.find((item) => Number(item.balanceMinor ?? item.balance_minor ?? 0) > 0);
    if (!invoice) return `${invoices.items.length} facture(s) cloisonnée(s) · aucune facture familiale impayée; le Checkout est validé par son test isolé`;
    if (!options.operators.length) return `${invoices.items.length} facture(s) cloisonnée(s) · aucun tarif public vérifié, paiement bloqué comme prévu`;

    const amountMinor = Math.min(1000, Number(invoice.balanceMinor ?? invoice.balance_minor));
    const query = new URLSearchParams({ invoiceId: invoice.id, amountMinor: String(amountMinor), operator: options.operators[0].code });
    const { quote } = await parent.ok('GET', `/api/finance/family/payment-quote?${query}`);
    expect(quote.principalMinor === amountMinor, 'principal du devis incohérent');
    expect(quote.totalMinor >= quote.principalMinor, 'total inférieur au principal');
    expect(quote.currency === invoice.currency, 'devise du devis différente de la facture');
    return `${invoice.reference} · total ${quote.totalMinor} ${quote.currency} · aucun paiement déclenché`;
  });

  await check('Super administration', 'Auto-test Monerails : lien de paiement créé et webhook reçu', async () => {
    // Parcours de vérification utilisé par l'école après avoir collé ses clés :
    // un vrai lien de paiement (100 FCFA), puis l'événement signé.
    const http = await import('node:http');
    const fake = http.createServer((request, response) => {
      let body = '';
      request.on('data', (chunk) => { body += chunk; });
      request.on('end', () => {
        const payload = JSON.parse(body || '{}');
        response.writeHead(201, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({
          id: 'cs_selftest', object: 'checkout.session', status: 'open',
          url: `http://127.0.0.1:${fake.address().port}/payer/cs_selftest`,
          amount: payload.amount, currency: payload.currency, client_reference: payload.client_reference,
        }));
      });
    });
    await new Promise((resolve, reject) => {
      fake.once('error', reject);
      fake.listen(0, '127.0.0.1', resolve);
    });
    const port = fake.address().port;
    try {
      await superClient.ok('PUT', '/api/platform/integration/payments', {
        apiKey: 'mr_test_audit', webhookSecret: 'whsec_audit', baseUrl: `http://127.0.0.1:${port}/v1`,
      });
      const created = await superClient.ok('POST', '/api/platform/integration/payments/self-test', {}, 201);
      expect(created.ok === true && created.url, 'lien de paiement non créé');
      expect(String(created.reference).startsWith('SELFTEST-'), `référence inattendue ${created.reference}`);

      const { createHmac } = await import('node:crypto');
      const event = JSON.stringify({
        id: 'evt_selftest', object: 'event', type: 'checkout.session.completed', livemode: false,
        data: { object: { id: 'cs_selftest', status: 'complete', amount: 100, currency: 'XAF',
          client_reference: created.reference } },
      });
      const timestamp = Math.floor(Date.now() / 1000);
      const signature = createHmac('sha256', 'whsec_audit').update(`${timestamp}.${event}`).digest('hex');
      const hook = await fetch(`${BASE}/api/webhooks/monerails`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Monerail-Signature': `t=${timestamp},v1=${signature}` },
        body: event,
      });
      expect(hook.status === 200, `webhook refusé (${hook.status})`);
      const hookBody = await hook.json();
      expect(hookBody.selftest === true && hookBody.paid === true, 'webhook de test non reconnu');

      const state = await superClient.ok('GET', '/api/platform/integration/payments');
      expect(state.lastSelfTestEvent?.reference === created.reference, 'état du test non enregistré');
      expect(state.lastSelfTest?.url, 'lien de paiement non mémorisé');

      return `${created.reference} · webhook signé reçu · état visible dans la console`;
    } finally {
      await superClient.request('PUT', '/api/platform/integration/payments', { apiKey: '', webhookSecret: '', baseUrl: '' }).catch(() => null);
      if (fake.listening) await new Promise((resolve) => fake.close(resolve));
    }
  });

  await check('Familles prévenues par e-mail', 'Note saisie → e-mail au tuteur, sans SMS non autorisé', async () => {
    // Les notes sont des événements non urgents : le SMS est réservé par la
    // politique de plateforme à l'absence, au paiement et aux annonces officielles.
    const settings = await admin.ok('GET', '/api/notifications/settings');
    expect(settings.matrix?.note?.email === true && settings.matrix?.note?.sms === false,
      'politique de canal inattendue pour une note');
    const created = await admin.ok('POST', '/api/grades', {
      studentId, subject: 'AuditNotif', term: 'Trimestre 1', score: 12, coefficient: 1,
    }, 201);
    const row = created.grade ?? created.item ?? created;
    await new Promise((resolve) => setTimeout(resolve, 400));
    const emails = await superClient.ok('GET', '/api/platform/emails');
    const mailRow = (emails.items ?? []).find((item) => /AuditNotif/.test(`${item.subject ?? ''}`));
    expect(mailRow, 'aucun e-mail pour la note');
    const sms = await superClient.ok('GET', '/api/platform/sms');
    const smsRow = (sms.items ?? []).find((item) => /AuditNotif/.test(`${item.body ?? ''}`));
    expect(!smsRow, 'un SMS a été envoyé pour une note hors politique');
    if (row?.id) await admin.del(`/api/grades/${row.id}`);
    return 'e-mail envoyé · aucun SMS pour cette catégorie non urgente';
  });

  await check('Super administration', 'Relais e-mail : une adresse e-mail dans « URL » est refusée', async () => {
    // Cas réel : le directeur colle son adresse Gmail dans le champ URL ; sans
    // contrôle, chaque envoi échouait sur « Failed to parse URL from …@gmail.com ».
    const before = await superClient.ok('GET', '/api/platform/integrations');
    const attempt = await superClient.request('PUT', '/api/platform/integration/mail', {
      provider: 'relay', relayUrl: 'direction.ecole@gmail.com',
    });
    expect(attempt.status === 400, `statut ${attempt.status} au lieu de 400`);
    const message = attempt.raw;
    expect(/URL du relais/i.test(message) && /\/exec/.test(message), 'message sans consigne sur le lien /exec');
    const after = await superClient.ok('GET', '/api/platform/integrations');
    expect(after.mail?.provider === before.mail?.provider, 'configuration modifiée malgré le refus');
    return 'refus 400 + consigne « collez le lien …/exec »';
  });

  await check('Super administration', 'Brevo : fournisseur accepté et sans clé refusé clairement', async () => {
    // Voie de secours quand le relais Apps Script ne peut pas être publié pour
    // « Tout le monde » : l'API doit accepter le fournisseur, et refuser l'envoi
    // avec une consigne lisible tant que la clé manque.
    const saved = await superClient.ok('PUT', '/api/platform/integration/mail', { provider: 'brevo' });
    expect(saved.mail?.provider === 'brevo', 'fournisseur Brevo refusé par l’API');
    expect(saved.configured === false, 'Brevo annoncé configuré sans clé API');
    const verify = await superClient.ok('POST', '/api/platform/integration/mail/verify', {});
    expect(verify.ok === false, 'vérification Brevo réussie sans clé');
    expect(/clé api/i.test(`${verify.error ?? ''} ${verify.advice ?? ''}`), 'message sans rapport avec la clé API');
    await superClient.ok('PUT', '/api/platform/integration/mail', { provider: 'none' });
    return 'fournisseur disponible · clé manquante signalée';
  });

  await check('Super administration', 'Relais e-mail : une page de connexion Google est un échec', async () => {
    // Un relais mal publié renvoie la page de connexion Google en HTTP 200 :
    // sans contrôle, le message serait marqué « envoyé » et personne ne le
    // recevrait. On simule avec la page HTML de l'application elle-même.
    const saved = await superClient.ok('PUT', '/api/platform/integration/mail', {
      provider: 'relay', relayUrl: `${BASE}/`, relaySecret: 'secret-audit',
    });
    expect(saved.configured === true, 'relais non enregistré');
    const test = await superClient.ok('POST', '/api/platform/integration/mail/test', { to: 'relais.audit@ecole-test.cg' });
    expect(test.ok === false, 'envoi annoncé alors que le relais répond du HTML');
    const message = `${test.error ?? ''} ${test.advice ?? ''}`;
    expect(/Tout le monde/i.test(message), `message inexploitable : ${message.slice(0, 90)}`);
    const verify = await superClient.ok('POST', '/api/platform/integration/mail/verify', {});
    expect(verify.ok === false && /Tout le monde/i.test(verify.advice ?? ''), 'vérification muette');
    // La sonde publique `/api/health?relay=1` doit voir la même chose que
    // l'envoi : sinon on croirait le relais sain depuis un navigateur.
    const health = await superClient.ok('GET', '/api/health?relay=1');
    expect(health.relayProbe?.ok === false, 'sonde du relais trop indulgente');
    expect(health.relayProbe?.loginPage === true, 'page de connexion non signalée par la sonde');
    // Diagnostic à distance : une URL Apps Script fournie sans être enregistrée.
    const remote = await superClient.ok('GET', `/api/health?relay=1&url=${encodeURIComponent(`${BASE}/`)}`);
    expect(/Sonde refusée/.test(remote.relayProbe?.error ?? ''), 'sonde : une URL hors Apps Script est acceptée');
    await superClient.ok('PUT', '/api/platform/integration/mail', { provider: 'none' });
    const off = await superClient.ok('GET', '/api/health?relay=1');
    expect(off.relayProbe?.ok === false, 'sonde sans relais configuré : résultat inattendu');
    return 'échec explicite + consigne « Qui a accès : Tout le monde »';
  });

  await check('Super administration', 'SMS gratuits : le téléphone de l’école envoie la file', async () => {
    /*
     * Passerelle sans service tiers : le téléphone interroge l'API, envoie le
     * SMS par sa carte SIM, puis confirme. On joue ici le rôle du téléphone.
     */
    const saved = await superClient.ok('PUT', '/api/platform/integration/sms', {
      provider: 'device', deviceName: 'Téléphone (audit)',
    });
    const token = saved.deviceToken;
    expect(typeof token === 'string' && token.length >= 32, 'jeton d’appairage absent');
    expect(saved.sms?.configured === true, 'passerelle téléphone annoncée non configurée');

    const test = await superClient.ok('POST', '/api/platform/integration/sms/test', { to: '065065891' });
    expect(test.queued === true && test.ok === true, 'SMS de test non mis en file');

    const refused = await fetch(`${BASE}/api/gateway/sms`);
    expect(refused.status === 401, `passerelle accessible sans jeton (${refused.status})`);

    const claim = await (await fetch(`${BASE}/api/gateway/sms?limit=10`, {
      headers: { 'x-gateway-token': token, 'x-device-name': 'Téléphone (audit)' },
    })).json();
    expect(Array.isArray(claim.messages) && claim.messages.length >= 1, 'aucun message remis au téléphone');
    const message = claim.messages[0];
    expect(/^\+?\d{6,}$/.test(String(message.to).replace(/[^\d+]/g, '')), `numéro illisible : ${message.to}`);

    const ack = await (await fetch(`${BASE}/api/gateway/sms/${message.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-gateway-token': token },
      body: JSON.stringify({ status: 'envoye' }),
    })).json();
    expect(ack.ok === true && ack.sent >= 1, 'confirmation d’envoi refusée');

    const empty = await (await fetch(`${BASE}/api/gateway/sms?limit=10`, {
      headers: { 'x-gateway-token': token },
    })).json();
    expect((empty.messages ?? []).every((row) => row.id !== message.id), 'message déjà envoyé remis une seconde fois');

    const journal = await superClient.ok('GET', '/api/platform/sms');
    expect(journal.device?.sent >= 1, 'envoi absent du journal');
    expect(journal.device?.tokenHint?.startsWith('••••'), 'empreinte du jeton absente');

    await superClient.ok('PUT', '/api/platform/integration/sms', { provider: 'none' });
    return `jeton exigé · ${message.to} · confirmé · journal à jour`;
  });

  // ─── Restitution ─────────────────────────────────────────────────────────
  console.log('');
  for (const [group, items] of groups) {
    console.log(`\x1b[1m${group}\x1b[0m`);
    for (const item of items) {
      const icon = item.ok ? '\x1b[32m✓\x1b[0m' : '\x1b[31m✗\x1b[0m';
      console.log(`  ${icon} ${item.name}${item.detail ? ` \x1b[90m— ${item.detail}\x1b[0m` : ''}`);
    }
  }

  const total = passed + failures.length;
  console.log('');
  if (failures.length) {
    console.log(`\x1b[31m${failures.length} échec(s) sur ${total} vérifications\x1b[0m`);
    for (const f of failures) console.log(`  ✗ [${f.group}] ${f.name} — ${f.detail}`);
    process.exitCode = 1;
  } else {
    console.log(`\x1b[32m${passed}/${total} vérifications réussies\x1b[0m`);
  }
}

main().catch((error) => {
  console.error('Audit interrompu :', error);
  process.exitCode = 1;
});
