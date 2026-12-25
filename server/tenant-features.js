import { get, now, run } from './db.js';
import { HttpError } from './helpers.js';

/**
 * Contrôles de services transversaux imposés par la super-administration.
 * Ils sont distincts des modules fonctionnels (ex. cours ou paiements) afin de
 * couper un canal ou un parcours en ligne sans désactiver le reste du service.
 */
export const TENANT_FEATURES = [
  {
    code: 'email',
    label: 'E-mails de l’établissement',
    description: 'Notifications, annonces et invitations envoyées au nom de cet établissement. Les codes et liens de récupération de compte restent autorisés.',
  },
  {
    code: 'sms',
    label: 'SMS de l’établissement',
    description: 'Notifications et liens d’accès envoyés par SMS aux familles et aux membres de l’équipe.',
  },
  {
    code: 'assistant_pedagogique',
    label: 'Assistance pédagogique',
    description: 'Accès au tuteur pédagogique dans les espaces des familles, élèves et équipes.',
  },
  {
    code: 'dictionnaire',
    label: 'Dictionnaire',
    description: 'Recherche de mots dans les espaces des familles, des élèves et des équipes. Fermé tant que la super-administration ne l’autorise pas pour l’établissement.',
    defaultEnabled: false,
  },
  {
    code: 'paiements_famille_en_ligne',
    label: 'Paiement en ligne des frais scolaires',
    description: 'Collecte en ligne des factures scolaires et des frais de dossier payés par les familles.',
  },
  {
    code: 'abonnement_saas_en_ligne',
    label: 'Paiement en ligne de l’abonnement School Net',
    description: 'Checkout Mobile Money ou carte pour régler l’abonnement de l’établissement. Les déclarations de paiement hors ligne restent disponibles.',
  },
];

const FEATURE_BY_CODE = new Map(TENANT_FEATURES.map((feature) => [feature.code, feature]));

export const tenantFeatureByCode = (code) => FEATURE_BY_CODE.get(String(code)) ?? null;

function tenantIdOf(tenantOrId) {
  if (typeof tenantOrId === 'string' || typeof tenantOrId === 'number') return String(tenantOrId);
  return String(tenantOrId?.id ?? tenantOrId?.tenantId ?? tenantOrId?.tenant_id ?? '');
}

/**
 * État effectif d’un contrôle. Une absence de décision explicite conserve le
 * comportement historique : le canal ou le parcours est actif.
 */
export function tenantFeatureEnabled(tenantOrId, code) {
  if (!FEATURE_BY_CODE.has(String(code))) return false;
  const tenantId = tenantIdOf(tenantOrId);
  if (!tenantId) return true;
  const row = get('SELECT enabled FROM tenant_feature_controls WHERE tenant_id = ? AND feature = ?', tenantId, String(code));
  if (!row) return FEATURE_BY_CODE.get(String(code)).defaultEnabled !== false;
  return Number(row.enabled) === 1;
}

export function tenantFeatureControlsForTenant(tenant) {
  const tenantId = tenantIdOf(tenant);
  return TENANT_FEATURES.map((feature) => {
    const row = tenantId
      ? get('SELECT enabled, updated_by, updated_at FROM tenant_feature_controls WHERE tenant_id = ? AND feature = ?', tenantId, feature.code)
      : null;
    const platformOverride = row ? Number(row.enabled) === 1 : null;
    return {
      ...feature,
      enabled: platformOverride ?? feature.defaultEnabled !== false,
      platformOverride,
      source: platformOverride === null ? 'defaut' : 'plateforme',
      updatedBy: row?.updated_by ?? null,
      updatedAt: row?.updated_at ?? null,
    };
  });
}

export function enabledTenantFeatureCodes(tenantOrId) {
  return tenantFeatureControlsForTenant(typeof tenantOrId === 'object'
    ? tenantOrId
    : { id: tenantIdOf(tenantOrId) })
    .filter((feature) => feature.enabled)
    .map((feature) => feature.code);
}

export function setTenantFeatureOverride(tenantId, code, enabled, userId = null) {
  if (!FEATURE_BY_CODE.has(String(code))) throw new HttpError(400, `Contrôle inconnu : ${code}.`);
  run(`INSERT INTO tenant_feature_controls(tenant_id,feature,enabled,updated_by,updated_at)
    VALUES(?,?,?,?,?) ON CONFLICT(tenant_id,feature) DO UPDATE SET
      enabled=excluded.enabled, updated_by=excluded.updated_by, updated_at=excluded.updated_at`,
  String(tenantId), String(code), enabled ? 1 : 0, userId, now());
}

export function resetTenantFeatureOverrides(tenantId) {
  run('DELETE FROM tenant_feature_controls WHERE tenant_id = ?', String(tenantId));
}

/** Middleware serveur pour un parcours métier optionnel. */
export function requireTenantFeature(code) {
  return (req, res, next) => {
    const tenantId = req.user?.tenantId ?? req.user?.schoolId ?? req.user?.tenant_id ?? null;
    if (tenantFeatureEnabled(tenantId, code)) return next();
    const feature = tenantFeatureByCode(code);
    return res.status(403).json({
      error: `La fonction « ${feature?.label ?? code} » est désactivée pour cet établissement.`,
      code: 'fonction_desactivee',
      feature: code,
    });
  };
}
