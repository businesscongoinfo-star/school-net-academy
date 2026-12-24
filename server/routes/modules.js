import { Router } from 'express';
import { asyncHandler, forbidden, schoolScope } from '../helpers.js';
import { get } from '../db.js';
import { modulesForTenant, platformModuleOverride, setModuleOverride } from '../modules.js';
import { tenantFeatureControlsForTenant } from '../tenant-features.js';

/**
 * Modules activés pour l'établissement de l'utilisateur connecté.
 *
 * Le front s'en sert pour masquer les entrées de menu des services coupés.
 * Les achats déjà confirmés restent accessibles même quand la boutique est fermée.
 */
const router = Router();

router.get('/', asyncHandler(async (req, res) => {
  const tenantId = req.schoolId ?? req.user.schoolId ?? req.user.tenantId;
  const tenant = tenantId ? get('SELECT * FROM tenants WHERE id = ?', tenantId) : null;
  const modules = modulesForTenant(tenant);
  const features = tenantFeatureControlsForTenant(tenant);
  res.json({
    modules,
    features,
    enabled: [
      ...modules.filter((module) => module.enabled).map((module) => module.code),
      ...features.filter((feature) => feature.enabled).map((feature) => feature.code),
    ],
    plan: tenant?.plan ?? null,
    tenant: tenant ? { id: tenant.id, name: tenant.name, kind: tenant.kind } : null,
  });
}));

/** Journal d'audit de l'école — réservé à la direction. */
export const auditRouter = Router();

auditRouter.get('/', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const scope = schoolScope(req.user, 'audit_log');
  const { listAudit } = await import('../audit.js');
  res.json(listAudit({
    scopeSql: scope.sql,
    scopeParams: scope.params,
    search: typeof req.query.search === 'string' ? req.query.search : '',
    action: typeof req.query.action === 'string' ? req.query.action : '',
    entity: typeof req.query.entity === 'string' ? req.query.entity : '',
    from: typeof req.query.from === 'string' ? req.query.from : '',
    to: typeof req.query.to === 'string' ? req.query.to : '',
    limit: req.query.limit,
    offset: req.query.offset,
  }));
}));

/**
 * Préférence locale de l'établissement (`PUT /api/modules/:code`).
 * Réservé à la direction et refusé lorsqu'un contrôle super-administrateur
 * impose déjà l'état de ce service.
 */
router.put('/:code', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden("Seule la direction peut modifier les modules de l'établissement.");
  const tenantId = req.user.tenantId ?? req.user.schoolId ?? null;
  if (!tenantId) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const code = String(req.params.code);
  const platformOverride = platformModuleOverride(tenantId, code);
  if (platformOverride !== null) {
    throw forbidden('Ce service est piloté par la super-administration; contactez le support pour demander un changement.');
  }
  const enabled = req.body?.enabled !== false;
  setModuleOverride(tenantId, code, enabled, req.user.id);
  const tenant = get('SELECT * FROM tenants WHERE id = ?', tenantId);
  const modules = modulesForTenant(tenant);
  res.json({ ok: true, modules, enabled: modules.filter((module) => module.enabled).map((module) => module.code) });
}));

export default router;
