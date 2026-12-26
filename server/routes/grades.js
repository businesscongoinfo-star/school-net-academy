import { Router } from 'express';
import { z } from 'zod';
import { all, db, get, run, now, uid } from '../db.js';
import {
  parseBody, asyncHandler, notFound, forbidden, parentScope, termNow, badRequest, schoolScope, schoolIdOf,
} from '../helpers.js';
import { reportProfileFor, toScale, mentionFor, decisionFor } from '../reportProfiles.js';
import { assertBulletinOpen } from '../reportSignatures.js';
import { brandingOf } from '../branding.js';
import { recordAudit } from '../audit.js';
import { settingsOf, studentDebt } from '../finance.js';
import { fromMinor } from '../money.js';
import { notifyGrade, notifyStudent } from '../notify.js';
import { userCanAccessStaffModule, userHasStaffPermission } from '../roles.js';
import { enabledModuleCodesForUser } from '../modules.js';
import { academicYearForDate, academicYearRange, currentAcademicYear, promotionResult, termPeriodIndex, universityLevelProgression } from '../promotions.js';
import {
  EVALUATION_KINDS, groupResults, subjectStats, ranksOf, subjectCatalog, attendanceSummary,
  round2, catalogEntry,
} from '../grading.js';

const router = Router();

const canManageGrades = (user) => user?.role === 'teacher'
  || userHasStaffPermission(user, 'grades.manage');
const canPublishGrades = (user) => userHasStaffPermission(user, 'grades.publish');

const KINDS = EVALUATION_KINDS.map((item) => item.id);
const isKind = (value) => typeof value === 'string' && value !== '' && KINDS.includes(value);

const schema = z.object({
  studentId: z.string().min(1, 'Élève requis.'),
  subject: z.string().min(2, 'Matière requise.').max(60),
  term: z.string().min(3, 'Trimestre requis.').max(30),
  academicYear: z.string().min(9).max(9).optional(),
  score: z.coerce.number().min(0, 'Note invalide.').max(20, 'La note doit être comprise entre 0 et 20.'),
  coefficient: z.coerce.number().int().min(1).max(10).default(1),
  kind: z.string().max(20).optional(),
  teacherId: z.string().nullable().optional(),
  comment: z.string().max(400).nullable().optional(),
  evaluatedAt: z.string().max(30).nullable().optional(),
});

function requirePromotionManager(user) {
  if (!canPublishGrades(user)) {
    throw forbidden('Votre rôle ne permet pas de valider les décisions de passage.');
  }
}

function promotionSettingsFor(schoolId) {
  return get('SELECT mode, updated_by AS updatedBy, updated_at AS updatedAt FROM promotion_settings WHERE school_id = ?', schoolId)
    ?? { mode: 'manual', updatedBy: null, updatedAt: null };
}

function annualResults(rows, catalog, periods) {
  const periodRows = new Map();
  const coverage = new Map();
  const labels = new Set();
  for (const row of rows) {
    const studentId = row.studentId;
    const term = String(row.term ?? '').trim();
    labels.add(term);
    const index = termPeriodIndex(term, periods);
    const key = index ? `period:${index}` : `unmapped:${term.toLocaleLowerCase('fr')}`;
    if (!periodRows.has(key)) periodRows.set(key, []);
    periodRows.get(key).push(row);
    if (!coverage.has(studentId)) coverage.set(studentId, { present: new Set(), unmapped: new Set() });
    if (index) coverage.get(studentId).present.add(index);
    else coverage.get(studentId).unmapped.add(term || '(période vide)');
  }

  const grouped = [...periodRows.values()].map((period) => groupResults(period, catalog));
  const averages = new Map();
  const studentIds = new Set([...coverage.keys(), ...grouped.flatMap((period) => [...period.keys()])]);
  const required = Array.from({ length: periods }, (_, index) => index + 1);
  for (const studentId of studentIds) {
    const periodAverages = grouped
      .map((period) => period.get(studentId)?.average)
      .filter((value) => value !== null && value !== undefined);
    averages.set(studentId, periodAverages.length
      ? round2(periodAverages.reduce((sum, value) => sum + value, 0) / periodAverages.length)
      : null);
    const progress = coverage.get(studentId) ?? { present: new Set(), unmapped: new Set() };
    coverage.set(studentId, {
      present: [...progress.present].sort((left, right) => left - right),
      missing: required.filter((item) => !progress.present.has(item)),
      unmapped: [...progress.unmapped].sort((left, right) => left.localeCompare(right, 'fr')),
      required,
    });
  }
  return { averages, coverage, labels: [...labels].sort((left, right) => left.localeCompare(right, 'fr')) };
}

function promotionContext({ schoolId, academicYear, classId = null, mode = 'manual' }) {
  const range = academicYearRange(academicYear);
  if (!range) throw badRequest('Année scolaire invalide. Utilisez le format 2025-2026.');
  if (classId && !get('SELECT id FROM classes WHERE id = ? AND school_id = ?', classId, schoolId)) {
    throw notFound('Classe introuvable dans cet établissement.');
  }

  const tenant = get('SELECT country_code AS countryCode, country FROM tenants WHERE id = ?', schoolId);
  const profile = reportProfileFor(schoolId, { countryCode: tenant?.countryCode, country: tenant?.country });
  const periods = Math.max(1, Math.min(12, Number(profile.howManyPeriods) || 3));
  const classFilter = classId ? 'AND (s.class_id = ? OR sp.source_class_id = ?)' : '';
  const roster = all(
    `SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName,
            s.student_type AS studentType, s.class_id AS classId, s.program_id AS programId,
            s.academic_level AS academicLevel, s.status,
            c.name AS className, c.level AS classLevel, p.degree AS programDegree,
            sp.id AS promotionId, sp.decision AS previousDecision, sp.method AS previousMethod,
            sp.source_class_id AS previousSourceClassId, sp.target_class_id AS previousTargetClassId,
            sp.source_level AS previousSourceLevel, sp.target_level AS previousTargetLevel,
            sp.source_program_id AS previousSourceProgramId,
            sp.source_academic_level AS previousSourceAcademicLevel,
            sp.target_academic_level AS previousTargetAcademicLevel,
            sp.average AS previousAverage, sp.average_on_scale AS previousAverageOnScale,
            sp.scale AS previousScale, sp.passing_threshold AS previousPassingThreshold,
            sp.reason AS previousReason, sp.decided_at AS previousDecidedAt,
            source_class.name AS previousSourceClassName, target_class.name AS previousTargetClassName
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
       LEFT JOIN programs p ON p.id = s.program_id AND p.school_id = s.school_id
       LEFT JOIN student_promotions sp ON sp.student_id = s.id AND sp.school_id = s.school_id
            AND sp.academic_year = ?
       LEFT JOIN classes source_class ON source_class.id = sp.source_class_id AND source_class.school_id = sp.school_id
       LEFT JOIN classes target_class ON target_class.id = sp.target_class_id AND target_class.school_id = sp.school_id
      WHERE s.school_id = ? AND (s.status = 'actif' OR sp.id IS NOT NULL) ${classFilter}
      ORDER BY s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`,
    range.year, schoolId, ...(classId ? [classId, classId] : []),
  );
  const gradeClassFilter = classId ? `AND (s.class_id = ? OR EXISTS (
       SELECT 1 FROM student_promotions spx WHERE spx.student_id = s.id AND spx.school_id = s.school_id
         AND spx.academic_year = ? AND spx.source_class_id = ?))` : '';
  const gradeRows = all(
    `SELECT g.id, g.student_id AS studentId, s.first_name || ' ' || s.last_name AS studentName,
            s.matricule, s.class_id AS classId, c.name AS className, c.level,
            g.subject, g.term, g.score, g.coefficient, g.kind, g.comment,
            g.evaluated_at AS evaluatedAt
       FROM grades g
       JOIN students s ON s.id = g.student_id AND s.school_id = g.school_id
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE g.school_id = ? AND s.school_id = ? AND g.academic_year = ?
        ${gradeClassFilter}
      ORDER BY s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE, g.term, g.subject COLLATE NOCASE`,
    schoolId, schoolId, range.year, ...(classId ? [classId, range.year, classId] : []),
  );
  const annual = annualResults(gradeRows, subjectCatalog(schoolId), periods);
  const classRows = all(
    `SELECT c.id, c.name, c.level, c.capacity,
            (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.school_id = c.school_id AND s.status = 'actif') AS activeStudents
       FROM classes c WHERE c.school_id = ? ORDER BY c.name COLLATE NOCASE`,
    schoolId,
  ).map((item) => ({ ...item, capacity: Number(item.capacity) || 0, activeStudents: Number(item.activeStudents) || 0 }));
  const classesById = new Map(classRows.map((item) => [item.id, item]));
  const classLevels = [...new Set(classRows.map((item) => String(item.level ?? '').trim()).filter(Boolean))]
    .sort((left, right) => left.localeCompare(right, 'fr'));
  const paths = all(
    `SELECT source_level AS sourceLevel, target_level AS targetLevel, graduates
       FROM promotion_paths WHERE school_id = ? ORDER BY source_level COLLATE NOCASE`,
    schoolId,
  ).map((item) => ({ ...item, graduates: Boolean(item.graduates) }));
  const pathsBySourceLevel = new Map(paths.map((item) => [item.sourceLevel, item]));
  const movements = new Map();

  for (const student of roster) {
    if (student.promotionId) continue;
    const average = annual.averages.get(student.id) ?? null;
    const result = promotionResult(average, profile);
    const periodsForStudent = annual.coverage.get(student.id) ?? {
      present: [], missing: Array.from({ length: periods }, (_, index) => index + 1), unmapped: [], required: Array.from({ length: periods }, (_, index) => index + 1),
    };
    const complete = average !== null && periodsForStudent.missing.length === 0 && periodsForStudent.unmapped.length === 0;
    const currentLevel = String(student.classLevel ?? '').trim();
    const configuredPath = student.studentType === 'etudiant' ? null : pathsBySourceLevel.get(currentLevel);
    const progression = student.studentType === 'etudiant'
      ? universityLevelProgression(student.academicLevel, student.programDegree)
      : configuredPath
        ? {
          sourceLevel: currentLevel,
          targetLevel: configuredPath.targetLevel,
          graduates: configuredPath.graduates,
        }
        : null;
    const movement = {
      progression,
      targetClass: null,
      periods: periodsForStudent,
      state: average === null ? 'pending' : complete ? 'ready' : 'blocked',
      reason: average === null ? 'Aucune note enregistrée pour cette année.'
        : periodsForStudent.missing.length ? `Résultats incomplets : période(s) ${periodsForStudent.missing.join(', ')} manquante(s).`
          : periodsForStudent.unmapped.length ? `Période(s) non reconnue(s) : ${periodsForStudent.unmapped.join(', ')}.` : null,
    };
    if (mode === 'automatic' && complete && result.decision === 'promoted' && !progression) {
      movement.state = 'blocked';
      movement.reason = 'Parcours automatique non configuré pour ce niveau ou ce diplôme.';
    }
    movements.set(student.id, movement);
  }

  // Affectation automatique en respectant les capacités, dans l'ordre du
  // meilleur résultat. Le mode manuel peut toujours choisir une autre classe.
  const orderedForSeat = [...roster].filter((student) => !student.promotionId
    && student.studentType !== 'etudiant'
    && movements.get(student.id)?.state === 'ready'
    && promotionResult(annual.averages.get(student.id) ?? null, profile).decision === 'promoted'
    && movements.get(student.id)?.progression?.targetLevel)
    .sort((left, right) => (annual.averages.get(right.id) ?? 0) - (annual.averages.get(left.id) ?? 0)
      || `${left.lastName} ${left.firstName}`.localeCompare(`${right.lastName} ${right.firstName}`, 'fr'));
  const occupancy = new Map(classRows.map((item) => [item.id, item.activeStudents]));
  for (const student of orderedForSeat) {
    const movement = movements.get(student.id);
    const candidates = classRows
      .filter((item) => String(item.level ?? '').trim() === movement.progression.targetLevel)
      .sort((left, right) => (occupancy.get(left.id) ?? 0) - (occupancy.get(right.id) ?? 0)
        || left.name.localeCompare(right.name, 'fr'));
    const available = candidates.find((item) => item.capacity <= 0
      || (occupancy.get(item.id) ?? 0) < item.capacity) ?? (mode === 'manual' ? candidates[0] : null);
    if (available) {
      movement.targetClass = available;
      occupancy.set(available.id, (occupancy.get(available.id) ?? 0) + 1);
    } else if (mode === 'automatic') {
      movement.state = 'blocked';
      movement.reason = candidates.length
        ? `Aucune place disponible en ${movement.progression.targetLevel}.`
        : `Aucune classe de destination trouvée en ${movement.progression.targetLevel}.`;
    }
  }

  const items = roster.map((student) => {
    const average = annual.averages.get(student.id) ?? null;
    const currentResult = promotionResult(average, profile);
    const movement = movements.get(student.id) ?? {
      progression: null, targetClass: null, periods: { present: [], missing: [], unmapped: [], required: [] }, state: 'finalized', reason: null,
    };
    const previous = student.promotionId ? {
      decision: student.previousDecision,
      method: student.previousMethod,
      sourceClassId: student.previousSourceClassId,
      sourceClassName: student.previousSourceClassName ?? student.className,
      sourceLevel: student.previousSourceLevel,
      targetClassId: student.previousTargetClassId,
      targetClassName: student.previousTargetClassName,
      targetLevel: student.previousTargetLevel,
      sourceProgramId: student.previousSourceProgramId,
      sourceAcademicLevel: student.previousSourceAcademicLevel,
      targetAcademicLevel: student.previousTargetAcademicLevel,
      average: student.previousAverage,
      averageOnScale: student.previousAverageOnScale,
      scale: student.previousScale,
      threshold: student.previousPassingThreshold,
      reason: student.previousReason,
      decidedAt: student.previousDecidedAt,
    } : null;
    const suggestedDecision = currentResult.decision === 'pending' ? 'pending'
      : currentResult.decision === 'repeat' ? 'repeat'
        : movement.progression?.graduates ? 'graduated' : 'promoted';
    const selectedDecision = previous?.decision ?? null;
    const destinationClass = previous
      ? classesById.get(previous.targetClassId) ?? null
      : movement.targetClass;
    const sourceLevel = previous?.sourceLevel ?? student.classLevel ?? student.academicLevel ?? null;
    const targetLevel = previous?.targetLevel ?? (suggestedDecision === 'repeat'
      ? sourceLevel : suggestedDecision === 'graduated' ? null : movement.progression?.targetLevel ?? sourceLevel);
    const complete = average !== null && movement.periods.missing.length === 0 && movement.periods.unmapped.length === 0;
    return {
      studentId: student.id,
      studentName: `${student.firstName} ${student.lastName}`.trim(),
      matricule: student.matricule,
      studentType: student.studentType,
      classId: previous?.sourceClassId ?? student.classId,
      className: previous?.sourceClassName ?? student.className ?? null,
      sourceLevel,
      programId: student.programId,
      academicLevel: student.academicLevel,
      programDegree: student.programDegree,
      average: previous?.average ?? average,
      averageOnScale: previous?.averageOnScale ?? currentResult.averageOnScale,
      scale: previous?.scale ?? profile.scale,
      threshold: previous?.threshold ?? profile.passing,
      periods: movement.periods,
      suggestedDecision,
      decision: selectedDecision,
      state: previous ? 'finalized' : movement.state,
      targetClassId: previous?.targetClassId ?? (suggestedDecision === 'repeat' ? student.classId : destinationClass?.id ?? null),
      targetClassName: previous?.targetClassName ?? (suggestedDecision === 'repeat'
        ? student.className ?? null : destinationClass?.name ?? null),
      targetLevel,
      targetAcademicLevel: previous?.targetAcademicLevel ?? (student.studentType === 'etudiant'
        ? (suggestedDecision === 'repeat' ? student.academicLevel
          : suggestedDecision === 'graduated' ? null : movement.progression?.targetLevel ?? student.academicLevel)
        : student.academicLevel),
      canDecide: !previous && complete,
      canPromoteAutomatically: mode === 'automatic' && !previous && complete && movement.state === 'ready',
      reason: previous?.reason ?? movement.reason,
      method: previous?.method ?? null,
      decidedAt: previous?.decidedAt ?? null,
    };
  });
  const stats = {
    total: items.length,
    ready: items.filter((item) => item.state === 'ready').length,
    promoted: items.filter((item) => item.suggestedDecision === 'promoted').length,
    repeat: items.filter((item) => item.suggestedDecision === 'repeat').length,
    graduated: items.filter((item) => item.suggestedDecision === 'graduated').length,
    pending: items.filter((item) => item.state === 'pending').length,
    blocked: items.filter((item) => item.state === 'blocked').length,
    finalized: items.filter((item) => item.state === 'finalized').length,
  };
  return { range, profile, periods, termLabels: annual.labels, items, classes: classRows, classLevels, paths, stats };
}

function withPromotionTransaction(action) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const value = action();
    db.exec('COMMIT');
    return value;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction already closed */ }
    throw error;
  }
}

const promotionDecisionSchema = z.object({
  studentId: z.string().min(1).max(80),
  decision: z.enum(['promoted', 'repeat', 'graduated']),
  targetClassId: z.string().max(80).nullable().optional(),
  targetAcademicLevel: z.string().max(30).nullable().optional(),
  reason: z.string().max(500).nullable().optional(),
});

router.get('/promotions', asyncHandler(async (req, res) => {
  requirePromotionManager(req.user);
  const schoolId = schoolIdOf(req.user);
  const requestedYear = typeof req.query.academicYear === 'string' && req.query.academicYear.trim()
    ? req.query.academicYear : currentAcademicYear();
  const range = academicYearRange(requestedYear);
  if (!range) throw badRequest('Année scolaire invalide. Utilisez le format 2025-2026.');
  const settings = promotionSettingsFor(schoolId);
  const classId = typeof req.query.classId === 'string' && req.query.classId ? req.query.classId : null;
  const context = promotionContext({ schoolId, academicYear: range.year, classId, mode: settings.mode });
  const closure = get(
    `SELECT academic_year AS academicYear, mode, student_count AS studentCount,
            closed_by AS closedBy, closed_at AS closedAt
       FROM promotion_closures WHERE school_id = ? AND academic_year = ?`,
    schoolId, range.year,
  ) ?? null;
  const years = all(
    `SELECT academic_year AS academicYear FROM promotion_closures WHERE school_id = ?
     UNION SELECT academic_year AS academicYear FROM grades WHERE school_id = ? AND academic_year IS NOT NULL AND academic_year <> ''
     ORDER BY academicYear DESC`,
    schoolId, schoolId,
  ).map((row) => row.academicYear);
  res.json({
    academicYear: range.year,
    settings,
    closure,
    years: [...new Set([currentAcademicYear(), range.year, ...years])].sort((left, right) => right.localeCompare(left)),
    periods: context.periods,
    termLabels: context.termLabels,
    profile: {
      country: context.profile.country, scale: context.profile.scale, passing: context.profile.passing,
      periodLabel: context.profile.periodLabel,
    },
    classes: context.classes,
    classLevels: context.classLevels,
    paths: context.paths,
    items: context.items,
    stats: context.stats,
  });
}));

router.patch('/promotions/settings', asyncHandler(async (req, res) => {
  requirePromotionManager(req.user);
  const data = parseBody(z.object({ mode: z.enum(['automatic', 'manual']) }), req.body ?? {});
  const schoolId = schoolIdOf(req.user);
  const updatedAt = now();
  run(
    `INSERT INTO promotion_settings (school_id, mode, updated_by, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(school_id) DO UPDATE SET mode = excluded.mode, updated_by = excluded.updated_by,
       updated_at = excluded.updated_at`,
    schoolId, data.mode, req.user.id, updatedAt,
  );
  recordAudit({
    req, action: 'passage.mode_modifie', entity: 'promotion_settings', entityId: schoolId,
    after: { mode: data.mode },
  });
  res.json({ settings: promotionSettingsFor(schoolId) });
}));

router.put('/promotions/paths', asyncHandler(async (req, res) => {
  requirePromotionManager(req.user);
  const data = parseBody(z.object({
    paths: z.array(z.object({
      sourceLevel: z.string().trim().min(1).max(80),
      targetLevel: z.string().trim().max(80).nullable().optional(),
      graduates: z.boolean().default(false),
    })).max(500),
  }), req.body ?? {});
  const schoolId = schoolIdOf(req.user);
  const levels = new Set(all(
    `SELECT DISTINCT trim(level) AS level FROM classes
      WHERE school_id = ? AND trim(COALESCE(level, '')) <> ''`,
    schoolId,
  ).map((item) => String(item.level ?? '')));
  const seen = new Set();
  const paths = data.paths.map((item) => {
    const targetLevel = item.graduates ? null : String(item.targetLevel ?? '').trim();
    if (seen.has(item.sourceLevel)) throw badRequest(`Le niveau source ${item.sourceLevel} est configuré plusieurs fois.`);
    seen.add(item.sourceLevel);
    if (!levels.has(item.sourceLevel)) throw badRequest(`Le niveau source ${item.sourceLevel} n'existe pas dans cet établissement.`);
    if (item.graduates && item.targetLevel) throw badRequest(`Un niveau diplômant ne peut pas avoir de classe de destination.`);
    if (!item.graduates && !targetLevel) throw badRequest(`Choisissez un niveau de destination ou marquez ${item.sourceLevel} comme diplômant.`);
    if (targetLevel && targetLevel === item.sourceLevel) throw badRequest(`Le niveau de destination doit être différent de ${item.sourceLevel}.`);
    if (targetLevel && !levels.has(targetLevel)) throw badRequest(`Le niveau de destination ${targetLevel} n'existe pas dans cet établissement.`);
    return { sourceLevel: item.sourceLevel, targetLevel, graduates: item.graduates };
  });
  const before = all(
    `SELECT source_level AS sourceLevel, target_level AS targetLevel, graduates
       FROM promotion_paths WHERE school_id = ? ORDER BY source_level COLLATE NOCASE`,
    schoolId,
  ).map((item) => ({ ...item, graduates: Boolean(item.graduates) }));
  const updatedAt = now();
  withPromotionTransaction(() => {
    run('DELETE FROM promotion_paths WHERE school_id = ?', schoolId);
    for (const item of paths) {
      run(
        `INSERT INTO promotion_paths (id, school_id, source_level, target_level, graduates, updated_by, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        uid('pp'), schoolId, item.sourceLevel, item.targetLevel, item.graduates ? 1 : 0, req.user.id, updatedAt,
      );
    }
  });
  recordAudit({
    req, action: 'passage.parcours_modifie', entity: 'promotion_paths', entityId: schoolId,
    before, after: paths,
  });
  res.json({ paths });
}));

/**
 * Clôture une année scolaire : décisions automatiques ou manuelles, puis
 * verrouillage. Utilisée par la route de délibération et par la tâche de fin
 * d'année ; `submitted` est vide en mode automatique.
 */
export function closePromotionYear({ schoolId, range, submitted = [], actorId }) {
  const decidedAt = now();
  return withPromotionTransaction(() => {
  if (get('SELECT id FROM promotion_closures WHERE school_id = ? AND academic_year = ?', schoolId, range.year)) {
    throw badRequest(`L'année scolaire ${range.year} est déjà clôturée. Les décisions sont définitives.`);
  }
  const settings = promotionSettingsFor(schoolId);
  const context = promotionContext({ schoolId, academicYear: range.year, mode: settings.mode });
  if (!context.items.length) throw badRequest('Aucun élève actif à faire passer pour cette année scolaire.');

  const finalDecisions = [];
  if (settings.mode === 'automatic') {
    if (submitted.length) throw badRequest('Le mode automatique calcule les décisions à partir des moyennes finales.');
    const blocked = context.items.filter((item) => !item.canPromoteAutomatically);
    if (blocked.length) {
      const names = blocked.slice(0, 8).map((item) => `${item.studentName}${item.reason ? ` (${item.reason})` : ''}`).join('; ');
      throw badRequest(`Clôture automatique impossible : ${blocked.length} élève(s) ont des résultats incomplets ou une progression non définie. ${names}`);
    }
    for (const item of context.items) {
      finalDecisions.push({
        item,
        decision: item.suggestedDecision,
        targetClassId: item.suggestedDecision === 'promoted' ? item.targetClassId : null,
        targetAcademicLevel: item.suggestedDecision === 'promoted' ? item.targetAcademicLevel : null,
        reason: item.suggestedDecision === 'promoted' || item.suggestedDecision === 'graduated'
          ? 'Décision automatique selon la moyenne annuelle et le seuil de réussite de l’établissement.'
          : 'Redoublement automatique : moyenne annuelle inférieure au seuil de réussite.',
      });
    }
  } else {
    const byStudent = new Map(submitted.map((decision) => [decision.studentId, decision]));
    if (byStudent.size !== submitted.length || byStudent.size !== context.items.length
        || context.items.some((item) => !byStudent.has(item.studentId))) {
      throw badRequest('La délibération manuelle doit contenir une décision pour chaque élève actif, sans doublon.');
    }
    const incomplete = context.items.filter((item) => !item.canDecide);
    if (incomplete.length) {
      const names = incomplete.slice(0, 8).map((item) => `${item.studentName}${item.reason ? ` (${item.reason})` : ''}`).join('; ');
      throw badRequest(`Délibération impossible : les résultats annuels sont incomplets pour ${incomplete.length} élève(s). ${names}`);
    }
    for (const item of context.items) {
      const choice = byStudent.get(item.studentId);
      let targetClassId = null;
      let targetAcademicLevel = null;
      if (choice.decision === 'promoted' && item.studentType === 'etudiant') {
        targetAcademicLevel = String(choice.targetAcademicLevel ?? item.targetAcademicLevel ?? '').trim();
        if (!targetAcademicLevel || targetAcademicLevel === item.academicLevel) {
          throw badRequest(`Indiquez un niveau universitaire supérieur pour ${item.studentName}.`);
        }
      } else if (choice.decision === 'promoted') {
        targetClassId = String(choice.targetClassId ?? item.targetClassId ?? '').trim();
        if (!targetClassId || targetClassId === item.classId
            || !get('SELECT id FROM classes WHERE id = ? AND school_id = ?', targetClassId, schoolId)) {
          throw badRequest(`Choisissez une autre classe de destination valide pour ${item.studentName}.`);
        }
      }
      finalDecisions.push({
        item,
        decision: choice.decision,
        targetClassId,
        targetAcademicLevel,
        reason: choice.reason?.trim() || null,
      });
    }
  }

  for (const entry of finalDecisions) {
    const { item, decision, reason } = entry;
    const student = get(
      `SELECT id, school_id AS schoolId, student_type AS studentType, class_id AS classId,
              program_id AS programId, academic_level AS academicLevel, status
         FROM students WHERE id = ? AND school_id = ?`,
      item.studentId, schoolId,
    );
    if (!student || student.status !== 'actif') {
      throw badRequest(`L'élève ${item.studentName} n'est plus dans le périmètre de la délibération.`);
    }
    const sourceClassId = student.classId;
    const sourceLevel = item.sourceLevel;
    let targetClassId = decision === 'repeat' ? sourceClassId : entry.targetClassId;
    let targetLevel = decision === 'repeat' ? sourceLevel : null;
    if (decision === 'promoted' && item.studentType !== 'etudiant') {
      const targetClass = get('SELECT id, level FROM classes WHERE id = ? AND school_id = ?', targetClassId, schoolId);
      if (!targetClass) throw badRequest(`La classe de destination de ${item.studentName} n'appartient pas à cet établissement.`);
      targetLevel = targetClass.level;
      run('UPDATE students SET class_id = ?, updated_at = ? WHERE id = ? AND school_id = ?',
        targetClassId, decidedAt, student.id, schoolId);
    } else if (decision === 'promoted' && item.studentType === 'etudiant') {
      targetLevel = entry.targetAcademicLevel;
      run('UPDATE students SET academic_level = ?, updated_at = ? WHERE id = ? AND school_id = ?',
        targetLevel, decidedAt, student.id, schoolId);
    } else if (decision === 'graduated') {
      targetClassId = null;
      targetLevel = null;
      run("UPDATE students SET status = 'diplome', updated_at = ? WHERE id = ? AND school_id = ?",
        decidedAt, student.id, schoolId);
    }
    const savedAverage = Number(item.average);
    run(
      `INSERT INTO student_promotions (
        id, school_id, student_id, academic_year, source_class_id, target_class_id,
        source_level, target_level, source_program_id, source_academic_level,
        target_academic_level, average, average_on_scale, scale, passing_threshold,
        decision, method, reason, decided_by, decided_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      uid('prm'), schoolId, student.id, range.year, sourceClassId, targetClassId,
      sourceLevel, targetLevel, student.programId, student.academicLevel,
      decision === 'promoted' && student.studentType === 'etudiant' ? entry.targetAcademicLevel : student.academicLevel,
      Number.isFinite(savedAverage) ? savedAverage : null, item.averageOnScale,
      item.scale, item.threshold, decision, settings.mode, reason, actorId,
      decidedAt, decidedAt, decidedAt,
    );
  }

  run(
    `INSERT INTO promotion_closures (id, school_id, academic_year, mode, student_count, closed_by, closed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    uid('pcl'), schoolId, range.year, settings.mode, finalDecisions.length, actorId, decidedAt,
  );
  return { academicYear: range.year, mode: settings.mode, studentCount: finalDecisions.length, closedAt: decidedAt };
  });
}

router.post('/promotions/close', asyncHandler(async (req, res) => {
  requirePromotionManager(req.user);
  const data = parseBody(z.object({
    academicYear: z.string().min(9).max(9),
    decisions: z.array(promotionDecisionSchema).max(5000).optional(),
  }), req.body ?? {});
  const range = academicYearRange(data.academicYear);
  if (!range) throw badRequest('Année scolaire invalide. Utilisez le format 2025-2026.');
  const schoolId = schoolIdOf(req.user);
  const result = closePromotionYear({ schoolId, range, submitted: data.decisions ?? [], actorId: req.user.id });
  recordAudit({
    req, action: 'passage.annee_cloturee', entity: 'promotion_closure',
    entityId: `${schoolId}:${result.academicYear}`,
    after: { academicYear: result.academicYear, mode: result.mode, studentCount: result.studentCount },
  });
  res.json({ closure: result });
}));

/** Lignes de notes (une ligne = une évaluation) pour une période et un périmètre. */
function gradeRows({ user, term, academicYear = currentAcademicYear(), classId = '', studentId = '' }) {
  const range = academicYearRange(academicYear);
  if (!range) throw badRequest('Année scolaire invalide. Utilisez le format 2025-2026.');
  const scope = parentScope(user);
  const school = schoolScope(user, 'g');
  const filters = ['g.term = ?', 'g.academic_year = ?', scope.sql, school.sql];
  const params = [term, range.year, ...scope.params, ...school.params];
  if (classId) { filters.push('s.class_id = ?'); params.push(classId); }
  if (studentId) { filters.push('g.student_id = ?'); params.push(studentId); }
  return all(
    `SELECT g.id, g.student_id AS studentId, s.first_name AS firstName, s.last_name AS lastName,
            s.matricule, s.class_id AS classId, c.name AS className, c.level,
            g.subject, g.term, g.academic_year AS academicYear, g.score, g.coefficient, g.kind, g.comment,
            g.evaluated_at AS evaluatedAt
       FROM grades g
       JOIN students s ON s.id = g.student_id AND s.school_id = g.school_id
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE ${filters.join(' AND ')}
      ORDER BY s.last_name COLLATE NOCASE, g.subject COLLATE NOCASE, g.evaluated_at`,
    ...params,
  ).map((row) => ({ ...row, studentName: `${row.firstName} ${row.lastName}` }));
}

/** Résultats consolidés par élève pour une période (moyennes pondérées). */
router.get('/results', asyncHandler(async (req, res) => {
  const term = typeof req.query.term === 'string' && req.query.term ? req.query.term : termNow();
  const academicYear = typeof req.query.academicYear === 'string' && req.query.academicYear
    ? req.query.academicYear : currentAcademicYear();
  const classId = typeof req.query.classId === 'string' ? req.query.classId : '';
  const schoolId = schoolIdOf(req.user);
  const tenant = get('SELECT country_code AS countryCode, country FROM tenants WHERE id = ?', schoolId);
  const profile = reportProfileFor(schoolId, { countryCode: tenant?.countryCode, country: tenant?.country });
  const catalog = subjectCatalog(schoolId);
  const rows = gradeRows({ user: req.user, term, academicYear, classId });
  const byStudent = groupResults(rows, catalog, { profile });

  const subjects = [...new Set(rows.map((row) => row.subject))].sort((a, b) => a.localeCompare(b, 'fr'));
  const perSubject = subjectStats([...byStudent.values()], subjects, profile);
  const { ranks, size } = ranksOf([...byStudent.values()]);

  const items = [...byStudent.values()].map((student) => {
    const rank = ranks.get(student.studentId) ?? null;
    return {
      studentId: student.studentId, studentName: student.studentName, matricule: student.matricule,
      classId: student.classId, className: student.className, level: student.level,
      subjects: student.subjects, average: student.average, appreciation: mentionFor(student.average, profile),
      mention: student.mention, rank, classSize: size,
      credits: student.credits, creditsValidated: student.creditsValidated,
      evaluations: student.evaluations,
    };
  });
  items.sort((a, b) => (b.average ?? -1) - (a.average ?? -1));

  /**
   * Option « blocage des bulletins en cas d'impayé » (module 2).
   * Désactivée par défaut : elle n'ajoute que des champs d'information aux
   * résultats, aucune donnée existante n'est retirée.
   */
  const finance = settingsOf(schoolIdOf(req.user));
  let blocked = 0;
  if (finance.blockReportsOnDebt) {
    for (const item of items) {
      const debt = studentDebt(item.studentId);
      const isBlocked = debt.balanceMinor > 0 && debt.balanceMinor >= finance.debtThresholdMinor;
      item.debtMinor = debt.balanceMinor;
      item.debtDueDate = debt.dueDate;
      item.reportBlocked = isBlocked;
      if (isBlocked) blocked += 1;
    }
  }

  const evaluated = items.filter((i) => i.average !== null);
  const classAverage = evaluated.length
    ? round2(evaluated.reduce((sum, i) => sum + i.average, 0) / evaluated.length)
    : null;
  const scope = parentScope(req.user);
  const yearSchool = schoolScope(req.user, 'g');
  const academicYears = all(
    `SELECT DISTINCT g.academic_year AS academicYear
       FROM grades g JOIN students s ON s.id = g.student_id AND s.school_id = g.school_id
      WHERE ${scope.sql} AND ${yearSchool.sql} AND g.academic_year IS NOT NULL AND g.academic_year <> ''
      ORDER BY g.academic_year DESC`,
    ...scope.params, ...yearSchool.params,
  ).map((row) => row.academicYear);

  res.json({
    term,
    academicYear: academicYearRange(academicYear).year,
    academicYears,
    items,
    subjects,
    subjectStats: Object.fromEntries(perSubject),
    profile: {
      country: profile.country, scale: profile.scale, passing: profile.passing,
      periodLabel: profile.periodLabel, mentions: profile.mentions,
    },
    kinds: EVALUATION_KINDS,
    stats: {
      eleves: items.length,
      moyenne: classAverage,
      reussite: evaluated.length
        ? Math.round((evaluated.filter((i) => toScale(i.average, profile.scale) >= profile.passing).length / evaluated.length) * 100)
        : 0,
      meilleure: evaluated[0]?.average ?? null,
      bulletinsBloques: blocked,
      blocageActif: finance.blockReportsOnDebt,
      evaluations: rows.length,
    },
  });
}));

/**
 * Bulletin d'un élève : moyennes par matière (pondérées par les évaluations),
 * moyenne de classe par matière, rang dans la matière, rang général, absences
 * et décision. C'est la source unique du bulletin imprimé.
 */
router.get('/report/:studentId', asyncHandler(async (req, res) => {
  const term = typeof req.query.term === 'string' && req.query.term ? req.query.term : termNow();
  const academicYear = typeof req.query.academicYear === 'string' && req.query.academicYear
    ? req.query.academicYear : currentAcademicYear();
  const range = academicYearRange(academicYear);
  if (!range) throw badRequest('Année scolaire invalide. Utilisez le format 2025-2026.');
  const scope = parentScope(req.user);
  const school = schoolScope(req.user, 's');
  const student = get(
    `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName, s.matricule, s.birth_date AS birthDate,
            s.gender, s.class_id AS classId, s.program_id AS programId, s.academic_level AS level,
            s.photo_thumb, s.photo_url, s.card_code AS cardCode, s.address,
            c.name AS className, c.level AS classLevel
       FROM students s LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
      WHERE s.id = ? AND ${scope.sql} AND ${school.sql}`,
    req.params.studentId, ...scope.params, ...school.params,
  );
  if (!student) throw notFound('Élève introuvable.');
  const isAdmin = req.user.role === 'admin';
  const isParent = req.user.role === 'parent';
  const services = enabledModuleCodesForUser(req.user);
  const canViewStudentPersonal = isAdmin || isParent || userHasStaffPermission(req.user, 'students.manage');
  const canViewFinance = services.has('paiements') && (isAdmin || isParent
    || userCanAccessStaffModule(req.user, 'finance')
    || userHasStaffPermission(req.user, 'finance.manage'));
  const canViewAttendance = services.has('presences') && (isAdmin || isParent
    || userCanAccessStaffModule(req.user, 'attendance'));

  const tenant = get(
    'SELECT name, city, country, country_code AS countryCode, email, phone FROM tenants WHERE id = ?',
    schoolIdOf(req.user),
  );
  // Modèle de bulletin du pays de l'établissement (échelle, périodes, mentions).
  const profile = reportProfileFor(schoolIdOf(req.user), {
    countryCode: tenant?.countryCode, country: tenant?.country,
  });
  const branding = brandingOf(schoolIdOf(req.user));
  const catalog = subjectCatalog(schoolIdOf(req.user));

  // Toute la classe pour situer l'élève (rang, moyenne de classe par matière).
  const rows = gradeRows({ user: req.user, term, academicYear: range.year, classId: student.classId ?? '' });
  const classStudents = groupResults(rows, catalog, { profile });
  const mine = classStudents.get(student.id) ?? groupResults(
    gradeRows({ user: req.user, term, academicYear: range.year, studentId: student.id }), catalog, { profile },
  ).get(student.id);
  const { ranks, size } = ranksOf([...classStudents.values()]);

  const subjects = Object.keys(mine?.subjects ?? {}).sort((a, b) => a.localeCompare(b, 'fr'));
  const stats = subjectStats([...classStudents.values()], subjects, profile);

  const subjectRanks = new Map();
  for (const subject of subjects) {
    const scores = [...classStudents.values()]
      .map((entry) => ({ id: entry.studentId, score: entry.subjects[subject]?.score }))
      .filter((entry) => entry.score !== null && entry.score !== undefined)
      .sort((a, b) => b.score - a.score);
    const position = scores.findIndex((entry) => entry.id === student.id);
    subjectRanks.set(subject, { rank: position >= 0 ? position + 1 : null, size: scores.length });
  }

  const lines = subjects.map((subject) => {
    const entry = mine?.subjects?.[subject] ?? null;
    const official = catalogEntry(catalog, subject);
    const stat = stats.get(subject) ?? {};
    return {
      subject,
      coefficient: entry?.coefficient ?? official?.coefficient ?? 1,
      credits: entry?.credits ?? official?.credits ?? 0,
      average: entry?.score ?? null,
      points: entry?.score !== null && entry?.score !== undefined
        ? round2(entry.score * (entry.coefficient ?? 1)) : null,
      comment: entry?.comment ?? null,
      classAverage: stat.average ?? null,
      best: stat.best ?? null,
      worst: stat.worst ?? null,
      rank: subjectRanks.get(subject)?.rank ?? null,
      classSize: subjectRanks.get(subject)?.size ?? 0,
      evaluations: entry?.evaluations ?? [],
      validated: entry?.score !== null && entry?.score !== undefined
        && toScale(entry.score, profile.scale) >= profile.passing && (entry?.credits ?? 0) > 0,
    };
  });

  const evaluated = [...classStudents.values()].filter((entry) => entry.average !== null);
  const classAverage = evaluated.length
    ? round2(evaluated.reduce((sum, entry) => sum + entry.average, 0) / evaluated.length)
    : null;
  const average = mine?.average ?? null;
  const university = (mine?.credits ?? 0) > 0;

  const financeSettings = canViewFinance ? settingsOf(schoolIdOf(req.user)) : null;
  const debt = canViewFinance ? studentDebt(student.id) : null;
  const finance = financeSettings && debt ? {
    balanceMinor: debt.balanceMinor, dueDate: debt.dueDate,
    blocked: financeSettings.blockReportsOnDebt
      && debt.balanceMinor > 0 && debt.balanceMinor >= financeSettings.debtThresholdMinor,
    blockActive: financeSettings.blockReportsOnDebt,
    thresholdMinor: financeSettings.debtThresholdMinor,
    balance: fromMinor(debt.balanceMinor, financeSettings.currency), currency: financeSettings.currency,
  } : null;

  res.json({
    term,
    period: { term, year: range.year },
    school: {
      name: tenant?.name ?? 'Établissement', city: tenant?.city ?? '', country: tenant?.country ?? '',
      countryCode: tenant?.countryCode ?? null,
      ministry: profile.ministry, division: profile.division,
      signature: branding.signature, signerName: branding.signerName, signerTitle: branding.signerTitle,
      stamp: branding.stamp,
      address: '', motto: '',
      email: tenant?.email ?? null, phone: tenant?.phone ?? null,
    },
    student: {
      id: student.id, name: `${student.firstName} ${student.lastName}`, firstName: student.firstName,
      lastName: student.lastName, matricule: student.matricule, className: student.className,
      level: student.classLevel ?? student.level,
      birthDate: canViewStudentPersonal ? student.birthDate : null,
      gender: canViewStudentPersonal ? student.gender : null,
      // Photo d'identité (facultative) et code de carte : le bulletin officiel
      // porte la photo de l'élève et un code de vérification scannable.
      photo: student.photo_thumb || student.photo_url || null,
      cardCode: student.cardCode || null,
      address: canViewStudentPersonal ? student.address || null : null,
    },
    lines,
    general: {
      average, classAverage, rank: ranks.get(student.id) ?? null, classSize: size,
      totalPoints: mine ? round2(mine.total) : null,
      totalCoefficients: mine?.coef ?? 0,
      mention: mentionFor(average, profile),
      decision: decisionFor(average, { university, profile }),
      scale: profile.scale, passing: profile.passing,
      averageOnScale: toScale(average, profile.scale),
      classAverageOnScale: toScale(classAverage, profile.scale),
      successRate: evaluated.length
        ? Math.round((evaluated.filter((entry) => toScale(entry.average, profile.scale) >= profile.passing).length / evaluated.length) * 100)
        : 0,
      credits: mine?.credits ?? 0,
      creditsValidated: mine?.creditsValidated ?? 0,
      university,
    },
    attendance: canViewAttendance ? attendanceSummary(student.id) : null,
    // Montants, échéances et blocages financiers ne quittent l'API que pour
    // les profils autorisés à consulter la finance de l'établissement.
    finance,
    profile: {
      code: profile.code, country: profile.country, ministry: profile.ministry,
      division: profile.division, scale: profile.scale, passing: profile.passing,
      periodLabel: profile.periodLabel, periods: profile.howManyPeriods,
      documentTitle: profile.documentTitle,
      headings: profile.headings, signatures: profile.signatures, mentions: profile.mentions,
      usesGenericBase: profile.usesGenericBase,
      validation: profile.validation, emblem: profile.emblem, blocks: profile.blocks,
    },
    kinds: EVALUATION_KINDS,
    generatedAt: now(),
  });
}));

router.get('/', asyncHandler(async (req, res) => {
  const requestedYear = typeof req.query.academicYear === 'string' && req.query.academicYear
    ? req.query.academicYear : currentAcademicYear();
  const range = academicYearRange(requestedYear);
  if (!range) throw badRequest('Année scolaire invalide. Utilisez le format 2025-2026.');
  const scope = parentScope(req.user);
  const school = schoolScope(req.user, 'g');
  const filters = ['g.academic_year = ?', scope.sql, school.sql];
  const params = [range.year, ...scope.params, ...school.params];
  if (req.query.studentId) { filters.push('g.student_id = ?'); params.push(req.query.studentId); }
  if (req.query.term) { filters.push('g.term = ?'); params.push(req.query.term); }
  if (req.query.subject) { filters.push('g.subject = ?'); params.push(req.query.subject); }
  const items = all(
    `SELECT g.id, g.student_id AS studentId, g.subject, g.term, g.academic_year AS academicYear,
            g.score, g.coefficient, g.kind, g.evaluated_at AS evaluatedAt, g.comment,
            s.first_name || ' ' || s.last_name AS studentName
       FROM grades g JOIN students s ON s.id = g.student_id AND s.school_id = g.school_id
      WHERE ${filters.join(' AND ')}
      ORDER BY g.evaluated_at DESC LIMIT 300`,
    ...params,
  );
  res.json({ academicYear: range.year, items, kinds: EVALUATION_KINDS });
}));

router.post('/', asyncHandler(async (req, res) => {
  if (!canManageGrades(req.user)) throw forbidden('Votre rôle ne permet pas de modifier les notes.');
  const data = parseBody(schema, req.body);
  const school = schoolScope(req.user);
  if (!get(`SELECT id FROM students s WHERE s.id = ? AND ${school.sql}`, data.studentId, ...school.params)) {
    throw badRequest('Élève introuvable dans cet établissement.');
  }
  if (data.teacherId && !get('SELECT id FROM teachers WHERE id = ? AND school_id = ?', data.teacherId, schoolIdOf(req.user))) {
    throw badRequest('Enseignant introuvable dans cet établissement.');
  }
  if (data.kind && !isKind(data.kind)) throw badRequest('Type d’évaluation inconnu.');
  const id = uid('grd');
  const ts = now();
  const evaluatedAt = data.evaluatedAt || ts;
  const academicYear = data.academicYear
    ? academicYearRange(data.academicYear)?.year
    : academicYearForDate(evaluatedAt);
  if (!academicYear) throw badRequest('Année scolaire ou date d’évaluation invalide.');
  assertBulletinOpen(schoolIdOf(req.user), data.studentId, data.term, academicYear);
  if (get('SELECT id FROM promotion_closures WHERE school_id = ? AND academic_year = ?', schoolIdOf(req.user), academicYear)) {
    throw badRequest(`L’année scolaire ${academicYear} est clôturée : ses notes ne peuvent plus être modifiées.`);
  }
  run(
    `INSERT INTO grades (id, student_id, subject, term, score, max_score, coefficient, kind, evaluated_at,
       academic_year, teacher_id, comment, school_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 20, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, data.studentId, data.subject, data.term, data.score, data.coefficient,
    isKind(data.kind) ? data.kind : 'devoir', evaluatedAt, academicYear,
    data.teacherId || null, data.comment ?? null,
    schoolIdOf(req.user), ts, ts,
  );
  recordAudit({
    req, action: 'note.ajoutee', entity: 'grade', entityId: id,
    after: { eleve: data.studentId, matiere: data.subject, note: data.score, poids: data.coefficient, periode: data.term, type: data.kind ?? 'devoir' },
  });
  void notifyGrade({
    studentId: data.studentId, subject: data.subject, score: data.score, term: data.term,
    schoolId: schoolIdOf(req.user),
  });
  res.status(201).json({ grade: get('SELECT * FROM grades WHERE id = ?', id) });
}));

router.patch('/:id', asyncHandler(async (req, res) => {
  if (!canManageGrades(req.user)) throw forbidden('Votre rôle ne permet pas de modifier les notes.');
  const school = schoolScope(req.user, 'g');
  const existing = get(`SELECT * FROM grades g WHERE g.id = ? AND ${school.sql}`, req.params.id, ...school.params);
  if (!existing) throw notFound('Note introuvable.');
  const data = parseBody(schema.partial(), req.body);
  if (data.kind !== undefined && data.kind !== null && !isKind(data.kind)) throw badRequest('Type d’évaluation inconnu.');
  if (data.studentId && !get('SELECT id FROM students WHERE id = ? AND school_id = ?', data.studentId, schoolIdOf(req.user))) {
    throw badRequest('Élève introuvable dans cet établissement.');
  }
  if (data.teacherId && !get('SELECT id FROM teachers WHERE id = ? AND school_id = ?', data.teacherId, schoolIdOf(req.user))) {
    throw badRequest('Enseignant introuvable dans cet établissement.');
  }
  const targetAcademicYear = data.academicYear
    ? academicYearRange(data.academicYear)?.year
    : data.evaluatedAt !== undefined
      ? academicYearForDate(data.evaluatedAt || existing.created_at)
      : existing.academic_year || academicYearForDate(existing.evaluated_at || existing.created_at);
  if (!targetAcademicYear) throw badRequest('Année scolaire ou date d’évaluation invalide.');
  if (existing.academic_year && get('SELECT id FROM promotion_closures WHERE school_id = ? AND academic_year = ?', schoolIdOf(req.user), existing.academic_year)) {
    throw badRequest(`L’année scolaire ${existing.academic_year} est clôturée : ses notes ne peuvent plus être modifiées.`);
  }
  if (get('SELECT id FROM promotion_closures WHERE school_id = ? AND academic_year = ?', schoolIdOf(req.user), targetAcademicYear)) {
    throw badRequest(`L’année scolaire ${targetAcademicYear} est clôturée : ses notes ne peuvent plus être modifiées.`);
  }
  // Bulletin signé par le titulaire : ni la note d'origine ni la nouvelle ne peuvent bouger.
  assertBulletinOpen(schoolIdOf(req.user), existing.student_id, existing.term, existing.academic_year);
  assertBulletinOpen(schoolIdOf(req.user), data.studentId ?? existing.student_id, data.term ?? existing.term, targetAcademicYear);
  const map = {
    studentId: 'student_id', subject: 'subject', term: 'term', score: 'score', kind: 'kind',
    coefficient: 'coefficient', teacherId: 'teacher_id', comment: 'comment', evaluatedAt: 'evaluated_at',
  };
  const fields = [];
  const params = [];
  for (const [key, column] of Object.entries(map)) {
    if (data[key] !== undefined) {
      if (key === 'score' && (data.score < 0 || data.score > 20)) throw badRequest('La note doit être comprise entre 0 et 20.');
      if (key === 'kind' && !isKind(data.kind)) continue;
      fields.push(`${column} = ?`);
      params.push(key === 'teacherId' ? data[key] || null : data[key] ?? null);
    }
  }
  if (targetAcademicYear !== existing.academic_year) {
    fields.push('academic_year = ?');
    params.push(targetAcademicYear);
  }
  if (!fields.length) throw badRequest('Aucune modification fournie.');
  fields.push('updated_at = ?');
  params.push(now(), req.params.id);
  run(`UPDATE grades SET ${fields.join(', ')} WHERE id = ?`, ...params);
  const updated = get('SELECT * FROM grades WHERE id = ?', req.params.id);
  recordAudit({
    req,
    action: 'note.modifiee',
    entity: 'grade',
    entityId: req.params.id,
    before: {
      eleve: existing.student_id, matiere: existing.subject, note: existing.score,
      coefficient: existing.coefficient, trimestre: existing.term, type: existing.kind, commentaire: existing.comment,
    },
    after: {
      eleve: updated.student_id, matiere: updated.subject, note: updated.score,
      coefficient: updated.coefficient, trimestre: updated.term, type: updated.kind, commentaire: updated.comment,
      motif: data.comment ?? null,
    },
  });
  if (Number(existing.score) !== Number(updated.score) || existing.subject !== updated.subject
    || existing.term !== updated.term) {
    void notifyStudent(updated.student_id, {
      kind: 'note',
      title: `Note modifiée en ${updated.subject}`,
      body: `La note de ${updated.subject} (${updated.term}) est désormais de ${updated.score}/20`
        + `${Number(existing.score) !== Number(updated.score) ? ` (auparavant ${existing.score}/20)` : ''}.`,
      link: '/app/mes-enfants',
    });
  }
  res.json({ grade: updated });
}));

router.delete('/:id', asyncHandler(async (req, res) => {
  if (!canManageGrades(req.user)) throw forbidden('Votre rôle ne permet pas de modifier les notes.');
  const school = schoolScope(req.user, 'g');
  if (!get(`SELECT id FROM grades g WHERE g.id = ? AND ${school.sql}`, req.params.id, ...school.params)) {
    throw notFound('Note introuvable.');
  }
  const removed = get('SELECT * FROM grades WHERE id = ?', req.params.id);
  if (removed.academic_year && get('SELECT id FROM promotion_closures WHERE school_id = ? AND academic_year = ?', schoolIdOf(req.user), removed.academic_year)) {
    throw badRequest(`L’année scolaire ${removed.academic_year} est clôturée : ses notes ne peuvent plus être modifiées.`);
  }
  assertBulletinOpen(schoolIdOf(req.user), removed.student_id, removed.term, removed.academic_year);
  run('DELETE FROM grades WHERE id = ?', req.params.id);
  recordAudit({
    req,
    action: 'note.supprimee',
    entity: 'grade',
    entityId: req.params.id,
    before: {
      eleve: removed.student_id, matiere: removed.subject, note: removed.score,
      coefficient: removed.coefficient, trimestre: removed.term, type: removed.kind,
    },
  });
  res.json({ ok: true });
}));

/* ─────────────────── Publication des résultats aux familles ───────────────── */

const firstNameOf = (fullName = '') => String(fullName).trim().split(/\s+/)[0] || '';

/**
 * Publie les résultats d'un trimestre (toute l'école ou une classe) et prévient
 * chaque famille par notification, e-mail **et** SMS, avec la moyenne et le rang
 * de son enfant. Les bulletins bloqués pour impayé (option de la direction) ne
 * partent pas : le parent est invité à régulariser d'abord.
 */
router.post('/publish', asyncHandler(async (req, res) => {
  if (!canPublishGrades(req.user)) throw forbidden('Votre rôle ne permet pas de publier les résultats.');
  const data = parseBody(z.object({
    term: z.string().min(3).max(30).optional(),
    academicYear: z.string().min(9).max(9).optional(),
    classId: z.string().max(60).nullable().optional(),
    title: z.string().max(160).nullable().optional(),
    body: z.string().max(1000).nullable().optional(),
    limit: z.coerce.number().int().min(1).max(400).default(200),
  }), req.body ?? {});

  const term = data.term || termNow();
  const range = academicYearRange(data.academicYear || currentAcademicYear());
  if (!range) throw badRequest('Année scolaire invalide. Utilisez le format 2025-2026.');
  const classId = data.classId || '';
  const catalog = subjectCatalog(schoolIdOf(req.user));
  const rows = gradeRows({ user: req.user, term, academicYear: range.year, classId });
  if (!rows.length) throw badRequest('Aucune note enregistrée pour cette période : rien à publier.');

  const byStudent = groupResults(rows, catalog);
  const { ranks, size } = ranksOf([...byStudent.values()]);
  const finance = settingsOf(schoolIdOf(req.user));
  const className = classId
    ? get('SELECT name FROM classes WHERE id = ? AND school_id = ?', classId, schoolIdOf(req.user))?.name ?? null
    : null;

  const publicationId = uid('pub');
  const ts = now();
  const title = data.title?.trim() || `Résultats ${term}${className ? ` · ${className}` : ''}`;
  const intro = data.body?.trim()
    || 'Les résultats de la période sont publiés. Vous pouvez consulter le bulletin détaillé dans votre espace.';

  let notified = 0;
  let skipped = 0;
  const targets = [];
  for (const student of byStudent.values()) {
    if (student.average === null || student.average === undefined) { skipped += 1; continue; }
    if (finance.blockReportsOnDebt) {
      const debt = studentDebt(student.studentId);
      if (debt.balanceMinor > 0 && debt.balanceMinor >= finance.debtThresholdMinor) { skipped += 1; continue; }
    }
    targets.push(student);
    if (targets.length >= data.limit) break;
  }

  run(
    `INSERT INTO result_publications (id, tenant_id, term, academic_year, class_id, class_name, title, body,
       published_by, published_by_name, recipients, published_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    publicationId, schoolIdOf(req.user), term, range.year, classId || null, className, title, intro,
    req.user.id, req.user.name ?? null, targets.length, ts, ts,
  );

  // Par paquets de 6 : un e-mail par famille, sans dépasser le temps de réponse.
  for (let index = 0; index < targets.length; index += 6) {
    const batch = targets.slice(index, index + 6);
    await Promise.all(batch.map((student) => {
      const rank = ranks.get(student.studentId) ?? null;
      const average = Math.round(student.average * 100) / 100;
      return notifyStudent(student.studentId, {
        kind: 'resultats',
        title: `${title} — ${firstNameOf(student.studentName)}`,
        body: `${intro} ${firstNameOf(student.studentName)} : moyenne ${average}/20${rank ? `, rang ${rank} sur ${size}` : ''}.`,
        sms: `School Net : résultats ${term} de ${firstNameOf(student.studentName)} : ${average}/20${rank ? ` (rang ${rank}/${size})` : ''}. Détail sur votre espace.`,
        link: '/app/resultats',
      });
    }));
    notified += batch.length;
  }

  recordAudit({
    req, action: 'resultats.publies', entity: 'result_publication', entityId: publicationId,
    after: { term, academicYear: range.year, classId: classId || null, eleves: targets.length, ignores: skipped },
  });

  res.status(201).json({
    publication: {
      id: publicationId, term, academicYear: range.year, classId: classId || null, className, title, body: intro,
      recipients: targets.length, publishedAt: ts, publishedByName: req.user.name ?? null,
    },
    notified,
    skipped,
    total: byStudent.size,
  });
}));

/** Les publications de résultats : journal de l'école, filtre côté familles. */
router.get('/publications', asyncHandler(async (req, res) => {
  const schoolId = schoolIdOf(req.user);
  const isParent = req.user.role === 'parent';
  const params = [schoolId ?? ''];
  let filter = 'p.tenant_id = ?';
  if (isParent) {
    filter += ` AND (p.class_id IS NULL OR p.class_id IN (
      SELECT s.class_id FROM students s
       WHERE s.school_id = p.tenant_id
         AND (s.guardian_user_id = ? OR lower(s.guardian_email) = lower(?))))`;
    params.push(req.user.id, req.user.email ?? '');
  }
  const items = all(
    `SELECT p.* FROM result_publications p WHERE ${filter} ORDER BY p.published_at DESC LIMIT 40`,
    ...params,
  ).map((row) => ({
    id: row.id, term: row.term, academicYear: row.academic_year,
    classId: row.class_id, className: row.class_name,
    title: row.title, body: row.body, recipients: row.recipients,
    publishedAt: row.published_at, publishedByName: row.published_by_name,
  }));

  // Côté famille : la moyenne et le rang de chaque enfant pour la publication.
  // Le classement est calculé sur **toute la classe** (jamais sur les seules
  // notes de la famille) : sinon chaque enfant serait « 1er sur 1 ».
  let children = [];
  if (isParent && items.length) {
    const catalog = subjectCatalog(schoolId);
    const mine = all(
      `SELECT s.id, TRIM(COALESCE(s.first_name,'') || ' ' || COALESCE(s.last_name,'')) AS name, s.class_id AS classId
         FROM students s
        WHERE s.school_id = ? AND (s.guardian_user_id = ? OR lower(s.guardian_email) = lower(?))`,
      schoolId ?? '', req.user.id, req.user.email ?? '',
    );
    for (const child of mine) {
      const classRows = child.classId && items[0].academicYear
        ? all(
          `SELECT g.id, g.student_id AS studentId, s.first_name AS firstName, s.last_name AS lastName,
                  s.matricule, s.class_id AS classId, c.name AS className, c.level,
                  g.subject, g.score, g.coefficient, g.kind, g.comment, g.evaluated_at AS evaluatedAt
             FROM grades g
             JOIN students s ON s.id = g.student_id AND s.school_id = g.school_id
             LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
            WHERE g.academic_year = ? AND g.term = ? AND s.class_id = ? AND g.school_id = ?
              AND (s.status IS NULL OR s.status = 'actif')`,
          items[0].academicYear, items[0].term, child.classId, schoolId ?? '',
        )
        : [];
      const byStudent = groupResults(classRows, catalog);
      const { ranks, size } = ranksOf([...byStudent.values()]);
      const entry = byStudent.get(child.id);
      children.push({
        studentId: child.id, name: child.name, className: entry?.className ?? null,
        term: items[0].term, average: entry?.average ?? null,
        rank: ranks.get(child.id) ?? null, classSize: size,
      });
    }
  }

  res.json({ items, children, canPublish: canPublishGrades(req.user) });
}));

export default router;
