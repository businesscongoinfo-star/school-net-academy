import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, parseBody, forbidden } from '../helpers.js';
import {
  scopeOf, ministryPublic, schoolsInScope, schoolInScope, unitsInScope, rolesInScope,
  membersInScope, createUnit, updateUnit, linkSchool, unlinkSchool, createRole, updateRole,
  recordControl, controlsFor, documentsFor, inviteMember, updateMember, MINISTRY_CONTROL_STATUSES,
  MINISTRY_PERMISSIONS, dashboard, can,
} from '../ministries.js';
import {
  dossierList, dossierDetail, updateDossier, registerEstablishment, distributeArretes, setEstablishmentStatus,
  dossierStudents, dossierTeachers, listNationalExams, createNationalExam, updateNationalExam,
  listCountryAnnouncements, createCountryAnnouncement, updateCountryAnnouncement,
  registerStudent, setStudentStatus, memberCards, issueMemberCard,
} from '../ministryCountry.js';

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

/* ───────────── Espace pays : dossiers des établissements ───────────── */

const tenantIdSchema = z.string().min(3).max(60);
const arreteFields = {
  arreteNumber: z.string().trim().max(60).nullable().optional(),
  arreteDate: z.string().trim().max(10).nullable().optional(),
  arreteAuthority: z.string().trim().max(160).nullable().optional(),
};

router.get('/dossiers', asyncHandler(async (req, res) => {
  res.json({ items: dossierList(req.ministryScope) });
}));

router.post('/dossiers', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    name: z.string().trim().min(2).max(120),
    email: z.string().trim().max(160).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    city: z.string().trim().max(80).nullable().optional(),
    currency: z.string().trim().max(8).nullable().optional(),
    adminName: z.string().trim().min(2).max(80),
    adminEmail: z.string().trim().max(160),
    adminPhone: z.string().trim().max(40).nullable().optional(),
    unitId: z.string().min(3).max(60).nullable().optional(),
    ...arreteFields,
  }), req.body);
  res.status(201).json(await registerEstablishment(req.ministryScope, data, { req }));
}));

router.patch('/dossiers/:id', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    name: z.string().trim().min(2).max(120).optional(),
    email: z.string().trim().max(160).nullable().optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    city: z.string().trim().max(80).nullable().optional(),
    ...arreteFields,
  }), req.body);
  res.json({ school: updateDossier(req.ministryScope, req.params.id, data, { req }) });
}));

router.get('/dossiers/:id', asyncHandler(async (req, res) => {
  res.json({ school: dossierDetail(req.ministryScope, req.params.id) });
}));

router.post('/dossiers/arretes', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    rows: z.array(z.object({
      tenantId: tenantIdSchema,
      arreteNumber: z.string().trim().max(60).nullable().optional(),
      arreteDate: z.string().trim().max(10).nullable().optional(),
      arreteAuthority: z.string().trim().max(160).nullable().optional(),
    })).max(200),
  }), req.body);
  res.json(distributeArretes(req.ministryScope, data.rows, { req }));
}));

router.post('/dossiers/:id/statut', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    status: z.enum(['actif', 'suspendu']),
    reason: z.string().trim().max(300).nullable().optional(),
  }), req.body);
  res.json({ school: setEstablishmentStatus(req.ministryScope, req.params.id, data, { req }) });
}));

router.get('/dossiers/:id/eleves', asyncHandler(async (req, res) => {
  const q = typeof req.query.q === 'string' ? req.query.q.slice(0, 80) : '';
  const status = ['actif', 'suspendu', 'diplome', 'parti'].includes(req.query.status) ? req.query.status : null;
  res.json(dossierStudents(req.ministryScope, req.params.id, { q, status }));
}));

router.get('/dossiers/:id/enseignants', asyncHandler(async (req, res) => {
  res.json(dossierTeachers(req.ministryScope, req.params.id));
}));

/* ───────────── Espace pays : examens nationaux ───────────── */

const examSchema = z.object({
  title: z.string().trim().min(3).max(140).optional(),
  sessionLabel: z.string().trim().min(1).max(80).optional(),
  level: z.string().trim().max(60).nullable().optional(),
  examDate: z.string().trim().max(10).optional(),
  startTime: z.string().trim().max(5).nullable().optional(),
  durationMinutes: z.number().int().nullable().optional(),
  centreIds: z.array(tenantIdSchema).max(500).nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
  status: z.enum(['brouillon', 'publie', 'annule']).optional(),
});

router.get('/examens-nationaux', asyncHandler(async (req, res) => {
  res.json({ items: listNationalExams(req.ministryScope) });
}));

router.post('/examens-nationaux', asyncHandler(async (req, res) => {
  const data = parseBody(examSchema.extend({
    title: z.string().trim().min(3).max(140),
    sessionLabel: z.string().trim().min(1).max(80),
    examDate: z.string().trim().max(10),
  }), req.body);
  res.status(201).json({ exam: createNationalExam(req.ministryScope, data, { req }) });
}));

router.patch('/examens-nationaux/:id', asyncHandler(async (req, res) => {
  const data = parseBody(examSchema, req.body);
  res.json({ exam: updateNationalExam(req.ministryScope, req.params.id, data, { req }) });
}));

/* ───────────── Espace pays : annonces ───────────── */

const announcementSchema = z.object({
  title: z.string().trim().min(3).max(140).optional(),
  body: z.string().trim().min(10).max(4000).optional(),
  status: z.enum(['brouillon', 'publie', 'archive']).optional(),
});

router.get('/annonces', asyncHandler(async (req, res) => {
  res.json({ items: listCountryAnnouncements(req.ministryScope) });
}));

router.post('/annonces', asyncHandler(async (req, res) => {
  const data = parseBody(announcementSchema.extend({
    title: z.string().trim().min(3).max(140),
    body: z.string().trim().min(10).max(4000),
  }), req.body);
  res.status(201).json({ announcement: createCountryAnnouncement(req.ministryScope, data, { req }) });
}));

router.patch('/annonces/:id', asyncHandler(async (req, res) => {
  const data = parseBody(announcementSchema, req.body);
  res.json({ announcement: updateCountryAnnouncement(req.ministryScope, req.params.id, data, { req }) });
}));

/* ───────────── Espace pays : élèves et étudiants ───────────── */

const studentRegistrationSchema = z.object({
  firstName: z.string().trim().min(2).max(60),
  lastName: z.string().trim().min(2).max(60),
  gender: z.enum(['F', 'M']).optional(),
  studentType: z.enum(['eleve', 'etudiant']).optional(),
  birthDate: z.string().trim().max(10).nullable().optional(),
  classId: z.string().max(60).nullable().optional(),
  guardianName: z.string().trim().max(80).nullable().optional(),
  guardianPhone: z.string().trim().max(40).nullable().optional(),
  guardianEmail: z.string().trim().max(160).nullable().optional(),
});

router.post('/dossiers/:id/eleves', asyncHandler(async (req, res) => {
  const data = parseBody(studentRegistrationSchema, req.body);
  res.status(201).json(await registerStudent(req.ministryScope, req.params.id, data, { req }));
}));

router.patch('/eleves/:id/statut', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    status: z.enum(['actif', 'suspendu', 'diplome', 'parti']),
    reason: z.string().trim().max(300).nullable().optional(),
  }), req.body);
  res.json({ student: setStudentStatus(req.ministryScope, req.params.id, data, { req }) });
}));

/* ───────────── Espace pays : cartes des membres du ministère ───────────── */

router.get('/cartes-membres', asyncHandler(async (req, res) => {
  res.json({ items: memberCards(req.ministryScope) });
}));

router.post('/cartes-membres/:userId/emettre', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ reissue: z.boolean().optional() }).default({}), req.body ?? {});
  res.status(201).json({ card: issueMemberCard(req.ministryScope, req.params.userId, { reissue: Boolean(data.reissue) }, { req }) });
}));

export default router;
