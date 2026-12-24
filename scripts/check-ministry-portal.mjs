#!/usr/bin/env node
/**
 * Vérifie le portail ministère côté HTTP (/api/ministry) sur une base temporaire :
 * - sans périmètre ministère, aucune donnée (403) ;
 * - l'espace pays voit son espace, un ministère voit seulement le sien ;
 * - un établissement hors périmètre est introuvable ;
 * - une création de ministère par un ministère est refusée (403).
 * Base isolée, aucun envoi d'e-mail ni de SMS.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';

const dir = await mkdtemp(join(tmpdir(), 'sna-ministry-portal-'));
process.env.DB_FILE = join(dir, 'portal.db');
process.env.DATA_DIR = dir;
process.env.SUPABASE_URL = '';
process.env.MAIL_PROVIDER = 'none';
process.env.SEED_DEMO = '0';
const db = await import('../server/db.js');
const { toUser } = await import('../server/auth.js');
const ministries = await import('../server/ministries.js');
const express = (await import('express')).default;
const { get, run, now } = db;

let server;
try {
  db.migrate();
  const ts = now();
  const addSchool = (id, name, countryCode) => run(
    `INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan, created_at, updated_at)
     VALUES (?, ?, 'ecole', 'ecole', 'Congo', ?, 'FCFA', ?, '+242000000', 'actif', 'essentiel', ?, ?)`,
    id, name, countryCode, `${id}@ecole.test`, ts, ts,
  );
  addSchool('tnt_portal_a', 'École A', 'CG');
  addSchool('tnt_portal_b', 'École B', 'CG');
  addSchool('tnt_portal_x', 'École étrangère', 'SN');
  const member = (id, unitId, roleId = null) => run(
    `INSERT INTO users (id, email, password_hash, name, role, title, created_at, updated_at, status, must_change_password, ministry_id, ministry_unit_id, ministry_role_id)
     VALUES (?, ?, '!invitation', ?, 'staff', 'Membre', ?, ?, 'actif', 0, ?, ?, ?)`,
    id, `${id}@min.test`, id, ts, ts, space.id, unitId, roleId,
  );
  const space = ministries.createMinistry({ countryCode: 'CG', name: 'Ministère de l’Éducation' });
  const spaceScope = ministries.platformScope(space.id);
  const unitA = ministries.createUnit(spaceScope, { name: 'Direction A' }, {});
  const unitB = ministries.createUnit(spaceScope, { name: 'Direction B' }, {});
  ministries.linkSchool(spaceScope, unitA.id, 'tnt_portal_a', {});
  ministries.linkSchool(spaceScope, unitB.id, 'tnt_portal_b', {});
  // Rôles : le Responsable du pays (toutes permissions) et un contrôleur de la Direction A.
  const controller = ministries.createRole(spaceScope, { label: 'Contrôleur', unitId: unitA.id, permissions: ['controler'] }, {});
  member('usr_portal_space', null, ministries.headRoleId(space.id));
  member('usr_portal_unit', unitA.id, controller.id);
  member('usr_portal_plain', unitA.id);
  run(`INSERT INTO users (id, email, password_hash, name, role, title, created_at, updated_at, status, must_change_password)
       VALUES ('usr_portal_none', 'none@min.test', '!x', 'Sans ministère', 'staff', 'Membre', ?, ?, 'actif', 0)`, ts, ts);

  const router = (await import('../server/routes/ministry.js')).default;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const id = req.get('x-test-user');
    const row = id ? get('SELECT * FROM users WHERE id = ?', id) : null;
    if (row) req.user = toUser(row);
    next();
  });
  app.use('/api/ministry', router);
  app.use((err, req, res, next) => res.status(err.status ?? 500).json({ error: err.message }));
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/ministry`;
  const call = (as, path, init = {}) => fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(as ? { 'x-test-user': as } : {}) },
  });

  let res = await call('usr_portal_none', '/me');
  assert.equal(res.status, 403, 'sans périmètre : refusé');
  res = await call(null, '/schools');
  assert.equal(res.status, 403, 'sans session : refusé');

  res = await call('usr_portal_space', '/me');
  assert.equal(res.status, 200);
  const spaceMe = await res.json();
  assert.equal(spaceMe.membership.level, 'pays');
  assert.equal(spaceMe.membership.canManageUnits, true);

  res = await call('usr_portal_space', '/schools');
  const spaceSchools = (await res.json()).items.map((item) => item.id).sort();
  assert.deepEqual(spaceSchools, ['tnt_portal_a', 'tnt_portal_b'], 'l’espace pays voit les établissements validés du pays');

  res = await call('usr_portal_unit', '/schools');
  const unitSchools = (await res.json()).items.map((item) => item.id);
  assert.deepEqual(unitSchools, ['tnt_portal_a'], 'un ministère ne voit que ses établissements liés');

  res = await call('usr_portal_unit', '/schools/tnt_portal_b');
  assert.equal(res.status, 404, 'établissement hors ministère introuvable');
  res = await call('usr_portal_unit', '/schools/tnt_portal_x');
  assert.equal(res.status, 404, 'établissement d’un autre pays introuvable');

  res = await call('usr_portal_unit', '/units', { method: 'POST', body: JSON.stringify({ name: 'Autre ministère' }) });
  assert.equal(res.status, 403, 'un ministère ne crée pas de ministère');

  res = await call('usr_portal_plain', '/schools/tnt_portal_a/controls', { method: 'POST', body: JSON.stringify({ status: 'conforme' }) });
  assert.equal(res.status, 403, 'sans permission de contrôle : refusé');
  res = await call('usr_portal_unit', '/schools/tnt_portal_a/controls', { method: 'POST', body: JSON.stringify({ status: 'conforme' }) });
  assert.equal(res.status, 201, 'contrôle d’un établissement lié');

  res = await call('usr_portal_space', '/dashboard');
  assert.equal(res.status, 200, 'tableau de bord pays accessible');
  const board = await res.json();
  assert.deepEqual(board.schools.map((item) => item.tenantId).sort(), ['tnt_portal_a', 'tnt_portal_b'], 'le tableau de bord couvre tout le pays');
  res = await call('usr_portal_unit', '/dashboard');
  assert.deepEqual((await res.json()).schools.map((item) => item.tenantId), ['tnt_portal_a'], 'le tableau de bord du ministère reste limité');

  res = await call('usr_portal_unit', '/roles', { method: 'POST', body: JSON.stringify({ label: 'Super', permissions: ['gerer_etablissements'] }) });
  assert.equal(res.status, 403, 'un ministère n’accorde pas une permission qu’il n’a pas');

  console.log('✓ Portail ministère (HTTP) vérifié : périmètre pays et ministère, refus hors périmètre, contrôles.');
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  db.closeDatabase();
  await rm(dir, { recursive: true, force: true });
}
