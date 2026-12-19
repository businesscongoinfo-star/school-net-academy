#!/usr/bin/env node
// Vérifie la migration des contrôles plateforme et la priorité plateforme > école > défaut.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = await mkdtemp(join(tmpdir(), 'sna-module-controls-'));
process.env.DB_FILE = join(dir, 'modules.db');
process.env.MODULES_ENFORCE = '0';
const { migrate, run, get, closeDatabase } = await import('../server/db.js');
const modules = await import('../server/modules.js');

try {
  migrate();
  const now = new Date().toISOString();
  run(`INSERT INTO tenants(id,name,kind,country,country_code,currency,status,plan,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`, 'tenant-test', 'Établissement test', 'ecole', 'Congo', 'CG', 'XAF', 'actif', 'essentiel', now, now);
  run(`INSERT INTO users(id,email,password_hash,name,role,created_at,updated_at,platform_role)
    VALUES(?,?,?,?,?,?,?,?)`, 'platform-owner-test', 'owner@modules.test', 'hash', 'Super admin', 'admin', now, now, 'owner');
  run(`INSERT INTO users(id,email,password_hash,name,role,created_at,updated_at,platform_role)
    VALUES(?,?,?,?,?,?,?,?)`, 'school-admin-test', 'admin@modules.test', 'hash', 'Direction', 'admin', now, now, null);

  // Simule l'ancien stockage mélangé : une décision plateforme et une préférence locale.
  run(`INSERT INTO tenant_modules(id,tenant_id,module,enabled,updated_by,updated_at)
    VALUES(?,?,?,?,?,?)`, 'legacy-platform', 'tenant-test', 'notes', 0, 'platform-owner-test', now);
  run(`INSERT INTO tenant_modules(id,tenant_id,module,enabled,updated_by,updated_at)
    VALUES(?,?,?,?,?,?)`, 'local-preference', 'tenant-test', 'paiements', 0, 'school-admin-test', now);
  migrate();

  assert.equal(get(`SELECT enabled FROM tenant_module_controls WHERE tenant_id=? AND module=?`, 'tenant-test', 'notes')?.enabled, 0,
    'la décision plateforme héritée doit être migrée dans la table prioritaire');
  assert.equal(get(`SELECT id FROM tenant_modules WHERE id=?`, 'legacy-platform'), null,
    'la décision plateforme migrée ne doit plus être une préférence d’école');
  assert.equal(get(`SELECT enabled FROM tenant_modules WHERE id=?`, 'local-preference')?.enabled, 0,
    'la préférence d’établissement doit rester dans sa table');
  migrate();
  assert.equal(get(`SELECT COUNT(*) AS count FROM tenant_module_controls WHERE tenant_id=? AND module=?`, 'tenant-test', 'notes')?.count, 1,
    'la migration doit être idempotente');

  const tenant = get('SELECT * FROM tenants WHERE id=?', 'tenant-test');
  const effective = (code) => modules.modulesForTenant(tenant).find((module) => module.code === code);
  assert.equal(effective('notes')?.enabled, false);
  assert.equal(effective('notes')?.source, 'plateforme');
  assert.equal(modules.platformModuleOverride(tenant.id, 'notes'), false,
    'false est une décision plateforme explicite, distincte de null');
  assert.equal(effective('paiements')?.enabled, false);
  assert.equal(effective('paiements')?.source, 'ecole');

  modules.setModuleOverride(tenant.id, 'notes', true, 'school-admin-test');
  assert.equal(effective('notes')?.enabled, false, 'une préférence école ne peut pas supplanter le contrôle plateforme');
  modules.setPlatformModuleOverride(tenant.id, 'notes', true, 'platform-owner-test');
  assert.equal(effective('notes')?.enabled, true);
  assert.equal(effective('notes')?.source, 'plateforme');
  modules.setPlatformModuleOverride(tenant.id, 'notes', false, 'platform-owner-test');
  assert.equal(effective('notes')?.enabled, false);

  run('DELETE FROM tenant_module_controls WHERE tenant_id=? AND module=?', tenant.id, 'notes');
  assert.equal(effective('notes')?.enabled, true, 'retirer le contrôle restaure la préférence de l’école');
  assert.equal(effective('notes')?.source, 'ecole');
  run('DELETE FROM tenant_modules WHERE tenant_id=? AND module=?', tenant.id, 'notes');
  assert.equal(modules.platformModuleOverride(tenant.id, 'notes'), null);
  assert.equal(effective('notes')?.enabled, true, 'sans préférence locale, le mode souple ouvre le service par défaut');
  assert.equal(effective('notes')?.source, 'defaut');

  process.env.MODULES_ENFORCE = '1';
  assert.equal(effective('cours_en_ligne')?.enabled, false, 'en mode strict, le plan essentiel exclut les cours en ligne');
  assert.equal(effective('cours_en_ligne')?.source, 'plan');
  modules.setModuleOverride(tenant.id, 'cours_en_ligne', true, 'school-admin-test');
  assert.equal(effective('cours_en_ligne')?.enabled, true, 'la préférence école prime sur la valeur du plan');
  modules.setPlatformModuleOverride(tenant.id, 'cours_en_ligne', false, 'platform-owner-test');
  assert.equal(effective('cours_en_ligne')?.enabled, false, 'la plateforme peut imposer une coupure hors plan ou incluse');
  assert.equal(effective('cours_en_ligne')?.source, 'plateforme');

  assert(modules.moduleByCode('bibliotheque'), 'le catalogue doit exposer la bibliothèque déjà présente dans l’application');
  assert(modules.moduleByCode('boutique_ressources'), 'le catalogue doit exposer la boutique de ressources');
  console.log('✓ Modules : migration idempotente, séparation des préférences, priorité plateforme/école/plan et catalogue vérifiés.');
} finally {
  closeDatabase();
  await rm(dir, { recursive: true, force: true });
}
