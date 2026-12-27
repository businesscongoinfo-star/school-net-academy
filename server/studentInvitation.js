import crypto from 'node:crypto';
import { STUDENT_PROFILE_TENANT_SQL } from './institution-types.js';

/**
 * Invitations étudiantes à usage unique. Les routes passent par `writeGuard`
 * et ne révèlent jamais le jeton stocké (seul son SHA-256 persiste). Ne jamais
 * journaliser ni stocker le jeton brut. Les appels utilisent le même handle
 * SQLite, sans transaction déjà ouverte.
 */
export function createStudentInvitationTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS student_accounts (
    student_id TEXT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
    school_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    login_id TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS student_invitations (
    student_id TEXT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
    school_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );`);
  // `login_id` est réservé aux comptes d'élèves activés par leur parent. Les
  // invitations universitaires existantes gardent une valeur NULL et utilisent
  // leur adresse e-mail habituelle.
  const accountColumns = db.prepare('PRAGMA table_info(student_accounts)').all().map((column) => column.name);
  if (!accountColumns.includes('login_id')) db.exec('ALTER TABLE student_accounts ADD COLUMN login_id TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_student_accounts_login
    ON student_accounts(lower(login_id)) WHERE login_id IS NOT NULL AND trim(login_id) <> ''`);
  // Code d'accès donné par le parent : mot de passe provisoire à usage unique,
  // valable 48 h. NULL = aucun code en attente.
  if (!accountColumns.includes('access_code_expires_at')) {
    db.exec('ALTER TABLE student_accounts ADD COLUMN access_code_expires_at TEXT');
  }
  // Date de la première connexion réussie avec le code (usage unique).
  if (!accountColumns.includes('access_code_used_at')) {
    db.exec('ALTER TABLE student_accounts ADD COLUMN access_code_used_at TEXT');
  }
}

const digest = (token) => crypto.createHash('sha256').update(token).digest('hex');
const tokenFormat = (token) => typeof token === 'string' && /^[a-f0-9]{64}$/.test(token);
const normalEmail = (email) => typeof email === 'string' ? email.trim().toLowerCase() : '';
const validEmail = (email) => email.length <= 160 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

function eligible(db, studentId, schoolId) {
  return db.prepare(`SELECT s.id, s.first_name, s.last_name, s.student_email FROM students s
    JOIN tenants t ON t.id=s.school_id
    WHERE s.id=? AND s.school_id=? AND s.student_type='etudiant' AND s.status='actif'
      AND ${STUDENT_PROFILE_TENANT_SQL}`).get(studentId, schoolId);
}

function transaction(db, action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = action();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
}

/** Délivre un jeton unique ; un nouveau lien révoque le lien précédent. */
export function issueStudentInvitation(db, { studentId, schoolId, email, time = Date.now() }) {
  email = normalEmail(email);
  if (!validEmail(email)) throw new Error('Adresse étudiante invalide.');
  if (!Number.isFinite(time)) throw new Error('Date invalide.');
  return transaction(db, () => {
    // Une invitation expirée ne doit pas réserver l'adresse indéfiniment.
    db.prepare('DELETE FROM student_invitations WHERE expires_at <= ?').run(new Date(time).toISOString());
    const student = eligible(db, studentId, schoolId);
    if (!student) throw new Error('Étudiant universitaire actif introuvable.');
    if (normalEmail(student.student_email) !== email) throw new Error('L’adresse doit d’abord être enregistrée sur la fiche de l’étudiant.');
    if (db.prepare('SELECT 1 FROM student_accounts WHERE student_id=?').get(studentId)) throw new Error('Un compte étudiant est déjà lié à cette fiche.');
    if (db.prepare('SELECT 1 FROM users WHERE lower(email)=?').get(email)) throw new Error('Cette adresse est déjà utilisée.');
    if (db.prepare('SELECT 1 FROM student_invitations WHERE lower(email)=? AND student_id<>?').get(email, studentId)) {
      throw new Error('Cette adresse est déjà réservée par une autre invitation étudiante.');
    }
    const token = crypto.randomBytes(32).toString('hex');
    const createdAt = new Date(time).toISOString();
    const expiresAt = new Date(time + 72 * 60 * 60 * 1000).toISOString();
    db.prepare(`INSERT INTO student_invitations(student_id,school_id,email,token_hash,expires_at,created_at)
      VALUES (?,?,?,?,?,?) ON CONFLICT(student_id) DO UPDATE SET school_id=excluded.school_id,
      email=excluded.email,token_hash=excluded.token_hash,expires_at=excluded.expires_at,created_at=excluded.created_at`)
      .run(studentId, schoolId, email, digest(token), expiresAt, createdAt);
    return { token, email, expiresAt };
  });
}

/** Aperçu du lien : ne révèle aucun dossier après expiration ou suspension. */
export function inspectStudentInvitation(db, token, time = Date.now()) {
  if (!tokenFormat(token) || !Number.isFinite(time)) return null;
  const invite = db.prepare('SELECT * FROM student_invitations WHERE token_hash=?').get(digest(token));
  const expiry = invite ? Date.parse(invite.expires_at) : NaN;
  if (!invite || !Number.isFinite(expiry) || expiry <= time) return null;
  const student = eligible(db, invite.student_id, invite.school_id);
  if (!student || normalEmail(student.student_email) !== invite.email
      || db.prepare('SELECT 1 FROM student_accounts WHERE student_id=?').get(student.id)
      || db.prepare('SELECT 1 FROM users WHERE lower(email)=?').get(invite.email)) return null;
  return { email: invite.email, name: `${student.first_name} ${student.last_name}`.trim(), expiresAt: invite.expires_at };
}

/** Crée le compte et consomme le lien dans la même transaction. */
export function acceptStudentInvitation(db, { token, passwordHash, userId, time = Date.now() }) {
  if (!tokenFormat(token) || typeof passwordHash !== 'string' || !passwordHash || !userId || !Number.isFinite(time)) {
    throw new Error('Invitation invalide.');
  }
  return transaction(db, () => {
    const invite = db.prepare('SELECT * FROM student_invitations WHERE token_hash=?').get(digest(token));
    const expiry = invite ? Date.parse(invite.expires_at) : NaN;
    if (!invite || !Number.isFinite(expiry) || expiry <= time) throw new Error('Invitation invalide ou expirée.');
    const student = eligible(db, invite.student_id, invite.school_id);
    if (!student || normalEmail(student.student_email) !== invite.email) throw new Error('Invitation invalide.');
    if (db.prepare('SELECT 1 FROM student_accounts WHERE student_id=?').get(student.id)) throw new Error('Un compte étudiant est déjà lié à cette fiche.');
    if (db.prepare('SELECT 1 FROM users WHERE lower(email)=?').get(invite.email)) throw new Error('Cette adresse est déjà utilisée.');
    const timestamp = new Date(time).toISOString();
    db.prepare(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,created_at,updated_at)
      VALUES(?,?,?,?, 'student',?,?, 'actif',?,?)`).run(userId, invite.email, passwordHash,
      `${student.first_name} ${student.last_name}`.trim(), invite.school_id, invite.school_id, timestamp, timestamp);
    db.prepare('INSERT INTO student_accounts(student_id,user_id,school_id,created_at) VALUES (?,?,?,?)')
      .run(student.id, userId, invite.school_id, timestamp);
    db.prepare('DELETE FROM student_invitations WHERE student_id=?').run(student.id);
    return { userId, studentId: student.id, schoolId: invite.school_id };
  });
}
