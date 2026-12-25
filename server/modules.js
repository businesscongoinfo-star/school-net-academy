import { all, get, run, now, uid } from './db.js';
import { HttpError } from './helpers.js';
import { enabledTenantFeatureCodes } from './tenant-features.js';
import { customPlanModules } from './plans.js';
import { activeAddonModules, offerServiceExtras } from './serviceAddons.js';

/**
 * Activation des modules par établissement (feature flags).
 *
 * Ordre de résolution, du plus prioritaire au plus général :
 *   1. décision de la super-administration (`tenant_module_controls`) ;
 *   2. préférence propre à l'établissement (`tenant_modules`) ;
 *   3. valeur par défaut : plan si MODULES_ENFORCE=1, sinon service ouvert.
 *
 * Les deux premiers niveaux restent séparés : retirer un contrôle plateforme
 * restaure la préférence de l'école au lieu de l'effacer.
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
    code: 'bibliotheque',
    label: 'Bibliothèque & prêts',
    description: 'Catalogue, exemplaires, prêts, retours et retards de restitution.',
    plans: ['pro', 'universite'],
  },
  {
    code: 'boutique_ressources',
    label: 'Boutique de ressources pédagogiques',
    description: 'Vente sécurisée de supports, suivi des achats élèves et crédit du portefeuille de l’établissement.',
    plans: ['essentiel', 'pro', 'universite'],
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

/**
 * Services figés à la souscription (colonne tenants.plan_modules). Une modification
 * ultérieure d'une offre créée ne change donc pas les services des abonnés existants.
 */
export function subscribedModulesOf(tenant) {
  if (!tenant?.plan_modules) return null;
  try {
    const list = JSON.parse(tenant.plan_modules);
    return Array.isArray(list) ? list.filter((code) => typeof code === 'string') : null;
  } catch {
    return null;
  }
}

/** Le module est-il inclus dans l'offre de cet établissement ? */
export function tenantPlanIncludes(tenant, code) {
  if (moduleByCode(code) === null) return false;
  // Complément acheté par l'établissement, non expiré : inclus quel que soit le plan.
  if (activeAddonModules(tenant?.id).includes(code)) return true;
  // Service ajouté à l'offre : inclus pour tous ses abonnés, y compris ceux dont l'instantané est figé.
  if (offerServiceExtras(tenant?.plan).includes(code)) return true;
  const snapshot = subscribedModulesOf(tenant);
  if (snapshot) return snapshot.includes(code);
  return planIncludes(tenant?.plan, code);
}

/** Le plan inclut-il ce module ? (un plan inconnu ouvre tout, par prudence) */
export function planIncludes(plan, code) {
  const module = moduleByCode(code);
  if (!module) return false;
  if (!plan) return true;
  // Une offre créée par la super-administration porte sa propre liste de modules.
  const custom = customPlanModules(plan);
  if (custom) return custom.includes(code);
  return module.plans.includes(plan);
}

function overridesOf(tenantId) {
  if (!tenantId) return new Map();
  const rows = all('SELECT module, enabled FROM tenant_modules WHERE tenant_id = ?', tenantId);
  return new Map(rows.map((row) => [row.module, Number(row.enabled) === 1]));
}

function platformOverridesOf(tenantId) {
  if (!tenantId) return new Map();
  const rows = all('SELECT module, enabled FROM tenant_module_controls WHERE tenant_id = ?', tenantId);
  return new Map(rows.map((row) => [row.module, Number(row.enabled) === 1]));
}

/** Valeur imposée par la plateforme, ou null si l’école reste maîtresse. */
export function platformModuleOverride(tenantId, code) {
  const row = tenantId
    ? get('SELECT enabled FROM tenant_module_controls WHERE tenant_id = ? AND module = ?', tenantId, code)
    : null;
  return row ? Number(row.enabled) === 1 : null;
}

function defaultModuleEnabled(tenant, code) {
  return process.env.MODULES_ENFORCE === '1' ? tenantPlanIncludes(tenant, code) : true;
}

/**
 * État complet des modules pour un établissement.
 * Un contrôle plateforme est prioritaire sur le choix de l'école; sans contrôle,
 * le plan s'applique seulement en mode strict pour préserver le comportement
 * historique des installations qui n'ont pas activé MODULES_ENFORCE.
 */
export function modulesForTenant(tenant) {
  const schoolOverrides = overridesOf(tenant?.id);
  const platformOverrides = platformOverridesOf(tenant?.id);
  const addons = activeAddonModules(tenant?.id);
  const extras = offerServiceExtras(tenant?.plan);
  return MODULES.map((module) => {
    const inPlan = tenantPlanIncludes(tenant, module.code);
    const override = schoolOverrides.has(module.code) ? schoolOverrides.get(module.code) : null;
    const platformOverride = platformOverrides.has(module.code) ? platformOverrides.get(module.code) : null;
    const enabled = platformOverride ?? override ?? defaultModuleEnabled(tenant, module.code);
    const source = platformOverride !== null ? 'plateforme'
      : override !== null ? 'ecole'
        : addons.includes(module.code) ? 'complement'
          : extras.includes(module.code) ? 'offre'
            : process.env.MODULES_ENFORCE === '1' ? 'plan' : 'defaut';
    return {
      ...module,
      inPlan,
      override,
      platformOverride,
      enabled,
      source,
    };
  });
}

/** Services réellement utilisables par un utilisateur dans son établissement. */
export function enabledModuleCodesForUser(user) {
  const tenantId = user?.tenantId ?? user?.schoolId ?? user?.tenant_id ?? null;
  const tenant = tenantId ? get('SELECT * FROM tenants WHERE id = ?', tenantId) : null;
  if (!tenant) return new Set([...MODULE_CODES, ...enabledTenantFeatureCodes(null)]);
  return new Set([
    ...modulesForTenant(tenant).filter((module) => module.enabled).map((module) => module.code),
    ...enabledTenantFeatureCodes(tenant),
  ]);
}

/** Un module est-il utilisable pour cet établissement ? */
export function isModuleEnabled(tenant, code) {
  const module = moduleByCode(code);
  if (!module) return false;
  const platformOverride = platformModuleOverride(tenant?.id, code);
  if (platformOverride !== null) return platformOverride;
  const override = overridesOf(tenant?.id).get(code);
  if (override !== undefined) return override;
  return defaultModuleEnabled(tenant, code);
}

/** Enregistre la préférence de l'établissement (idempotente). */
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

/** Enregistre une décision prioritaire de la super-administration. */
export function setPlatformModuleOverride(tenantId, code, enabled, userId = null) {
  if (!moduleByCode(code)) throw new HttpError(400, `Module inconnu : ${code}.`);
  run(`INSERT INTO tenant_module_controls(tenant_id,module,enabled,updated_by,updated_at)
    VALUES(?,?,?,?,?) ON CONFLICT(tenant_id,module) DO UPDATE SET
      enabled=excluded.enabled, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
  tenantId, code, enabled ? 1 : 0, userId, now());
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
