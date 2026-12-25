import { Router } from 'express';
import { z } from 'zod';
import { all, get, now, run, uid } from '../db.js';
import { asyncHandler, badRequest, conflict, forbidden, notFound, parseBody } from '../helpers.js';
import { requirePlatform, tenantOf } from '../platform.js';
import {
  brazzavilleToday, calendarSchema, effectiveCalendar, fetchPublicHolidays, holidaysFor, isIsoDate,
  parseHolidayCsv, termOn, yearBounds,
} from '../calendar.js';

/** Espace de l'établissement : lecture pour l'équipe et les familles, réglages pour l'administrateur. */
export const calendarRouter = Router();
/** Calendrier de pays : réservé à la super-administration (owner). Monté avec requireAuth seulement. */
export const calendarCountryRouter = Router();

const READ_ROLES = ['admin', 'teacher', 'parent', 'staff'];

function schoolOf(user) {
  if (!READ_ROLES.includes(user?.role)) throw forbidden();
  const tenant = tenantOf(user);
  if (!tenant) throw forbidden("Votre compte n'est rattaché à aucun établissement.");
  return get('SELECT id, country_code AS countryCode FROM tenants WHERE id = ?', tenant.id);
}

function adminSchool(user) {
  if (user?.role !== 'admin') throw forbidden('Seul l’administrateur de l’établissement peut modifier le calendrier.');
  return schoolOf(user);
}

const COUNTRY_CODE = /^[A-Z]{2}$/;
const cleanCountry = (value) => {
  const code = String(value ?? '').trim().toUpperCase();
  if (!COUNTRY_CODE.test(code)) throw badRequest('Code pays invalide (deux lettres, ex. CG).');
  return code;
};

const holidayInput = z.object({
  date: z.string().refine(isIsoDate, 'Date invalide (AAAA-MM-JJ).'),
  label: z.string().trim().min(2, 'Libellé trop court.').max(120),
}).strict();

const csvInput = z.object({ csv: z.string().min(3).max(60_000) }).strict();

function holidayRange(query) {
  const from = isIsoDate(query.from) ? query.from : brazzavilleToday();
  const to = isIsoDate(query.to) ? query.to : new Date(Date.parse(from) + 365 * 86_400_000).toISOString().slice(0, 10);
  if (from > to) throw badRequest('Période invalide.');
  return { from, to };
}

function upsertSchoolCalendar(tenantId, data) {
  run(`INSERT INTO school_calendars (school_id, kind, start_month, start_day, periods, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(school_id) DO UPDATE SET kind = excluded.kind, start_month = excluded.start_month,
      start_day = excluded.start_day, periods = excluded.periods, updated_at = excluded.updated_at`,
  tenantId, data.kind, data.startMonth, data.startDay, data.periods, now());
}

function importHolidays(scopeKey, rows, source) {
  let added = 0;
  let skipped = 0;
  for (const row of rows) {
    const result = run(`INSERT OR IGNORE INTO public_holidays (id, scope_key, date, label, source, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, uid('hol'), scopeKey, row.date, row.label, source, now());
    if (result.changes) added += 1; else skipped += 1;
  }
  return { added, skipped };
}

function calendarView(tenant, today = brazzavilleToday()) {
  const calendar = effectiveCalendar(tenant.id, tenant.countryCode);
  const term = termOn(today, calendar);
  return {
    today,
    calendar,
    year: term.year,
    term,
    holidays: holidaysFor(tenant.id, tenant.countryCode, today, yearBounds(term.startYear, calendar).end),
  };
}

calendarRouter.get('/current', asyncHandler(async (req, res) => {
  const tenant = schoolOf(req.user);
  res.json({ ...calendarView(tenant), countryCode: tenant.countryCode, canEdit: req.user.role === 'admin' });
}));

calendarRouter.get('/holidays', asyncHandler(async (req, res) => {
  const tenant = schoolOf(req.user);
  const { from, to } = holidayRange(req.query);
  res.json({ holidays: holidaysFor(tenant.id, tenant.countryCode, from, to) });
}));

calendarRouter.put('/settings', asyncHandler(async (req, res) => {
  const tenant = adminSchool(req.user);
  const data = parseBody(calendarSchema, req.body);
  upsertSchoolCalendar(tenant.id, data);
  res.json(calendarView(tenant));
}));

calendarRouter.delete('/settings', asyncHandler(async (req, res) => {
  const tenant = adminSchool(req.user);
  run('DELETE FROM school_calendars WHERE school_id = ?', tenant.id);
  res.json(calendarView(tenant));
}));

calendarRouter.post('/holidays', asyncHandler(async (req, res) => {
  const tenant = adminSchool(req.user);
  const data = parseBody(holidayInput, req.body);
  const scopeKey = `school:${tenant.id}`;
  if (get('SELECT id FROM public_holidays WHERE scope_key = ? AND date = ?', scopeKey, data.date)) {
    throw conflict('Ce jour est déjà enregistré.');
  }
  run(`INSERT INTO public_holidays (id, scope_key, date, label, source, created_at) VALUES (?, ?, ?, ?, 'manual', ?)`,
    uid('hol'), scopeKey, data.date, data.label, now());
  res.status(201).json({ holidays: holidaysFor(tenant.id, tenant.countryCode, data.date, data.date) });
}));

calendarRouter.delete('/holidays/:id', asyncHandler(async (req, res) => {
  const tenant = adminSchool(req.user);
  const row = get('SELECT id FROM public_holidays WHERE id = ? AND scope_key = ?', req.params.id, `school:${tenant.id}`);
  if (!row) throw notFound('Jour férié introuvable.');
  run('DELETE FROM public_holidays WHERE id = ?', row.id);
  res.json({ ok: true, id: row.id });
}));

calendarRouter.post('/holidays/csv', asyncHandler(async (req, res) => {
  const tenant = adminSchool(req.user);
  const data = parseBody(csvInput, req.body);
  const parsed = parseHolidayCsv(data.csv);
  if (!parsed.rows.length) {
    const lines = parsed.errors.slice(0, 10).join(', ');
    throw badRequest(lines ? `Lignes invalides : ${lines}.` : 'Aucune ligne valide dans le fichier.');
  }
  const result = importHolidays(`school:${tenant.id}`, parsed.rows, 'csv');
  res.json({ ...result, errorLines: parsed.errors.slice(0, 20) });
}));

calendarRouter.post('/holidays/sync', asyncHandler(async (req, res) => {
  const tenant = adminSchool(req.user);
  if (!tenant.countryCode) throw badRequest('Le pays de l’établissement est inconnu.');
  const year = Number(req.body?.year ?? new Date().getUTCFullYear());
  if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badRequest('Année invalide.');
  const rows = await fetchPublicHolidays({ year, countryCode: tenant.countryCode });
  if (rows === null) return res.status(503).json({ error: 'Le calendrier public du pays est indisponible. Utilisez la saisie ou le fichier CSV.' });
  const result = importHolidays(`country:${tenant.countryCode}`, rows, 'api');
  res.json({ ...result, year, countryCode: tenant.countryCode, total: rows.length });
}));

calendarCountryRouter.get('/:country', requirePlatform(), asyncHandler(async (req, res) => {
  const code = cleanCountry(req.params.country);
  res.json({ countryCode: code, calendar: effectiveCalendar(null, code) });
}));

calendarCountryRouter.put('/:country', requirePlatform(), asyncHandler(async (req, res) => {
  const code = cleanCountry(req.params.country);
  const data = parseBody(calendarSchema, req.body);
  run(`INSERT INTO country_calendars (country_code, kind, start_month, start_day, periods, updated_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(country_code) DO UPDATE SET kind = excluded.kind, start_month = excluded.start_month,
      start_day = excluded.start_day, periods = excluded.periods, updated_at = excluded.updated_at`,
  code, data.kind, data.startMonth, data.startDay, data.periods, now());
  res.json({ countryCode: code, calendar: effectiveCalendar(null, code) });
}));

calendarCountryRouter.post('/:country/holidays/csv', requirePlatform(), asyncHandler(async (req, res) => {
  const code = cleanCountry(req.params.country);
  const data = parseBody(csvInput, req.body);
  const parsed = parseHolidayCsv(data.csv);
  if (!parsed.rows.length) throw badRequest('Aucune ligne valide dans le fichier.');
  const result = importHolidays(`country:${code}`, parsed.rows, 'csv');
  res.json({ ...result, errorLines: parsed.errors.slice(0, 20) });
}));
