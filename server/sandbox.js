import { db, get, now, run, uid } from './db.js';
import { hashPassword } from './auth.js';

/**
 * Espace de démonstration en libre-service : un établissement isolé, un compte
 * administrateur choisi par le visiteur et un petit jeu de données d'exemple.
 * Aucun e-mail n'est envoyé, aucun paiement n'est demandé, et l'accès se ferme
 * automatiquement à l'expiration (trial_ends_at = sandbox_expires_at).
 */

export const SANDBOX_DAYS = 14;
export const SANDBOX_LIMIT_PER_HOUR = 3;
const SANDBOX_NOTE = 'Espace de démonstration : données d’exemple, sans paiement ni e-mail réel.';

const attempts = new Map();

/** Au plus SANDBOX_LIMIT_PER_HOUR créations par heure et par connexion. */
export function allowSandboxCreation(key, nowMs = Date.now()) {
  const record = attempts.get(key) ?? { count: 0, since: nowMs };
  if (nowMs - record.since > 60 * 60 * 1000) {
    attempts.set(key, { count: 1, since: nowMs });
    return true;
  }
  if (record.count >= SANDBOX_LIMIT_PER_HOUR) return false;
  record.count += 1;
  attempts.set(key, record);
  return true;
}

/** Crée l'établissement de démonstration, son administrateur et les données d'exemple. */
export function createSandbox({ schoolName, country, countryCode, currency, adminName, email, password, phone = null, nowDate = new Date() }) {
  const normalizedEmail = String(email).toLowerCase().trim();
  if (get('SELECT id FROM users WHERE lower(email) = ?', normalizedEmail)) {
    const error = new Error('Un compte existe déjà avec cette adresse. Connectez-vous plutôt.');
    error.status = 400;
    throw error;
  }
  const ts = nowDate.toISOString();
  const expiresAt = new Date(nowDate.getTime() + SANDBOX_DAYS * 86400000).toISOString();
  const tenantId = uid('tnt');
  const userId = uid('usr');
  const shortId = tenantId.slice(-6);

  db.exec('BEGIN IMMEDIATE');
  try {
    run(
      `INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan,
         trial_ends_at, seats, notes, sandbox_expires_at, created_at, updated_at)
       VALUES (?, ?, 'ecole', 'ecole', ?, ?, ?, ?, ?, 'essai', 'essentiel', ?, 5, ?, ?, ?, ?)`,
      tenantId, String(schoolName).trim(), String(country).trim(), String(countryCode).toUpperCase(),
      String(currency).toUpperCase(), normalizedEmail, phone, expiresAt, SANDBOX_NOTE, expiresAt, ts, ts,
    );
    run(
      `INSERT INTO users (id, email, password_hash, name, role, phone, title, avatar_color, platform_role, tenant_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'admin', ?, 'Direction (démo)', '#0f766e', NULL, ?, ?, ?)`,
      userId, normalizedEmail, hashPassword(password), String(adminName).trim(), phone, tenantId, ts, ts,
    );
    run('UPDATE tenants SET owner_id = ? WHERE id = ?', userId, tenantId);

    const classId = uid('cls');
    run(
      `INSERT INTO classes (id, name, level, room, teacher_id, capacity, tuition_fee, schedule, school_id, created_at, updated_at)
       VALUES (?, 'Classe démo 6e A', '6e', 'Salle 1', NULL, 40, 150000, NULL, ?, ?, ?)`,
      classId, tenantId, ts, ts,
    );
    const sample = [
      ['Amina', 'Ondongo', 'F'], ['Junior', 'Mabiala', 'M'], ['Grâce', 'Makaya', 'F'],
    ];
    sample.forEach(([firstName, lastName, gender], index) => {
      run(
        `INSERT INTO students (id, matricule, first_name, last_name, gender, birth_date, class_id, guardian_name, status,
           student_type, created_at, updated_at, school_id, tenant_id)
         VALUES (?, ?, ?, ?, ?, '2014-09-01', ?, 'Parent démo', 'actif', 'eleve', ?, ?, ?, ?)`,
        uid('stu'), `DEMO-${shortId}-${String(index + 1).padStart(3, '0')}`, firstName, lastName, gender,
        classId, ts, ts, tenantId, tenantId,
      );
    });
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return { tenantId, userId, expiresAt };
}

/** Une démonstration expirée ou non validée est ouverte à la super-administration. */
export function sandboxStatus(row, nowMs = Date.now()) {
  if (!row?.sandbox_expires_at) return 'validee';
  return new Date(row.sandbox_expires_at).getTime() <= nowMs ? 'expiree' : 'active';
}
