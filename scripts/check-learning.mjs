#!/usr/bin/env node
// Contrôle autonome : aucune donnée réelle, base et serveur temporaires.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const dir = await mkdtemp(join(tmpdir(), 'sna-learning-'));
const child = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(port), DB_FILE: join(dir, 'test.db'), SEED_DEMO: '1', NODE_ENV: 'development', EMAIL_CODE_TEST_BYPASS: '1', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', OPENAI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Démarrage trop long')), 30000);
    child.stdout.on('data', (data) => { if (String(data).includes('School Net Academy —')) { clearTimeout(timer); resolve(); } });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Serveur arrêté : ${code}`)); });
  });
  async function request(path, method = 'GET', body, cookie = '') {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text();
    return { status: response.status, data: JSON.parse(text), cookie: response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; '), text };
  }
  async function login(email) {
    const r = await request('/api/auth/login', 'POST', { email, password: 'demo1234' });
    assert.equal(r.status, 200, r.text); return r.cookie;
  }
  async function api(cookie, method, path, body, expected = 200) {
    const r = await request(path, method, body, cookie); assert.equal(r.status, expected, r.text); return r.data;
  }
  const admin = await login('direction@schoolnet.academy');
  const parent = await login('parent.ondongo@schoolnet.academy');
  const db = new DatabaseSync(join(dir, 'test.db'));
  db.prepare("UPDATE tenants SET paid_until = ? WHERE id = 'tnt_demo'").run(new Date(Date.now() + 86400000).toISOString()); db.close();
  assert.deepEqual(await api(parent, 'GET', '/api/learning/tutor/status'), { configured: false, entitled: true });
  await api(parent, 'POST', '/api/learning/tutor/question', { question: 'Comment apprendre ?', language: 'fr', consent: true }, 503);
  const children = (await api(parent, 'GET', '/api/students')).items;
  const level = children.find((item) => item.status === 'actif' && item.level)?.level;
  assert(level, 'Un niveau familial actif est requis pour ce test');
  const create = async (title, courseLevel, status) => (await api(admin, 'POST', '/api/courses', { title, subject: 'Test', level: courseLevel, status }, 201)).course.id;
  const visible = await create('Cours familial publié', level, 'publie');
  const draft = await create('Cours familial brouillon', level, 'brouillon');
  const otherLevel = await create('Cours autre niveau', 'Niveau sans correspondance', 'publie');
  await api(admin, 'POST', `/api/courses/${visible}/lessons`, { title: 'Leçon visible', status: 'publie', summary: 'Contenu de test', resourceUrl: 'https://example.org/lesson' }, 201);
  await api(admin, 'POST', `/api/courses/${visible}/lessons`, { title: 'Leçon confidentielle', status: 'brouillon' }, 201);
  const ignoredLiveFields = await api(admin, 'POST', `/api/courses/${draft}/lessons`, {
    title: 'Leçon sans séance', kind: 'lecon', liveAt: '2026-11-02T14:30:00.000Z', meetingUrl: 'https://meet.example.org/session',
  }, 201);
  assert.equal(ignoredLiveFields.lesson.liveAt, null);
  assert.equal(ignoredLiveFields.lesson.meetingUrl, null);
  const liveSession = await api(admin, 'POST', `/api/courses/${visible}/lessons`, {
    title: 'Séance en direct', kind: 'live', status: 'publie', durationMinutes: 45,
    liveAt: '2026-11-02T14:30:00.000Z', meetingUrl: 'https://meet.example.org/session/abc',
  }, 201);
  assert.equal(liveSession.lesson.liveAt, '2026-11-02T14:30:00.000Z');
  assert.equal(liveSession.lesson.meetingUrl, 'https://meet.example.org/session/abc');
  await api(admin, 'POST', `/api/courses/${visible}/lessons`, { title: 'Séance sans horaire', kind: 'live', meetingUrl: 'https://meet.example.org/session' }, 400);
  await api(admin, 'POST', `/api/courses/${visible}/lessons`, { title: 'Lien non sécurisé', kind: 'live', liveAt: '2026-11-02T14:30:00.000Z', meetingUrl: 'http://meet.example.org/session' }, 400);
  await api(admin, 'POST', `/api/courses/${visible}/lessons`, { title: 'Date sans fuseau', kind: 'live', liveAt: '2026-11-02T14:30', meetingUrl: 'https://meet.example.org/session' }, 400);
  await api(admin, 'POST', `/api/courses/${visible}/lessons`, { title: 'Lien dangereux', resourceUrl: 'javascript:alert(1)' }, 400);
  const list = await api(parent, 'GET', '/api/courses');
  assert(list.items.some((item) => item.id === visible && item.lessonsCount === 2 && item.outlineCount === 2));
  assert(!list.items.some((item) => item.id === draft || item.id === otherLevel));
  const detail = await api(parent, 'GET', `/api/courses/${visible}`);
  assert.equal(detail.lessons.length, 2); assert.equal(detail.lessons[0].title, 'Leçon visible');
  const visibleLiveSession = detail.lessons.find((lesson) => lesson.kind === 'live');
  assert.ok(visibleLiveSession, 'la séance publiée apparaît dans la vue familiale');
  assert.equal(visibleLiveSession.liveAt, '2026-11-02T14:30:00.000Z');
  assert.equal(visibleLiveSession.meetingUrl, 'https://meet.example.org/session/abc');
  assert.equal(detail.course.lessonsCount, 2); assert.equal(detail.canManage, false);
  await api(admin, 'PATCH', `/api/courses/${visible}/lessons/${liveSession.lesson.id}`, { meetingUrl: null }, 400);
  const updatedLiveSession = await api(admin, 'PATCH', `/api/courses/${visible}/lessons/${liveSession.lesson.id}`, {
    liveAt: '2026-11-03T15:00:00.000Z', meetingUrl: 'https://meet.example.org/session/updated',
  });
  assert.equal(updatedLiveSession.lesson.liveAt, '2026-11-03T15:00:00.000Z');
  assert.equal(updatedLiveSession.lesson.kind, 'live');
  assert.equal(updatedLiveSession.lesson.durationMinutes, 45);
  assert.equal(updatedLiveSession.lesson.status, 'publie');
  await api(admin, 'PATCH', `/api/courses/${visible}/lessons/${liveSession.lesson.id}`, { kind: 'lecon' });
  const regularLesson = (await api(admin, 'GET', `/api/courses/${visible}`)).lessons.find((lesson) => lesson.id === liveSession.lesson.id);
  assert.equal(regularLesson.kind, 'lecon');
  assert.equal(regularLesson.liveAt, null);
  assert.equal(regularLesson.meetingUrl, null);
  await api(parent, 'GET', `/api/courses/${draft}`, undefined, 404);
  await api(parent, 'GET', `/api/courses/${otherLevel}`, undefined, 404);
  await api(parent, 'PATCH', `/api/courses/${visible}`, { title: 'Intrusion' }, 403);
  await api(admin, 'PATCH', `/api/courses/${visible}`, { status: 'brouillon' });
  await api(parent, 'GET', `/api/courses/${visible}`, undefined, 404);
  console.log('✓ Cours familiaux : niveau, publication, brouillons, lien HTTPS et droits vérifiés.');
} finally {
  child.kill('SIGTERM'); await new Promise((resolve) => child.once('exit', resolve));
  await rm(dir, { recursive: true, force: true });
}
