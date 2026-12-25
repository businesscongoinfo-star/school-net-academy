/**
 * Calendrier scolaire ou académique : année, trimestres (ou semestres), jours fériés.
 * Chaque établissement peut garder le calendrier de son pays, ou le régler lui-même.
 * Les jours fériés viennent de trois sources : saisie par l'établissement, fichier CSV,
 * ou calendrier public par pays (API Nager.Date, sans clé).
 */
import { z } from 'zod';
import { all, get } from './db.js';
import { notifyStaff } from './notify.js';

export const DEFAULT_CALENDAR = Object.freeze({ kind: 'scolaire', startMonth: 9, startDay: 1, periods: 3 });
export const PUBLIC_HOLIDAY_API = 'https://date.nager.at/api/v3/PublicHolidays';
const DAY_MS = 86_400_000;
const MAX_CSV_ROWS = 400;

export const isIsoDate = (value) => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
};

const validDay = (month, day) => isIsoDate(`2024-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`);

export const calendarSchema = z.object({
  kind: z.enum(['scolaire', 'academique']),
  startMonth: z.number().int().min(1).max(12),
  startDay: z.number().int().min(1).max(31),
  periods: z.number().int().min(2).max(4),
}).strict().refine((value) => validDay(value.startMonth, value.startDay), { message: 'Date de rentrée invalide.' });

const addDays = (iso, days) => new Date(Date.parse(iso) + days * DAY_MS).toISOString().slice(0, 10);
const dayDiff = (from, to) => Math.round((Date.parse(to) - Date.parse(from)) / DAY_MS);

/** Année de début (ex. 2026 pour 2026-2027) de l'année qui contient la date. */
export function yearStartFor(isoDate, calendar) {
  const year = Number(isoDate.slice(0, 4));
  const rentree = `${year}-${String(calendar.startMonth).padStart(2, '0')}-${String(calendar.startDay).padStart(2, '0')}`;
  return isoDate >= rentree ? year : year - 1;
}

export function yearLabel(startYear, kind) {
  return kind === 'academique' ? `${startYear}/${startYear + 1}` : `${startYear}-${startYear + 1}`;
}

/** Première et dernière journée de l'année commençant en `startYear`. */
export function yearBounds(startYear, calendar) {
  const rentree = `${startYear}-${String(calendar.startMonth).padStart(2, '0')}-${String(calendar.startDay).padStart(2, '0')}`;
  const nextRentree = `${startYear + 1}-${String(calendar.startMonth).padStart(2, '0')}-${String(calendar.startDay).padStart(2, '0')}`;
  return { start: rentree, end: addDays(nextRentree, -1) };
}

/** Trimestre (ou semestre) qui contient la date, découpé à parts égales sur l'année. */
export function termOn(isoDate, calendar) {
  const startYear = yearStartFor(isoDate, calendar);
  const { start, end } = yearBounds(startYear, calendar);
  const total = dayDiff(start, end) + 1;
  const offset = dayDiff(start, isoDate);
  const index = Math.min(calendar.periods, Math.floor((offset * calendar.periods) / total) + 1);
  const termStart = addDays(start, Math.ceil((total * (index - 1)) / calendar.periods));
  const termEnd = addDays(start, Math.ceil((total * index) / calendar.periods) - 1);
  return { index, of: calendar.periods, start: termStart, end: termEnd, year: yearLabel(startYear, calendar.kind), startYear };
}

/** Lit un fichier « date;libellé » (ou « date,libellé ») ; une ligne d'en-tête est ignorée. */
export function parseHolidayCsv(text) {
  const rows = [];
  const errors = [];
  String(text ?? '').split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    const [date = '', ...rest] = trimmed.split(/[;,]/);
    const label = rest.join(',').trim().replace(/\s+/g, ' ');
    if (index === 0 && !isIsoDate(date.trim())) return;
    if (isIsoDate(date.trim()) && label.length >= 2) rows.push({ date: date.trim(), label: label.slice(0, 120) });
    else errors.push(index + 1);
  });
  if (rows.length > MAX_CSV_ROWS) return { rows: [], errors: [`Au plus ${MAX_CSV_ROWS} lignes par import.`] };
  return { rows, errors };
}

/** Jours fériés publics d'un pays pour une année ; null si la source ne répond pas. */
export async function fetchPublicHolidays({ year, countryCode, fetchImpl = fetch }) {
  if (!/^\d{4}$/.test(String(year)) || !/^[A-Z]{2}$/.test(String(countryCode))) return null;
  try {
    const response = await fetchImpl(`${PUBLIC_HOLIDAY_API}/${year}/${countryCode}`, {
      headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const data = await response.json();
    if (!Array.isArray(data)) return null;
    return data
      .filter((item) => isIsoDate(item?.date))
      .map((item) => ({ date: item.date, label: String(item.localName || item.name || 'Jour férié').slice(0, 120) }))
      .slice(0, 100);
  } catch {
    return null;
  }
}

/** Calendrier effectif : réglage de l'établissement, sinon celui du pays, sinon le calendrier par défaut. */
export function effectiveCalendar(tenantId, countryCode) {
  const own = tenantId ? get('SELECT kind, start_month AS startMonth, start_day AS startDay, periods FROM school_calendars WHERE school_id = ?', tenantId) : null;
  const country = countryCode ? get('SELECT kind, start_month AS startMonth, start_day AS startDay, periods FROM country_calendars WHERE country_code = ?', countryCode) : null;
  const row = own ?? country;
  if (!row) return { ...DEFAULT_CALENDAR, source: 'defaut' };
  return { kind: row.kind, startMonth: Number(row.startMonth), startDay: Number(row.startDay), periods: Number(row.periods), source: own ? 'etablissement' : 'pays' };
}

/** Jours fériés applicables à l'établissement : ceux du pays et ceux qu'il a saisis. */
export function holidaysFor(tenantId, countryCode, from, to) {
  const scopes = [tenantId ? `school:${tenantId}` : null, countryCode ? `country:${countryCode}` : null].filter(Boolean);
  if (!scopes.length) return [];
  const placeholders = scopes.map(() => '?').join(', ');
  return all(`SELECT id, scope_key AS scopeKey, date, label, source FROM public_holidays
    WHERE scope_key IN (${placeholders}) AND date BETWEEN ? AND ? ORDER BY date ASC`, ...scopes, from, to)
    .map((row) => ({ ...row, editable: row.scopeKey === `school:${tenantId}` }));
}

/** Avis à envoyer : jour férié demain, changement de trimestre dans 7 jours ou aujourd'hui, nouvelle année. */
export function calendarNoticesFor({ calendar, today, holidays }) {
  const notices = [];
  const tomorrow = addDays(today, 1);
  holidays.filter((holiday) => holiday.date === tomorrow).forEach((holiday) => notices.push({
    title: `Demain : ${holiday.label}`,
    body: `${holiday.date} est un jour férié. Consultez le calendrier de l'établissement.`,
  }));
  const current = termOn(today, calendar);
  const inWeek = termOn(addDays(today, 7), calendar);
  if (inWeek.index !== current.index || inWeek.year !== current.year) {
    notices.push({
      title: inWeek.year !== current.year
        ? `Nouvelle année ${inWeek.year} dans 7 jours`
        : `Trimestre ${inWeek.index} dans 7 jours`,
      body: `Le ${inWeek.start} commence la période ${inWeek.index} sur ${inWeek.of}.`,
    });
  }
  if (current.start === today) {
    notices.push({
      title: `Trimestre ${current.index} commence aujourd'hui`,
      body: `${today} · année ${current.year} : période ${current.index} sur ${current.of}.`,
    });
  }
  return notices;
}

/** Tâche quotidienne : alerte les établissements pour les jours fériés et les changements de période. */
export async function runCalendarNotices(today = brazzavilleToday()) {
  const tenants = all(`SELECT id, country_code AS countryCode FROM tenants WHERE status IN ('actif','essai')`);
  let notified = 0;
  for (const tenant of tenants) {
    const calendar = effectiveCalendar(tenant.id, tenant.countryCode);
    const holidays = holidaysFor(tenant.id, tenant.countryCode, addDays(today, -1), addDays(today, 8));
    for (const notice of calendarNoticesFor({ calendar, today, holidays })) {
      // Un même avis n'est envoyé qu'une fois : le titre et le texte contiennent la date concernée.
      const already = get('SELECT 1 AS found FROM notifications WHERE tenant_id = ? AND kind = ? AND title = ? AND body = ? LIMIT 1',
        tenant.id, 'calendrier', notice.title, notice.body);
      if (already) continue;
      notified += await notifyStaff({
        schoolId: tenant.id, title: notice.title, body: notice.body, kind: 'calendrier', link: '/app/calendrier',
        roles: ['admin', 'teacher', 'parent', 'staff'], email: false,
      });
    }
  }
  return { tenants: tenants.length, notified };
}

export function brazzavilleToday(date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Africa/Brazzaville' }).format(date);
}
