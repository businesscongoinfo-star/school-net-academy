import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, parseBody, forbidden } from '../helpers.js';
import {
  scopeOf, ministryPublic, schoolsInScope, schoolInScope, unitsInScope, rolesInScope,
  membersInScope, createUnit, updateUnit, linkSchool, unlinkSchool, createRole, updateRole,
  recordControl, controlsFor, documentsFor, inviteMember, updateMember, MINISTRY_CONTROL_STATUSES,
  MINISTRY_PERMISSIONS, dashboard, can,
} from '../ministries.js';

const permissionsSchema = z.array(z.enum(MINISTRY_PERMISSIONS.map((p) => p.key)))
  .max(MINISTRY_PERMISSIONS.length).optional();

/**
 * Portail d'un espace ministère (/api/ministry). Le périmètre est lu en base :
 * espace pays (tout le pays) ou ministère (ses établissements liés seulement).
 * Aucun compte ministère ne touche aux données d'un établissement hors périmètre.
 */
const router = Router();

router.use((req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  const scope = scopeOf(req.user);
  if (!scope) return next(forbidden('Cet espace ministère est indisponible ou votre accès a été suspendu.'));
  req.ministryScope = scope;
  return next();
});

const nameSchema = z.string().trim().min(2, 'Nom trop court.').max(80, 'Nom trop long.');

router.get('/me', asyncHandler(async (req, res) => {
  const scope = req.ministryScope;
  const unit = scope.unitId ? unitsInScope(scope)[0] ?? null : null;
  res.json({
    ministry: ministryPublic(scope.ministry),
    membership: {
      level: scope.isSpace ? 'pays' : 'ministere',
      unitId: scope.unitId,
      unitName: unit?.name ?? null,
      canManageUnits: scope.isSpace && can(scope, 'gerer_ministeres'),
      canLinkSchools: scope.isSpace && can(scope, 'gerer_etablissements'),
      canControl: can(scope, 'controler'),
      canManageRoles: can(scope, 'gerer_roles'),
      canManageMembers: can(scope, 'gerer_membres'),
      permissions: scope.permissions,
    },
    stats: {
      schools: schoolsInScope(scope).length,
      units: unitsInScope(scope).length,
      roles: rolesInScope(scope).length,
      members: membersInScope(scope).length,
    },
  });
}));

router.get('/dashboard', asyncHandler(async (req, res) => {
  res.json(dashboard(req.ministryScope));
}));

router.get('/permissions', asyncHandler(async (req, res) => {
  res.json({ items: MINISTRY_PERMISSIONS });
}));

router.get('/schools', asyncHandler(async (req, res) => {
  res.json({ items: schoolsInScope(req.ministryScope) });
}));

router.get('/schools/:id', asyncHandler(async (req, res) => {
  const scope = req.ministryScope;
  const school = schoolInScope(scope, req.params.id);
  res.json({
    school,
    documents: documentsFor(scope, school.id),
    controls: controlsFor(scope, school.id),
    controlStatuses: MINISTRY_CONTROL_STATUSES,
  });
}));

router.post('/schools/:id/controls', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    status: z.enum(MINISTRY_CONTROL_STATUSES),
    note: z.string().trim().max(500).optional(),
  }), req.body);
  const result = recordControl(req.ministryScope, req.params.id, data, { req });
  res.status(201).json(result);
}));

router.get('/units', asyncHandler(async (req, res) => {
  res.json({ items: unitsInScope(req.ministryScope), canManage: req.ministryScope.isSpace });
}));

router.post('/units', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ name: nameSchema }), req.body);
  res.status(201).json({ unit: createUnit(req.ministryScope, data, { req }) });
}));

router.patch('/units/:id', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    name: nameSchema.optional(),
    status: z.enum(['actif', 'archive']).optional(),
  }), req.body);
  res.json({ unit: updateUnit(req.ministryScope, req.params.id, data, { req }) });
}));

router.post('/units/:id/schools', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ tenantId: z.string().min(3).max(60) }), req.body);
  res.status(201).json(linkSchool(req.ministryScope, req.params.id, data.tenantId, { req }));
}));

router.delete('/units/:id/schools/:tenantId', asyncHandler(async (req, res) => {
  res.json(unlinkSchool(req.ministryScope, req.params.id, req.params.tenantId, { req }));
}));

router.get('/roles', asyncHandler(async (req, res) => {
  res.json({ items: rolesInScope(req.ministryScope) });
}));

router.post('/roles', asyncHandler(async (req, res) => {
  const scope = req.ministryScope;
  const data = parseBody(z.object({
    label: nameSchema,
    scope: z.string().trim().max(200).optional(),
    // Un ministère ne crée un rôle que pour lui-même : l'unité est alors imposée côté serveur.
    unitId: z.string().min(3).max(60).nullable().optional(),
    permissions: permissionsSchema,
  }), req.body);
  res.status(201).json({ role: createRole(scope, { label: data.label, scopeText: data.scope, unitId: data.unitId ?? null, permissions: data.permissions }, { req }) });
}));

router.patch('/roles/:id', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    label: nameSchema.optional(),
    status: z.enum(['actif', 'archive']).optional(),
    permissions: permissionsSchema,
  }), req.body);
  res.json({ role: updateRole(req.ministryScope, req.params.id, data, { req }) });
}));

router.get('/members', asyncHandler(async (req, res) => {
  res.json({ items: membersInScope(req.ministryScope) });
}));

router.post('/members', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    name: nameSchema,
    email: z.string().trim().email('Adresse e-mail invalide.').max(160),
    phone: z.string().trim().max(40).nullable().optional(),
    unitId: z.string().min(3).max(60).nullable().optional(),
    roleId: z.string().min(3).max(60).nullable().optional(),
  }), req.body);
  const result = await inviteMember(req.ministryScope, { ...data, phone: data.phone || null }, { req });
  res.status(201).json(result);
}));

router.patch('/members/:id', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    name: nameSchema.optional(),
    email: z.string().trim().email('Adresse e-mail invalide.').max(160).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    unitId: z.string().min(3).max(60).nullable().optional(),
    roleId: z.string().min(3).max(60).nullable().optional(),
    status: z.enum(['actif', 'suspendu']).optional(),
  }), req.body);
  res.json({ member: updateMember(req.ministryScope, req.params.id, data, { req }) });
}));

export default router;

