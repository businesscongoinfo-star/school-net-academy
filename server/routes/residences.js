import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import {
  parseBody, asyncHandler, forbidden, notFound, badRequest, schoolIdOf,
} from '../helpers.js';
import { recordAudit } from '../audit.js';
import { notifyStudent } from '../notify.js';
import { userHasStaffPermission } from '../roles.js';

/**
 * Résidences étudiantes, internats et chambres.
 *
 * - `residences` : un bâtiment (cité universitaire, internat, maison…) ;
 * - `residence_rooms` : les chambres, avec une capacité de lits ;
 * - `residence_assignments` : l'affectation d'un élève à une chambre, avec la
 *   date d'entrée, la date de sortie et le tarif mensuel appliqué.
 *
 * Les lits sont calculés à partir de la capacité des chambres ; l'occupation
 * réelle à partir des affectations actives. Un élève ne peut avoir qu'une
 * affectation active à la fois.
 */
const router = Router();

function residencePermissions(user) {
  const canManage = userHasStaffPermission(user, 'residences.manage');
  const canManageFees = userHasStaffPermission(user, 'residences.finance_manage')
    || userHasStaffPermission(user, 'finance.manage');
  const canViewFinance = canManageFees || userHasStaffPermission(user, 'residences.finance_view');
  return { canManage, canManageFees, canViewFinance };
}

function requireResidenceManager(user) {
  if (!residencePermissions(user).canManage) {
    throw forbidden('Votre rôle ne permet pas de gérer les résidences.');
  }
}

function requireResidenceFeePermission(user, body, fields = ['monthlyFee']) {
  if (!residencePermissions(user).canManageFees && fields.some((field) => Object.hasOwn(body ?? {}, field))) {
    throw forbidden('Votre rôle ne permet pas de consulter ou modifier les tarifs des résidences.');
  }
}

const bool = (value) => (typeof value === 'boolean' ? Number(value) : value);

const residenceSchema = z.object({
  name: z.string().trim().min(2, ' Nom requis.').max(80),
  kind: z.enum(['residence', 'internat', 'chambre', 'appartement']).default('residence'),
  gender: z.enum(['mixte', 'filles', 'garcons']).default('mixte'),
  address: z.string().max(160).nullable().optional(),
  city: z.string().max(60).nullable().optional(),
  monthlyFee: z.coerce.number().int().min(0).max(100_000_000).default(0),
  currency: z.string().max(8).default('FCFA'),
  managerName: z.string().max(80).nullable().optional(),
  managerPhone: z.string().max(40).nullable().optional(),
  note: z.string().max(400).nullable().optional(),
  active: z.boolean().optional(),
});

const roomSchema = z.object({
  name: z.string().trim().min(1, 'Nom de chambre requis.').max(60),
  floor: z.string().max(30).nullable().optional(),
  capacity: z.coerce.number().int().min(1, 'Au moins un lit.').max(20).default(1),
  monthlyFee: z.coerce.number().int().min(0).max(100_000_000).nullable().optional(),
  status: z.enum(['libre', 'occupee', 'travaux']).default('libre'),
  note: z.string().max(400).nullable().optional(),
});

const assignmentSchema = z.object({
  roomId: z.string().min(1, 'Chambre requise.'),
  studentId: z.string().min(1, 'Élève requis.'),
  checkIn: z.string().max(30).optional(),
  monthlyFee: z.coerce.number().int().min(0).max(100_000_000).nullable().optional(),
  note: z.string().max(400).nullable().optional(),
});

const residenceOut = (item, stats = null, { canViewFinance = false } = {}) => {
  const result = {
    id: item.id,
    name: item.name,
    kind: item.kind,
    gender: item.gender,
    address: item.address,
    city: item.city,
    monthlyFee: canViewFinance ? item.monthly_fee ?? null : null,
    currency: item.currency,
    managerName: item.manager_name,
    managerPhone: item.manager_phone,
    note: item.note,
    active: Boolean(item.active),
    createdAt: item.created_at,
  };
  if (stats) {
    Object.assign(result, stats);
    if (Object.hasOwn(stats, 'monthlyRevenue') && !canViewFinance) result.monthlyRevenue = null;
    if (Array.isArray(stats.residents)) {
      result.residents = stats.residents.map((resident) => ({
        ...resident, monthlyFee: canViewFinance ? resident.monthlyFee ?? null : null,
      }));
    }
  }
  return result;
};

function roomOut(room, { canViewFinance = false } = {}, stats = {}) {
  return {
    id: room.id,
    name: room.name,
    floor: room.floor,
    capacity: room.capacity,
    monthlyFee: canViewFinance ? room.monthly_fee ?? null : null,
    status: room.status,
    note: room.note,
    ...stats,
  };
}

function assignmentOut(assignment, { canViewFinance = false } = {}) {
  return {
    id: assignment.id,
    residenceId: assignment.residence_id,
    roomId: assignment.room_id,
    studentId: assignment.student_id,
    checkIn: assignment.check_in,
    checkOut: assignment.check_out,
    status: assignment.status,
    monthlyFee: canViewFinance ? assignment.monthly_fee ?? null : null,
    note: assignment.note,
  };
}

/** Liste des résidences avec occupation et revenu locatif attendu. */
router.get('/', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const schoolId = schoolIdOf(req.user);
  const permissions = residencePermissions(req.user);
  const residences = all(
    'SELECT * FROM residences WHERE school_id = ? ORDER BY active DESC, name COLLATE NOCASE',
    schoolId,
  );
  const rooms = all('SELECT * FROM residence_rooms WHERE school_id = ?', schoolId);
  const assignments = all(
    `SELECT a.*, s.first_name AS firstName, s.last_name AS lastName, s.matricule,
            r.name AS roomName, c.name AS className
       FROM residence_assignments a
       JOIN students s ON s.id = a.student_id AND s.school_id = a.school_id
       LEFT JOIN residence_rooms r ON r.id = a.room_id AND r.school_id = a.school_id
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE a.school_id = ? AND a.status = 'actif'
      ORDER BY s.last_name COLLATE NOCASE`,
    schoolId,
  );

  const items = residences.map((residence) => {
    const ownRooms = rooms.filter((room) => room.residence_id === residence.id && room.status !== 'travaux');
    const ownAssignments = assignments.filter((entry) => entry.residence_id === residence.id);
    const beds = ownRooms.reduce((sum, room) => sum + Number(room.capacity || 0), 0);
    const revenue = permissions.canViewFinance ? ownAssignments.reduce(
      (sum, entry) => sum + Number(entry.monthly_fee ?? rooms.find((room) => room.id === entry.room_id)?.monthly_fee ?? residence.monthly_fee ?? 0),
      0,
    ) : null;
    return residenceOut(residence, {
      rooms: ownRooms.length,
      beds,
      occupied: ownAssignments.length,
      freeBeds: Math.max(0, beds - ownAssignments.length),
      occupancyRate: beds ? Math.round((ownAssignments.length / beds) * 100) : 0,
      monthlyRevenue: revenue,
      residents: ownAssignments.map((entry) => ({
        id: entry.id, studentId: entry.student_id, studentName: `${entry.firstName} ${entry.lastName}`,
        matricule: entry.matricule, className: entry.className, roomId: entry.room_id,
        roomName: entry.roomName, checkIn: entry.check_in, monthlyFee: entry.monthly_fee, note: entry.note,
      })),
    }, permissions);
  });

  const totalBeds = items.reduce((sum, item) => sum + item.beds, 0);
  const totalOccupied = items.reduce((sum, item) => sum + item.occupied, 0);
  const housed = new Set(assignments.map((entry) => entry.student_id));
  const students = all(
    "SELECT COUNT(*) AS total FROM students WHERE school_id = ? AND status = 'actif'",
    schoolId,
  )[0]?.total ?? 0;

  res.json({
    items,
    canManage: permissions.canManage,
    canViewFinance: permissions.canViewFinance,
    canManageFees: permissions.canManageFees,
    stats: {
      residences: items.filter((item) => item.active).length,
      beds: totalBeds,
      occupied: totalOccupied,
      freeBeds: Math.max(0, totalBeds - totalOccupied),
      occupancyRate: totalBeds ? Math.round((totalOccupied / totalBeds) * 100) : 0,
      monthlyRevenue: permissions.canViewFinance
        ? items.reduce((sum, item) => sum + (item.monthlyRevenue ?? 0), 0)
        : null,
      housedStudents: housed.size,
      waitingStudents: Math.max(0, Number(students) - housed.size),
      students: Number(students),
    },
    kinds: [
      { id: 'residence', label: 'Résidence universitaire' },
      { id: 'internat', label: 'Internat' },
      { id: 'chambre', label: 'Chambre meublée' },
      { id: 'appartement', label: 'Appartement' },
    ],
  });
}));

router.post('/', asyncHandler(async (req, res) => {
  requireResidenceManager(req.user);
  requireResidenceFeePermission(req.user, req.body, ['monthlyFee', 'currency']);
  const permissions = residencePermissions(req.user);
  const data = parseBody(residenceSchema, req.body);
  const id = uid('res');
  const ts = now();
  run(
    `INSERT INTO residences (id, school_id, name, kind, gender, address, city, monthly_fee, currency,
       manager_name, manager_phone, note, active, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
    id, schoolIdOf(req.user), data.name, data.kind, data.gender, data.address ?? null, data.city ?? null,
    data.monthlyFee, data.currency, data.managerName ?? null, data.managerPhone ?? null, data.note ?? null, ts, ts,
  );
  recordAudit({
    req, action: 'residence.creee', entity: 'residence', entityId: id,
    after: { nom: data.name, type: data.kind, tarif: data.monthlyFee },
  });
  const created = get('SELECT * FROM residences WHERE id = ? AND school_id = ?', id, schoolIdOf(req.user));
  res.status(201).json({ residence: residenceOut(created, null, permissions) });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  requireResidenceManager(req.user);
  requireResidenceFeePermission(req.user, req.body, ['monthlyFee', 'currency']);
  const permissions = residencePermissions(req.user);
  const schoolId = schoolIdOf(req.user);
  const existing = get('SELECT * FROM residences WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!existing) throw notFound('Résidence introuvable.');
  const data = parseBody(residenceSchema.partial(), req.body);
  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries({
    name: 'name', kind: 'kind', gender: 'gender', address: 'address', city: 'city',
    monthlyFee: 'monthly_fee', currency: 'currency', managerName: 'manager_name',
    managerPhone: 'manager_phone', note: 'note', active: 'active',
  })) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      params.push(bool(data[key]) ?? null);
    }
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  params.push(schoolId);
  run(`UPDATE residences SET ${fields.join(', ')} WHERE id = ? AND school_id = ?`, ...params);
  const updated = get('SELECT * FROM residences WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  recordAudit({
    req, action: 'residence.modifiee', entity: 'residence', entityId: req.params.id,
    before: { nom: existing.name, tarif: existing.monthly_fee, actif: existing.active },
    after: { nom: updated.name, tarif: updated.monthly_fee, actif: updated.active },
  });
  res.json({ residence: residenceOut(updated, null, permissions) });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  requireResidenceManager(req.user);
  const schoolId = schoolIdOf(req.user);
  const existing = get('SELECT * FROM residences WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!existing) throw notFound('Résidence introuvable.');
  const active = get(
    "SELECT COUNT(*) AS total FROM residence_assignments WHERE residence_id = ? AND school_id = ? AND status = 'actif'",
    req.params.id, schoolId,
  );
  if (Number(active?.total ?? 0) > 0) {
    throw badRequest('Des élèves habitent encore cette résidence : libérez les chambres avant de la supprimer.');
  }
  run('DELETE FROM residence_rooms WHERE residence_id = ? AND school_id = ?', req.params.id, schoolId);
  run('DELETE FROM residence_assignments WHERE residence_id = ? AND school_id = ?', req.params.id, schoolId);
  run('DELETE FROM residences WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  recordAudit({ req, action: 'residence.supprimee', entity: 'residence', entityId: req.params.id, before: { nom: existing.name } });
  res.json({ ok: true });
}));

/** Détail : la résidence, ses chambres et leurs occupants. */
router.get('/:id', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const schoolId = schoolIdOf(req.user);
  const permissions = residencePermissions(req.user);
  const residence = get('SELECT * FROM residences WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!residence) throw notFound('Résidence introuvable.');

  const rooms = all(
    'SELECT * FROM residence_rooms WHERE residence_id = ? AND school_id = ? ORDER BY name COLLATE NOCASE',
    residence.id, schoolId,
  );
  const assignments = all(
    `SELECT a.*, s.first_name AS firstName, s.last_name AS lastName, s.matricule, c.name AS className
       FROM residence_assignments a
       JOIN students s ON s.id = a.student_id AND s.school_id = a.school_id
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE a.residence_id = ? AND a.school_id = ? AND a.status = 'actif'
      ORDER BY s.last_name COLLATE NOCASE`,
    residence.id, schoolId,
  );

  const items = rooms.map((room) => {
    const occupants = assignments.filter((entry) => entry.room_id === room.id).map((entry) => ({
      id: entry.id, studentId: entry.student_id, studentName: `${entry.firstName} ${entry.lastName}`,
      matricule: entry.matricule, className: entry.className, checkIn: entry.check_in,
      monthlyFee: permissions.canViewFinance
        ? entry.monthly_fee ?? room.monthly_fee ?? residence.monthly_fee
        : null,
      note: entry.note,
    }));
    return {
      id: room.id, name: room.name, floor: room.floor, capacity: room.capacity,
      monthlyFee: permissions.canViewFinance
        ? room.monthly_fee ?? residence.monthly_fee
        : null,
      status: room.status, note: room.note,
      occupied: occupants.length, free: Math.max(0, Number(room.capacity) - occupants.length),
      occupants,
    };
  });

  const beds = items.filter((room) => room.status !== 'travaux').reduce((sum, room) => sum + room.capacity, 0);

  res.json({
    residence: residenceOut(residence, {
      rooms: items.length, beds, occupied: assignments.length,
      freeBeds: Math.max(0, beds - assignments.length),
      occupancyRate: beds ? Math.round((assignments.length / beds) * 100) : 0,
    }, permissions),
    canManage: permissions.canManage,
    canViewFinance: permissions.canViewFinance,
    canManageFees: permissions.canManageFees,
    rooms: items,
  });
}));

router.post('/:id/rooms', asyncHandler(async (req, res) => {
  requireResidenceManager(req.user);
  requireResidenceFeePermission(req.user, req.body);
  const permissions = residencePermissions(req.user);
  const schoolId = schoolIdOf(req.user);
  const residence = get('SELECT * FROM residences WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!residence) throw notFound('Résidence introuvable.');
  const data = parseBody(roomSchema, req.body);
  const duplicate = get(
    'SELECT id FROM residence_rooms WHERE residence_id = ? AND school_id = ? AND lower(name) = lower(?)',
    residence.id, schoolId, data.name,
  );
  if (duplicate) throw badRequest('Une chambre porte déjà ce nom dans cette résidence.');
  const id = uid('rom');
  const ts = now();
  run(
    `INSERT INTO residence_rooms (id, residence_id, school_id, name, floor, capacity, monthly_fee, status, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, residence.id, schoolId, data.name, data.floor ?? null, data.capacity,
    data.monthlyFee ?? null, data.status, data.note ?? null, ts, ts,
  );
  recordAudit({
    req, action: 'chambre.creee', entity: 'residence_room', entityId: id,
    after: { residence: residence.name, chambre: data.name, lits: data.capacity },
  });
  const created = get('SELECT * FROM residence_rooms WHERE id = ? AND school_id = ?', id, schoolId);
  res.status(201).json({ room: roomOut(created, permissions) });
}));

/** Modification d'une chambre (y compris réduction de capacité contrôlée). */
router.patch('/rooms/:roomId', asyncHandler(async (req, res) => {
  requireResidenceManager(req.user);
  requireResidenceFeePermission(req.user, req.body);
  const permissions = residencePermissions(req.user);
  const schoolId = schoolIdOf(req.user);
  const existing = get('SELECT * FROM residence_rooms WHERE id = ? AND school_id = ?', req.params.roomId, schoolId);
  if (!existing) throw notFound('Chambre introuvable.');
  const data = parseBody(roomSchema.partial(), req.body);
  if (data.capacity !== undefined) {
    const occupied = get(
      "SELECT COUNT(*) AS total FROM residence_assignments WHERE room_id = ? AND school_id = ? AND status = 'actif'",
      existing.id, schoolId,
    );
    if (Number(occupied?.total ?? 0) > Number(data.capacity)) {
      throw badRequest(`Cette chambre accueille ${occupied.total} élève(s) : la capacité ne peut pas descendre en dessous.`);
    }
  }
  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries({
    name: 'name', floor: 'floor', capacity: 'capacity', monthlyFee: 'monthly_fee', status: 'status', note: 'note',
  })) {
    if (data[key] !== undefined) {
      fields.push(`${column} = ?`);
      params.push(data[key] ?? null);
    }
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), existing.id, schoolId);
  run(`UPDATE residence_rooms SET ${fields.join(', ')} WHERE id = ? AND school_id = ?`, ...params);
  const updated = get('SELECT * FROM residence_rooms WHERE id = ? AND school_id = ?', existing.id, schoolId);
  res.json({ room: roomOut(updated, permissions) });
}));

router.delete('/rooms/:roomId', asyncHandler(async (req, res) => {
  requireResidenceManager(req.user);
  const schoolId = schoolIdOf(req.user);
  const existing = get('SELECT * FROM residence_rooms WHERE id = ? AND school_id = ?', req.params.roomId, schoolId);
  if (!existing) throw notFound('Chambre introuvable.');
  const occupied = get(
    "SELECT COUNT(*) AS total FROM residence_assignments WHERE room_id = ? AND school_id = ? AND status = 'actif'",
    existing.id, schoolId,
  );
  if (Number(occupied?.total ?? 0) > 0) throw badRequest('Cette chambre est occupée : libérez-la avant de la supprimer.');
  run('DELETE FROM residence_assignments WHERE room_id = ? AND school_id = ?', existing.id, schoolId);
  run('DELETE FROM residence_rooms WHERE id = ? AND school_id = ?', existing.id, schoolId);
  recordAudit({ req, action: 'chambre.supprimee', entity: 'residence_room', entityId: existing.id, before: { chambre: existing.name } });
  res.json({ ok: true });
}));

/** Affectation d'un élève à une chambre (contrôles de capacité et de doublon). */
router.post('/:id/assignments', asyncHandler(async (req, res) => {
  requireResidenceManager(req.user);
  requireResidenceFeePermission(req.user, req.body);
  const permissions = residencePermissions(req.user);
  const schoolId = schoolIdOf(req.user);
  const residence = get('SELECT * FROM residences WHERE id = ? AND school_id = ?', req.params.id, schoolId);
  if (!residence) throw notFound('Résidence introuvable.');
  const data = parseBody(assignmentSchema, req.body);
  const room = get(
    'SELECT * FROM residence_rooms WHERE id = ? AND residence_id = ? AND school_id = ?',
    data.roomId, residence.id, schoolId,
  );
  if (!room) throw badRequest('Chambre introuvable dans cette résidence.');
  const student = get('SELECT * FROM students WHERE id = ? AND school_id = ?', data.studentId, schoolId);
  if (!student) throw badRequest('Élève introuvable.');

  const already = get(
    "SELECT id FROM residence_assignments WHERE student_id = ? AND school_id = ? AND status = 'actif'",
    student.id, schoolId,
  );
  if (already) throw badRequest('Cet élève est déjà hébergé : libérez sa chambre actuelle avant de le réaffecter.');

  const occupied = get(
    "SELECT COUNT(*) AS total FROM residence_assignments WHERE room_id = ? AND school_id = ? AND status = 'actif'",
    room.id, schoolId,
  );
  if (Number(occupied?.total ?? 0) >= Number(room.capacity)) {
    throw badRequest(`${room.name} est complète (${room.capacity} lit(s)).`);
  }
  if (residence.gender !== 'mixte') {
    const expected = residence.gender === 'filles' ? 'F' : 'M';
    if (student.gender && student.gender !== expected) {
      throw badRequest(`Cette résidence est réservée aux ${residence.gender === 'filles' ? 'filles' : 'garçons'}.`);
    }
  }

  const id = uid('rga');
  const ts = now();
  run(
    `INSERT INTO residence_assignments (id, residence_id, room_id, student_id, school_id, check_in, check_out,
       status, monthly_fee, note, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, NULL, 'actif', ?, ?, ?, ?)`,
    id, residence.id, room.id, student.id, schoolId,
    data.checkIn || now().slice(0, 10), data.monthlyFee ?? room.monthly_fee ?? residence.monthly_fee ?? 0,
    data.note ?? null, ts, ts,
  );
  recordAudit({
    req, action: 'hebergement.affecte', entity: 'residence_assignment', entityId: id,
    after: { residence: residence.name, chambre: room.name, eleve: `${student.first_name} ${student.last_name}`, tarif: data.monthlyFee ?? null },
  });
  void notifyStudent(student.id, {
    kind: 'residence',
    title: `Hébergement attribué : ${residence.name}`,
    body: `${student.first_name} ${student.last_name} a été affecté(e) à la chambre ${room.name} (${residence.name}) à compter du ${data.checkIn || now().slice(0, 10)}.`,
    sms: `School Net : chambre ${room.name} (${residence.name}) attribuee a ${student.first_name}.`,
  });
  const created = get('SELECT * FROM residence_assignments WHERE id = ? AND school_id = ?', id, schoolId);
  res.status(201).json({ assignment: assignmentOut(created, permissions) });
}));

/** Libération d'un lit (sortie ou changement de chambre). */
router.post('/assignments/:assignmentId/checkout', asyncHandler(async (req, res) => {
  requireResidenceManager(req.user);
  const schoolId = schoolIdOf(req.user);
  const existing = get(
    'SELECT * FROM residence_assignments WHERE id = ? AND school_id = ?',
    req.params.assignmentId, schoolId,
  );
  if (!existing) throw notFound('Affectation introuvable.');
  if (existing.status !== 'actif') throw badRequest('Cet hébergement est déjà terminé.');
  const date = typeof req.body?.date === 'string' && req.body.date ? req.body.date : now().slice(0, 10);
  run(
    "UPDATE residence_assignments SET status = 'sorti', check_out = ?, updated_at = ? WHERE id = ? AND school_id = ?",
    date, now(), existing.id, schoolId,
  );
  recordAudit({
    req, action: 'hebergement.libere', entity: 'residence_assignment', entityId: existing.id,
    before: { eleve: existing.student_id, chambre: existing.room_id, entree: existing.check_in },
    after: { sortie: date },
  });
  void notifyStudent(existing.student_id, {
    kind: 'residence',
    title: 'Fin d’hébergement enregistrée',
    body: `La libération de la chambre d’internat/résidence a été enregistrée en date du ${date}.`,
    sms: `School Net : fin d'hebergement enregistree le ${date}.`,
  });
  res.json({ ok: true, date });
}));

/**
 * Élèves sans hébergement (candidats à une affectation), avec recherche.
 * Sert au sélecteur d'affectation ; la pagination évite de charger 400 élèves.
 */
router.get('/students/unhoused', asyncHandler(async (req, res) => {
  if (req.user.role === 'parent') throw forbidden();
  const schoolId = schoolIdOf(req.user);
  const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
  const params = [schoolId];
  let filter = '';
  if (search) {
    filter = " AND (s.first_name LIKE ? OR s.last_name LIKE ? OR s.matricule LIKE ?)";
    params.push(`%${search}%`, `%${search}%`, `%${search}%`);
  }
  const items = all(
    `SELECT s.id, s.first_name || ' ' || s.last_name AS name, s.matricule, s.gender, c.name AS className
       FROM students s LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE s.school_id = ? AND s.status = 'actif'
        AND s.id NOT IN (SELECT student_id FROM residence_assignments WHERE school_id = s.school_id AND status = 'actif')
        ${filter}
      ORDER BY s.last_name COLLATE NOCASE LIMIT 40`,
    ...params,
  );
  res.json({ items });
}));

export default router;
