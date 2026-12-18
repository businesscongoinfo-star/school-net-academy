/** Schéma cloisonné de la boutique de ressources pédagogiques. */
export function createResourceShopTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS resource_levels (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('tous','classe','cycle','filiere','niveau','semestre','autre')),
      class_id TEXT REFERENCES classes(id) ON DELETE SET NULL,
      program_id TEXT REFERENCES programs(id) ON DELETE SET NULL,
      match_value TEXT,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_resource_levels_school_name
      ON resource_levels(school_id, name COLLATE NOCASE);
    CREATE INDEX IF NOT EXISTS idx_resource_levels_school_kind
      ON resource_levels(school_id, kind);

    CREATE TABLE IF NOT EXISTS learning_resources (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT,
      file_name TEXT NOT NULL,
      mime TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      file_data TEXT NOT NULL,
      price_minor INTEGER NOT NULL CHECK (price_minor > 0),
      currency TEXT NOT NULL DEFAULT 'XAF',
      status TEXT NOT NULL DEFAULT 'brouillon' CHECK (status IN ('brouillon','publie','archive')),
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_learning_resources_school_status
      ON learning_resources(school_id, status, created_at);

    CREATE TABLE IF NOT EXISTS learning_resource_levels (
      school_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      resource_id TEXT NOT NULL REFERENCES learning_resources(id) ON DELETE CASCADE,
      level_id TEXT NOT NULL REFERENCES resource_levels(id) ON DELETE RESTRICT,
      PRIMARY KEY (resource_id, level_id)
    );
    CREATE INDEX IF NOT EXISTS idx_learning_resource_levels_school
      ON learning_resource_levels(school_id, level_id, resource_id);

    CREATE TABLE IF NOT EXISTS resource_purchases (
      id TEXT PRIMARY KEY,
      reference TEXT NOT NULL UNIQUE,
      school_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      resource_id TEXT NOT NULL REFERENCES learning_resources(id) ON DELETE RESTRICT,
      buyer_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      buyer_role TEXT NOT NULL CHECK (buyer_role IN ('parent','student')),
      target_student_id TEXT REFERENCES students(id) ON DELETE SET NULL,
      operator TEXT NOT NULL,
      amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
      charged_minor INTEGER NOT NULL CHECK (charged_minor >= amount_minor),
      currency TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'en_attente' CHECK (status IN ('en_attente','paye','echec')),
      email_delivery_status TEXT,
      email_sent_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      confirmed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_resource_purchases_buyer
      ON resource_purchases(school_id, buyer_user_id, created_at);
    CREATE INDEX IF NOT EXISTS idx_resource_purchases_resource
      ON resource_purchases(school_id, resource_id, status, created_at);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_resource_purchases_one_open_or_paid
      ON resource_purchases(resource_id, buyer_user_id) WHERE status IN ('en_attente','paye');

    CREATE TABLE IF NOT EXISTS resource_download_tokens (
      id TEXT PRIMARY KEY,
      school_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      purchase_id TEXT NOT NULL REFERENCES resource_purchases(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_resource_download_tokens_school
      ON resource_download_tokens(school_id, purchase_id, expires_at);
  `);
}
