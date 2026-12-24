#!/usr/bin/env node
/**
 * Vérifie la modification des informations des membres de l'équipe plateforme
 * (PATCH /platform/staff/:id) : nom, courriel, téléphone.
 * - le propriétaire ne se modifie pas ici ;
 * - un courriel déjà utilisé est refusé ;
 * - seule la direction (manager) et le propriétaire peuvent modifier ;
 * - la modification est tracée au journal d'audit.
 * Base temporaire, aucun envoi.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';

const dir = await mkdtemp(join(tmpdir(), 'sna-staff-edit-'));
process.env.DB_FILE = join(dir, 'staff.db');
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
  const insert = (id, email, platformRole) => run(
    `INSERT INTO users (id, email, password_hash, name, role, platform_role, status, phone, created_at, updated_at)
     VALUES (?, ?, 'x', ?, 'admin', ?, 'actif', ?, ?, ?)`,
    id, email, `Agent ${id}`, platformRole, '+242 06 111 11 11', ts, ts,
  );
  insert('usr_owner', 'owner.staff@example.invalid', 'owner');
  insert('usr_manager', 'manager.staff@example.invalid', 'manager');
  insert('usr_support', 'support.staff@example.invalid', 'support');
  insert('usr_other', 'other.staff@example.invalid', 'support');

  const router = (await import('../server/routes/platform.js')).default;
  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    const id = req.get('x-test-user');
    const row = id ? get('SELECT * FROM users WHERE id = ?', id) : null;
    if (row) req.user = toUser(row);
    next();
  });
  app.use('/api/platform', router);
  app.use((err, req, res, next) => res.status(err.status ?? 500).json({ error: err.message }));
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/platform`;
  const patch = (as, target, body) => fetch(`${base}/staff/${target}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', 'x-test-user': as },
    body: JSON.stringify(body),
  });

  // Le propriétaire ne se modifie pas depuis l'équipe.
  let res = await patch('usr_manager', 'usr_owner', { name: 'Nouveau nom' });
  assert.equal(res.status, 400, 'modification du propriétaire refusée');

  // Un agent simple ne modifie personne.
  res = await patch('usr_support', 'usr_other', { name: 'Autre nom' });
  assert.equal(res.status, 403, 'agent support refusé');

  // Courriel déjà utilisé : refusé.
  res = await patch('usr_manager', 'usr_support', { email: 'OWNER.staff@example.invalid' });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'Cette adresse est déjà utilisée.');

  // Modification réussie : nom, courriel (en minuscules), téléphone.
  res = await patch('usr_manager', 'usr_support', { name: 'Awa Mbemba', email: 'Awa.Mbemba@Example.invalid', phone: '+242 06 222 22 22' });
  assert.equal(res.status, 200);
  const row = get('SELECT name, email, phone FROM users WHERE id = ?', 'usr_support');
  assert.equal(row.name, 'Awa Mbemba');
  assert.equal(row.email, 'awa.mbemba@example.invalid');
  assert.equal(row.phone, '+242 06 222 22 22');

  // La modification est tracée avec les valeurs avant et après.
  const audit = get("SELECT before_json, after_json FROM audit_log WHERE action = 'equipe.membre_modifie' AND entity_id = 'usr_support' ORDER BY rowid DESC LIMIT 1");
  assert.ok(audit, 'trace d’audit présente');
  const details = `${audit.before_json} ${audit.after_json}`;
  assert.ok(details.includes('Agent usr_support') && details.includes('Awa Mbemba') && details.includes('+242 06 222 22 22'), 'avant/après tracés');

  // Le propriétaire peut modifier un autre membre.
  res = await patch('usr_owner', 'usr_other', { phone: null });
  assert.equal(res.status, 200);
  assert.equal(get('SELECT phone FROM users WHERE id = ?', 'usr_other').phone, null);

  console.log('✓ Modification des membres de l’équipe vérifiée : propriétaire protégé, courriel unique, droits et audit.');
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  closeDatabase();
  await rm(dir, { recursive: true, force: true });
}
