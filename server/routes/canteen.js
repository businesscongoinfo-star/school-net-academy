import { Router } from 'express';
import { z } from 'zod';
import { all, get, now, run, uid } from '../db.js';
import { asyncHandler, badRequest, conflict, forbidden, notFound, parseBody, schoolScope, schoolIdOf, todayISO } from '../helpers.js';
import { CANTEEN_MEALS, CANTEEN_PLANS } from '../canteen.js';
import { notifyStudent } from '../notify.js';
import { staffCanAccess, userHasStaffPermission } from '../roles.js';

/**
 * Cantine de l'établissement.
 *
 * - menus du jour (un par service) ;
 * - abonnements des élèves (jour, semaine, mois, trimestre) ;
 * - pointage des repas servis, idempotent (un seul repas par élève et par service).
 *
 * Rien n'est supprimé : un abonnement se suspend, un menu se corrige, les repas
 * servis restent dans l'historique pour la comptabilité et les familles.
 */
const router = Router();

// L'API expose uniquement cette page aux rôles visibles dans App.tsx : la
// direction et le personnel dont la fiche de poste ouvre le domaine cantine.
router.use((req, res, next) => {
  const user = req.user;
  const canAccess = user?.role === 'admin'
    || (user?.role === 'staff' && staffCanAccess(user.staffRole, 'canteen'));
  if (!canAccess) {
    return res.status(403).json({ error: "Votre profil n'a pas accès à la cantine.", code: 'ACCES_MODULE_REFUSE' });
  }
  next();
});

function requireCanteenManager(user) {
  if (!userHasStaffPermission(user, 'canteen.manage')) {
    throw forbidden("Votre rôle ne permet pas de gérer les opérations de cantine.");
  }
}

const schoolId = (req) => schoolIdOf(req.user);
const money = (minor) => Math.round(Number(minor) || 0);

router.get('/overview', asyncHandler(async (req, res) => {
  const id = schoolId(req);
  if (!id) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const day = typeof req.query.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.day) ? req.query.day : todayISO();

  const menus = all('SELECT * FROM canteen_menus WHERE school_id = ? AND day = ? ORDER BY meal', id, day);
  const subscribers = all(
    `SELECT c.id, c.student_id AS studentId, c.plan, c.meals_per_week AS mealsPerWeek,
            c.price_minor AS priceMinor, c.start_date AS startDate, c.end_date AS endDate,
            c.status, s.first_name AS firstName, s.last_name AS lastName, s.matricule,
            cl.name AS classe
       FROM canteen_subscriptions c
       JOIN students s ON s.id = c.student_id
       LEFT JOIN classes cl ON cl.id = s.class_id
      WHERE c.school_id = ? AND c.status = 'actif'
      ORDER BY s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`,
    id,
  );
  const servedToday = all(
    `SELECT v.id, v.student_id AS studentId, v.meal, v.served_at AS servedAt, v.price_minor AS priceMinor,
            s.first_name AS firstName, s.last_name AS lastName, s.matricule
       FROM canteen_servings v JOIN students s ON s.id = v.student_id
      WHERE v.school_id = ? AND v.day = ?
      ORDER BY v.served_at DESC`,
    id, day,
  );
  const monthStart = `${day.slice(0, 7)}-01`;
  const revenue = get(
    'SELECT COALESCE(SUM(price_minor), 0) AS total FROM canteen_servings WHERE school_id = ? AND day >= ? AND day <= ?',
    id, monthStart, day,
  );
  const shelf = get(
    'SELECT COUNT(*) AS n FROM canteen_subscriptions WHERE school_id = ? AND status = ?',
    id, 'suspendu',
  );

  res.json({
    day,
    meals: CANTEEN_MEALS,
    plans: CANTEEN_PLANS,
    menus: menus.map((row) => ({
      id: row.id, day: row.day, meal: row.meal, title: row.title, description: row.description,
      priceMinor: row.price_minor, price: money(row.price_minor) / 100, capacity: row.capacity,
    })),
    subscribers: subscribers.map((row) => ({
      ...row, price: money(row.priceMinor) / 100,
      served: servedToday.some((serving) => serving.studentId === row.studentId && serving.meal === 'dejeuner'),
    })),
    servedToday: servedToday.map((row) => ({ ...row, price: money(row.priceMinor) / 100 })),
    stats: {
      subscribers: subscribers.length,
      suspended: shelf?.n ?? 0,
      served: servedToday.length,
      expected: subscribers.length,
      revenue: money(revenue?.total) / 100,
      currency: 'XAF',
    },
  });
}));

/* --------------------------------- Menus --------------------------------- */

const menuSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Date attendue (AAAA-MM-JJ).'),
  meal: z.enum(CANTEEN_MEALS.map((meal) => meal.id)).default('dejeuner'),
  title: z.string().min(2, 'Intitulé du menu requis.').max(160),
  description: z.string().max(600).nullable().optional(),
  price: z.number().min(0).max(1_000_000).default(0),
  capacity: z.number().int().min(0).max(10_000).nullable().optional(),
});

/** Crée ou remplace le menu d'un service : un seul menu par jour et par service. */
router.post('/menus', asyncHandler(async (req, res) => {
  requireCanteenManager(req.user);
  const id = schoolId(req);
  if (!id) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const data = parseBody(menuSchema, req.body);
  const ts = now();
  const existing = get(
    'SELECT id FROM canteen_menus WHERE school_id = ? AND day = ? AND meal = ?',
    id, data.day, data.meal,
  );
  const priceMinor = Math.round(data.price * 100);
  if (existing) {
    run(
      `UPDATE canteen_menus SET title = ?, description = ?, price_minor = ?, capacity = ?, updated_at = ?
        WHERE id = ?`,
      data.title.trim(), data.description?.trim() || null, priceMinor,
      data.capacity ?? null, ts, existing.id,
    );
    return res.json({ id: existing.id, updated: true });
  }
  const menuId = uid('cnt');
  run(
    `INSERT INTO canteen_menus (id, school_id, day, meal, title, description, price_minor, capacity,
                                created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    menuId, id, data.day, data.meal, data.title.trim(), data.description?.trim() || null,
    priceMinor, data.capacity ?? null, req.user.id, ts, ts,
  );
  res.status(201).json({ id: menuId, created: true });
}));

/* ----------------------------- Abonnements ------------------------------- */

const subscriptionSchema = z.object({
  studentId: z.string().min(3),
  plan: z.enum(CANTEEN_PLANS.map((plan) => plan.id)).default('mois'),
  mealsPerWeek: z.number().int().min(1).max(21).default(5),
  price: z.number().min(0).max(1_000_000).default(0),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  note: z.string().max(400).nullable().optional(),
});

router.post('/subscriptions', asyncHandler(async (req, res) => {
  requireCanteenManager(req.user);
  const id = schoolId(req);
  if (!id) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const data = parseBody(subscriptionSchema, req.body);
  const student = get('SELECT id FROM students WHERE id = ? AND school_id = ?', data.studentId, id);
  if (!student) throw notFound('Élève introuvable dans votre établissement.');
  const active = get(
    "SELECT id FROM canteen_subscriptions WHERE school_id = ? AND student_id = ? AND status = 'actif'",
    id, data.studentId,
  );
  if (active) throw conflict('Cet élève a déjà un abonnement cantine actif. Modifiez-le plutôt que d’en créer un second.');

  const ts = now();
  const subId = uid('csu');
  run(
    `INSERT INTO canteen_subscriptions (id, school_id, student_id, plan, meals_per_week, price_minor,
                                        start_date, end_date, status, note, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'actif', ?, ?, ?, ?)`,
    subId, id, data.studentId, data.plan, data.mealsPerWeek, Math.round(data.price * 100),
    data.startDate ?? todayISO(), data.endDate ?? null, data.note?.trim() || null, req.user.id, ts, ts,
  );
  void notifyStudent(data.studentId, {
    kind: 'cantine',
    title: 'Abonnement cantine activé',
    body: `L’abonnement cantine (${data.plan}, ${data.mealsPerWeek} repas/sem.) est désormais actif à compter du ${data.startDate ?? todayISO()}.`,
    sms: `School Net : abonnement cantine (${data.plan}) active pour votre enfant.`,
  });
  res.status(201).json({ id: subId });
}));

/** Change le statut d'un abonnement (actif / suspendu) ou son tarif. */
router.patch('/subscriptions/:id', asyncHandler(async (req, res) => {
  requireCanteenManager(req.user);
  const id = schoolId(req);
  const schema = z.object({
    status: z.enum(['actif', 'suspendu']).optional(),
    price: z.number().min(0).max(1_000_000).optional(),
    mealsPerWeek: z.number().int().min(1).max(21).optional(),
    endDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().optional(),
  });
  const data = parseBody(schema, req.body);
  const row = get('SELECT * FROM canteen_subscriptions WHERE id = ? AND school_id = ?', req.params.id, id ?? '');
  if (!row) throw notFound('Abonnement introuvable.');
  const fields = [];
  const params = [];
  if (data.status) { fields.push('status = ?'); params.push(data.status); }
  if (data.price !== undefined) { fields.push('price_minor = ?'); params.push(Math.round(data.price * 100)); }
  if (data.mealsPerWeek !== undefined) { fields.push('meals_per_week = ?'); params.push(data.mealsPerWeek); }
  if (data.endDate !== undefined) { fields.push('end_date = ?'); params.push(data.endDate); }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now());
  run(`UPDATE canteen_subscriptions SET ${fields.join(', ')} WHERE id = ?`, ...params, row.id);
  if (data.status && data.status !== row.status) {
    const label = data.status === 'suspendu' ? 'suspendu' : 'réactivé';
    void notifyStudent(row.student_id, {
      kind: 'cantine',
      title: `Abonnement cantine ${label}`,
      body: `L’abonnement cantine de votre enfant a été ${label} par l’établissement.`,
      sms: `School Net : abonnement cantine ${label}.`,
    });
  }
  res.json({ ok: true });
}));

/* ------------------------------- Repas servis ---------------------------- */

const servingSchema = z.object({
  studentId: z.string().min(3).optional(),
  matricule: z.string().min(1).optional(),
  cardCode: z.string().min(1).optional(),
  meal: z.enum(CANTEEN_MEALS.map((meal) => meal.id)).default('dejeuner'),
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  method: z.enum(['manuel', 'qr', 'nfc']).default('manuel'),
});

/**
 * Pointe un repas. Idempotent : repasser la carte ne crée pas de doublon et
 * renvoie `alreadyServed: true` (l'élève a déjà été servi aujourd'hui).
 */
router.post('/servings', asyncHandler(async (req, res) => {
  requireCanteenManager(req.user);
  const id = schoolId(req);
  if (!id) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  const data = parseBody(servingSchema, req.body);
  const day = data.day ?? todayISO();

  let student = null;
  if (data.studentId) student = get('SELECT * FROM students WHERE id = ? AND school_id = ?', data.studentId, id);
  else if (data.cardCode) student = get('SELECT * FROM students WHERE card_code = ? AND school_id = ?', data.cardCode, id);
  else if (data.matricule) student = get('SELECT * FROM students WHERE matricule = ? AND school_id = ?', data.matricule, id);
  if (!student) throw notFound('Élève introuvable (vérifiez le matricule ou la carte).');

  const existing = get(
    'SELECT id, served_at AS servedAt FROM canteen_servings WHERE student_id = ? AND day = ? AND meal = ?',
    student.id, day, data.meal,
  );
  if (existing) return res.json({ alreadyServed: true, servedAt: existing.servedAt, studentId: student.id });

  const subscription = get(
    "SELECT * FROM canteen_subscriptions WHERE school_id = ? AND student_id = ? AND status = 'actif'",
    id, student.id,
  );
  const menu = get('SELECT * FROM canteen_menus WHERE school_id = ? AND day = ? AND meal = ?', id, day, data.meal);
  const priceMinor = money(menu?.price_minor ?? subscription?.price_minor ?? 0);

  const servingId = uid('csv');
  run(
    `INSERT INTO canteen_servings (id, school_id, student_id, day, meal, menu_id, price_minor,
                                   served_at, served_by, method)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    servingId, id, student.id, day, data.meal, menu?.id ?? null, priceMinor,
    now(), req.user.id, data.method,
  );
  res.status(201).json({
    id: servingId,
    studentId: student.id,
    student: `${student.first_name} ${student.last_name}`,
    plan: subscription?.plan ?? null,
    price: priceMinor / 100,
    day,
    meal: data.meal,
  });
}));

router.get('/servings', asyncHandler(async (req, res) => {
  const id = schoolId(req);
  const day = typeof req.query.day === 'string' ? req.query.day : todayISO();
  const rows = all(
    `SELECT v.day, v.meal, v.served_at AS servedAt, v.price_minor AS priceMinor,
            s.first_name AS firstName, s.last_name AS lastName, s.matricule
       FROM canteen_servings v JOIN students s ON s.id = v.student_id
      WHERE v.school_id = ? AND v.day = ?
      ORDER BY v.served_at DESC`,
    id ?? '', day,
  );
  res.json({ day, items: rows.map((row) => ({ ...row, price: money(row.priceMinor) / 100 })) });
}));

export default router;
