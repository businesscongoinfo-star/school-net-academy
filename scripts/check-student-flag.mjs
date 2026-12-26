import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { studentPortalEnabled } from '../server/flags.js';

const initial = { ...process.env };
try {
  delete process.env.VERCEL;
  delete process.env.RENDER;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.NODE_ENV = 'development';
  process.env.STUDENT_PORTAL_PILOT = '1';
  assert.equal(studentPortalEnabled(), true);
  process.env.NODE_ENV = 'production';
  process.env.STUDENT_PORTAL_PILOT = '0';
  process.env.STUDENT_PORTAL_ENABLED = '1';
  assert.equal(studentPortalEnabled(), false, 'production requires Render and durable Supabase');
  process.env.RENDER = 'true';
  process.env.SUPABASE_URL = 'https://supabase.example.test';
  assert.equal(studentPortalEnabled(), false, 'missing service role key remains disabled');
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only';
  assert.equal(studentPortalEnabled(), true, 'explicit production opt-in on Render with persistence');
  process.env.VERCEL = '1';
  assert.equal(studentPortalEnabled(), false, 'other deployment providers remain disabled');
} finally {
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
}

// Le portail fermé ne doit pas casser le parcours élève déjà en place : les
// anciennes bases n'ont volontairement aucune table student_accounts.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-student-flag-'));
process.env.NODE_ENV = 'development';
process.env.EMAIL_CODE_TEST_BYPASS = '1';
process.env.DB_FILE = path.join(dir, 'school.sqlite');
process.env.SEED_DEMO = '1';
delete process.env.STUDENT_PORTAL_ENABLED;
delete process.env.STUDENT_PORTAL_PILOT;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.RENDER;
delete process.env.VERCEL;

let server;
let closeDatabase;
try {
  const { app, ready } = await import('../server/app.js');
  const database = await import('../server/db.js');
  closeDatabase = database.closeDatabase;
  await ready;
  assert.equal(studentPortalEnabled(), false);
  assert.equal(database.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='student_accounts'"), null);
  assert.equal(database.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='student_invitations'"), null);

  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie = '';
  async function request(route, { method = 'GET', body } = {}) {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...(cookie ? { cookie } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const setCookie = response.headers.get('set-cookie');
    if (setCookie) cookie = setCookie.split(';')[0];
    const json = response.headers.get('content-type')?.includes('application/json') ? await response.json() : null;
    return { status: response.status, json };
  }

  assert.equal((await request('/auth/login', {
    method: 'POST', body: { email: 'direction@schoolnet.academy', password: 'demo1234' },
  })).status, 200);
  const students = await request('/students');
  assert.equal(students.status, 200);
  const first = students.json.items[0];
  assert.ok(first?.id);
  const patched = await request(`/students/${first.id}`, { method: 'PATCH', body: { status: 'suspendu' } });
  assert.equal(patched.status, 200, JSON.stringify(patched.json));
  assert.equal(patched.json.student.status, 'suspendu');
  assert.equal(patched.json.student.student_type, 'eleve');

  const imported = await request('/students/import', { method: 'POST', body: {
    rows: [{ firstName: 'Éloi', lastName: 'Importé', gender: 'M', studentType: 'eleve', guardianEmail: 'tuteur.import@example.test', guardianName: 'Tuteur Import' }],
    notify: false,
  } });
  assert.equal(imported.status, 201, JSON.stringify(imported.json));
  assert.equal(imported.json.created, 1);
} finally {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  closeDatabase?.();
  fs.rmSync(dir, { recursive: true, force: true });
  for (const key of Object.keys(process.env)) if (!(key in initial)) delete process.env[key];
  Object.assign(process.env, initial);
}

console.log('✓ Portail fermé par défaut, migration de rôle protégée et parcours courant (PATCH + import CSV) opérationnel sans tables étudiantes.');
