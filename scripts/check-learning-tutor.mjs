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
await writeFile(mock, `import { appendFileSync } from 'node:fs';\nconst original = globalThis.fetch;\nglobalThis.fetch = async (url, options) => {\n if (String(url) === 'https://api.openai.com/v1/audio/transcriptions') { appendFileSync(process.env.TUTOR_CALLS, JSON.stringify({ audio: options.body.get('file').type, model: options.body.get('model') }) + '\\n'); return Response.json({text:'Explique les fractions'}); }\n if (String(url) !== 'https://api.openai.com/v1/chat/completions') return original(url, options);\n const data = JSON.parse(options.body); appendFileSync(process.env.TUTOR_CALLS, JSON.stringify(data) + '\\n');\n if (typeof data.messages[1].content === 'string' && data.messages[1].content.includes('Dis simplement')) return new Response('SECRET_UPSTREAM_DIAGNOSTIC', {status: 401});\n if (typeof data.messages[1].content === 'string' && data.messages[1].content.includes('TEST_FAIL')) return new Response('provider sensitive detail', {status: 500});\n return Response.json({choices:[{message:{content:'Essayons étape par étape.'}}]});\n};\n`);
const reservation = createServer(); await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port; await new Promise((resolve) => reservation.close(resolve));
const child = spawn(process.execPath, ['--import', pathToFileURL(mock).href, 'server/index.js'], { env: { ...process.env, PORT: String(port), DB_FILE: join(dir, 'db.sqlite'), SEED_DEMO: '1', NODE_ENV: 'development', EMAIL_CODE_TEST_BYPASS: '1', SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', OPENAI_API_KEY: 'test-only-key', TUTOR_CALLS: calls }, stdio: ['ignore', 'pipe', 'pipe'] });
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
  assert.ok(answer.data.conversationId); assert.equal(answer.data.conversation.status, 'active');
  assert.equal(answer.data.messages.length, 2);
  const conversationId = answer.data.conversationId;
  const firstThread = await request(`${base}/conversations/${conversationId}`, 'GET', undefined, cookie);
  assert.equal(firstThread.status, 200); assert.equal(firstThread.data.messages.length, 2);
  assert.match(firstThread.data.messages[0].content, /fraction/);
  const firstList = await request(base + '/conversations', 'GET', undefined, cookie);
  assert.equal(firstList.data.activeId, conversationId);
  assert.equal(firstList.data.items.find((item) => item.id === conversationId).messageCount, 2);
  const captured = (await readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse);
  const sent = captured.find((item) => typeof item.messages?.[1]?.content === 'string' && item.messages[1].content.includes('fraction'));
  assert(sent);
  assert.equal(sent.messages.length, 2); assert.match(sent.messages[1].content, /fraction/); assert(!JSON.stringify(sent).includes('parent.ondongo'));
  const followup = await request(base + '/question', 'POST', {
    ...body, question: 'Je suis bloqué à la première étape.', conversationId,
  }, cookie);
  assert.equal(followup.status, 200, followup.text); assert.equal(followup.data.conversationId, conversationId);
  const fullThread = await request(`${base}/conversations/${conversationId}`, 'GET', undefined, cookie);
  assert.equal(fullThread.data.messages.length, 4, 'le fil conserve tous les tours précédents');
  const contextualCalls = (await readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse);
  const contextual = contextualCalls.find((item) => item.messages?.at(-1)?.content?.includes('Je suis bloqué'));
  assert(contextual); assert.equal(contextual.messages.length, 4);
  assert.match(contextual.messages[1].content, /Comment calculer une fraction/);
  assert.equal(contextual.messages[2].role, 'assistant');
  assert.equal((await request(`${base}/conversations/${conversationId}`, 'GET', undefined, teacherLogin.cookie)).status, 404,
    'un autre utilisateur du même établissement ne peut pas lire ce fil');
  const ended = await request(`${base}/conversations/${conversationId}/end`, 'POST', {}, cookie);
  assert.equal(ended.status, 200); assert.equal(ended.data.conversation.status, 'ended');
  assert.equal((await request(base + '/question', 'POST', { ...body, conversationId }, cookie)).status, 409);
  const resumed = await request(`${base}/conversations/${conversationId}/resume`, 'POST', {}, cookie);
  assert.equal(resumed.status, 200); assert.equal(resumed.data.conversation.status, 'active');
  assert.equal((await request(`${base}/conversations/${conversationId}`, 'DELETE', undefined, teacherLogin.cookie)).status, 404);
  assert.equal((await request(`${base}/conversations/${conversationId}`, 'DELETE', undefined, cookie)).status, 200);
  assert.equal((await request(`${base}/conversations/${conversationId}`, 'GET', undefined, cookie)).status, 404);
  const image = 'data:image/jpeg;base64,' + Buffer.from([255, 216, 255, 217]).toString('base64');
  const audio = 'data:audio/webm;base64,' + Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01]).toString('base64');
  const transcription = await request(base + '/transcribe', 'POST', { audio, consent: true }, teacherLogin.cookie);
  assert.equal(transcription.status, 200, transcription.text); assert.equal(transcription.data.transcript, 'Explique les fractions');
  assert.equal((await request(base + '/transcribe', 'POST', { audio, consent: false }, teacherLogin.cookie)).status, 400);
  assert.equal((await request(base + '/question', 'POST', { ...body, image })).status, 401);
  assert.equal((await request(base + '/question', 'POST', { ...body, image: 'https://example.org/image.jpg' }, cookie)).status, 400);
  assert.equal((await request(base + '/question', 'POST', { ...body, image: 'data:image/jpeg;base64,SGVsbG8=' }, cookie)).status, 400);
  assert.equal((await request(base + '/question', 'POST', { ...body, audio: 'data:audio/webm;base64,SGVsbG8=' }, cookie)).status, 400);
  const oversized = Buffer.alloc(1_500_001); oversized.set([0x1a, 0x45, 0xdf, 0xa3]);
  assert.equal((await request(base + '/question', 'POST', { ...body, audio: `data:audio/webm;base64,${oversized.toString('base64')}` }, cookie)).status, 400);
  assert.equal((await request(base + '/question', 'POST', { ...body, image, audio }, cookie)).status, 400);
  assert.equal((await request(base + '/question', 'POST', { ...body, image, consent: false }, cookie)).status, 400);
  assert.equal((await request(base + '/question', 'POST', { ...body, image }, cookie)).status, 200);
  assert.equal((await request(base + '/question', 'POST', { ...body, audio }, cookie)).status, 200);
  const mediaCalls = (await readFile(calls, 'utf8')).trim().split('\n').map(JSON.parse);
  assert(mediaCalls.some((call) => call.messages?.[1]?.content?.[1]?.image_url?.url === image
    && call.messages[1].content[1].image_url.detail === 'high'), 'les photos de devoirs sont transmises en détail élevé pour lire les énoncés');
  assert(mediaCalls.some((call) => call.audio === 'audio/webm' && call.model === 'whisper-1'));
  assert(mediaCalls.some((call) => typeof call.messages?.[1]?.content === 'string' && call.messages[1].content.includes('Explique les fractions')));
  const failed = await request(base + '/question', 'POST', { ...body, question: 'TEST_FAIL' }, cookie);
  assert.equal(failed.status, 503); assert(!failed.text.includes('provider sensitive detail'));
  for (let i = 0; i < 7; i++) assert.equal((await request(base + '/question', 'POST', body, cookie)).status, 200);
  assert.equal((await request(base + '/question', 'POST', body, cookie)).status, 429);
  const expired = new DatabaseSync(join(dir, 'db.sqlite'));
  expired.prepare("UPDATE tenants SET paid_until = ? WHERE id = 'tnt_demo'").run(new Date(Date.now() - 86400000).toISOString()); expired.close();
  assert.equal((await request(base + '/question', 'POST', body, cookie)).status, 402);
  console.log('✓ Tuteur OpenAI simulé : session, consentement, minimisation, erreurs et limite vérifiés.');
} finally { child.kill('SIGTERM'); await new Promise((resolve) => child.once('exit', resolve)); await rm(dir, { recursive: true, force: true }); }
