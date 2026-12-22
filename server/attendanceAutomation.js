import { all, db, get, now, run, uid } from './db.js';
import { getSetting, setSetting } from './settings.js';
import { beginWrite } from './persist.js';
import { notifyAttendance, notifyStaff } from './notify.js';
import { SCHOOL_TIME_ZONES_BY_COUNTRY } from './timeZonesByCountry.js';

const SETTING_PREFIX = 'attendance_automation:';
const MAX_MARKS_PER_GROUP = 300;
const MAX_MARKS_PER_JOB = 2_000;
const NOTIFICATION_BATCH = 8;
const CLAIM_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_GRACE_MINUTES = 0;
const AUTOMATION_CONFIG_VERSION = 2;
const MIN_GRACE_MINUTES = 0;
const MAX_GRACE_MINUTES = 120;

const PREFERRED_TIME_ZONE_BY_COUNTRY = {
  CG: 'Africa/Brazzaville', CD: 'Africa/Kinshasa', CM: 'Africa/Douala',
  CI: 'Africa/Abidjan', SN: 'Africa/Dakar', GA: 'Africa/Libreville',
  CF: 'Africa/Bangui', TD: 'Africa/Ndjamena', BJ: 'Africa/Porto-Novo',
  TG: 'Africa/Lome', GH: 'Africa/Accra', NG: 'Africa/Lagos',
  KE: 'Africa/Nairobi', UG: 'Africa/Kampala', TZ: 'Africa/Dar_es_Salaam',
  ZA: 'Africa/Johannesburg', FR: 'Europe/Paris', BE: 'Europe/Brussels',
  GB: 'Europe/London', US: 'America/New_York', CA: 'America/Toronto',
};

const PERIODS = {
  'Avant-midi': { aliases: ['Avant-midi', 'Avant midi', 'Matin'], minHour: 0, maxHour: 12 },
  'Après-midi': { aliases: ['Après-midi', 'Apres-midi', 'Après midi', 'Apres midi'], minHour: 12, maxHour: 17 },
  Soir: { aliases: ['Soir', 'Soirée', 'Soiree'], minHour: 17, maxHour: 24 },
};

const workerId = uid('attendance_job');

function validTimeZone(value) {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value }).format(new Date());
    return true;
  } catch { return false; }
}

function schoolCountryCode(schoolId) {
  if (!schoolId) return '';
  return String(get('SELECT country_code FROM tenants WHERE id = ?', schoolId)?.country_code ?? '').toUpperCase();
}

export function timeZonesForCountry(countryCode) {
  return SCHOOL_TIME_ZONES_BY_COUNTRY[String(countryCode ?? '').toUpperCase()] ?? [];
}

export function attendanceTimeZoneOptions(schoolId) {
  const countryCode = schoolCountryCode(schoolId);
  return { countryCode, timeZones: timeZonesForCountry(countryCode) };
}

function defaultTimeZone(schoolId) {
  const { countryCode, timeZones } = attendanceTimeZoneOptions(schoolId);
  const preferred = PREFERRED_TIME_ZONE_BY_COUNTRY[countryCode];
  return (preferred && timeZones.includes(preferred) ? preferred : timeZones[0]) ?? 'Africa/Brazzaville';
}

function rawSetting(schoolId) {
  return getSetting(`${SETTING_PREFIX}${schoolId}`, {}) ?? {};
}

export function attendanceAutomationConfig(schoolId) {
  if (!schoolId) return { enabled: false, graceMinutes: DEFAULT_GRACE_MINUTES, timeZone: 'Africa/Brazzaville' };
  const saved = rawSetting(schoolId);
  const { timeZones } = attendanceTimeZoneOptions(schoolId);
  const currentConfig = saved.automationVersion === AUTOMATION_CONFIG_VERSION;
  // Les réglages antérieurs étaient désactivés par défaut. À la mise à jour,
  // les établissements adoptent la règle active au début du cours (0 min).
  // Une désactivation explicite reste prise en compte pour les réglages versionnés.
  const savedGraceMinutes = currentConfig ? saved.graceMinutes : undefined;
  const graceMinutes = Number.isInteger(savedGraceMinutes)
      && savedGraceMinutes >= MIN_GRACE_MINUTES && savedGraceMinutes <= MAX_GRACE_MINUTES
    ? savedGraceMinutes : DEFAULT_GRACE_MINUTES;
  const timeZone = typeof saved.timeZone === 'string'
      && validTimeZone(saved.timeZone) && timeZones.includes(saved.timeZone)
    ? saved.timeZone : defaultTimeZone(schoolId);
  return {
    enabled: currentConfig ? saved.enabled === true : true,
    graceMinutes,
    timeZone,
  };
}

export function saveAttendanceAutomationConfig(schoolId, value = {}) {
  if (!schoolId) throw new Error('Établissement requis.');
  if (typeof value.enabled !== 'boolean') throw new Error('Le statut d’activation est invalide.');
  const graceMinutes = Number(value.graceMinutes);
  if (!Number.isInteger(graceMinutes)
      || graceMinutes < MIN_GRACE_MINUTES || graceMinutes > MAX_GRACE_MINUTES) {
    throw new Error(`Le délai de tolérance doit être compris entre ${MIN_GRACE_MINUTES} et ${MAX_GRACE_MINUTES} minutes.`);
  }
  const timeZone = String(value.timeZone ?? '').trim();
  const { countryCode, timeZones } = attendanceTimeZoneOptions(schoolId);
  if (timeZone.length > 80 || !validTimeZone(timeZone)) {
    throw new Error('Le fuseau horaire doit être un identifiant IANA valide, par exemple Africa/Brazzaville.');
  }
  if (!timeZones.length) {
    throw new Error(`Aucun fuseau horaire IANA n’est défini pour le pays de l’établissement (${countryCode || 'non renseigné'}).`);
  }
  if (!timeZones.includes(timeZone)) {
    throw new Error(`Choisissez un fuseau horaire correspondant au pays de l’établissement (${countryCode}).`);
  }
  setSetting(`${SETTING_PREFIX}${schoolId}`, {
    automationVersion: AUTOMATION_CONFIG_VERSION,
    enabled: value.enabled,
    graceMinutes,
    timeZone,
  });
  return attendanceAutomationConfig(schoolId);
}

function enabledSchoolIds() {
  const schoolIds = new Set([
    ...all(`SELECT DISTINCT school_id AS schoolId FROM schedules
      WHERE school_id IS NOT NULL AND (class_id IS NOT NULL OR program_id IS NOT NULL)`)
      .map((row) => row.schoolId),
    ...all(`SELECT DISTINCT school_id AS schoolId FROM attendance_auto_markers
      WHERE status='created' AND notified_at IS NULL`).map((row) => row.schoolId),
  ]);
  return [...schoolIds].filter((schoolId) => attendanceAutomationConfig(schoolId).enabled);
}

function schoolClosureForDate(schoolId, date) {
  return get(`SELECT id FROM school_calendar_events
    WHERE school_id=? AND start_date<=? AND end_date>=? LIMIT 1`, schoolId, date, date);
}

function localClock(date, timeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((part) => [part.type, part.value]));
  const weekdayText = new Intl.DateTimeFormat('fr-FR', { timeZone, weekday: 'long' })
    .format(date).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const days = {
    lundi: 'Lundi', mardi: 'Mardi', mercredi: 'Mercredi', jeudi: 'Jeudi',
    vendredi: 'Vendredi', samedi: 'Samedi', dimanche: 'Dimanche',
  };
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return {
    date: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: Number(hour) * 60 + Number(parts.minute),
    day: days[weekdayText] ?? null,
  };
}

/** Date civile de l'établissement, partagée par les pointages et l'automatisation. */
export function schoolLocalDate(schoolId, at = new Date()) {
  const instant = at instanceof Date ? at : new Date(at);
  if (!Number.isFinite(instant.getTime())) throw new Error('Date de traitement invalide.');
  return localClock(instant, attendanceAutomationConfig(schoolId).timeZone).date;
}

/** Heure de passage affichée dans le fuseau choisi par l'établissement. */
export function schoolLocalTime(schoolId, at = new Date()) {
  const instant = at instanceof Date ? at : new Date(at);
  if (!Number.isFinite(instant.getTime())) throw new Error('Date de traitement invalide.');
  return new Intl.DateTimeFormat('fr-FR', {
    timeZone: attendanceAutomationConfig(schoolId).timeZone,
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(instant);
}

function minutesOfClock(value) {
  const match = String(value ?? '').match(/^(\d{2}):(\d{2})$/);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours > 23 || minutes > 59) return null;
  return hours * 60 + minutes;
}

function periodForStart(value) {
  const start = minutesOfClock(value);
  if (start === null) return null;
  if (start < 12 * 60) return 'Avant-midi';
  if (start < 17 * 60) return 'Après-midi';
  return 'Soir';
}

function scheduledGroups(schoolId, day) {
  const rows = all(`SELECT class_id AS classId, program_id AS programId,
      start_time AS startTime, end_time AS endTime
    FROM schedules WHERE school_id = ? AND day = ?
      AND (class_id IS NOT NULL OR program_id IS NOT NULL)`, schoolId, day);
  const groups = new Map();
  for (const row of rows) {
    const period = periodForStart(row.startTime);
    const start = minutesOfClock(row.startTime);
    const end = minutesOfClock(row.endTime);
    if (!period || start === null || end === null || end <= start) continue;
    const key = JSON.stringify([row.classId ?? '', row.programId ?? '', period]);
    const previous = groups.get(key);
    if (previous) previous.startMinute = Math.min(previous.startMinute, start);
    else groups.set(key, { classId: row.classId, programId: row.programId, period, startMinute: start });
  }
  return [...groups.values()].sort((a, b) => a.startMinute - b.startMinute
    || String(a.classId ?? '').localeCompare(String(b.classId ?? ''))
    || String(a.programId ?? '').localeCompare(String(b.programId ?? '')));
}

function normalizeSessionLabel(value) {
  return String(value ?? '').trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function attendancePeriodForSession(value) {
  const session = normalizeSessionLabel(value);
  if (session === 'journee') return null;
  for (const [period, config] of Object.entries(PERIODS)) {
    if (config.aliases.some((alias) => normalizeSessionLabel(alias) === session)) return period;
  }
  return periodForStart(session);
}

export function isFullDayAttendanceSession(value) {
  return normalizeSessionLabel(value) === 'journee';
}

function normalizedSessionSql(expression) {
  let value = `trim(COALESCE(${expression}, ''))`;
  for (const [from, to] of [['É', 'E'], ['È', 'E'], ['Ê', 'E'], ['À', 'A'], ['Ç', 'C'],
    ['é', 'e'], ['è', 'e'], ['ê', 'e'], ['à', 'a'], ['ç', 'c']]) {
    value = `replace(${value}, '${from}', '${to}')`;
  }
  return `lower(${value})`;
}

function hasMatchingSessionSql(period) {
  const config = PERIODS[period];
  const aliases = [...new Set(config.aliases.map(normalizeSessionLabel))];
  const labels = aliases.map(() => '?').join(', ');
  const normalizedSession = normalizedSessionSql('a.session');
  return {
    sql: `(a.session IS NULL OR ${normalizedSession} IN ('journee', ${labels})
      OR (a.session GLOB '[0-2][0-9]:[0-5][0-9]'
        AND CAST(substr(a.session, 1, 2) AS INTEGER) >= ?
        AND CAST(substr(a.session, 1, 2) AS INTEGER) < ?))`,
    params: [...aliases, config.minHour, config.maxHour],
  };
}

function candidatesForGroup(schoolId, date, group) {
  const scope = [];
  const scopeParams = [];
  if (group.classId) { scope.push('s.class_id = ?'); scopeParams.push(group.classId); }
  if (group.programId) { scope.push('s.program_id = ?'); scopeParams.push(group.programId); }
  if (!scope.length) return [];
  const session = hasMatchingSessionSql(group.period);
  return all(`SELECT s.id AS studentId, s.class_id AS classId, s.program_id AS programId
      FROM students s
     WHERE s.school_id = ? AND s.status = 'actif'
       AND (${scope.join(' AND ')})
       AND NOT EXISTS (
         SELECT 1 FROM attendance a
          WHERE a.student_id = s.id AND a.school_id = s.school_id AND a.date = ? AND ${session.sql}
       )
       AND NOT EXISTS (
         SELECT 1 FROM attendance_auto_markers m
          WHERE m.school_id = s.school_id AND m.student_id = s.id
            AND m.date = ? AND m.session = ?
       )
     ORDER BY s.id
     LIMIT ?`,
  schoolId, ...scopeParams, date, ...session.params, date, group.period, MAX_MARKS_PER_GROUP);
}

/**
 * Crée les absences arrivées à échéance à partir de l'emploi du temps réel.
 * Le délai configurable part du début prévu (0 minute par défaut), jamais de la fin du cours.
 * Aucun élève n'est marqué absent les jours sans séance planifiée; une présence
 * « Journée » ou un pointage correspondant à la période bloque l'automatisation.
 */
export function applyDueAutomaticAbsences(at = new Date(), owner = workerId) {
  const instant = at instanceof Date ? at : new Date(at);
  if (!Number.isFinite(instant.getTime())) throw new Error('Date de traitement invalide.');
  const created = [];
  const timestamp = now();
  let remaining = MAX_MARKS_PER_JOB;

  db.exec('BEGIN IMMEDIATE');
  try {
    for (const schoolId of enabledSchoolIds()) {
      if (remaining <= 0) break;
      const config = attendanceAutomationConfig(schoolId);
      if (!config.enabled) continue;
      const local = localClock(instant, config.timeZone);
      if (!local.day || schoolClosureForDate(schoolId, local.date)) continue;
      const dueGroups = scheduledGroups(schoolId, local.day)
        .filter((group) => local.minutes >= group.startMinute + config.graceMinutes);
      for (const group of dueGroups) {
        if (remaining <= 0) break;
        const candidates = candidatesForGroup(schoolId, local.date, group).slice(0, remaining);
        for (const student of candidates) {
          const marker = get(`SELECT status FROM attendance_auto_markers
            WHERE school_id=? AND student_id=? AND date=? AND session=?`,
          schoolId, student.studentId, local.date, group.period);
          if (marker) continue;
          // Pointage manuel et automatisation restent idempotents, même si une
          // requête concurrente a écrit après la sélection des candidats.
          const session = hasMatchingSessionSql(group.period);
          const existing = get(`SELECT id FROM attendance a
            WHERE a.student_id=? AND a.school_id=? AND a.date=? AND ${session.sql}`,
          student.studentId, schoolId, local.date, ...session.params);
          if (existing) continue;
          const attendanceId = uid('att');
          const note = `Absence automatique : aucune présence pointée ${config.graceMinutes} min après le début planifié.`;
          run(`INSERT INTO attendance (id, student_id, class_id, program_id, date, session, status, note,
              school_id, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, 'absent', ?, ?, ?, ?)`,
          attendanceId, student.studentId, student.classId, student.programId, local.date,
          group.period, note, schoolId, timestamp, timestamp);
          run(`INSERT INTO attendance_auto_markers
              (school_id, student_id, attendance_id, date, session, status, notified_at,
               notification_claimed_at, notification_claimed_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, 'created', NULL, NULL, NULL, ?, ?)`,
          schoolId, student.studentId, attendanceId, local.date, group.period, timestamp, timestamp);
          created.push({
            schoolId, studentId: student.studentId, attendanceId,
            date: local.date, session: group.period,
          });
          remaining -= 1;
        }
      }
    }

    // Claim the notification batch in the same durable transaction. A second
    // Render instance will not send the same notices while this lease is alive.
    const claimedAt = now();
    const expiredAt = new Date(Date.now() - CLAIM_TIMEOUT_MS).toISOString();
    const pending = all(`SELECT school_id AS schoolId, student_id AS studentId, attendance_id AS attendanceId,
        date, session
      FROM attendance_auto_markers
      WHERE status='created' AND notified_at IS NULL
        AND (notification_claimed_at IS NULL OR notification_claimed_at < ?)
      ORDER BY created_at LIMIT ?`, expiredAt, MAX_MARKS_PER_JOB);
    for (const item of pending) {
      run(`UPDATE attendance_auto_markers SET notification_claimed_at=?, notification_claimed_by=?, updated_at=?
        WHERE school_id=? AND student_id=? AND date=? AND session=?
          AND status='created' AND notified_at IS NULL
          AND (notification_claimed_at IS NULL OR notification_claimed_at < ?)`,
      claimedAt, owner, claimedAt, item.schoolId, item.studentId, item.date, item.session, expiredAt);
    }
    db.exec('COMMIT');
    return { created, claimed: pending.map((item) => ({ ...item, owner })) };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

async function deliverAutomaticAbsenceNotices(items) {
  const activeItems = items.filter((item) => {
    const marker = get(`SELECT status,notified_at AS notifiedAt,notification_claimed_by AS claimedBy,
        attendance_id AS attendanceId FROM attendance_auto_markers
      WHERE school_id=? AND student_id=? AND date=? AND session=?`,
    item.schoolId, item.studentId, item.date, item.session);
    if (marker?.status !== 'created' || marker.notifiedAt || marker.claimedBy !== item.owner || !marker.attendanceId) return false;
    return get(`SELECT id FROM attendance WHERE id=? AND student_id=? AND school_id=? AND status='absent'`,
      marker.attendanceId, item.studentId, item.schoolId);
  });
  for (let index = 0; index < activeItems.length; index += NOTIFICATION_BATCH) {
    const batch = activeItems.slice(index, index + NOTIFICATION_BATCH);
    await Promise.all(batch.map((item) => notifyAttendance({
      studentId: item.studentId, status: 'absent', date: item.date,
      session: item.session, schoolId: item.schoolId, includeStudent: true,
    })));
  }

  const summaries = new Map();
  for (const item of activeItems) {
    const key = `${item.schoolId}\u0000${item.date}\u0000${item.session}`;
    const previous = summaries.get(key) ?? { schoolId: item.schoolId, date: item.date, session: item.session, count: 0 };
    previous.count += 1;
    summaries.set(key, previous);
  }
  for (const summary of summaries.values()) {
    await notifyStaff({
      schoolId: summary.schoolId,
      roles: ['admin', 'teacher', 'staff'],
      kind: 'presence',
      title: `Absences automatiques · ${summary.session}`,
      body: `${summary.count} absence(s) enregistrée(s) automatiquement le ${summary.date}, après le délai de tolérance suivant le début prévu d’une séance. Vérifiez le pointage dans l’espace Présences.`,
      link: '/app/presences',
      email: false,
      permissionModule: 'attendance',
    });
  }
  return activeItems;
}

async function markAutomaticAbsencesNotified(items, owner) {
  if (!items.length) return { ok: true, updated: 0 };
  let context;
  try {
    context = await beginWrite({ timeoutMs: 8_000 });
    if (context.durable && (!context.leased || context.reload?.error)) {
      return { ok: false, skipped: true };
    }
    const timestamp = now();
    let updated = 0;
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const item of items) {
        updated += run(`UPDATE attendance_auto_markers
          SET notified_at=?, notification_claimed_at=NULL, notification_claimed_by=NULL, updated_at=?
          WHERE school_id=? AND student_id=? AND date=? AND session=? AND status='created'
            AND attendance_id=? AND notification_claimed_by=? AND notified_at IS NULL
            AND EXISTS (SELECT 1 FROM attendance a WHERE a.id=attendance_auto_markers.attendance_id
              AND a.student_id=attendance_auto_markers.student_id
              AND a.school_id=attendance_auto_markers.school_id AND a.status='absent')`,
        timestamp, timestamp, item.schoolId, item.studentId, item.date, item.session, item.attendanceId, owner).changes;
      }
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    const committed = await context.commit();
    return { ok: Boolean(committed.ok), updated };
  } finally {
    context?.release();
  }
}

/** Une seule tâche par processus, avec le verrou partagé de persistance. */
export async function runAutomaticAbsenceJob({ at = new Date() } = {}) {
  if (!enabledSchoolIds().length) return { created: 0, notified: 0, skipped: true };
  let context;
  let result = { created: [], claimed: [] };
  try {
    context = await beginWrite({ timeoutMs: 8_000 });
    if (context.durable && (!context.leased || context.reload?.error)) {
      return { created: 0, notified: 0, skipped: true, reason: 'verrou ou restauration indisponible' };
    }
    result = applyDueAutomaticAbsences(at, workerId);
    if (result.created.length || result.claimed.length) {
      const committed = await context.commit();
      if (!committed.ok) {
        return { created: result.created.length, notified: 0, saved: false, error: committed.error };
      }
    }
  } catch (error) {
    console.error('[attendance] automatisation échouée :', error?.message ?? error);
    return { created: 0, notified: 0, error: String(error?.message ?? error) };
  } finally {
    context?.release();
  }

  if (!result.claimed.length) return { created: result.created.length, notified: 0 };
  try {
    const delivered = await deliverAutomaticAbsenceNotices(result.claimed);
    const marked = await markAutomaticAbsencesNotified(delivered, workerId);
    return {
      created: result.created.length,
      notified: marked.ok ? marked.updated : 0,
      notificationsSaved: marked.ok,
    };
  } catch (error) {
    console.error('[attendance] notifications d’absence échouées :', error?.message ?? error);
    return { created: result.created.length, notified: 0, error: String(error?.message ?? error) };
  }
}
