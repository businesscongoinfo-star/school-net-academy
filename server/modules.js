import { all, get, run, now, uid } from './db.js';
import { HttpError } from './helpers.js';

/**
 * Activation des modules par établissement (feature flags).
 *
 * Trois niveaux, du plus général au plus précis :
 *   1. le plan d'abonnement (`PLANS` de platform.js) détermine les modules
 *      inclus par défaut ;
 *   2. l'établissement peut désactiver un module inclus (`tenant_modules`) ;
 *   3. le super administrateur peut activer un module hors plan pour une école
 *      donnée (geste commercial), ou le couper pour toutes.
 *
 * Règle de sûreté : un module n'est bloqué que s'il est explicitement désactivé
 * pour l'école (`override === false`) ou, lorsque `MODULES_ENFORCE=1`, s'il ne
 * figure pas dans le plan. Par défaut, aucune fonctionnalité existante n'est
 * donc coupée par cette mécanique.
 */

export const MODULES = [
  {
    code: 'communication',
    label: 'Communication multicanale',
    description: 'Notifications in-app, e-mail, SMS, WhatsApp, modèles et accusés de lecture.',
    plans: ['essentiel', 'pro', 'universite'],
  },
  {
    code: 'paiements',
    label: 'Paiements & facturation',
    description: 'Plans de frais, échéanciers, paiements partiels, mobile money, reçus numérotés.',
    plans: ['essentiel', 'pro', 'universite'],
  },
  {
    code: 'presences',
    label: 'Contrôle d’accès & présences',
    description: 'Pointage QR/NFC, RFID, justificatifs, assiduité par élève et par classe.',
    plans: ['essentiel', 'pro', 'universite'],
  },
  {
    code: 'notes',
    label: 'Notes, bulletins & résultats',
    description: 'Barèmes, coefficients, workflow de validation, bulletins PDF, relevés.',
    plans: ['essentiel', 'pro', 'universite'],
  },
  {
    code: 'emploi_du_temps',
    label: 'Emplois du temps & salles',
    description: 'Génération assistée, détection de conflits, remplacements, export iCal.',
    plans: ['essentiel', 'pro', 'universite'],
  },
  {
    code: 'cours_en_ligne',
    label: 'Cours en ligne & évaluations',
    description: 'Chapitres, ressources, devoirs, quiz corrigés automatiquement, certificats.',
    plans: ['pro', 'universite'],
  },
  {
    code: 'universite',
    label: 'Volet universitaire',
    description: 'Facultés, filières, unités d’enseignement, crédits, jurys et délibérations.',
    plans: ['pro', 'universite'],
  },
  {
    code: 'vie_scolaire',
    label: 'Vie scolaire & discipline',
    description: 'Incidents, sanctions, convocations, infirmerie, transport scolaire.',
    plans: ['pro', 'universite'],
  },
  {
    code: 'residences',
    label: 'Résidences & internat',
    description: 'Cités universitaires, chambres, lits, affectation des étudiants et tarifs mensuels.',
    plans: ['essentiel', 'pro', 'universite'],
  },
  {
    code: 'cantine',
    label: 'Cantine & stocks',
    description: 'Inscription aux repas, menus, facturation mensuelle, stock et seuils d’alerte.',
    plans: ['pro', 'universite'],
  },
  {
    code: 'analytique',
    label: 'Analytique & pilotage',
    description: 'Tableaux de bord de direction, rapports, exports, comparaisons de classes.',
    plans: ['essentiel', 'pro', 'universite'],
  },
  {
    code: 'api',
    label: 'API & intégrations',
    description: 'API REST documentée, jetons par école, webhooks, import/export.',
    plans: ['universite'],
  },
  {
    code: 'hors_ligne',
    label: 'Mobile & hors ligne',
    description: 'PWA installable, saisie hors ligne des élèves, des présences et des dossiers publics, synchronisation à la reconnexion.',
    plans: ['pro', 'universite'],
  },
];

export const MODULE_CODES = MODULES.map((module) => module.code);
export const moduleByCode = (code) => MODULES.find((module) => module.code === code) ?? null;

/** Le plan inclut-il ce module ? (un plan inconnu ouvre tout, par prudence) */
export function planIncludes(plan, code) {
  const module = moduleByCode(code);
  if (!module) return false;
  if (!plan) return true;
  return module.plans.includes(plan);
}

function overridesOf(tenantId) {
  if (!tenantId) return new Map();
  const rows = all('SELECT module, enabled FROM tenant_modules WHERE tenant_id = ?', tenantId);
  return new Map(rows.map((row) => [row.module, Number(row.enabled) === 1]));
}

/**
 * État complet des modules pour un établissement.
 * `enabled` = décision effective, `source` = d'où elle vient.
 */
export function modulesForTenant(tenant) {
  const overrides = overridesOf(tenant?.id);
  return MODULES.map((module) => {
    const inPlan = planIncludes(tenant?.plan, module.code);
    const override = overrides.has(module.code) ? overrides.get(module.code) : null;
    const enabled = override === null ? inPlan : override;
    return {
      ...module,
      inPlan,
      override,
      enabled,
      source: override === null ? 'plan' : 'ecole',
    };
  });
}

/** Un module est-il utilisable par cet établissement ? */
export function isModuleEnabled(tenant, code) {
  const module = moduleByCode(code);
  if (!module) return false;
  const override = overridesOf(tenant?.id).get(code);
  if (override !== undefined) return override;
  if (process.env.MODULES_ENFORCE === '1') return planIncludes(tenant?.plan, code);
  return true;
}

/** Enregistre la décision de l'établissement (idempotent). */
export function setModuleOverride(tenantId, code, enabled, userId = null) {
  if (!moduleByCode(code)) throw new HttpError(400, `Module inconnu : ${code}.`);
  const existing = get('SELECT id FROM tenant_modules WHERE tenant_id = ? AND module = ?', tenantId, code);
  const ts = now();
  if (existing) {
    run('UPDATE tenant_modules SET enabled = ?, updated_by = ?, updated_at = ? WHERE id = ?',
      enabled ? 1 : 0, userId, ts, existing.id);
  } else {
    run(
      `INSERT INTO tenant_modules (id, tenant_id, module, enabled, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      uid('tmd'), tenantId, code, enabled ? 1 : 0, userId, ts,
    );
  }
}

/**
 * Middleware : bloque l'accès à un module désactivé pour l'école.
 * À placer après `schoolGate` (req.schoolId disponible).
 */
export function requireModule(code) {
  return (req, res, next) => {
    const tenantId = req.schoolId ?? req.user?.schoolId ?? req.user?.tenantId;
    const tenant = tenantId ? get('SELECT id, plan, status FROM tenants WHERE id = ?', tenantId) : null;
    if (!tenant) return next(); // hors établissement (plateforme) : pas de restriction
    if (isModuleEnabled(tenant, code)) return next();
    const module = moduleByCode(code);
    return res.status(403).json({
      error: `Le module « ${module?.label ?? code} » n'est pas activé pour votre établissement.`,
      code: 'module_inactif',
      module: code,
    });
  };
}
