#!/usr/bin/env node
// Simulation OpenAI locale : aucun appel ni aucune clé réelle.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const dir = await mkdtemp(join(tmpdir(), 'sna-tutor-'));
const mock = join(dir, 'mock.mjs');
const calls = join(dir, 'calls.jsonl');
await writeFile(mock, `import { appendFileSync } from 'node:fs';\nconst original = globalThis.fetch;\nglobalThis.fetch = async (url, options) => {\n if (String(url) !== 'https://api.openai.com/v1/chat/completions') return original(url, options);\n const data = JSON.parse(options.body); appendFileSync(process.env.TUTOR_CALLS, JSON.stringify(data) + '\\n');\n if (data.messages[1].content.includes('Dis simplement')) return new Response('SECRET_UPSTREAM_DIAGNOSTIC', {status: 401});\n if (data.messages[1].content.includes('TEST_FAIL')) return new Response('provider sensitive detail', {status: 500});\n return Response.json({choices:[{message:{content:'Essayons étape par étape.'}}]});\n};\n`);
const reservation = createServer(); await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port; await new Promise((resolve) => reservation.close(resolve));
const child = spawn(process.execPath, ['--import', pathToFileURL(mock).href, 'server/index.js'], { env: { ...process.env, PORT: String(port), DB_FILE: join(dir, 'db.sqlite'), SEED_DEMO: '1', NODE_ENV: 'development', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', OPENAI_API_KEY: 'test-only-key', TUTOR_CALLS: calls }, stdio: ['ignore', 'pipe', 'pipe'] });
try {
  await new Promise((resolve, reject) => { const timer = setTimeout(() => reject(Error('Démarrage trop long')), 30000); child.stdout.on('data', (chunk) => { if (String(chunk).includes('School Net Academy —')) { clearTimeout(timer); resolve(); } }); child.once('exit', (code) => { clearTimeout(timer); reject(Error(`Serveur arrêté : ${code}`)); }); });
  async function request(path, method = 'GET', body, cookie = '') {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', cookie }, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await response.text(); return { status: response.status, data: JSON.parse(text), text, cookie: response.headers.getSetCookie().map((v) => v.split(';')[0]).join('; ') };
  }
  const base = '/api/learning/tutor';
  assert.equal((await request(base + '/status')).status, 401);
  const login = await request('/api/auth/login', 'POST', { email: 'parent.ondongo@schoolnet.academy', password: 'demo1234' });
  assert.equal(login.status, 200, login.text); const cookie = login.cookie;
  const superLogin = await request('/api/auth/login', 'POST', { email: 'superadmin@schoolnet.academy', password: 'demo1234' });
  assert.equal(superLogin.status, 200, superLogin.text);
  const testIntegration = await request('/api/platform/integration/ai/test', 'POST', {}, superLogin.cookie);
  assert.equal(testIntegration.status, 502); assert(!testIntegration.text.includes('SECRET_UPSTREAM_DIAGNOSTIC'));
  const publicStatus = await request('/api/ai/status');
  assert.equal(publicStatus.status, 200); assert(!publicStatus.text.includes('SECRET_UPSTREAM_DIAGNOSTIC'));
  assert.deepEqual(Object.keys(publicStatus.data.lastCheck).sort(), ['at', 'ok']);
  const free = await request('/api/ai/chat', 'POST', { messages: [{ role: 'user', content: 'Résous cet exercice de mathématiques difficile.' }] });
  assert.equal(free.status, 200); assert.equal(free.data.source, 'local');
  assert(!free.data.reply.includes('étape par étape'));
  const unentitled = await request(base + '/status', 'GET', undefined, cookie);
  assert.deepEqual(unentitled.data, { configured: true, entitled: false });
  assert.equal((await request(base + '/question', 'POST', { question: 'Un exercice ?', language: 'fr', consent: true }, cookie)).status, 403);
  const database = new DatabaseSync(join(dir, 'db.sqlite'));
  database.prepare("UPDATE tenants SET paid_until = ? WHERE id = 'tnt_demo'").run(new Date(Date.now() + 86400000).toISOString());
  database.close();
  const status = await request(base + '/status', 'GET', undefined, cookie);
  assert.equal(status.status, 200); assert.deepEqual(status.data, { configured: true, entitled: true });
  const teacherLogin = await request('/api/auth/login', 'POST', { email: 'prof.mbemba@schoolnet.academy', password: 'demo1234' });
  assert.equal(teacherLogin.status, 200, teacherLogin.text);
  assert.equal((await request(base + '/status', 'GET', undefined, teacherLogin.cookie)).data.entitled, true);
  const body = { question: 'Comment calculer une fraction ?', language: 'fr', consent: true };
  assert.equal((await request(base + '/question', 'POST', { ...body, consent: false }, cookie)).status, 400);
  assert.equal((await request(base + '/question', 'POST', { ...body, studentId: 'secret' }, cookie)).status, 400);
  const answer = await request(base + '/question', 'POST', body, cookie);
  assert.equal(answer.status, 200, answer.text); assert.equal(answer.data.source, 'openai'); assert.match(answer.data.reply, /étape/);
  const captured = (await readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse);
  const sent = captured.find((item) => item.messages[1].content.includes('fraction'));
  assert(sent);
  assert.equal(sent.messages.length, 2); assert.match(sent.messages[1].content, /fraction/); assert(!JSON.stringify(sent).includes('parent.ondongo'));
  const failed = await request(base + '/question', 'POST', { ...body, question: 'TEST_FAIL' }, cookie);
  assert.equal(failed.status, 503); assert(!failed.text.includes('provider sensitive detail'));
  for (let i = 0; i < 10; i++) assert.equal((await request(base + '/question', 'POST', body, cookie)).status, 200);
  assert.equal((await request(base + '/question', 'POST', body, cookie)).status, 429);
  const expired = new DatabaseSync(join(dir, 'db.sqlite'));
  expired.prepare("UPDATE tenants SET paid_until = ? WHERE id = 'tnt_demo'").run(new Date(Date.now() - 86400000).toISOString()); expired.close();
  assert.equal((await request(base + '/question', 'POST', body, cookie)).status, 402);
  console.log('✓ Tuteur OpenAI simulé : session, consentement, minimisation, erreurs et limite vérifiés.');
} finally { child.kill('SIGTERM'); await new Promise((resolve) => child.once('exit', resolve)); await rm(dir, { recursive: true, force: true }); }
