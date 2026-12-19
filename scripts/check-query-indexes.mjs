#!/usr/bin/env node
/** Vérifie que la recherche de comptes par adresse normalisée utilise un index. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-query-index-'));
process.env.DB_FILE = path.join(directory, 'school-net.db');

let closeDatabase;
try {
  const database = await import('../server/db.js');
  const { all, get, migrate } = database;
  closeDatabase = database.closeDatabase;
  migrate();

  const index = get("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_users_email_lower'");
  if (!index) throw new Error('L’index idx_users_email_lower n’a pas été créé par la migration.');

  const plan = all(
    'EXPLAIN QUERY PLAN SELECT id FROM users WHERE lower(email) = lower(?)',
    'school.account@example.test',
  );
  const details = plan.map((row) => String(row.detail ?? '')).join(' | ');
  if (!details.includes('idx_users_email_lower')) {
    throw new Error(`La recherche normalisée ne sélectionne pas l’index : ${details || 'plan vide'}`);
  }

  console.log('✓ Index comptes — lower(email) est utilisé par SQLite pour les recherches d’authentification.');
} finally {
  closeDatabase?.();
  fs.rmSync(directory, { recursive: true, force: true });
}
