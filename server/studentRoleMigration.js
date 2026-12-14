/**
 * Migration conditionnelle des comptes étudiants. Elle n'est exécutée par
 * `migrate()` qu'après un opt-in explicite du portail ; le rôle est refusé par
 * défaut dans `requireAuth` et dans le garde global des API. La connexion SQLite
 * est injectée pour tester copies de schéma avant toute activation réelle.
 */
export function prepareStudentRole(db) {
  const table = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'").get();
  if (!table?.sql) throw new Error('Table users absente.');
  const roleCheck = /CHECK\s*\(\s*["`\[]?role["`\]]?\s+IN\s*\(([^)]*)\)\s*\)/i;
  const match = table.sql.match(roleCheck);
  if (!match) throw new Error('Contrainte de rôle users non reconnue : migration refusée.');
  const roles = [...match[1].matchAll(/'([^']+)'/g)].map((item) => item[1]);
  if (roles.includes('student')) return false;
  if (!['admin', 'teacher', 'parent', 'staff'].every((role) => roles.includes(role))) {
    throw new Error('Liste de rôles users inattendue : migration refusée.');
  }
  // Refuser les variantes qu'on ne sait pas reconstruire sans ambiguïté.
  if (match[1].replace(/'[^']+'|[\s,]/g, '')) throw new Error('Liste de rôles users non reconnue.');
  const replacement = match[0].replace(match[1], `${match[1]},'student'`);
  const sql = table.sql.replace(roleCheck, replacement);
  const objects = db.prepare("SELECT sql FROM sqlite_master WHERE tbl_name = 'users' AND type IN ('index','trigger') AND sql IS NOT NULL ORDER BY type, name").all();
  const fkEnabled = db.prepare('PRAGMA foreign_keys').get().foreign_keys;
  const legacy = db.prepare('PRAGMA legacy_alter_table').get().legacy_alter_table;
  const before = JSON.stringify(db.prepare('PRAGMA foreign_key_check').all());
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'users_student_migration'").get()) {
    throw new Error('Table temporaire de migration déjà présente.');
  }
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('PRAGMA legacy_alter_table = ON');
  try {
    db.exec('BEGIN IMMEDIATE');
    db.exec('ALTER TABLE users RENAME TO users_student_migration');
    db.exec(sql);
    // table_xinfo inclut les colonnes calculées, qui ne peuvent pas être insérées.
    const columns = db.prepare('PRAGMA table_xinfo(users_student_migration)').all()
      .filter((column) => column.hidden === 0)
      .map((column) => `"${column.name.replaceAll('"', '""')}"`).join(', ');
    db.exec(`INSERT INTO users (${columns}) SELECT ${columns} FROM users_student_migration`);
    db.exec('DROP TABLE users_student_migration');
    for (const object of objects) db.exec(object.sql);
    if (JSON.stringify(db.prepare('PRAGMA foreign_key_check').all()) !== before) {
      throw new Error('La migration modifierait les violations de clés étrangères.');
    }
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction non ouverte */ }
    throw error;
  } finally {
    db.exec(`PRAGMA legacy_alter_table = ${legacy ? 'ON' : 'OFF'}`);
    db.exec(`PRAGMA foreign_keys = ${fkEnabled ? 'ON' : 'OFF'}`);
  }
  return true;
}
