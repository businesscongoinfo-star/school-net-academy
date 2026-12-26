#!/usr/bin/env node
// Vérifie l'équipe de la super-administration : rôles intégrés (dont le chargé
// commercial et le chargé technique), rôles personnalisés, archivage et
// attribution. Base temporaire et isolée ; aucun envoi.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = await mkdtemp(join(tmpdir(), 'sna-roles-'));
process.env.DB_FILE = join(dir, 'roles.db');
process.env.DATA_DIR = dir;
const { migrate, run, get, closeDatabase } = await import('../server/db.js');
const platform = await import('../server/platform.js');
const roles = await import('../server/platform-roles.js');

try {
  migrate();
  const ts = new Date().toISOString();

  // 1. Rôles intégrés : le commercial et le technique existent avec leurs libellés.
  assert.deepEqual(Object.keys(platform.PLATFORM_ROLES),
    ['owner', 'manager', 'support', 'finance', 'marketing', 'closer', 'technique', 'conformite', 'relation_client', 'centre_correction']);
  assert.equal(platform.PLATFORM_ROLES.closer.label, 'Chargé commercial');
  assert.equal(platform.PLATFORM_ROLES.technique.label, 'Chargé technique');
  assert.ok(!roles.CUSTOM_ROLE_BASES.includes('owner'), 'le propriétaire ne doit pas être créable comme rôle personnalisé');
  assert.ok(roles.CUSTOM_ROLE_BASES.includes('technique') && roles.CUSTOM_ROLE_BASES.includes('closer'));

  // 2. Rôle personnalisé : enregistré, lisible, rattaché à un rôle de base.
  const id = roles.newCustomRoleId();
  run(`INSERT INTO platform_custom_roles (id, label, scope, base_role, status, created_by, created_at, updated_at)
    VALUES (?, 'Chargé de formation', 'Formation des établissements', 'support', 'actif', NULL, ?, ?)`, id, ts, ts);
  assert.equal(roles.customRoleById(id)?.baseRole, 'support');
  assert.equal(roles.customRoleById(id)?.label, 'Chargé de formation');
  assert.ok(roles.listCustomRoles({ includeArchived: false }).some((role) => role.id === id));

  // 3. Base inconnue ou propriétaire refusés par la base de données.
  assert.throws(() => run(`INSERT INTO platform_custom_roles (id, label, base_role, created_at, updated_at)
    VALUES ('rol-bad', 'Mauvais', 'owner', ?, ?)`, ts, ts), /CHECK/);

  // 4. Archivage : plus attribuable, mais conservé pour l'historique.
  run("UPDATE platform_custom_roles SET status = 'archive' WHERE id = ?", id);
  assert.equal(roles.customRoleById(id, { includeArchived: false }), null, 'rôle archivé encore attribuable');
  assert.equal(roles.customRoleById(id)?.status, 'archive');

  // 5. Un membre porte le rôle de base (droits) et le rôle personnalisé (libellé).
  run(`INSERT INTO users (id, email, password_hash, name, role, platform_role, platform_custom_role_id, status, created_at, updated_at)
    VALUES ('usr_roles_test', 'roles.test@example.invalid', 'x', 'Test', 'admin', 'support', ?, 'actif', ?, ?)`, id, ts, ts);
  const member = get('SELECT platform_role, platform_custom_role_id FROM users WHERE id = ?', 'usr_roles_test');
  assert.equal(member.platform_role, 'support');
  assert.equal(member.platform_custom_role_id, id);

  console.log('✓ Équipe de la super-administration : rôles intégrés, rôles personnalisés et archivage vérifiés.');
} finally {
  closeDatabase();
  await rm(dir, { recursive: true, force: true });
}
