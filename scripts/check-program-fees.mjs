#!/usr/bin/env node
/**
 * Vérifie la création et la modification d'une filière selon le rôle :
 * - un doyen ou un responsable des programmes gère la filière sans les frais ;
 * - il ne peut ni fixer, ni modifier, ni lire les frais annuels ;
 * - le vice-rectorat et la direction fixent les frais ;
 * - le formulaire web n'envoie les frais qu'aux rôles autorisés.
 * Base temporaire, aucun envoi.
 */
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';

const dir = await mkdtemp(join(tmpdir(), 'sna-program-fees-'));
process.env.DB_FILE = join(dir, 'programs.db');
process.env.DATA_DIR = dir;
process.env.SUPABASE_URL = '';
process.env.MAIL_PROVIDER = 'none';
const { migrate, run, get, closeDatabase } = await import('../server/db.js');
const { toUser } = await import('../server/auth.js');
const express = (await import('express')).default;

let server;
try {
  migrate();
  const ts = new Date().toISOString();
  run("INSERT INTO tenants (id, name, country, country_code, currency, created_at, updated_at) VALUES ('sch_fees', 'Université test', 'République du Congo', 'CG', 'XAF', ?, ?)", ts, ts);
  const insert = (id, role, staffRole) => run(
    `INSERT INTO users (id, email, password_hash, name, role, staff_role, status, tenant_id, created_at, updated_at)
     VALUES (?, ?, 'x', ?, ?, ?, 'actif', 'sch_fees', ?, ?)`,
    id, `${id}@example.invalid`, id, role, staffRole, ts, ts,
  );
  insert('usr_admin', 'admin', null);
  insert('usr_vice', 'staff', 'vice_recteur');
  insert('usr_prog', 'staff', 'gestionnaire_programmes');
  insert('usr_doyen', 'staff', 'doyen');

  const { facultiesRouter, programsRouter } = await import('../server/routes/university.js');
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const row = get('SELECT * FROM users WHERE id = ?', req.get('x-test-user') ?? '');
    if (row) req.user = toUser(row);
    next();
  });
  app.use('/faculties', facultiesRouter);
  app.use('/programs', programsRouter);
  app.use((err, req, res, next) => res.status(err.status ?? 500).json({ error: err.message }));
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (as, method, path, body) => {
    const res = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', 'x-test-user': as }, body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json() };
  };
  const storedFee = (id) => get('SELECT tuition_fee AS fee FROM programs WHERE id = ?', id).fee;

  const faculty = await call('usr_admin', 'POST', '/faculties', { name: 'Faculté test', code: 'FT' });
  assert.equal(faculty.status, 201);
  const form = {
    name: 'Filière test', code: 'FIT', facultyId: faculty.json.faculty.id, degree: 'Licence',
    durationYears: '3', totalCredits: '180', status: 'ouverte', description: '',
  };

  for (const as of ['usr_prog', 'usr_doyen']) {
    const created = await call(as, 'POST', '/programs', form);
    assert.equal(created.status, 201, `${as} crée une filière sans frais`);
    const { id } = created.json.program;
    assert.equal(created.json.program.tuitionFee, null, `${as} ne lit pas les frais`);
    assert.equal(storedFee(id), 0);

    const refused = await call(as, 'POST', '/programs', { ...form, tuitionFee: '600000' });
    assert.equal(refused.status, 403, `${as} ne fixe pas les frais`);

    const priced = await call('usr_vice', 'PATCH', `/programs/${id}`, { ...form, tuitionFee: '450000' });
    assert.equal(priced.status, 200, 'le vice-rectorat fixe les frais');
    assert.equal(storedFee(id), 450000);

    const renamed = await call(as, 'PATCH', `/programs/${id}`, { ...form, name: 'Filière renommée' });
    assert.equal(renamed.status, 200, `${as} modifie une filière`);
    assert.equal(storedFee(id), 450000, 'les frais déjà fixés sont conservés');
    assert.equal((await call(as, 'PATCH', `/programs/${id}`, { tuitionFee: 1 })).status, 403);
    assert.equal(storedFee(id), 450000);
  }

  for (const as of ['usr_admin', 'usr_vice']) {
    const created = await call(as, 'POST', '/programs', { ...form, tuitionFee: '700000' });
    assert.equal(created.status, 201);
    assert.equal(storedFee(created.json.program.id), 700000);
  }

  const page = await readFile(new URL('../web/src/pages/Programs.tsx', import.meta.url), 'utf8');
  assert.match(page, /canManageFees = hasStaffPermission\(user, 'finance\.manage'\)/);
  assert.match(page, /canManageFees \? \{ \.\.\.rest, tuitionFee \} : rest/);

  console.log('✓ Filières : création et modification sans droit financier, frais protégés.');
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  closeDatabase?.();
  await rm(dir, { recursive: true, force: true });
}
