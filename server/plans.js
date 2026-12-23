/**
 * Offres d'abonnement créées par la super-administration.
 *
 * Les offres standard (essentiel, pro, universite) restent définies dans
 * server/platform.js. Ce module ne sait lire et écrire que les offres ajoutées
 * manuellement : il ne dépend d'aucun autre module métier, afin de pouvoir être
 * importé par platform.js et modules.js sans cycle.
 */
import { all, get } from './db.js';

export const STANDARD_PLAN_IDS = Object.freeze(['essentiel', 'pro', 'universite']);
/** Offres standard qui permettent d'ajouter des établissements (les offres créées ont leur propre réglage). */
export const STANDARD_ADDITION_PLAN_IDS = Object.freeze(['pro', 'universite']);

const parseList = (value) => {
  try {
    const parsed = JSON.parse(value ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string') : [];
  } catch {
    return [];
  }
};

export function customPlanFromRow(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    tagline: row.tagline ?? '',
    priceFcfa: Number(row.price_fcfa),
    period: row.period,
    seats: Number(row.seats),
    trialDays: Number(row.trial_days),
    popular: Number(row.popular) === 1,
    canAddSchools: Number(row.can_add_schools) === 1,
    features: parseList(row.features),
    modules: parseList(row.modules),
    status: row.status,
    custom: true,
    manualOnly: false,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function customPlanById(id) {
  if (!id || STANDARD_PLAN_IDS.includes(id)) return null;
  return customPlanFromRow(get('SELECT * FROM subscription_plans WHERE id = ?', String(id)));
}

export function listCustomPlans({ includeArchived = false } = {}) {
  const rows = includeArchived
    ? all('SELECT * FROM subscription_plans ORDER BY created_at, id')
    : all("SELECT * FROM subscription_plans WHERE status = 'actif' ORDER BY created_at, id");
  return rows.map(customPlanFromRow);
}

/** Modules inclus dans une offre personnalisée, ou null pour une offre standard inconnue ici. */
export function customPlanModules(planId) {
  const plan = customPlanById(planId);
  return plan ? plan.modules : null;
}

/** Slug stable et court (les identifiants de plan sont limités à 20 caractères). */
export function planSlug(name) {
  const base = String(name ?? '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    .slice(0, 14).replace(/-+$/, '') || 'offre';
  return `plan-${base}`.slice(0, 20);
}

/** Identifiant libre : évite les offres standard et les offres déjà créées. */
export function uniquePlanId(name) {
  const root = planSlug(name);
  for (let index = 0; index < 1000; index += 1) {
    const suffix = index === 0 ? '' : `-${index + 1}`;
    const candidate = `${root.slice(0, 20 - suffix.length)}${suffix}`;
    if (STANDARD_PLAN_IDS.includes(candidate)) continue;
    if (!get('SELECT id FROM subscription_plans WHERE id = ?', candidate)) return candidate;
  }
  throw new Error('Identifiant d’offre indisponible.');
}
