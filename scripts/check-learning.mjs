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
const child = spawn(process.execPath, ['server/index.js'], { env: { ...process.env, PORT: String(port), DB_FILE: join(dir, 'test.db'), SEED_DEMO: '1', NODE_ENV: 'development', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', OPENAI_API_KEY: '' }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  await api(admin, 'POST', `/api/courses/${visible}/lessons`, { title: 'Lien dangereux', resourceUrl: 'javascript:alert(1)' }, 400);
  const list = await api(parent, 'GET', '/api/courses');
  assert(list.items.some((item) => item.id === visible && item.lessonsCount === 1 && item.outlineCount === 1));
  assert(!list.items.some((item) => item.id === draft || item.id === otherLevel));
  const detail = await api(parent, 'GET', `/api/courses/${visible}`);
  assert.equal(detail.lessons.length, 1); assert.equal(detail.lessons[0].title, 'Leçon visible');
  assert.equal(detail.course.lessonsCount, 1); assert.equal(detail.canManage, false);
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
