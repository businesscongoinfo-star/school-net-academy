import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { demoSeedAllowed, studentPortalEnabled } from './flags.js';
import { CANTEEN_SCHEMA } from './canteen.js';
import { prepareStudentRole } from './studentRoleMigration.js';
import { createStudentInvitationTables } from './studentInvitation.js';
import { createStudentPortalTables } from './studentPortal.js';
import { createResourceShopTables } from './resourceShopSchema.js';

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), 'data');
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'school-net.db');

fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

export const dbFile = () => DB_FILE;

/**
 * Handle paresseux : permet de restaurer l'instantané Supabase *avant* d'ouvrir
 * le fichier SQLite (voir persist.js), y compris en serverless.
 */
let handle = null;
let dirty = false;
let writeHook = null;

export const isDirty = () => dirty;
export const clearDirty = () => { dirty = false; };
export function onWrite(fn) { writeHook = fn; }

export function markDirty() {
  dirty = true;
  try { writeHook?.(); } catch { /* la persistance ne doit jamais casser une écriture */ }
}

/**
 * Ferme la base ouverte (s'il y en a une). Utilisé par la restauration : le
 * fichier de l'instantané est écrit à la place du fichier local, et un handle
 * resté ouvert pointerait sur l'ancien fichier (base vide) → toutes les données
 * sembleraient perdues au démarrage.
 */
export function closeDatabase() {
  if (!handle) return;
  try { handle.close(); } catch { /* déjà fermée */ }
  handle = null;
}

export function openDatabase() {
  if (handle) return handle;
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  handle = new DatabaseSync(DB_FILE);
  handle.exec('PRAGMA journal_mode = WAL;');
  handle.exec('PRAGMA foreign_keys = ON;');
  return handle;
}


const PLATFORM_SCHEMA = `
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'ecole',
  institution_type TEXT NOT NULL DEFAULT 'ecole',
  country TEXT NOT NULL,
  country_code TEXT NOT NULL,
  currency TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'essai',
  plan TEXT,
  trial_ends_at TEXT,
  seats INTEGER NOT NULL DEFAULT 12,
  owner_id TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Archive complète, consultable et sans FK vers tenants : la fiche opérationnelle
-- peut être supprimée sans entraîner la suppression de l'historique associé.
CREATE TABLE IF NOT EXISTS tenant_archives (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL UNIQUE,
  tenant_name TEXT NOT NULL,
  tenant_created_at TEXT,
  archived_at TEXT NOT NULL,
  deleted_at TEXT,
  deleted_by TEXT,
  deleted_by_name TEXT,
  status TEXT NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared','deleted')),
  row_counts_json TEXT NOT NULL DEFAULT '{}',
  payload_gzip TEXT NOT NULL,
  checksum TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tenant_archives_deleted_at ON tenant_archives(deleted_at DESC, id DESC);

-- Une demande n'ouvre aucun espace : le tenant n'est créé qu'après une décision plateforme.
CREATE TABLE IF NOT EXISTS tenant_addition_requests (
  id TEXT PRIMARY KEY,
  requester_id TEXT NOT NULL,
  requester_name TEXT NOT NULL,
  requester_email TEXT,
  source_tenant_id TEXT NOT NULL,
  source_plan TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,
  institution_type TEXT NOT NULL,
  country TEXT NOT NULL,
  country_code TEXT NOT NULL,
  currency TEXT NOT NULL,
  email TEXT,
  phone TEXT,
  city TEXT,
  status TEXT NOT NULL DEFAULT 'en_attente' CHECK (status IN ('en_attente','approuve','refuse')),
  resulting_tenant_id TEXT,
  review_note TEXT,
  reviewed_by TEXT,
  reviewed_by_name TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  reviewed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tenant_addition_requests_status ON tenant_addition_requests(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tenant_addition_requests_owner ON tenant_addition_requests(requester_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'paye',
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  payer_phone TEXT,
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS newsletter_subscribers (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT,
  country_code TEXT,
  source TEXT,
  status TEXT NOT NULL DEFAULT 'actif',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS newsletter_campaigns (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  image_url TEXT,
  audience TEXT NOT NULL DEFAULT 'abonnes',
  status TEXT NOT NULL DEFAULT 'brouillon',
  recipients INTEGER NOT NULL DEFAULT 0,
  sent_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_news_items (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL,
  country_code TEXT NOT NULL,
  country_name TEXT NOT NULL,
  ministry_name TEXT NOT NULL,
  region TEXT NOT NULL,
  title TEXT NOT NULL,
  source_url TEXT NOT NULL UNIQUE,
  summary TEXT,
  published_at TEXT NOT NULL,
  fetched_at TEXT NOT NULL,
  used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_platform_news_recent ON platform_news_items(region, published_at DESC, used_at);

CREATE TABLE IF NOT EXISTS platform_news_publications (
  id TEXT PRIMARY KEY,
  slot_date TEXT NOT NULL,
  slot_name TEXT NOT NULL,
  status TEXT NOT NULL,
  subject TEXT,
  title TEXT,
  excerpt TEXT,
  body TEXT,
  source_links_json TEXT NOT NULL DEFAULT '[]',
  campaign_id TEXT,
  recipients INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(slot_date, slot_name)
);
CREATE INDEX IF NOT EXISTS idx_platform_news_public ON platform_news_publications(status, published_at DESC);

CREATE TABLE IF NOT EXISTS platform_news_deliveries (
  id TEXT PRIMARY KEY,
  publication_id TEXT NOT NULL REFERENCES platform_news_publications(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  outbox_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(publication_id, email)
);
CREATE INDEX IF NOT EXISTS idx_platform_news_deliveries_status
  ON platform_news_deliveries(publication_id, status);

-- Témoignages : saisis publiquement, jamais affichés avant validation par la super-administration.
CREATE TABLE IF NOT EXISTS platform_testimonials (
  id TEXT PRIMARY KEY,
  author_name TEXT NOT NULL,
  author_role TEXT,
  school_name TEXT,
  country_code TEXT,
  message TEXT NOT NULL,
  author_email TEXT,
  consent_publication INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'en_attente',
  flags TEXT NOT NULL DEFAULT '[]',
  submitted_at TEXT NOT NULL,
  ip_hash TEXT,
  reviewed_at TEXT,
  reviewed_by TEXT,
  review_note TEXT,
  published_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_platform_testimonials_status
  ON platform_testimonials(status, submitted_at DESC);

-- Journal des sauvegardes envoyées par e-mail : aucune copie des données n'est conservée sur le serveur.
CREATE TABLE IF NOT EXISTS tenant_backup_deliveries (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  backup_day TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  row_counts_json TEXT NOT NULL DEFAULT '{}',
  checksum TEXT NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  recipients INTEGER NOT NULL DEFAULT 0,
  delivered INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'en_attente' CHECK (status IN ('en_attente','en_cours','envoyee','echec','sans_transport')),
  error TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  UNIQUE(tenant_id, backup_day)
);

-- Bilans périodiques par établissement, calculés à partir des données réelles et consultables dans l'application.
CREATE TABLE IF NOT EXISTS tenant_reports (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  period_start TEXT NOT NULL,
  period_end TEXT NOT NULL,
  metrics_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(tenant_id, period_start)
);

CREATE TABLE IF NOT EXISTS notifications (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  tenant_id TEXT,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT,
  link TEXT,
  read_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  tenant_id TEXT,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id);

CREATE TABLE IF NOT EXISTS sms_outbox (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  to_number TEXT NOT NULL,
  body TEXT NOT NULL,
  sensitive INTEGER NOT NULL DEFAULT 0,
  body_encrypted TEXT,
  sensitive_expires_at TEXT,
  status TEXT NOT NULL DEFAULT 'simule',
  provider TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT
);

CREATE TABLE IF NOT EXISTS password_resets (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

-- Liens d'accès à usage unique : la direction en génère un quand elle veut et
-- le transmet (WhatsApp, SMS, e-mail). Le membre choisit lui-même son mot de
-- passe ; aucun secret ne circule en clair et rien ne peut « se perdre ».
CREATE TABLE IF NOT EXISTS access_links (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  tenant_id TEXT,
  created_by TEXT,
  kind TEXT DEFAULT 'acces',
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_access_links_user ON access_links(user_id, created_at);

CREATE TABLE IF NOT EXISTS impersonation_tokens (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_by TEXT,
  tenant_id TEXT,
  expires_at TEXT NOT NULL,
  used_at TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS email_outbox (
  id TEXT PRIMARY KEY,
  to_email TEXT NOT NULL,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'transactionnel',
  status TEXT NOT NULL DEFAULT 'en_attente',
  provider TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  sent_at TEXT,
  idempotency_key TEXT
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT,
  updated_at TEXT NOT NULL
);

-- Boîte entrante de la plateforme : seuls les en-têtes et le texte décodé sont
-- conservés; les pièces jointes et le HTML brut ne sont jamais archivés.
CREATE TABLE IF NOT EXISTS gmail_inbox_messages (
  gmail_message_id TEXT PRIMARY KEY,
  thread_id TEXT,
  received_at TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  headers_json TEXT NOT NULL,
  text_body TEXT NOT NULL,
  body_truncated INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_gmail_inbox_expiry_received
  ON gmail_inbox_messages(expires_at, received_at DESC);

-- Le jeton OAuth d'état est haché, lié à l'utilisateur propriétaire et à 10 min.
CREATE TABLE IF NOT EXISTS gmail_oauth_states (
  state_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_gmail_oauth_state_expiry
  ON gmail_oauth_states(expires_at);
`;

/**
 * Écritures de **supervision** : elles ne rendent pas la base « à sauvegarder ».
 *
 * La publication d'un instantané coûte cher (copie complète de la base, compression,
 * envoi vers Supabase). Les relevés de performance sont consolidés toutes les
 * minutes ; sans cette exception, chaque minute d'activité déclenchait une
 * sauvegarde complète pour quelques compteurs internes. Ces relevés restent
 * locaux à l'instance : c'est un diagnostic, pas une donnée d'établissement.
 */
function isTelemetryWrite(sql) {
  return /^\s*(INSERT|REPLACE|UPDATE|DELETE)\b/i.test(sql) && /\bplatform_metrics\b/i.test(sql);
}

/** Façade conservant l'API d'origine (`db.prepare`, `db.exec`) sur un handle paresseux. */
export const db = {
  prepare: (sql) => openDatabase().prepare(sql),
  exec: (sql) => {
    const result = openDatabase().exec(sql);
    if (!/^\s*(PRAGMA|BEGIN|COMMIT|ROLLBACK|SELECT)/i.test(sql) && !isTelemetryWrite(sql)) markDirty();
    return result;
  },
};

export const all = (sql, ...params) => openDatabase().prepare(sql).all(...params);
export const get = (sql, ...params) => openDatabase().prepare(sql).get(...params) ?? null;
export const run = (sql, ...params) => {
  const result = openDatabase().prepare(sql).run(...params);
  if (!isTelemetryWrite(sql)) markDirty();
  return result;
};

/**
 * Écriture locale sans publication : réservée aux données qui changent à chaque
 * connexion et qui ne doivent pas déclencher une publication de l'instantané.
 */
export const runLocalOnly = (sql, ...params) => openDatabase().prepare(sql).run(...params);

export const now = () => new Date().toISOString();

export function uid(prefix = '') {
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  return prefix ? `${prefix}_${id}` : id;
}

/**
 * Table des comptes. Le rôle `staff` couvre le personnel non enseignant
 * (comptable, censeur, bibliothécaire, cantinier…) et se précise par
 * `staff_role` (voir `server/roles.js`).
 */
const USERS_TABLE = `CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('admin','teacher','parent','staff')),
  phone TEXT,
  title TEXT,
  avatar_color TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  staff_role TEXT,
  status TEXT NOT NULL DEFAULT 'actif',
  created_by TEXT,
  must_change_password INTEGER NOT NULL DEFAULT 0
);`;

const EMAIL_CODE_SCHEMA = `
CREATE TABLE IF NOT EXISTS email_code_challenges (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  purpose TEXT NOT NULL CHECK (purpose IN ('login','withdrawal','closure','impersonation','payroll')),
  tenant_id TEXT,
  recipient_hash TEXT NOT NULL,
  context_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT
);
`;

const EMAIL_CODE_INDEX_SCHEMA = `
CREATE UNIQUE INDEX IF NOT EXISTS idx_email_code_active
  ON email_code_challenges(user_id, purpose) WHERE consumed_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_email_code_expiry
  ON email_code_challenges(expires_at, consumed_at);
`;

const EMAIL_CODE_COLUMNS = [
  'id', 'user_id', 'purpose', 'tenant_id', 'recipient_hash', 'context_hash',
  'code_hash', 'attempts', 'created_at', 'expires_at', 'consumed_at',
];

const SCHEMA = `
${USERS_TABLE}

CREATE TABLE IF NOT EXISTS google_identities (
  subject TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_events (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT,
  method TEXT,
  ip TEXT,
  user_agent TEXT,
  status TEXT NOT NULL DEFAULT 'succes',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_login_events_user ON login_events(user_id, created_at);

CREATE TABLE IF NOT EXISTS auth_attempt_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  since INTEGER NOT NULL
);

${EMAIL_CODE_SCHEMA}
${EMAIL_CODE_INDEX_SCHEMA}

CREATE TABLE IF NOT EXISTS site_content (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS teachers (
  id TEXT PRIMARY KEY,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT,
  subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif','conge','parti')),
  hired_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS classes (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  level TEXT NOT NULL,
  room TEXT,
  teacher_id TEXT REFERENCES teachers(id) ON DELETE SET NULL,
  capacity INTEGER NOT NULL DEFAULT 40,
  tuition_fee INTEGER NOT NULL DEFAULT 150000,
  schedule TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS students (
  id TEXT PRIMARY KEY,
  matricule TEXT NOT NULL UNIQUE,
  first_name TEXT NOT NULL,
  last_name TEXT NOT NULL,
  gender TEXT NOT NULL DEFAULT 'F' CHECK (gender IN ('F','M')),
  birth_date TEXT,
  class_id TEXT REFERENCES classes(id) ON DELETE SET NULL,
  guardian_name TEXT,
  guardian_phone TEXT,
  guardian_email TEXT,
  guardian_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  address TEXT,
  status TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif','suspendu','diplome','parti')),
  student_type TEXT NOT NULL DEFAULT 'eleve' CHECK (student_type IN ('eleve','etudiant')),
  program_id TEXT,
  academic_level TEXT,
  enrolled_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS student_promotions (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  academic_year TEXT NOT NULL,
  source_class_id TEXT,
  target_class_id TEXT,
  source_level TEXT,
  target_level TEXT,
  source_program_id TEXT,
  source_academic_level TEXT,
  target_academic_level TEXT,
  average REAL,
  average_on_scale REAL,
  scale INTEGER NOT NULL DEFAULT 20,
  passing_threshold REAL NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('promoted', 'repeat', 'graduated')),
  method TEXT NOT NULL CHECK (method IN ('automatic', 'manual')),
  reason TEXT,
  decided_by TEXT,
  decided_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (school_id, student_id, academic_year)
);

CREATE TABLE IF NOT EXISTS promotion_settings (
  school_id TEXT PRIMARY KEY,
  mode TEXT NOT NULL DEFAULT 'manual' CHECK (mode IN ('automatic', 'manual')),
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS promotion_paths (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  source_level TEXT NOT NULL,
  target_level TEXT,
  graduates INTEGER NOT NULL DEFAULT 0 CHECK (graduates IN (0, 1)),
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE (school_id, source_level),
  CHECK ((graduates = 1 AND target_level IS NULL)
      OR (graduates = 0 AND target_level IS NOT NULL AND trim(target_level) <> '')),
  CHECK (target_level IS NULL OR target_level <> source_level)
);

CREATE TABLE IF NOT EXISTS promotion_closures (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  academic_year TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('automatic', 'manual')),
  student_count INTEGER NOT NULL DEFAULT 0,
  closed_by TEXT,
  closed_at TEXT NOT NULL,
  UNIQUE (school_id, academic_year)
);

-- Examens nationaux (baccalauréat, BEPC, CEP…) : sessions par pays, candidats
-- rattachés à leur fiche élève, résultats publiés seulement par la plateforme.
CREATE TABLE IF NOT EXISTS national_exam_sessions (
  id TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  country_name TEXT NOT NULL,
  exam_name TEXT NOT NULL,
  exam_year INTEGER NOT NULL,
  passing_average REAL NOT NULL DEFAULT 10 CHECK (passing_average >= 0 AND passing_average <= 20),
  status TEXT NOT NULL DEFAULT 'inscriptions' CHECK (status IN ('inscriptions','fermee','publiee')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  published_at TEXT,
  UNIQUE (country_code, exam_name, exam_year)
);

CREATE TABLE IF NOT EXISTS national_exam_candidates (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  candidate_code TEXT NOT NULL UNIQUE,
  registered_by TEXT,
  registered_at TEXT NOT NULL,
  UNIQUE (session_id, student_id)
);

-- Clés d'accès des partenaires (API résultats). Seul un hachage est stocké ; la clé n'est montrée qu'à la création.
-- Aucune clé n'est créée sans référence et date d'un accord écrit sur les données partagées.
CREATE TABLE IF NOT EXISTS partner_api_keys (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  organisation TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  scopes TEXT NOT NULL,
  agreement_ref TEXT NOT NULL,
  agreement_date TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  last_used_at TEXT,
  revoked_at TEXT,
  revoked_reason TEXT
);

-- Journal des appels partenaires : méthode, chemin, statut et durée. Aucun corps de requête,
-- aucun matricule ni code candidat n'est conservé.
CREATE TABLE IF NOT EXISTS partner_api_calls (
  id TEXT PRIMARY KEY,
  key_id TEXT NOT NULL,
  method TEXT NOT NULL,
  path TEXT NOT NULL,
  status INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_partner_api_calls_key ON partner_api_calls(key_id, created_at);

CREATE TABLE IF NOT EXISTS national_exam_results (
  candidate_id TEXT PRIMARY KEY,
  average REAL NOT NULL CHECK (average >= 0 AND average <= 20),
  decision TEXT NOT NULL CHECK (decision IN ('admis','ajourne')),
  entered_by TEXT,
  entered_at TEXT NOT NULL
);

-- Relevé PDF de chaque résultat, créé à la publication (une fois par candidat).
CREATE TABLE IF NOT EXISTS national_exam_result_pdfs (
  candidate_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_national_result_pdfs_student ON national_exam_result_pdfs(student_id, school_id);

CREATE TABLE IF NOT EXISTS national_exam_passages (
  candidate_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  decision TEXT NOT NULL,
  status TEXT NOT NULL,
  source_class_id TEXT,
  target_class_id TEXT,
  reason TEXT,
  applied_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_national_exam_passages_session ON national_exam_passages(session_id, school_id);

CREATE TABLE IF NOT EXISTS admissions (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  student_name TEXT NOT NULL,
  birth_date TEXT,
  gender TEXT NOT NULL DEFAULT 'F' CHECK (gender IN ('F','M')),
  level TEXT NOT NULL,
  guardian_name TEXT NOT NULL,
  guardian_phone TEXT,
  guardian_email TEXT,
  previous_school TEXT,
  status TEXT NOT NULL DEFAULT 'en_attente'
    CHECK (status IN ('en_attente','en_revue','acceptee','refusee','inscrite')),
  source TEXT,
  submitted_at TEXT NOT NULL,
  decision_at TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL DEFAULT 'FCFA',
  type TEXT NOT NULL,
  method TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'paye' CHECK (status IN ('paye','en_attente','retard','rembourse')),
  paid_at TEXT,
  due_date TEXT,
  term TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS course_lessons (
  id TEXT PRIMARY KEY,
  course_id TEXT NOT NULL,
  school_id TEXT NOT NULL,
  title TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'lecon',
  duration_minutes INTEGER NOT NULL DEFAULT 60,
  position INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'publie',
  resource_url TEXT,
  summary TEXT,
  live_at TEXT,
  meeting_url TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_lessons_course ON course_lessons(course_id, position);

CREATE TABLE IF NOT EXISTS courses (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  subject TEXT NOT NULL,
  level TEXT NOT NULL,
  teacher_id TEXT REFERENCES teachers(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('publie','brouillon','archive')),
  lessons_count INTEGER NOT NULL DEFAULT 0,
  duration_hours INTEGER NOT NULL DEFAULT 0,
  enrolled_count INTEGER NOT NULL DEFAULT 0,
  description TEXT,
  color TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS learning_tutor_conversations (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT 'Nouvelle conversation',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','ended')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_tutor_conversations_active
  ON learning_tutor_conversations(tenant_id, user_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_tutor_conversations_owner
  ON learning_tutor_conversations(tenant_id, user_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS learning_tutor_messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES learning_tutor_conversations(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('user','assistant')),
  content TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_tutor_messages_conversation
  ON learning_tutor_messages(conversation_id, created_at, id);

CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'annonce'
    CHECK (category IN ('annonce','communique')),
  audience TEXT NOT NULL DEFAULT 'tous'
    CHECK (audience IN ('tous','parents','enseignants','eleves')),
  status TEXT NOT NULL DEFAULT 'publie' CHECK (status IN ('publie','brouillon')),
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  published_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS grades (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  subject TEXT NOT NULL,
  term TEXT NOT NULL,
  score REAL NOT NULL,
  max_score REAL NOT NULL DEFAULT 20,
  coefficient INTEGER NOT NULL DEFAULT 1,
  evaluated_at TEXT,
  teacher_id TEXT REFERENCES teachers(id) ON DELETE SET NULL,
  comment TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);


CREATE TABLE IF NOT EXISTS faculties (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  dean TEXT,
  building TEXT,
  phone TEXT,
  email TEXT,
  description TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS programs (
  id TEXT PRIMARY KEY,
  faculty_id TEXT REFERENCES faculties(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  code TEXT NOT NULL,
  degree TEXT NOT NULL DEFAULT 'Licence'
    CHECK (degree IN ('Licence','Master','Doctorat','BTS','Certificat')),
  duration_years INTEGER NOT NULL DEFAULT 3,
  total_credits INTEGER NOT NULL DEFAULT 180,
  tuition_fee INTEGER NOT NULL DEFAULT 600000,
  status TEXT NOT NULL DEFAULT 'ouverte' CHECK (status IN ('ouverte','fermee','brouillon')),
  description TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS course_units (
  id TEXT PRIMARY KEY,
  program_id TEXT REFERENCES programs(id) ON DELETE CASCADE,
  code TEXT NOT NULL,
  title TEXT NOT NULL,
  semester INTEGER NOT NULL DEFAULT 1,
  credits INTEGER NOT NULL DEFAULT 6,
  hours INTEGER NOT NULL DEFAULT 45,
  teacher_id TEXT REFERENCES teachers(id) ON DELETE SET NULL,
  description TEXT,
  status TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif','archive')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS schedules (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  class_id TEXT REFERENCES classes(id) ON DELETE CASCADE,
  program_id TEXT REFERENCES programs(id) ON DELETE CASCADE,
  teacher_id TEXT REFERENCES teachers(id) ON DELETE SET NULL,
  room TEXT,
  day TEXT NOT NULL,
  start_time TEXT NOT NULL,
  end_time TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'Cours' CHECK (kind IN ('Cours','TD','TP','Examen','Soutenance')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  author TEXT,
  isbn TEXT,
  category TEXT,
  copies_total INTEGER NOT NULL DEFAULT 1,
  copies_available INTEGER NOT NULL DEFAULT 1,
  shelf TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Couvertures et supports (livres de la bibliothèque, cours en ligne). Fichiers en base64, contrôlés à l'envoi.
CREATE TABLE IF NOT EXISTS school_media (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('book','course')),
  owner_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('cover','support')),
  title TEXT,
  file_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  file_size INTEGER NOT NULL,
  file_data TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_school_media_owner ON school_media(school_id, owner_kind, owner_id, role);

-- Signature en ligne des bulletins : professeur titulaire, puis parent « pris connaissance ».
-- Signature simple (nom saisi, case cochée, dessin manuscrit). Une signature annulée reste en
-- base (revoked_at) pour la traçabilité ; une seule signature active par rôle et par bulletin.
CREATE TABLE IF NOT EXISTS report_signatures (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  term TEXT NOT NULL,
  academic_year TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('enseignant','parent')),
  signer_user_id TEXT,
  signer_name TEXT NOT NULL,
  signer_label TEXT NOT NULL,
  typed_name TEXT NOT NULL,
  drawn_image TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'simple_dessin',
  ip TEXT,
  user_agent TEXT,
  signed_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT,
  revoke_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_report_signatures_bulletin ON report_signatures(school_id, student_id, term, academic_year);
CREATE UNIQUE INDEX IF NOT EXISTS idx_report_signatures_active ON report_signatures(student_id, term, academic_year, role) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS loans (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  loaned_at TEXT NOT NULL,
  due_at TEXT NOT NULL,
  returned_at TEXT,
  status TEXT NOT NULL DEFAULT 'en_cours' CHECK (status IN ('en_cours','rendu','retard')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attendance (
  id TEXT PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  class_id TEXT REFERENCES classes(id) ON DELETE SET NULL,
  program_id TEXT REFERENCES programs(id) ON DELETE SET NULL,
  date TEXT NOT NULL,
  session TEXT,
  status TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present','absent','retard','excuse')),
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Présences du personnel : un pointage d'arrivée et un de départ par jour.
CREATE TABLE IF NOT EXISTS teacher_attendance (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  teacher_id TEXT NOT NULL REFERENCES teachers(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('arrivee','depart')),
  source TEXT NOT NULL DEFAULT 'manuel',
  actor_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE (school_id, teacher_id, date, action)
);
CREATE INDEX IF NOT EXISTS idx_teacher_attendance_date ON teacher_attendance(school_id, date, teacher_id);

-- Demandes de congé ou d'absence de toute l'équipe (enseignants et personnel).
CREATE TABLE IF NOT EXISTS personnel_leave_requests (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  teacher_id TEXT REFERENCES teachers(id) ON DELETE SET NULL,
  kind TEXT NOT NULL CHECK (kind IN ('conge','absence')),
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'en_attente'
    CHECK (status IN ('en_attente','approuve','refuse','annule')),
  decision_note TEXT,
  decided_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_personnel_leave_school_status
  ON personnel_leave_requests(school_id, status, start_date, user_id);
CREATE INDEX IF NOT EXISTS idx_personnel_leave_teacher_dates
  ON personnel_leave_requests(school_id, teacher_id, start_date, end_date);

-- Calendrier de fermeture : jours fériés et vacances, pris en compte par
-- l'automatisation des absences élèves.
CREATE TABLE IF NOT EXISTS school_calendar_events (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('ferie','vacances')),
  title TEXT NOT NULL,
  start_date TEXT NOT NULL,
  end_date TEXT NOT NULL,
  description TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_school_calendar_dates ON school_calendar_events(school_id, start_date, end_date);

-- Idempotence de l'appel automatique : une correction ou suppression manuelle
-- ne doit pas recréer la même absence à chaque passage du planificateur.
CREATE TABLE IF NOT EXISTS attendance_auto_markers (
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  attendance_id TEXT,
  date TEXT NOT NULL,
  session TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'created' CHECK (status IN ('created','dismissed')),
  notified_at TEXT,
  notification_claimed_at TEXT,
  notification_claimed_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (school_id, student_id, date, session)
);

CREATE INDEX IF NOT EXISTS idx_attendance_auto_pending
  ON attendance_auto_markers(school_id, notified_at, status, created_at);

CREATE INDEX IF NOT EXISTS idx_programs_faculty ON programs(faculty_id);
CREATE INDEX IF NOT EXISTS idx_course_units_program ON course_units(program_id);
CREATE INDEX IF NOT EXISTS idx_schedules_day ON schedules(day);
CREATE INDEX IF NOT EXISTS idx_loans_student ON loans(student_id);
CREATE INDEX IF NOT EXISTS idx_attendance_date ON attendance(date);

CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_id);
CREATE INDEX IF NOT EXISTS idx_payments_student ON payments(student_id);
CREATE INDEX IF NOT EXISTS idx_grades_student ON grades(student_id);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
`;

/**
 * Schéma des modules transverses (audit, supervision, support, activation des
 * modules par établissement). Ajouté en `IF NOT EXISTS` : aucune table
 * existante n'est modifiée.
 */
const MODULE_SCHEMA = `
CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  tenant_id TEXT,
  school_id TEXT,
  user_id TEXT,
  user_name TEXT,
  user_role TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  before_json TEXT,
  after_json TEXT,
  ip TEXT,
  user_agent TEXT,
  created_at TEXT NOT NULL
);

-- Archivage de présentation de la plateforme : aucune écriture sur les paiements.
CREATE TABLE IF NOT EXISTS platform_financial_archives (
  kind TEXT NOT NULL CHECK (kind IN ('subscription', 'school_payment')),
  record_id TEXT NOT NULL,
  archived_at TEXT NOT NULL,
  archived_by TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY (kind, record_id)
);
CREATE TABLE IF NOT EXISTS platform_financial_archive_events (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('subscription', 'school_payment')),
  record_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('archive', 'restore')),
  reason TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  actor_name TEXT NOT NULL,
  snapshot_json TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_financial_archive_events_time ON platform_financial_archive_events(created_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS tenant_modules (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  module TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tenant_module_controls (
  tenant_id TEXT NOT NULL,
  module TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, module)
);

CREATE TABLE IF NOT EXISTS tenant_feature_controls (
  tenant_id TEXT NOT NULL,
  feature TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
  updated_by TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_id, feature)
);

-- Services ajoutés à une offre (standard ou personnalisée) : ils s'appliquent à tous
-- ses abonnés, sans changer le prix de l'offre.
CREATE TABLE IF NOT EXISTS plan_service_extras (
  plan_id TEXT NOT NULL,
  module TEXT NOT NULL,
  added_by TEXT,
  added_at TEXT NOT NULL,
  PRIMARY KEY (plan_id, module)
);

-- Canaux retirés d'une offre (ex. SMS) : l'offre reste au même prix, sans ce canal pour ses abonnés.
CREATE TABLE IF NOT EXISTS plan_channel_removals (
  plan_id TEXT NOT NULL,
  channel TEXT NOT NULL,
  reason TEXT NOT NULL,
  removed_by TEXT,
  removed_at TEXT NOT NULL,
  PRIMARY KEY (plan_id, channel)
);

-- Compléments achetés par un établissement : service hors de son offre, avec montant,
-- motif et date de fin éventuelle. Passée cette date, le service n'est plus inclus.
CREATE TABLE IF NOT EXISTS tenant_service_addons (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  module TEXT NOT NULL,
  amount INTEGER NOT NULL CHECK (amount >= 0),
  currency TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'manuel',
  period_start TEXT NOT NULL,
  period_end TEXT,
  status TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif', 'retire')),
  reason TEXT NOT NULL,
  created_by TEXT,
  created_at TEXT NOT NULL,
  removed_at TEXT,
  removed_by TEXT,
  removal_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_tenant_service_addons_tenant ON tenant_service_addons(tenant_id, status);

-- Offres créées par la super-administration (les offres standard restent dans
-- server/platform.js). Une offre archivée n'est plus vendue, mais reste lisible
-- pour les établissements qui y sont déjà abonnés.
CREATE TABLE IF NOT EXISTS subscription_plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  tagline TEXT NOT NULL DEFAULT '',
  price_fcfa INTEGER NOT NULL CHECK (price_fcfa >= 0),
  period TEXT NOT NULL CHECK (period IN ('mois', 'an')),
  seats INTEGER NOT NULL CHECK (seats BETWEEN 1 AND 999),
  trial_days INTEGER NOT NULL DEFAULT 7 CHECK (trial_days BETWEEN 2 AND 60),
  popular INTEGER NOT NULL DEFAULT 0 CHECK (popular IN (0, 1)),
  features TEXT NOT NULL DEFAULT '[]',
  modules TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif', 'archive')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Rôles personnalisés de l'équipe (server/platform-roles.js). Le rôle de base
-- détermine les droits ; le libellé et la description sont ceux du rôle personnalisé.
CREATE TABLE IF NOT EXISTS platform_custom_roles (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  base_role TEXT NOT NULL CHECK (base_role IN ('manager', 'support', 'finance', 'marketing', 'closer', 'technique')),
  status TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif', 'archive')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS platform_metrics (
  id TEXT PRIMARY KEY,
  bucket TEXT NOT NULL,
  method TEXT NOT NULL,
  route TEXT NOT NULL,
  status INTEGER NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  total_ms INTEGER NOT NULL DEFAULT 0,
  max_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

-- Repli local de développement uniquement ; les vues de production sont
-- enregistrées dans page_view_daily_counts via le stockage partagé Supabase.
CREATE TABLE IF NOT EXISTS page_view_counts (
  day TEXT PRIMARY KEY,
  views INTEGER NOT NULL DEFAULT 0 CHECK (views >= 0)
);

CREATE TABLE IF NOT EXISTS support_tickets (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL UNIQUE,
  tenant_id TEXT,
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'autre',
  priority TEXT NOT NULL DEFAULT 'normale',
  status TEXT NOT NULL DEFAULT 'ouvert',
  requester_name TEXT,
  requester_email TEXT,
  assignee_id TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS support_messages (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL,
  author_id TEXT,
  author_name TEXT,
  author_kind TEXT NOT NULL DEFAULT 'agent',
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_tenant_modules_key ON tenant_modules(tenant_id, module);
CREATE INDEX IF NOT EXISTS idx_tenant_module_controls_updated ON tenant_module_controls(updated_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS idx_platform_metrics_key ON platform_metrics(bucket, method, route, status);
CREATE INDEX IF NOT EXISTS idx_audit_school ON audit_log(school_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_tenant ON audit_log(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_audit_entity ON audit_log(entity, entity_id);
CREATE INDEX IF NOT EXISTS idx_platform_metrics_bucket ON platform_metrics(bucket);
CREATE INDEX IF NOT EXISTS idx_support_tickets_tenant ON support_tickets(tenant_id, created_at);
CREATE INDEX IF NOT EXISTS idx_support_tickets_status ON support_tickets(status, created_at);
CREATE INDEX IF NOT EXISTS idx_support_messages_ticket ON support_messages(ticket_id, created_at);
`;

/**
 * Schéma du module financier avancé (module 2) : plans de frais, remises,
 * factures et échéanciers, affectation des paiements, relances, caisse
 * journalière, intentions de paiement mobile money et reçus séquentiels.
 * Ajouts uniquement (`IF NOT EXISTS`) : aucune table existante n'est modifiée
 * ici, les colonnes complémentaires sont ajoutées par `ensureColumn`.
 */
const STUDENT_ACCESS_SCHEMA = `
CREATE TABLE IF NOT EXISTS student_access_overrides (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  reason TEXT NOT NULL,
  valid_until TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  revoked_at TEXT,
  revoked_by TEXT
);
CREATE INDEX IF NOT EXISTS idx_student_access_override_lookup
  ON student_access_overrides(school_id,student_id,revoked_at,valid_until);
`;

/**
 * Messagerie interne de l'équipe plateforme (super-administration) : un canal
 * partagé entre les agents. Ajout uniquement (`IF NOT EXISTS`).
 */
const PLATFORM_CHAT_SCHEMA = `
CREATE TABLE IF NOT EXISTS platform_messages (
  id TEXT PRIMARY KEY,
  author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  author_name TEXT NOT NULL,
  author_role TEXT,
  recipient_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_platform_messages_created ON platform_messages(created_at);
`;

const PAYROLL_SCHEMA = `
-- Registre et lots de paie isolés par établissement.
CREATE TABLE IF NOT EXISTS payroll_profiles (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  employee_key TEXT NOT NULL,
  user_id TEXT,
  teacher_id TEXT,
  base_amount_minor INTEGER NOT NULL DEFAULT 0 CHECK (base_amount_minor >= 0),
  currency TEXT NOT NULL DEFAULT 'XAF',
  mobile_money_operator TEXT,
  mobile_money_phone_encrypted TEXT,
  bank_name TEXT,
  bank_account_encrypted TEXT,
  created_by TEXT,
  updated_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (school_id, employee_key)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_profiles_user
  ON payroll_profiles(school_id,user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS payroll_runs (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  period TEXT NOT NULL,
  funding_source TEXT NOT NULL CHECK (funding_source IN ('wallet','external')),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','authorized','processing','partial','paid','cancelled')),
  currency TEXT NOT NULL DEFAULT 'XAF',
  total_minor INTEGER NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  created_by TEXT NOT NULL,
  authorized_by TEXT,
  authorized_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_payroll_runs_school_period
  ON payroll_runs(school_id,period,created_at DESC);

CREATE TABLE IF NOT EXISTS payroll_items (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  period TEXT NOT NULL,
  employee_key TEXT NOT NULL,
  user_id TEXT,
  teacher_id TEXT,
  employee_name TEXT NOT NULL,
  employee_role TEXT NOT NULL,
  employee_number TEXT,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  currency TEXT NOT NULL,
  funding_source TEXT NOT NULL CHECK (funding_source IN ('wallet','external')),
  destination_type TEXT NOT NULL CHECK (destination_type IN ('mobile_money','bank','cash')),
  destination_encrypted TEXT,
  destination_hint TEXT,
  operator TEXT,
  bank_name TEXT,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','authorized','processing','manual_pending','paid','failed','cancelled')),
  withdrawal_id TEXT,
  transfer_reference TEXT,
  note TEXT,
  paid_by TEXT,
  paid_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE (school_id,run_id,employee_key)
);
CREATE INDEX IF NOT EXISTS idx_payroll_items_run_status
  ON payroll_items(school_id,run_id,status,created_at);
CREATE INDEX IF NOT EXISTS idx_payroll_items_withdrawal
  ON payroll_items(school_id,withdrawal_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_items_period_employee_active
  ON payroll_items(school_id,period,employee_key) WHERE status NOT IN ('failed','cancelled');
`;

const FINANCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS fee_plans (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  name TEXT NOT NULL,
  year TEXT NOT NULL,
  level TEXT,
  class_id TEXT,
  currency TEXT NOT NULL DEFAULT 'XAF',
  total_minor INTEGER NOT NULL DEFAULT 0,
  installments INTEGER NOT NULL DEFAULT 3,
  first_due_date TEXT,
  status TEXT NOT NULL DEFAULT 'actif',
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS fee_plan_items (
  id TEXT PRIMARY KEY,
  plan_id TEXT NOT NULL,
  label TEXT NOT NULL,
  amount_minor INTEGER NOT NULL DEFAULT 0,
  due_offset_days INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS discounts (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'pourcentage',
  value INTEGER NOT NULL DEFAULT 0,
  scholarship INTEGER NOT NULL DEFAULT 0,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'actif',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL,
  school_id TEXT NOT NULL,
  student_id TEXT NOT NULL,
  plan_id TEXT,
  year TEXT,
  currency TEXT NOT NULL DEFAULT 'XAF',
  discount_id TEXT,
  gross_minor INTEGER NOT NULL DEFAULT 0,
  discount_minor INTEGER NOT NULL DEFAULT 0,
  net_minor INTEGER NOT NULL DEFAULT 0,
  paid_minor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'emise',
  issued_at TEXT,
  due_date TEXT,
  notes TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invoice_items (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL,
  label TEXT NOT NULL,
  amount_minor INTEGER NOT NULL DEFAULT 0,
  paid_minor INTEGER NOT NULL DEFAULT 0,
  due_date TEXT,
  position INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS payment_allocations (
  id TEXT PRIMARY KEY,
  payment_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  item_id TEXT,
  amount_minor INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS receipts (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  year INTEGER NOT NULL,
  seq INTEGER NOT NULL,
  number TEXT NOT NULL,
  payment_id TEXT,
  amount_minor INTEGER NOT NULL DEFAULT 0,
  issued_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS payment_intents (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL,
  school_id TEXT NOT NULL,
  invoice_id TEXT,
  student_id TEXT,
  provider TEXT NOT NULL,
  msisdn TEXT,
  amount_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'XAF',
  status TEXT NOT NULL DEFAULT 'en_attente',
  external_ref TEXT,
  payload TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  confirmed_at TEXT
);

CREATE TABLE IF NOT EXISTS dunning_messages (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  invoice_id TEXT NOT NULL,
  stage TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'sms',
  status TEXT NOT NULL DEFAULT 'envoye',
  amount_minor INTEGER NOT NULL DEFAULT 0,
  body TEXT,
  created_at TEXT NOT NULL,
  delivery_mode TEXT NOT NULL DEFAULT 'manual',
  scheduled_for TEXT,
  sent_at TEXT,
  email_status TEXT,
  sms_status TEXT,
  email_outbox_ids TEXT,
  sms_outbox_ids TEXT,
  error TEXT
);

CREATE TABLE IF NOT EXISTS cash_sessions (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ouverte',
  currency TEXT NOT NULL DEFAULT 'XAF',
  opening_minor INTEGER NOT NULL DEFAULT 0,
  expected_minor INTEGER NOT NULL DEFAULT 0,
  counted_minor INTEGER NOT NULL DEFAULT 0,
  difference_minor INTEGER NOT NULL DEFAULT 0,
  opened_by TEXT,
  closed_by TEXT,
  notes TEXT,
  opened_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE IF NOT EXISTS finance_settings (
  school_id TEXT PRIMARY KEY,
  currency TEXT NOT NULL DEFAULT 'XAF',
  dunning_enabled INTEGER NOT NULL DEFAULT 1,
  automatic_dunning_enabled INTEGER NOT NULL DEFAULT 0,
  block_reports_on_debt INTEGER NOT NULL DEFAULT 0,
  debt_threshold_minor INTEGER NOT NULL DEFAULT 0,
  installment_default INTEGER NOT NULL DEFAULT 3,
  updated_at TEXT NOT NULL
);

-- Modèle de bulletin propre à l'établissement (pays, échelle, en-tête).
CREATE TABLE IF NOT EXISTS report_settings (
  school_id TEXT PRIMARY KEY,
  country_code TEXT,
  scale REAL NOT NULL DEFAULT 20,
  passing_score REAL,
  period_label TEXT,
  periods INTEGER NOT NULL DEFAULT 3,
  ministry TEXT,
  division TEXT,
  updated_at TEXT NOT NULL
);

-- Calendrier scolaire ou académique : réglage par établissement, ou par pays à défaut.
CREATE TABLE IF NOT EXISTS school_calendars (
  school_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('scolaire','academique')),
  start_month INTEGER NOT NULL,
  start_day INTEGER NOT NULL,
  periods INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS country_calendars (
  country_code TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('scolaire','academique')),
  start_month INTEGER NOT NULL,
  start_day INTEGER NOT NULL,
  periods INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
-- Jours fériés : portée « school:<id> » (saisie ou CSV de l'établissement) ou « country:<CODE> » (pays).
CREATE TABLE IF NOT EXISTS public_holidays (
  id TEXT PRIMARY KEY,
  scope_key TEXT NOT NULL,
  date TEXT NOT NULL,
  label TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('manual','csv','api')),
  created_at TEXT NOT NULL,
  UNIQUE (scope_key, date)
);
CREATE INDEX IF NOT EXISTS idx_public_holidays_scope ON public_holidays(scope_key, date);

-- Demandes d'établissements : modèle officiel du pays (photo ou scan), validé par la super-administration.
CREATE TABLE IF NOT EXISTS report_model_requests (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  country_code TEXT NOT NULL,
  reference TEXT NOT NULL,
  reference_name TEXT,
  note TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  requested_by TEXT,
  requested_at TEXT NOT NULL,
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT
);
CREATE INDEX IF NOT EXISTS idx_report_model_requests_status ON report_model_requests(status, requested_at);
CREATE INDEX IF NOT EXISTS idx_report_model_requests_school ON report_model_requests(school_id, requested_at);

-- Dictionnaire : résultats mis en cache (mot et paire de langues), sans donnée personnelle.
CREATE TABLE IF NOT EXISTS dictionary_entries (
  lookup_key TEXT PRIMARY KEY,
  word TEXT NOT NULL,
  from_lang TEXT NOT NULL,
  to_lang TEXT NOT NULL,
  payload TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_ref ON invoices(school_id, reference);
CREATE INDEX IF NOT EXISTS idx_invoices_student ON invoices(student_id, status);
CREATE INDEX IF NOT EXISTS idx_invoices_school ON invoices(school_id, created_at);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items(invoice_id, position);
CREATE INDEX IF NOT EXISTS idx_allocations_invoice ON payment_allocations(invoice_id);
CREATE INDEX IF NOT EXISTS idx_allocations_payment ON payment_allocations(payment_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_receipts_seq ON receipts(school_id, year, seq);
CREATE INDEX IF NOT EXISTS idx_intents_school ON payment_intents(school_id, created_at);
CREATE INDEX IF NOT EXISTS idx_intents_ref ON payment_intents(reference);
CREATE UNIQUE INDEX IF NOT EXISTS idx_dunning_unique ON dunning_messages(invoice_id, stage);
CREATE UNIQUE INDEX IF NOT EXISTS idx_cash_day ON cash_sessions(school_id, date);
CREATE INDEX IF NOT EXISTS idx_fee_plans_school ON fee_plans(school_id, year);
`;


/** Dossiers d'inscription en ligne : pièces jointes et frais de test. */
const ADMISSION_SCHEMA = `
-- Retraits des encaissements en ligne d'un établissement (Mobile Money / banque).
CREATE TABLE IF NOT EXISTS withdrawals (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL,
  school_id TEXT NOT NULL,
  amount_minor INTEGER NOT NULL DEFAULT 0,
  fee_minor INTEGER NOT NULL DEFAULT 0,
  net_minor INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'XAF',
  method TEXT NOT NULL DEFAULT 'mobile_money',
  destination TEXT,
  provider TEXT,
  external_ref TEXT,
  operator TEXT,
  country TEXT,
  recipient_name TEXT,
  failure_code TEXT,
  status TEXT NOT NULL DEFAULT 'demandee',
  note TEXT,
  requested_by TEXT,
  decided_by TEXT,
  created_at TEXT NOT NULL,
  processed_at TEXT
);

CREATE TABLE IF NOT EXISTS admission_documents (
  id TEXT PRIMARY KEY,
  admission_id TEXT NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
  school_id TEXT,
  student_id TEXT,
  kind TEXT NOT NULL DEFAULT 'autre',
  label TEXT,
  file_name TEXT,
  mime TEXT,
  size INTEGER NOT NULL DEFAULT 0,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admission_payments (
  id TEXT PRIMARY KEY,
  admission_id TEXT NOT NULL REFERENCES admissions(id) ON DELETE CASCADE,
  school_id TEXT,
  reference TEXT,
  amount INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'FCFA',
  method TEXT NOT NULL DEFAULT 'momo',
  provider TEXT,
  phone TEXT,
  status TEXT NOT NULL DEFAULT 'en_attente',
  created_at TEXT NOT NULL,
  confirmed_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_admission_docs ON admission_documents(admission_id, created_at);
CREATE INDEX IF NOT EXISTS idx_admission_docs_student ON admission_documents(student_id);
CREATE INDEX IF NOT EXISTS idx_admission_payments ON admission_payments(admission_id, created_at);
CREATE INDEX IF NOT EXISTS idx_withdrawals_school ON withdrawals(school_id, created_at);
`;


/**
 * Messagerie de l'école : fils parents ↔ école et publications de résultats.
 * - `message_threads` : un fil par sujet (support, scolarité, sécurité…)
 * - `message_thread_messages` : les messages du fil, avec l'auteur et son rôle
 * - `result_publications` : trace des bulletins publiés (trimestre, classe)
 */
const MESSAGING_SCHEMA = `
CREATE TABLE IF NOT EXISTS message_threads (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  subject TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'autre',
  status TEXT NOT NULL DEFAULT 'ouvert',
  student_id TEXT,
  created_by TEXT,
  created_by_role TEXT,
  created_by_name TEXT,
  last_message_at TEXT,
  last_message_preview TEXT,
  last_author_role TEXT,
  staff_unread INTEGER NOT NULL DEFAULT 0,
  parent_unread INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS message_thread_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  tenant_id TEXT,
  author_id TEXT,
  author_name TEXT,
  author_role TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS result_publications (
  id TEXT PRIMARY KEY,
  tenant_id TEXT NOT NULL,
  term TEXT NOT NULL,
  academic_year TEXT,
  class_id TEXT,
  class_name TEXT,
  title TEXT NOT NULL,
  body TEXT,
  published_by TEXT,
  published_by_name TEXT,
  recipients INTEGER NOT NULL DEFAULT 0,
  published_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_threads_tenant ON message_threads(tenant_id, last_message_at);
CREATE INDEX IF NOT EXISTS idx_thread_messages ON message_thread_messages(thread_id, created_at);
CREATE INDEX IF NOT EXISTS idx_result_publications ON result_publications(tenant_id, published_at);
`;

/** Notation : catalogue des matières (coefficients, crédits) et hébergement. */
const GRADING_SCHEMA = `
CREATE TABLE IF NOT EXISTS subjects (
  id TEXT PRIMARY KEY,
  school_id TEXT,
  name TEXT NOT NULL,
  code TEXT,
  coefficient INTEGER NOT NULL DEFAULT 1,
  credits INTEGER NOT NULL DEFAULT 0,
  level TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_subjects_school ON subjects(school_id, name);
`;

/** Résidences universitaires, internats et chambres. */
const RESIDENCE_SCHEMA = `
CREATE TABLE IF NOT EXISTS residences (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'residence',
  gender TEXT NOT NULL DEFAULT 'mixte',
  address TEXT,
  city TEXT,
  monthly_fee INTEGER NOT NULL DEFAULT 0,
  currency TEXT NOT NULL DEFAULT 'FCFA',
  manager_name TEXT,
  manager_phone TEXT,
  note TEXT,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS residence_rooms (
  id TEXT PRIMARY KEY,
  residence_id TEXT NOT NULL REFERENCES residences(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL,
  name TEXT NOT NULL,
  floor TEXT,
  capacity INTEGER NOT NULL DEFAULT 1,
  monthly_fee INTEGER,
  status TEXT NOT NULL DEFAULT 'libre',
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS residence_assignments (
  id TEXT PRIMARY KEY,
  residence_id TEXT NOT NULL REFERENCES residences(id) ON DELETE CASCADE,
  room_id TEXT NOT NULL REFERENCES residence_rooms(id) ON DELETE CASCADE,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL,
  check_in TEXT NOT NULL,
  check_out TEXT,
  status TEXT NOT NULL DEFAULT 'actif',
  monthly_fee INTEGER,
  note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_residences_school ON residences(school_id, name);
CREATE INDEX IF NOT EXISTS idx_rooms_residence ON residence_rooms(residence_id, name);
CREATE INDEX IF NOT EXISTS idx_assignments_room ON residence_assignments(room_id, status);
CREATE INDEX IF NOT EXISTS idx_assignments_student ON residence_assignments(student_id, status);
`;


/** Demandes d'accès (mot de passe oublié) quand l'e-mail ne peut pas partir. */
const ACCESS_SCHEMA = `
CREATE TABLE IF NOT EXISTS access_requests (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  tenant_id TEXT,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'ouverte',
  attempts INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT,
  resolved_by TEXT,
  note TEXT
);
CREATE INDEX IF NOT EXISTS idx_access_requests_status ON access_requests(status, created_at);
`;

/** Demandes de rattachement librement soumises, mais jamais autorisées avant validation. */
const SCHOOL_JOIN_SCHEMA = `
CREATE TABLE IF NOT EXISTS school_join_requests (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id TEXT NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  requested_role TEXT NOT NULL CHECK (requested_role IN ('parent','teacher','staff')),
  child_name TEXT,
  student_code TEXT,
  subject TEXT,
  requested_title TEXT,
  verified_at TEXT,
  status TEXT NOT NULL DEFAULT 'en_attente' CHECK (status IN ('en_attente','approuve','refuse')),
  reviewed_by TEXT,
  reviewed_at TEXT,
  review_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_school_join_requests_school_status
  ON school_join_requests(school_id,status,requested_role,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_school_join_requests_user
  ON school_join_requests(user_id,status);
`;

/** Clés d'idempotence serveur pour les saisies rejouées depuis l'outbox PWA. */
const CLIENT_MUTATIONS_SCHEMA = `
CREATE TABLE IF NOT EXISTS client_mutations (
  school_id TEXT NOT NULL,
  actor_id TEXT NOT NULL,
  mutation_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  entity_id TEXT,
  response_json TEXT,
  status TEXT NOT NULL DEFAULT 'complete',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (school_id, actor_id, mutation_id)
);
CREATE INDEX IF NOT EXISTS idx_client_mutations_created ON client_mutations(created_at);
`;
/**
 * Les bases créées avant l'arrivée du personnel ont une contrainte CHECK qui
 * n'autorise que `admin`, `teacher` et `parent`. SQLite ne sait pas modifier une
 * contrainte : on reconstruit la table en recopiant toutes les lignes, sans en
 * perdre une seule (les colonnes absentes reprennent leur valeur par défaut).
 */
function ensureStaffRoleSupport() {
  const table = get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'");
  if (!table?.sql || table.sql.includes("'staff'")) return false;
  const legacy = 'users_legacy_migration';
  db.exec('PRAGMA foreign_keys = OFF');
  db.exec('BEGIN');
  /*
   * `legacy_alter_table` est indispensable : depuis SQLite 3.25, un RENAME
   * réécrit les références des **autres** tables. `sessions` se retrouvait
   * alors avec `REFERENCES users_legacy_migration(id)` — une table supprimée
   * juste après. Toute ouverture de session échouait ensuite avec
   * « no such table: main.users_legacy_migration » : connexion impossible.
   * Avec ce pragma, la référence reste `users`, que l'on recrée juste après.
   */
  db.exec('PRAGMA legacy_alter_table = ON');
  try {
    db.exec(`DROP TABLE IF EXISTS ${legacy}`);
    db.exec(`ALTER TABLE users RENAME TO ${legacy}`);
    db.exec(USERS_TABLE);
    const source = db.prepare(`PRAGMA table_info(${legacy})`).all().map((c) => c.name);
    const target = db.prepare('PRAGMA table_info(users)').all().map((c) => c.name);
    const shared = source.filter((name) => target.includes(name));
    db.exec(`INSERT INTO users (${shared.join(', ')}) SELECT ${shared.join(', ')} FROM ${legacy}`);
    db.exec(`DROP TABLE ${legacy}`);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.exec('PRAGMA legacy_alter_table = OFF');
    db.exec('PRAGMA foreign_keys = ON');
    throw error;
  }
  db.exec('PRAGMA legacy_alter_table = OFF');
  db.exec('PRAGMA foreign_keys = ON');
  return true;
}

/**
 * Répare les bases abîmées par l'ancienne migration.
 *
 * Sur les bases déjà migrées avant le correctif ci-dessus, certaines tables
 * (typiquement `sessions`) portent encore `REFERENCES users_legacy_migration` :
 * elles sont reconstruites à l'identique en pointant sur `users`. Sans cela, la
 * connexion répond « erreur interne » sur une instance restaurée depuis un
 * instantané.
 */
function repairLegacyReferences() {
  const broken = db.prepare(
    "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND sql LIKE '%users_legacy_migration%'",
  ).all();
  if (!broken.length) return 0;
  db.exec('PRAGMA foreign_keys = OFF');
  for (const { name, sql } of broken) {
    const temporary = `${name}__repair`;
    const rebuilt = String(sql)
      .replace(/users_legacy_migration/g, 'users')
      .replace(/^CREATE TABLE\s+(IF NOT EXISTS\s+)?"?[\w]+"?/i, `CREATE TABLE "${temporary}"`);
    db.exec('BEGIN');
    try {
      db.exec(`DROP TABLE IF EXISTS "${temporary}"`);
      db.exec(rebuilt);
      db.exec(`INSERT INTO "${temporary}" SELECT * FROM "${name}"`);
      db.exec(`DROP TABLE "${name}"`);
      db.exec(`ALTER TABLE "${temporary}" RENAME TO "${name}"`);
      db.exec('COMMIT');
    } catch (error) {
      try { db.exec('ROLLBACK'); } catch { /* rien à annuler */ }
      console.error('[db] réparation impossible pour', name, error?.message ?? error);
    }
  }
  db.exec('PRAGMA foreign_keys = ON');
  // Les index des tables reconstruites ont disparu avec elles : le schéma les
  // recrée (toutes les instructions sont « IF NOT EXISTS »).
  db.exec(SCHEMA);
  return broken.length;
}

function ensureEmailCodeSchema() {
  const existing = get("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'email_code_challenges'");
  if (!existing?.sql) return false;

  const columns = db.prepare('PRAGMA table_info(email_code_challenges)').all().map((column) => column.name);
  const tableSql = String(existing.sql).toLowerCase();
  const currentPurposes = ['login', 'withdrawal', 'closure', 'impersonation', 'payroll'];
  const hasCurrentPurposes = currentPurposes.every((purpose) => tableSql.includes(`'${purpose}'`));
  if (EMAIL_CODE_COLUMNS.every((column) => columns.includes(column)) && hasCurrentPurposes) return false;

  // SQLite ne sait pas modifier un CHECK. Les défis sont des données à durée
  // courte : une ancienne forme incomplète est migrée vers le schéma tenant-bound
  // courant; si elle ne contient pas tous les champs de sécurité, on la révoque
  // plutôt que de rendre un ancien code réutilisable avec un contexte affaibli.
  const legacy = 'email_code_challenges_purpose_migration';
  const preserveRows = EMAIL_CODE_COLUMNS.every((column) => columns.includes(column));
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec('DROP INDEX IF EXISTS idx_email_code_active');
    db.exec('DROP INDEX IF EXISTS idx_email_code_expiry');
    db.exec(`DROP TABLE IF EXISTS ${legacy}`);
    db.exec(`ALTER TABLE email_code_challenges RENAME TO ${legacy}`);
    db.exec(EMAIL_CODE_SCHEMA);
    if (preserveRows) {
      const quoted = EMAIL_CODE_COLUMNS.join(', ');
      db.exec(`INSERT INTO email_code_challenges (${quoted}) SELECT ${quoted} FROM ${legacy}`);
    }
    db.exec(`DROP TABLE ${legacy}`);
    db.exec(EMAIL_CODE_INDEX_SCHEMA);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
  return true;
}

function ensureColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!columns.includes(column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

function migrateLegacyTeacherLeaveRequests() {
  const legacy = get("SELECT name FROM sqlite_master WHERE type='table' AND name='teacher_leave_requests'");
  if (!legacy) return 0;
  const columns = new Set(db.prepare('PRAGMA table_info(teacher_leave_requests)').all().map((column) => column.name));
  const required = ['id', 'school_id', 'teacher_id', 'kind', 'start_date', 'end_date', 'reason', 'status', 'decision_note', 'decided_by', 'decided_at', 'created_at', 'updated_at'];
  if (required.some((column) => !columns.has(column))) return 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = db.prepare(`INSERT OR IGNORE INTO personnel_leave_requests
        (id,school_id,user_id,teacher_id,kind,start_date,end_date,reason,status,
         decision_note,decided_by,decided_at,created_at,updated_at)
      SELECT l.id,l.school_id,
        COALESCE(t.user_id,(SELECT u.id FROM users u
          WHERE u.tenant_id=l.school_id AND lower(trim(u.email))=lower(trim(t.email))
            AND u.role IN ('teacher','staff','admin') LIMIT 1)),
        l.teacher_id,l.kind,l.start_date,l.end_date,l.reason,l.status,l.decision_note,
        CASE WHEN EXISTS (SELECT 1 FROM users d WHERE d.id=l.decided_by) THEN l.decided_by ELSE NULL END,
        l.decided_at,l.created_at,l.updated_at
      FROM teacher_leave_requests l JOIN teachers t ON t.id=l.teacher_id
      WHERE COALESCE(t.user_id,(SELECT u.id FROM users u
        WHERE u.tenant_id=l.school_id AND lower(trim(u.email))=lower(trim(t.email))
          AND u.role IN ('teacher','staff','admin') LIMIT 1)) IS NOT NULL`).run();
    db.exec('COMMIT');
    return Number(result.changes ?? 0);
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    console.error('[db] migration des demandes de congé enseignant ignorée :', error?.message ?? error);
    return 0;
  }
}

/* Espaces ministères : un espace par pays, des ministères (unités) et des rôles
   rattachés, des établissements liés à une unité, et des contrôles tracés.
   Les comptes ministère restent des comptes `staff` sans établissement ; leur
   périmètre vient de `users.ministry_id` / `ministry_unit_id`, jamais du client. */
const MINISTRY_SCHEMA = `
CREATE TABLE IF NOT EXISTS ministries (
  id TEXT PRIMARY KEY,
  country_code TEXT NOT NULL,
  country_name TEXT NOT NULL,
  name TEXT NOT NULL,
  contact_email TEXT,
  status TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif','suspendu')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ministries_country ON ministries(country_code);
CREATE TABLE IF NOT EXISTS ministry_units (
  id TEXT PRIMARY KEY,
  ministry_id TEXT NOT NULL REFERENCES ministries(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif','archive')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_ministry_units_name ON ministry_units(ministry_id, lower(name));
CREATE TABLE IF NOT EXISTS ministry_roles (
  id TEXT PRIMARY KEY,
  ministry_id TEXT NOT NULL REFERENCES ministries(id) ON DELETE CASCADE,
  unit_id TEXT,
  label TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'actif' CHECK (status IN ('actif','archive')),
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ministry_roles_ministry ON ministry_roles(ministry_id, unit_id);
CREATE TABLE IF NOT EXISTS ministry_unit_schools (
  unit_id TEXT NOT NULL REFERENCES ministry_units(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL,
  linked_by TEXT,
  linked_at TEXT NOT NULL,
  PRIMARY KEY (unit_id, tenant_id)
);
CREATE TABLE IF NOT EXISTS ministry_controls (
  id TEXT PRIMARY KEY,
  ministry_id TEXT NOT NULL REFERENCES ministries(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('a_verifier','conforme','anomalie')),
  note TEXT,
  author_id TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ministry_controls_school ON ministry_controls(ministry_id, tenant_id, created_at);
-- Examens nationaux programmés et publiés par l'espace pays.
CREATE TABLE IF NOT EXISTS national_exams (
  id TEXT PRIMARY KEY,
  ministry_id TEXT NOT NULL REFERENCES ministries(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  session_label TEXT NOT NULL,
  level TEXT,
  exam_date TEXT NOT NULL,
  start_time TEXT,
  duration_minutes INTEGER,
  centre_ids TEXT NOT NULL DEFAULT '[]',
  notes TEXT,
  status TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','publie','annule')),
  published_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_national_exams_ministry ON national_exams(ministry_id, exam_date);
-- Annonces publiées par l'espace pays à tous les établissements et au public.
CREATE TABLE IF NOT EXISTS country_announcements (
  id TEXT PRIMARY KEY,
  ministry_id TEXT NOT NULL REFERENCES ministries(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','publie','archive')),
  published_at TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_country_announcements_ministry ON country_announcements(ministry_id, status);
-- Modèle de bulletin par pays, réglé par la super-administration. NULL = valeur du modèle prédéfini.
CREATE TABLE IF NOT EXISTS country_report_profiles (
  country_code TEXT PRIMARY KEY,
  ministry TEXT,
  division TEXT,
  period_label TEXT,
  periods INTEGER,
  scale REAL,
  passing_score REAL,
  signatures TEXT,
  headings TEXT,
  mentions TEXT,
  updated_by TEXT,
  updated_at TEXT NOT NULL
);
`;

export function migrate() {
  ensureEmailCodeSchema();
  db.exec(MINISTRY_SCHEMA);
  // Ancien stockage des sauvegardes (copies complètes en base). Supprimé une seule
  // fois, uniquement s'il existe encore : le schéma est rejoué à chaque démarrage.
  if (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'tenant_backups'").get()) {
    db.exec('DROP TABLE tenant_backups');
    console.log('[db] ancienne table tenant_backups supprimée : aucune copie complète ne reste sur le serveur.');
  }
  db.exec(SCHEMA);
  // Réservation idempotente des notifications d'absence automatique, également
  // ajoutée aux bases où la table des marqueurs existait déjà.
  ensureColumn('users', 'ministry_id', 'TEXT');
  // Session ouverte par « Ouvrir l’espace » (accès support) : identifie l’agent qui agit.
  ensureColumn('sessions', 'impersonated_by', 'TEXT');
  ensureColumn('users', 'ministry_unit_id', 'TEXT');
  ensureColumn('users', 'ministry_role_id', 'TEXT');
  ensureColumn('national_exam_sessions', 'availability', "TEXT NOT NULL DEFAULT 'attente'");
  // Publication programmée : heure (ISO UTC) à laquelle les résultats deviennent visibles automatiquement.
  ensureColumn('national_exam_sessions', 'publish_at', 'TEXT');
  ensureColumn('national_exam_sessions', 'publish_applied', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('national_exam_sessions', 'end_at', 'TEXT');
  // Matricule national de l'élève (format propre à chaque pays), distinct du matricule de la plateforme.
  ensureColumn('students', 'national_matricule', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_students_national_matricule ON students(national_matricule) WHERE national_matricule IS NOT NULL');
  // Permissions des rôles ministère (liste JSON) et rôle « Responsable » intégré à chaque espace.
  ensureColumn('ministry_roles', 'permissions', "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn('ministry_roles', 'builtin', 'INTEGER NOT NULL DEFAULT 0');
  // Carte de membre du ministère (code de vérification unique).
  ensureColumn('users', 'ministry_card_code', 'TEXT');
  ensureColumn('users', 'ministry_card_issued_at', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_ministry_card ON users(ministry_card_code) WHERE ministry_card_code IS NOT NULL');
  db.exec(`INSERT OR IGNORE INTO ministry_roles (id, ministry_id, unit_id, label, scope, status, permissions, builtin, created_at, updated_at)
    SELECT 'mrl_head_' || id, id, NULL, 'Responsable du ministère', 'Accès complet à l’espace', 'actif',
      '["voir","controler","gerer_etablissements","gerer_ministeres","gerer_roles","gerer_membres","examens_nationaux","annonces_pays","gerer_inscriptions"]', 1, created_at, updated_at
    FROM ministries`);
  db.exec(`UPDATE ministry_roles SET permissions = '["voir","controler","gerer_etablissements","gerer_ministeres","gerer_roles","gerer_membres","examens_nationaux","annonces_pays","gerer_inscriptions"]'
    WHERE builtin = 1`);
  ensureColumn('attendance_auto_markers', 'notification_claimed_at', 'TEXT');
  ensureColumn('attendance_auto_markers', 'notification_claimed_by', 'TEXT');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_attendance_auto_delivery
    ON attendance_auto_markers(status, notified_at, notification_claimed_at, created_at);`);
  // Séances en direct dans les leçons (migration douce des bases existantes).
  ensureColumn('course_lessons', 'live_at', 'TEXT');
  ensureColumn('course_lessons', 'meeting_url', 'TEXT');
  // Bases abîmées par une ancienne migration de `users` (voir ci-dessus).
  const repaired = repairLegacyReferences();
  if (repaired) console.log(`[db] ${repaired} table(s) réparée(s) : références « users_legacy_migration » remises sur « users ».`);
  // Cantine scolaire : tables créées tôt pour que les index et le
  // cloisonnement par école puissent s'appuyer dessus.
  db.exec(CANTEEN_SCHEMA);
  // Comptes du personnel : rôle `staff` + fiche de poste, état et auteur.
  // Les index sur `users` sont créés plus bas, une fois `tenant_id` ajouté.
  ensureStaffRoleSupport();
  // Les parcours d’authentification normalisent l’adresse avec lower(email).
  // L’index simple UNIQUE(email) ne sert pas à ces recherches et devient un
  // scan complet dès que le nombre de comptes augmente.
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users(lower(email));');
  ensureColumn('users', 'profile_photo', 'TEXT');
  ensureColumn('users', 'staff_role', 'TEXT');
  ensureColumn('users', 'status', "TEXT NOT NULL DEFAULT 'actif'");
  // Compte d’équipe supprimé : accès neutralisé, ligne conservée pour les historiques liés.
  ensureColumn('users', 'deleted_at', 'TEXT');
  ensureColumn('users', 'created_by', 'TEXT');
  // Les mots de passe provisoires restent limités au changement de mot de passe.
  ensureColumn('users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');
  // Établissement d'origine du compte : il reste connu même quand la direction
  // ouvre un autre de ses établissements (`tenant_id` suit alors le point de vue).
  ensureColumn('users', 'home_tenant_id', 'TEXT');
  // Carte du personnel (administration et agents, hors ministère) : NFC, impression et vérification.
  ensureColumn('users', 'card_code', 'TEXT');
  ensureColumn('users', 'card_nfc_tag', 'TEXT');
  ensureColumn('users', 'card_issued_at', 'TEXT');
  // Photo de carte choisie à la main ; à défaut, la photo du profil est utilisée.
  ensureColumn('users', 'card_photo', 'TEXT');
  // Pointage du personnel (administration et agents), sans fiche enseignant.
  // Pas de clé étrangère vers users : la table des comptes peut être reconstruite lors des réparations.
  db.exec(`CREATE TABLE IF NOT EXISTS staff_attendance (
    id TEXT PRIMARY KEY,
    school_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    date TEXT NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('arrivee','depart')),
    source TEXT NOT NULL DEFAULT 'manuel',
    actor_id TEXT,
    created_at TEXT NOT NULL
  )`);
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_staff_attendance_day ON staff_attendance(school_id, user_id, date, action)');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_card_code ON users(card_code) WHERE card_code IS NOT NULL');
  // Reprise des cartes du personnel : backfillStaffCards() au démarrage, après le semis ;
  // les nouveaux comptes reçoivent leur carte à la création ou à la première consultation.
  // Colonnes ajoutées pour le volet universitaire (bases créées avant cette version)
  ensureColumn('students', 'student_type', "TEXT NOT NULL DEFAULT 'eleve'");
  ensureColumn('students', 'program_id', 'TEXT');
  ensureColumn('students', 'academic_level', 'TEXT');
  // Adresse e-mail propre à l'étudiant universitaire, distincte du tuteur.
  ensureColumn('students', 'student_email', 'TEXT');
  // Carte d'identité scolaire (QR + code-barres + badge NFC)
  ensureColumn('students', 'card_code', 'TEXT');
  ensureColumn('students', 'nfc_tag', 'TEXT');
  ensureColumn('students', 'card_issued_at', 'TEXT');
  ensureColumn('students', 'card_valid_from', 'TEXT');
  ensureColumn('students', 'card_valid_until', 'TEXT');
  // Photo d'identité (image compressée côté navigateur, stockée en data URL)
  ensureColumn('students', 'photo_url', 'TEXT');
  ensureColumn('students', 'photo_thumb', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_students_program ON students(program_id);');
  // Plateforme multi-établissements (super administration, abonnements, agents)
  ensureColumn('users', 'platform_role', 'TEXT');
  ensureColumn('users', 'platform_custom_role_id', 'TEXT');
  ensureColumn('users', 'tenant_id', 'TEXT');
  // Index NFC : créé après la colonne tenant_id (bases neuves comprises).
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_card_nfc ON users(card_nfc_tag) WHERE card_nfc_tag IS NOT NULL');
  try {
    db.exec('CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id, role);');
    db.exec('CREATE INDEX IF NOT EXISTS idx_users_staff ON users(tenant_id, staff_role);');
  } catch { /* base très ancienne sans colonne staff_role */ }
  ensureColumn('users', 'last_login_at', 'TEXT');
  // Double authentification (TOTP) et invalidation globale des sessions.
  ensureColumn('users', 'mfa_secret', 'TEXT');
  ensureColumn('users', 'mfa_enabled', 'INTEGER DEFAULT 0');
  ensureColumn('users', 'mfa_recovery', 'TEXT');
  ensureColumn('users', 'mfa_enabled_at', 'TEXT');
  ensureColumn('users', 'session_epoch', 'INTEGER DEFAULT 0');
  ensureColumn('students', 'tenant_id', 'TEXT');
  const tenantColumnsBeforePlatformSchema = db.prepare('PRAGMA table_info(tenants)').all().map((column) => column.name);
  db.exec(PLATFORM_SCHEMA);
  // Quota mensuel de messages (SMS + e-mails) par établissement, fixé par la
  // super-administration. NULL = aucun plafond. Sert aux alertes de dépassement.
  ensureColumn('tenants', 'message_quota_monthly', 'INTEGER');
  ensureColumn('tenants', 'institution_type', "TEXT NOT NULL DEFAULT 'ecole'");
  // Dossier administratif (la table tenants n'existe qu'après PLATFORM_SCHEMA) : numéro d'arrêté d'ouverture, unique par pays.
  ensureColumn('tenants', 'arrete_number', 'TEXT');
  ensureColumn('tenants', 'arrete_date', 'TEXT');
  ensureColumn('tenants', 'arrete_authority', 'TEXT');
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_tenants_arrete_country
    ON tenants(country_code, lower(arrete_number)) WHERE arrete_number IS NOT NULL`);
  // Services inclus dans l'offre au moment de la souscription (JSON). NULL = suit l'offre actuelle.
  ensureColumn('tenants', 'plan_modules', 'TEXT');
  // Les établissements historiques reçoivent une catégorie descriptive équivalente
  // à leur fonctionnement technique, sans modifier `kind`.
  if (!tenantColumnsBeforePlatformSchema.includes('institution_type')) {
    run(`UPDATE tenants SET institution_type = CASE kind
      WHEN 'universite' THEN 'universite'
      WHEN 'mixte' THEN 'groupe_mixte'
      ELSE 'ecole' END`);
  } else {
    run(`UPDATE tenants SET institution_type = CASE kind
      WHEN 'universite' THEN 'universite'
      WHEN 'mixte' THEN 'groupe_mixte'
      ELSE 'ecole' END
      WHERE institution_type IS NULL OR TRIM(institution_type) = ''`);
  }
  ensureColumn('newsletter_campaigns', 'image_url', 'TEXT');
  ensureColumn('tenants', 'owner_id', 'TEXT');
  ensureColumn('tenants', 'sandbox_expires_at', 'TEXT');
  ensureColumn('tenants', 'sandbox_validated_at', 'TEXT');
  // Fin de la période payée (abonnement manuel ou encaissé en ligne)
  ensureColumn('tenants', 'paid_until', 'TEXT');
  // Annuaire public : la fiche de l'établissement, visible par les familles.
  ensureColumn('tenants', 'city', 'TEXT');
  ensureColumn('tenants', 'presentation', 'TEXT');
  ensureColumn('tenants', 'public_listing', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('tenants', 'admissions_open', 'INTEGER NOT NULL DEFAULT 1');
  // Frais de test / de sélection demandés par l'établissement aux familles.
  ensureColumn('tenants', 'test_fee', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('tenants', 'test_fee_note', 'TEXT');
  ensureColumn('tenants', 'test_fee_required', 'INTEGER NOT NULL DEFAULT 0');
  // Identité visuelle des documents officiels (cartes scolaires, attestations) :
  // logo, signature et cachet de l'établissement, avec le signataire désigné.
  ensureColumn('tenants', 'logo_url', 'TEXT');
  ensureColumn('tenants', 'signature_url', 'TEXT');
  ensureColumn('tenants', 'stamp_url', 'TEXT');
  ensureColumn('tenants', 'card_signer_name', 'TEXT');
  ensureColumn('tenants', 'card_signer_title', 'TEXT');
  // Journal d'e-mails : le contenu est conservé pour pouvoir relancer un envoi.
  ensureColumn('email_outbox', 'html', 'TEXT');
  ensureColumn('email_outbox', 'text_body', 'TEXT');
  ensureColumn('email_outbox', 'attempts', 'INTEGER DEFAULT 0');
  ensureColumn('email_outbox', 'next_attempt_at', 'TEXT');
  // Les anciens messages restent non attribués : pas de rapprochement par adresse.
  ensureColumn('email_outbox', 'tenant_id', 'TEXT');
  ensureColumn('email_outbox', 'student_id', 'TEXT');
  ensureColumn('email_outbox', 'idempotency_key', 'TEXT');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_email_outbox_idempotency ON email_outbox(idempotency_key) WHERE idempotency_key IS NOT NULL;');
  ensureColumn('notifications', 'student_id', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_email_student ON email_outbox(tenant_id, student_id, created_at);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_notification_student ON notifications(tenant_id, student_id, created_at);');
  ensureColumn('subscriptions', 'amount_fcfa', 'INTEGER');
  db.exec('CREATE INDEX IF NOT EXISTS idx_users_tenant ON users(tenant_id);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, created_at);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_sms_tenant ON sms_outbox(tenant_id, created_at);');
  /*
   * Passerelle SMS « téléphone de l'école » : le téléphone retire les messages
   * à envoyer, les envoie par sa carte SIM, puis confirme. `claimed_at` permet
   * de reprendre un message si le téléphone s'est déconnecté en cours d'envoi
   * (sinon il resterait bloqué en « envoi » pour toujours).
   */
  ensureColumn('sms_outbox', 'claimed_at', 'TEXT');
  ensureColumn('sms_outbox', 'claimed_by', 'TEXT');
  ensureColumn('sms_outbox', 'recipient_type', "TEXT NOT NULL DEFAULT 'other'");
  ensureColumn('sms_outbox', 'notification_kind', 'TEXT');
  ensureColumn('sms_outbox', 'sensitive', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('sms_outbox', 'body_encrypted', 'TEXT');
  ensureColumn('sms_outbox', 'sensitive_expires_at', 'TEXT');
  ensureColumn('announcements', 'category', "TEXT NOT NULL DEFAULT 'annonce'");
  // ── Boutique pédagogique : schéma prêt avant le rattachement multi-écoles ─
  createResourceShopTables(db);
  // Dérogations de pointage élèves : la table existe avant le cloisonnement afin
  // que le parcours standard crée son index et vérifie l'isolation par école.
  db.exec(STUDENT_ACCESS_SCHEMA);
  db.exec(PLATFORM_CHAT_SCHEMA);
  // Destinataire d'un message interne : NULL = message de groupe (toute l'équipe),
  // sinon l'identifiant de l'agent à qui le message privé est adressé.
  ensureColumn('platform_messages', 'recipient_id', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_platform_messages_recipient ON platform_messages(recipient_id);');
  // Demandes d'accès public : présentes avant le cloisonnement et limitées à
  // l'établissement choisi; leur statut en attente ne donne aucun accès métier.
  db.exec(SCHOOL_JOIN_SCHEMA);
  // La paie est créée avant le cloisonnement, comme toute table métier listée ci-dessous.
  db.exec(PAYROLL_SCHEMA);
  db.exec('DROP INDEX IF EXISTS idx_payroll_profiles_teacher;');
  // ── Multi-écoles : chaque ligne métier appartient à un établissement ──────
  backfillSchools();
  // ── Modules transverses : audit, supervision, support, activation ─────────
  db.exec(MODULE_SCHEMA);
  // Ajout d'établissements autorisé par offre créée (la table est créée par MODULE_SCHEMA).
  ensureColumn('subscription_plans', 'can_add_schools', 'INTEGER NOT NULL DEFAULT 0');
  // Sépare les décisions imposées par la plateforme des préférences locales
  // d'une école. Les anciennes décisions attribuées à un agent plateforme
  // deviennent des contrôles prioritaires, sans toucher aux choix de l'école.
  db.exec(`
    INSERT OR IGNORE INTO tenant_module_controls(tenant_id,module,enabled,updated_by,updated_at)
    SELECT tm.tenant_id,tm.module,tm.enabled,tm.updated_by,tm.updated_at
    FROM tenant_modules tm JOIN users u ON u.id=tm.updated_by
    WHERE u.platform_role IN ('owner','manager');
    DELETE FROM tenant_modules
    WHERE EXISTS (SELECT 1 FROM users u WHERE u.id=tenant_modules.updated_by
      AND u.platform_role IN ('owner','manager'));
  `);
  // ── Notation : catalogue des matières, types d'évaluation, hébergement ────
  db.exec(GRADING_SCHEMA);
  db.exec(RESIDENCE_SCHEMA);
  db.exec(ACCESS_SCHEMA);
  ensureColumn('grades', 'kind', "TEXT NOT NULL DEFAULT 'devoir'");
  ensureColumn('grades', 'subject_id', 'TEXT');
  ensureColumn('grades', 'weight', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('grades', 'academic_year', 'TEXT');
  // Une note appartient à une année scolaire, indépendamment du trimestre.
  // Les lignes historiques reprennent l'année scolaire de leur date d'évaluation;
  // une date manquante ou illisible reste non attribuée au lieu d'être devinée.
  db.exec(`UPDATE grades
      SET academic_year = CASE
        WHEN CAST(strftime('%m', COALESCE(NULLIF(evaluated_at, ''), created_at)) AS INTEGER) >= 9
          THEN printf('%04d-%04d', CAST(strftime('%Y', COALESCE(NULLIF(evaluated_at, ''), created_at)) AS INTEGER), CAST(strftime('%Y', COALESCE(NULLIF(evaluated_at, ''), created_at)) AS INTEGER) + 1)
        ELSE printf('%04d-%04d', CAST(strftime('%Y', COALESCE(NULLIF(evaluated_at, ''), created_at)) AS INTEGER) - 1, CAST(strftime('%Y', COALESCE(NULLIF(evaluated_at, ''), created_at)) AS INTEGER))
      END
    WHERE (academic_year IS NULL OR academic_year = '')
      AND strftime('%Y', COALESCE(NULLIF(evaluated_at, ''), created_at)) IS NOT NULL;`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_grades_student_term ON grades(student_id, term);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_grades_school_term ON grades(school_id, term);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_grades_school_year ON grades(school_id, academic_year, student_id);');
  // ── Messagerie école ↔ familles et publications de résultats ─────────────
  db.exec(MESSAGING_SCHEMA);
  ensureColumn('result_publications', 'academic_year', 'TEXT');
  db.exec(`UPDATE result_publications
      SET academic_year = CASE
        WHEN CAST(strftime('%m', published_at) AS INTEGER) >= 9
          THEN printf('%04d-%04d', CAST(strftime('%Y', published_at) AS INTEGER), CAST(strftime('%Y', published_at) AS INTEGER) + 1)
        ELSE printf('%04d-%04d', CAST(strftime('%Y', published_at) AS INTEGER) - 1, CAST(strftime('%Y', published_at) AS INTEGER))
      END
    WHERE (academic_year IS NULL OR academic_year = '') AND strftime('%Y', published_at) IS NOT NULL;`);
  db.exec('CREATE INDEX IF NOT EXISTS idx_result_publications_year ON result_publications(tenant_id, academic_year, term, published_at);');
  // ── Dossiers d'inscription en ligne : pièces jointes, frais, convocation ──
  db.exec(ADMISSION_SCHEMA);
  db.exec(CLIENT_MUTATIONS_SCHEMA);
  ensureColumn('withdrawals', 'provider', 'TEXT');
  ensureColumn('withdrawals', 'external_ref', 'TEXT');
  ensureColumn('withdrawals', 'operator', 'TEXT');
  ensureColumn('withdrawals', 'country', 'TEXT');
  ensureColumn('withdrawals', 'recipient_name', 'TEXT');
  ensureColumn('withdrawals', 'failure_code', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_withdrawals_external ON withdrawals(provider, external_ref);');
  ensureColumn('admissions', 'photo_url', 'TEXT');
  ensureColumn('admissions', 'photo_thumb', 'TEXT');
  ensureColumn('admissions', 'public_token', 'TEXT');
  ensureColumn('admissions', 'test_fee', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('admissions', 'test_fee_status', "TEXT NOT NULL DEFAULT 'non_requis'");
  ensureColumn('admissions', 'test_fee_method', 'TEXT');
  ensureColumn('admissions', 'test_fee_paid_at', 'TEXT');
  ensureColumn('admissions', 'test_date', 'TEXT');
  ensureColumn('admissions', 'test_time', 'TEXT');
  ensureColumn('admissions', 'test_place', 'TEXT');
  ensureColumn('admissions', 'test_note', 'TEXT');
  ensureColumn('admissions', 'decision_note', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_admissions_token ON admissions(public_token);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_admissions_school_status ON admissions(school_id, status, submitted_at);');
  db.exec('CREATE INDEX IF NOT EXISTS idx_admissions_ref ON admissions(reference);');
  // ── Module financier : plans de frais, factures, caisse, mobile money ─────
  db.exec(FINANCE_SCHEMA);
  ensureColumn('report_settings', 'passing_score', 'REAL');
  // Cours guidés du tuteur : mode, matière, sujet et étape (introduction, développement, conclusion, terminée).
  ensureColumn('learning_tutor_conversations', 'mode', "TEXT NOT NULL DEFAULT 'chat'");
  ensureColumn('learning_tutor_conversations', 'subject', 'TEXT');
  ensureColumn('learning_tutor_conversations', 'topic', 'TEXT');
  ensureColumn('learning_tutor_conversations', 'lesson_stage', 'TEXT');
  // Fin du temps de réponse accordé à l'élève (cours guidé) : au-delà, le professeur poursuit seul.
  ensureColumn('learning_tutor_conversations', 'await_until', 'TEXT');
  // Cours en pause à la demande de l'élève : le délai ne court pas tant que le cours est suspendu.
  ensureColumn('learning_tutor_conversations', 'lesson_paused', 'INTEGER NOT NULL DEFAULT 0');
  // Modèle de bulletin par pays : emblème, blocs affichés, modèle officiel reçu et validation.
  ensureColumn('country_report_profiles', 'emblem', 'TEXT');
  ensureColumn('country_report_profiles', 'blocks', 'TEXT');
  ensureColumn('country_report_profiles', 'reference', 'TEXT');
  ensureColumn('country_report_profiles', 'reference_name', 'TEXT');
  ensureColumn('country_report_profiles', 'validated_at', 'TEXT');
  // Relances : séparation du clic manuel et de la cadence automatique e-mail,
  // avec identifiants des files pour afficher l'état réel et relancer un échec.
  ensureColumn('finance_settings', 'automatic_dunning_enabled', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('dunning_messages', 'delivery_mode', "TEXT NOT NULL DEFAULT 'manual'");
  ensureColumn('dunning_messages', 'scheduled_for', 'TEXT');
  ensureColumn('dunning_messages', 'sent_at', 'TEXT');
  ensureColumn('dunning_messages', 'email_status', 'TEXT');
  ensureColumn('dunning_messages', 'sms_status', 'TEXT');
  ensureColumn('dunning_messages', 'email_outbox_ids', 'TEXT');
  ensureColumn('dunning_messages', 'sms_outbox_ids', 'TEXT');
  ensureColumn('dunning_messages', 'error', 'TEXT');
  db.exec(`CREATE INDEX IF NOT EXISTS idx_dunning_mode_schedule
    ON dunning_messages(school_id, delivery_mode, scheduled_for, created_at);`);
  // Encaissement en ligne : ouverture décidée par l'école elle-même.
  ensureColumn('finance_settings', 'online_collection', 'INTEGER NOT NULL DEFAULT 0');
  ensureColumn('finance_settings', 'online_note', 'TEXT');
  // Index de lecture (après la création de toutes les colonnes : une base
  // neuve ou restaurée n'a pas forcément `school_id` avant ce point).
  for (const index of [
    'CREATE INDEX IF NOT EXISTS idx_students_school ON students(school_id, status)',
    'CREATE INDEX IF NOT EXISTS idx_students_tenant ON students(tenant_id, status)',
    'CREATE INDEX IF NOT EXISTS idx_classes_school ON classes(school_id)',
    'CREATE INDEX IF NOT EXISTS idx_teachers_school ON teachers(school_id, status)',
    'CREATE INDEX IF NOT EXISTS idx_payments_school ON payments(school_id, created_at)',
    'CREATE INDEX IF NOT EXISTS idx_email_outbox_status ON email_outbox(status, created_at)',
    'CREATE INDEX IF NOT EXISTS idx_email_outbox_due ON email_outbox(status, next_attempt_at, created_at)',
  ]) {
    try { db.exec(`${index};`); } catch { /* colonne absente sur une base très ancienne */ }
  }
  ensureColumn('invoices', 'notes', 'TEXT');
  // ── Fiche enseignant complète (identité, contrat, rémunération, photo) ────
  for (const [column, definition] of [
    ['employee_number', 'TEXT'],
    ['gender', 'TEXT'],
    ['birth_date', 'TEXT'],
    ['birth_place', 'TEXT'],
    ['nationality', 'TEXT'],
    ['marital_status', 'TEXT'],
    ['address', 'TEXT'],
    ['city', 'TEXT'],
    ['id_type', 'TEXT'],
    ['id_number', 'TEXT'],
    ['diploma', 'TEXT'],
    ['specialty', 'TEXT'],
    ['contract_type', 'TEXT'],
    ['salary_minor', 'INTEGER'],
    ['bank_name', 'TEXT'],
    ['bank_account', 'TEXT'],
    ['emergency_name', 'TEXT'],
    ['emergency_phone', 'TEXT'],
    ['photo_url', 'TEXT'],
    ['photo_thumb', 'TEXT'],
    ['card_code', 'TEXT'],
    ['card_nfc_tag', 'TEXT'],
    ['card_issued_at', 'TEXT'],
  ]) {
    ensureColumn('teachers', column, definition);
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_teachers_card_code ON teachers(card_code) WHERE card_code IS NOT NULL;');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_teachers_card_nfc ON teachers(school_id, card_nfc_tag) WHERE card_nfc_tag IS NOT NULL;');

  ensureColumn('payments', 'invoice_id', 'TEXT');
  ensureColumn('payments', 'amount_minor', 'INTEGER');
  ensureColumn('payments', 'receipt_number', 'TEXT');
  ensureColumn('payments', 'provider_ref', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_payments_invoice ON payments(invoice_id);');
  // Migration douce : les paiements existants (montants entiers en devise
  // majeure) reçoivent leur équivalent en unités mineures — 1 FCFA = 1.
  try {
    db.exec('UPDATE payments SET amount_minor = amount WHERE amount_minor IS NULL');
  } catch { /* colonne absente sur une base très ancienne */ }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_students_card ON students(card_code) WHERE card_code IS NOT NULL;');
  db.exec('CREATE INDEX IF NOT EXISTS idx_students_nfc ON students(nfc_tag) WHERE nfc_tag IS NOT NULL;');
  // Devises historiques : « FCFA » est un libellé, pas un code ISO. On le
  // ramène en XAF pour que les montants gardent la bonne unité mineure
  // (sinon chaque montant est multiplié par 100).
  try {
    db.exec("UPDATE tenants SET currency = 'XAF' WHERE UPPER(currency) IN ('FCFA', 'CFA')");
    db.exec("UPDATE finance_settings SET currency = 'XAF' WHERE UPPER(currency) IN ('FCFA', 'CFA')");
  } catch { /* table absente sur une base très ancienne */ }
  // Dernière étape : catalogue de matières par défaut (idempotent).
  try { seedSubjectCatalog(); } catch { /* base très ancienne sans tenants */ }
  // Rôle et tables étudiant activés uniquement après vérification de durabilité
  // et opt-in explicite (en production : Render + instantané Supabase).
  if (studentPortalEnabled()) {
    prepareStudentRole(db);
    createStudentInvitationTables(db);
    createStudentPortalTables(db);
  }
}

/**
 * Tableau de bord des tables métier concernées par le cloisonnement par école.
 * Toute nouvelle table métier doit être ajoutée ici : les tests d'accès croisés
 * (`scripts/audit.mjs`, groupe « Isolation multi-écoles ») vérifient que chaque
 * table listée possède bien une colonne `school_id` indexée.
 */
export const SCHOOL_TABLES = [
  'teachers', 'classes', 'students', 'student_promotions', 'promotion_settings', 'promotion_paths', 'promotion_closures',
  'school_join_requests',
  'admissions', 'payments', 'courses',
  'announcements', 'grades', 'faculties', 'programs', 'course_units',
  'schedules', 'books', 'loans', 'attendance', 'attendance_auto_markers',
  'school_media', 'report_signatures',
  'teacher_attendance', 'personnel_leave_requests', 'school_calendar_events', 'student_access_overrides',
  'canteen_menus', 'canteen_subscriptions', 'canteen_servings',
  'payroll_profiles', 'payroll_runs', 'payroll_items',
  'resource_levels', 'learning_resources', 'learning_resource_levels',
  'resource_purchases', 'resource_download_tokens',
];

/**
 * Catalogue de matières par défaut, avec coefficients officiels et crédits.
 *
 * Il est créé pour toute école qui n'en a pas encore : sans lui, chaque matière
 * pèserait 1 dans la moyenne générale et le bulletin n'aurait pas de
 * coefficients lisibles. Idempotent : `INSERT OR IGNORE` sur un identifiant
 * déterministe.
 */
const DEFAULT_SUBJECTS = [
  { name: 'Mathématiques', coefficient: 4, credits: 0 },
  { name: 'Français', coefficient: 4, credits: 0 },
  { name: 'Anglais', coefficient: 3, credits: 0 },
  { name: 'Physique-Chimie', coefficient: 3, credits: 0 },
  { name: 'SVT', coefficient: 2, credits: 0 },
  { name: 'Histoire-Géographie', coefficient: 2, credits: 0 },
  { name: 'Philosophie', coefficient: 2, credits: 0 },
  { name: 'Informatique', coefficient: 2, credits: 0 },
  { name: 'Éducation civique', coefficient: 1, credits: 0 },
  { name: 'EPS', coefficient: 1, credits: 0 },
];

export function seedSubjectCatalog() {
  const tenants = all('SELECT id, kind FROM tenants');
  const ts = new Date().toISOString();
  for (const tenant of tenants) {
    const existing = get('SELECT COUNT(*) AS c FROM subjects WHERE school_id = ?', tenant.id);
    if (Number(existing?.c ?? 0) > 0) continue;
    const university = tenant.kind === 'universite';
    for (const subject of DEFAULT_SUBJECTS) {
      const slug = subject.name.toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
      run(
        `INSERT OR IGNORE INTO subjects (id, school_id, name, code, coefficient, credits, level, active, created_at, updated_at)
         VALUES (?, ?, ?, NULL, ?, ?, NULL, 1, ?, ?)`,
        `sub_${tenant.id}_${slug}`, tenant.id, subject.name, subject.coefficient,
        university ? 6 : subject.credits, ts, ts,
      );
    }
  }
}

/** Établissement de démonstration : reprend les données historiques (mono-école). */
export const DEFAULT_SCHOOL_ID = 'tnt_demo';

/**
 * Ajoute `school_id` aux tables métier qui ne l'ont pas encore, l'indexe, puis
 * rattache les lignes orphelines à l'école de démonstration. Opération idempotente,
 * rejouée à chaque démarrage : elle ne touche jamais une ligne déjà rattachée.
 */
export function backfillSchools() {
  for (const table of SCHOOL_TABLES) {
    if (table === 'students') continue; // la colonne est ajoutée plus haut
    ensureColumn(table, 'school_id', 'TEXT');
  }
  ensureColumn('students', 'school_id', 'TEXT');
  db.exec('CREATE INDEX IF NOT EXISTS idx_schedules_school_day ON schedules(school_id, day);');

  // École par défaut : uniquement là où les données de test sont autorisées.
  // En production, la base démarre réellement vide — aucune reprise silencieuse
  // d'un établissement fictif créé à chaque démarrage.
  const allowDemoTenant = demoSeedAllowed();
  let demoTenant = get('SELECT id FROM tenants WHERE id = ?', DEFAULT_SCHOOL_ID);
  if (!demoTenant && allowDemoTenant) {
    const ts = new Date().toISOString();
    run(
      `INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan,
         trial_ends_at, seats, notes, created_at, updated_at)
       VALUES (?, 'School Net Academy', 'mixte', 'groupe_mixte', 'Congo', 'CG', 'XAF', NULL, NULL, 'actif', 'pro',
         NULL, 500, 'Établissement principal', ?, ?)`,
      DEFAULT_SCHOOL_ID, ts, ts,
    );
    demoTenant = { id: DEFAULT_SCHOOL_ID };
  }

  for (const table of SCHOOL_TABLES) {
    // Rattachement historique uniquement si l'établissement de démonstration
    // existe : en production, aucune ligne ne doit pointer vers lui.
    if (demoTenant) {
      // Les élèves créés par une école gardent leur école ; les autres rejoignent la démo.
      if (table === 'students') {
        run('UPDATE students SET school_id = COALESCE(tenant_id, ?) WHERE school_id IS NULL', DEFAULT_SCHOOL_ID);
      } else {
        run(`UPDATE ${table} SET school_id = ? WHERE school_id IS NULL`, DEFAULT_SCHOOL_ID);
      }
    }
    db.exec(`CREATE INDEX IF NOT EXISTS idx_${table}_school ON ${table}(school_id);`);
  }
  // Dernière étape : les données enregistrées doivent toutes être visibles par
  // l'école qui les a saisies (sinon un écran semble vide alors que la base
  // contient les lignes).
  repairSchoolLinks();
  // Puis : chaque compte enseignant retrouve sa fiche (classes, séances, notes).
  linkTeacherAccounts();
  migrateLegacyTeacherLeaveRequests();
  // Enfin : chaque élève retrouve le compte parent de sa famille.
  linkParentAccounts();
}

/**
 * Relie les élèves au compte parent qui porte l'e-mail de leur tuteur.
 *
 * Sans ce lien, une information destinée à une famille dépend du repli
 * « l'école n'a qu'un seul compte parent » : dès la deuxième famille inscrite,
 * plus rien ne part. Le rapprochement se limite à la même école et à la même
 * adresse, et ne remplace jamais un lien existant.
 */
export function linkParentAccounts() {
  try {
    ensureColumn('students', 'guardian_user_id', 'TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_students_guardian ON students(guardian_user_id);');
    const ts = new Date().toISOString();
    const before = get(
      "SELECT COUNT(*) AS n FROM students WHERE guardian_user_id IS NULL OR guardian_user_id = ''",
    )?.n ?? 0;
    db.exec(`
      UPDATE students SET guardian_user_id = (
        SELECT u.id FROM users u
         WHERE u.role = 'parent'
           AND COALESCE(u.status, 'actif') = 'actif'
           AND lower(trim(u.email)) = lower(trim(students.guardian_email))
           AND (u.tenant_id = COALESCE(students.school_id, students.tenant_id)
                OR u.tenant_id IS NULL)
         LIMIT 1
      ), updated_at = '${ts}'
      WHERE (guardian_user_id IS NULL OR guardian_user_id = '')
        AND guardian_email IS NOT NULL AND trim(guardian_email) <> '';
    `);
    const after = get(
      "SELECT COUNT(*) AS n FROM students WHERE guardian_user_id IS NULL OR guardian_user_id = ''",
    )?.n ?? 0;
    return before - after;
  } catch (error) {
    console.error('[db] rapprochement des comptes parents ignoré :', error?.message ?? error);
    return 0;
  }
}

/**
 * Relie les comptes enseignants à leur fiche « enseignant ».
 *
 * Un compte d'enseignant (`users.role = 'teacher'`) et sa fiche administrative
 * (`teachers`) sont deux objets distincts : la fiche porte les classes, les
 * séances, les notes et les cours, le compte porte l'accès. Tant qu'ils ne sont
 * pas reliés, l'enseignant ouvre un tableau de bord vide alors que son travail
 * existe en base.
 *
 * Le rapprochement se fait par e-mail, puis par nom complet dans la même école
 * (les fiches créées avant l'ouverture du compte n'ont pas la même adresse).
 * Idempotent : un lien existant n'est jamais écrasé.
 */
export function linkTeacherAccounts() {
  // Le rattrapage peut être appelé avant que toutes les colonnes existent
  // (migration en cours) : on s'assure de leur présence et on ne bloque jamais
  // un démarrage si le schéma n'est pas encore complet.
  try {
    ensureColumn('teachers', 'user_id', 'TEXT');
    ensureColumn('teachers', 'school_id', 'TEXT');
    db.exec('CREATE INDEX IF NOT EXISTS idx_teachers_user ON teachers(user_id);');
  } catch (error) {
    console.error('[db] rapprochement des comptes enseignants ignoré :', error?.message ?? error);
    return 0;
  }
  const ts = new Date().toISOString();

  // 1. Même adresse e-mail dans la même école (priorité à l'école du compte,
  //    puis à un compte plateforme sans école). Pas de `ORDER BY` corrélé :
  //    SQLite refuse une colonne de la table mise à jour dans le tri d'une
  //    sous-requête — on exprime donc la priorité par deux sous-requêtes.
  db.exec(`
    UPDATE teachers SET user_id = COALESCE(
      (SELECT u.id FROM users u
        WHERE lower(u.email) = lower(teachers.email)
          AND COALESCE(u.status, 'actif') NOT IN ('a_confirmer','en_attente')
          AND u.role IN ('teacher', 'staff', 'admin')
          AND u.tenant_id = teachers.school_id
        LIMIT 1),
      (SELECT u.id FROM users u
        WHERE lower(u.email) = lower(teachers.email)
          AND COALESCE(u.status, 'actif') NOT IN ('a_confirmer','en_attente')
          AND u.role IN ('teacher', 'staff', 'admin')
          AND u.tenant_id IS NULL
        LIMIT 1)
    ), updated_at = '${ts}'
    WHERE (user_id IS NULL OR user_id = '')
      AND EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = lower(teachers.email)
        AND COALESCE(u.status, 'actif') NOT IN ('a_confirmer','en_attente'));
  `);

  // 2. Même nom complet dans la même école (fiche « Prosper Mbemba » / compte
  //    « Prosper Mbemba » saisis séparément).
  db.exec(`
    UPDATE teachers SET user_id = COALESCE(
      (SELECT u.id FROM users u
        WHERE lower(trim(u.name)) = lower(trim(teachers.first_name || ' ' || teachers.last_name))
          AND COALESCE(u.status, 'actif') NOT IN ('a_confirmer','en_attente')
          AND u.tenant_id = teachers.school_id AND u.role = 'teacher'
        LIMIT 1),
      (SELECT u.id FROM users u
        WHERE lower(trim(u.name)) = lower(trim(teachers.first_name || ' ' || teachers.last_name))
          AND COALESCE(u.status, 'actif') NOT IN ('a_confirmer','en_attente')
          AND u.tenant_id = teachers.school_id
        LIMIT 1)
    ), updated_at = '${ts}'
    WHERE (user_id IS NULL OR user_id = '')
      AND school_id IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM users u
         WHERE lower(trim(u.name)) = lower(trim(teachers.first_name || ' ' || teachers.last_name))
           AND COALESCE(u.status, 'actif') NOT IN ('a_confirmer','en_attente')
           AND u.tenant_id = teachers.school_id
      );
  `);

  // Un lien devenu orphelin (compte supprimé) est libéré pour un futur rattachement.
  run(`UPDATE teachers SET user_id = NULL
        WHERE user_id IS NOT NULL AND user_id NOT IN (SELECT id FROM users)`);
  return get("SELECT COUNT(*) AS c FROM teachers WHERE user_id IS NOT NULL")?.c ?? 0;
}

/**
 * Rattrapage des liens « école ↔ données ».
 *
 * Un écran vide alors que la base contient des lignes vient presque toujours de
 * là : une ligne enregistrée sans `school_id` (compte dont le rattachement a été
 * perdu, import, ancienne version) reste invisible pour toutes les requêtes
 * cloisonnées par école. On répare, sans jamais supprimer ni déplacer une ligne
 * déjà rattachée :
 *
 *   1. un compte propriétaire d'un établissement y est rattaché ;
 *   2. une ligne qui porte un `tenant_id` mais pas de `school_id` reprend ce
 *      rattachement ;
 *   3. s'il n'existe qu'un seul établissement, les lignes orphelines lui
 *      reviennent (aucune ambiguïté possible). Avec plusieurs écoles, on ne
 *      devine pas : les orphelines sont seulement signalées.
 */
export function repairSchoolLinks() {
  const report = { ownersLinked: 0, rowsLinked: 0, singleSchool: null, orphans: {} };
  try {
    const owners = all(
      `SELECT u.id AS user_id, t.id AS tenant_id
         FROM users u JOIN tenants t ON t.owner_id = u.id
        WHERE u.tenant_id IS NULL OR u.tenant_id = ''`,
    );
    for (const row of owners) {
      run('UPDATE users SET tenant_id = ? WHERE id = ?', row.tenant_id, row.user_id);
      report.ownersLinked += 1;
    }

    const tenantColumn = (table) => db.prepare(`PRAGMA table_info(${table})`).all()
      .some((column) => column.name === 'tenant_id');
    for (const table of SCHOOL_TABLES) {
      if (!tenantColumn(table)) continue;
      const count = get(
        `SELECT COUNT(*) AS n FROM ${table}
          WHERE (school_id IS NULL OR school_id = '') AND tenant_id IS NOT NULL AND tenant_id <> ''`,
      )?.n ?? 0;
      if (!count) continue;
      run(`UPDATE ${table} SET school_id = tenant_id
            WHERE (school_id IS NULL OR school_id = '') AND tenant_id IS NOT NULL AND tenant_id <> ''`);
      report.rowsLinked += count;
    }

    const orphansOf = (table) => get(
      `SELECT COUNT(*) AS n FROM ${table} WHERE school_id IS NULL OR school_id = ''`,
    )?.n ?? 0;

    run(`UPDATE users SET home_tenant_id = tenant_id
          WHERE (home_tenant_id IS NULL OR home_tenant_id = '')
            AND tenant_id IS NOT NULL AND tenant_id <> ''`);

    const tenants = all('SELECT id FROM tenants');
    if (tenants.length === 1) {
      const only = tenants[0].id;
      for (const table of SCHOOL_TABLES) {
        const count = orphansOf(table);
        if (!count) continue;
        run(`UPDATE ${table} SET school_id = ? WHERE school_id IS NULL OR school_id = ''`, only);
        report.orphans[table] = count;
        report.rowsLinked += count;
      }
      report.singleSchool = only;
    } else {
      for (const table of SCHOOL_TABLES) {
        const count = orphansOf(table);
        if (count) report.orphans[table] = count;
      }
    }
  } catch (error) {
    report.error = String(error?.message ?? error);
  }
  return report;
}

export function isEmpty() {
  const row = get('SELECT COUNT(*) AS c FROM users');
  return !row || row.c === 0;
}
