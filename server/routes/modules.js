import { Router } from 'express';
import { asyncHandler, forbidden, schoolScope } from '../helpers.js';
import { get } from '../db.js';
import { modulesForTenant } from '../modules.js';

/**
 * Modules activés pour l'établissement de l'utilisateur connecté.
 *
 * Le front s'en sert pour masquer les entrées de menu des modules coupés
 * (cantine, API, hors ligne…) sans casser les pages existantes : chaque
 * entrée reste servie si l'école n'a rien désactivé.
 */
const router = Router();

router.get('/', asyncHandler(async (req, res) => {
  const tenantId = req.schoolId ?? req.user.schoolId ?? req.user.tenantId;
  const tenant = tenantId ? get('SELECT * FROM tenants WHERE id = ?', tenantId) : null;
  const modules = modulesForTenant(tenant);
  res.json({
    modules,
    enabled: modules.filter((module) => module.enabled).map((module) => module.code),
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

export default router;
