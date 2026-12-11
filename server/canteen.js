/**
 * Cantine scolaire : menus, abonnements aux repas et pointage des repas servis.
 *
 * Trois tables, toutes cloisonnées par `school_id` :
 *   - `canteen_menus`         : le menu d'un jour et d'un service (déjeuner, goûter…) ;
 *   - `canteen_subscriptions` : l'abonnement d'un élève (plan, dates, statut) ;
 *   - `canteen_servings`      : un repas effectivement servi (pointage idempotent).
 *
 * Aucune suppression automatique : un abonnement se suspend (statut), un menu
 * se corrige (mise à jour). L'historique reste disponible pour la comptabilité.
 */
export const CANTEEN_SCHEMA = `
CREATE TABLE IF NOT EXISTS canteen_menus (
  id TEXT PRIMARY KEY,
  school_id TEXT,
  day TEXT NOT NULL,
  meal TEXT NOT NULL DEFAULT 'dejeuner',
  title TEXT NOT NULL,
  description TEXT,
  price_minor INTEGER NOT NULL DEFAULT 0,
  capacity INTEGER,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_canteen_menus_school ON canteen_menus(school_id, day);

CREATE TABLE IF NOT EXISTS canteen_subscriptions (
  id TEXT PRIMARY KEY,
  school_id TEXT,
  student_id TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'mois',
  meals_per_week INTEGER NOT NULL DEFAULT 5,
  price_minor INTEGER NOT NULL DEFAULT 0,
  start_date TEXT NOT NULL,
  end_date TEXT,
  status TEXT NOT NULL DEFAULT 'actif',
  note TEXT,
  created_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_canteen_subs_school ON canteen_subscriptions(school_id, status);
CREATE INDEX IF NOT EXISTS idx_canteen_subs_student ON canteen_subscriptions(student_id);

CREATE TABLE IF NOT EXISTS canteen_servings (
  id TEXT PRIMARY KEY,
  school_id TEXT,
  student_id TEXT NOT NULL,
  day TEXT NOT NULL,
  meal TEXT NOT NULL DEFAULT 'dejeuner',
  menu_id TEXT,
  price_minor INTEGER NOT NULL DEFAULT 0,
  served_at TEXT NOT NULL,
  served_by TEXT,
  method TEXT NOT NULL DEFAULT 'manuel'
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_canteen_servings_unique
  ON canteen_servings(student_id, day, meal);
CREATE INDEX IF NOT EXISTS idx_canteen_servings_school ON canteen_servings(school_id, day);
`;

export const CANTEEN_MEALS = [
  { id: 'petit_dejeuner', label: 'Petit-déjeuner' },
  { id: 'dejeuner', label: 'Déjeuner' },
  { id: 'gouter', label: 'Goûter' },
  { id: 'diner', label: 'Dîner' },
];

export const CANTEEN_PLANS = [
  { id: 'jour', label: 'À la journée' },
  { id: 'semaine', label: 'À la semaine' },
  { id: 'mois', label: 'Au mois' },
  { id: 'trimestre', label: 'Au trimestre' },
];
