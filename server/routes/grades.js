import { Router } from 'express';
import { z } from 'zod';
import { all, get, run, now, uid } from '../db.js';
import {
  parseBody, asyncHandler, notFound, forbidden, parentScope, termNow, badRequest, schoolScope, schoolIdOf,
} from '../helpers.js';
import { reportProfileFor, toScale, mentionFor, decisionFor } from '../reportProfiles.js';
import { recordAudit } from '../audit.js';
import { settingsOf, studentDebt } from '../finance.js';
import { fromMinor } from '../money.js';
import { notifyGrade, notifyStudent } from '../notify.js';
import { userHasStaffPermission } from '../roles.js';
import {
  EVALUATION_KINDS, groupResults, subjectStats, ranksOf, subjectCatalog, attendanceSummary,
  mentionOf, decisionOf, round2, catalogEntry,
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
  score: z.coerce.number().min(0, 'Note invalide.').max(20, 'La note doit être comprise entre 0 et 20.'),
  coefficient: z.coerce.number().int().min(1).max(10).default(1),
  kind: z.string().max(20).optional(),
  teacherId: z.string().nullable().optional(),
  comment: z.string().max(400).nullable().optional(),
  evaluatedAt: z.string().max(30).nullable().optional(),
});

const appreciation = (avg) => {
  if (avg === null) return 'Non évalué';
  if (avg >= 16) return 'Excellent';
  if (avg >= 14) return 'Très bien';
  if (avg >= 12) return 'Bien';
  if (avg >= 10) return 'Passable';
  return 'Insuffisant';
};

/** Lignes de notes (une ligne = une évaluation) pour une période et un périmètre. */
function gradeRows({ user, term, classId = '', studentId = '' }) {
  const scope = parentScope(user);
  const school = schoolScope(user, 'g');
  const filters = ['g.term = ?', scope.sql, school.sql, 's.status = ?'];
  const params = [term, ...scope.params, ...school.params, 'actif'];
  if (classId) { filters.push('s.class_id = ?'); params.push(classId); }
  if (studentId) { filters.push('g.student_id = ?'); params.push(studentId); }
  return all(
    `SELECT g.id, g.student_id AS studentId, s.first_name AS firstName, s.last_name AS lastName,
            s.matricule, s.class_id AS classId, c.name AS className, c.level,
            g.subject, g.score, g.coefficient, g.kind, g.comment, g.evaluated_at AS evaluatedAt
       FROM grades g
       JOIN students s ON s.id = g.student_id
       LEFT JOIN classes c ON c.id = s.class_id
      WHERE ${filters.join(' AND ')}
      ORDER BY s.last_name COLLATE NOCASE, g.subject COLLATE NOCASE, g.evaluated_at`,
    ...params,
  ).map((row) => ({ ...row, studentName: `${row.firstName} ${row.lastName}` }));
}

/** Résultats consolidés par élève pour une période (moyennes pondérées). */
router.get('/results', asyncHandler(async (req, res) => {
  const term = typeof req.query.term === 'string' && req.query.term ? req.query.term : termNow();
  const classId = typeof req.query.classId === 'string' ? req.query.classId : '';
  const catalog = subjectCatalog(schoolIdOf(req.user));
  const rows = gradeRows({ user: req.user, term, classId });
  const byStudent = groupResults(rows, catalog);

  const subjects = [...new Set(rows.map((row) => row.subject))].sort((a, b) => a.localeCompare(b, 'fr'));
  const perSubject = subjectStats([...byStudent.values()], subjects);
  const { ranks, size } = ranksOf([...byStudent.values()]);

  const items = [...byStudent.values()].map((student) => {
    const rank = ranks.get(student.studentId) ?? null;
    return {
      studentId: student.studentId, studentName: student.studentName, matricule: student.matricule,
      classId: student.classId, className: student.className, level: student.level,
      subjects: student.subjects, average: student.average, appreciation: appreciation(student.average),
      mention: mentionOf(student.average), rank, classSize: size,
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

  res.json({
    term,
    items,
    subjects,
    subjectStats: Object.fromEntries(perSubject),
    kinds: EVALUATION_KINDS,
    stats: {
      eleves: items.length,
      moyenne: classAverage,
      reussite: evaluated.length
        ? Math.round((evaluated.filter((i) => i.average >= 10).length / evaluated.length) * 100)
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
  const scope = parentScope(req.user);
  const school = schoolScope(req.user, 's');
  const student = get(
    `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName, s.matricule, s.birth_date AS birthDate,
            s.gender, s.class_id AS classId, s.program_id AS programId, s.academic_level AS level,
            s.photo_thumb, s.photo_url, s.card_code AS cardCode, s.address,
            c.name AS className, c.level AS classLevel
       FROM students s LEFT JOIN classes c ON c.id = s.class_id
      WHERE s.id = ? AND ${scope.sql} AND ${school.sql}`,
    req.params.studentId, ...scope.params, ...school.params,
  );
  if (!student) throw notFound('Élève introuvable.');

  const tenant = get(
    'SELECT name, city, country, country_code AS countryCode, email, phone FROM tenants WHERE id = ?',
    schoolIdOf(req.user),
  );
  // Modèle de bulletin du pays de l'établissement (échelle, périodes, mentions).
  const profile = reportProfileFor(schoolIdOf(req.user), {
    countryCode: tenant?.countryCode, country: tenant?.country,
  });
  const catalog = subjectCatalog(schoolIdOf(req.user));

  // Toute la classe pour situer l'élève (rang, moyenne de classe par matière).
  const rows = gradeRows({ user: req.user, term, classId: student.classId ?? '' });
  const classStudents = groupResults(rows, catalog);
  const mine = classStudents.get(student.id) ?? groupResults(gradeRows({ user: req.user, term, studentId: student.id }), catalog).get(student.id);
  const { ranks, size } = ranksOf([...classStudents.values()]);

  const subjects = Object.keys(mine?.subjects ?? {}).sort((a, b) => a.localeCompare(b, 'fr'));
  const stats = subjectStats([...classStudents.values()], subjects);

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
      validated: (entry?.score ?? 0) >= 10 && (entry?.credits ?? 0) > 0,
    };
  });

  const evaluated = [...classStudents.values()].filter((entry) => entry.average !== null);
  const classAverage = evaluated.length
    ? round2(evaluated.reduce((sum, entry) => sum + entry.average, 0) / evaluated.length)
    : null;
  const average = mine?.average ?? null;
  const university = (mine?.credits ?? 0) > 0;

  const finance = settingsOf(schoolIdOf(req.user));
  const debt = studentDebt(student.id);
  const blocked = finance.blockReportsOnDebt
    && debt.balanceMinor > 0 && debt.balanceMinor >= finance.debtThresholdMinor;

  res.json({
    term,
    period: { term, year: academicYear() },
    school: {
      name: tenant?.name ?? 'Établissement', city: tenant?.city ?? '', country: tenant?.country ?? '',
      countryCode: tenant?.countryCode ?? null,
      ministry: profile.ministry, division: profile.division,
      address: '', motto: '',
      email: tenant?.email ?? null, phone: tenant?.phone ?? null,
    },
    student: {
      id: student.id, name: `${student.firstName} ${student.lastName}`, firstName: student.firstName,
      lastName: student.lastName, matricule: student.matricule, className: student.className,
      level: student.classLevel ?? student.level, birthDate: student.birthDate, gender: student.gender,
      // Photo d'identité (facultative) et code de carte : le bulletin officiel
      // porte la photo de l'élève et un code de vérification scannable.
      photo: student.photo_thumb || student.photo_url || null,
      cardCode: student.cardCode || null,
      address: student.address || null,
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
        ? Math.round((evaluated.filter((entry) => entry.average >= 10).length / evaluated.length) * 100)
        : 0,
      credits: mine?.credits ?? 0,
      creditsValidated: mine?.creditsValidated ?? 0,
      university,
    },
    attendance: attendanceSummary(student.id),
    finance: {
      balanceMinor: debt.balanceMinor, dueDate: debt.dueDate, blocked,
      blockActive: finance.blockReportsOnDebt, thresholdMinor: finance.debtThresholdMinor,
      // Montant lisible : la base stocke des unités mineures, la devise peut
      // n'avoir aucune décimale (FCFA) ou deux (EUR/USD).
      balance: fromMinor(debt.balanceMinor, finance.currency), currency: finance.currency,
    },
    profile: {
      code: profile.code, country: profile.country, ministry: profile.ministry,
      division: profile.division, scale: profile.scale, passing: profile.passing,
      periodLabel: profile.periodLabel, periods: profile.howManyPeriods,
      documentTitle: profile.documentTitle,
      headings: profile.headings, signatures: profile.signatures,
    },
    kinds: EVALUATION_KINDS,
    generatedAt: now(),
  });
}));

const academicYear = () => {
  const date = new Date();
  const start = date.getMonth() >= 8 ? date.getFullYear() : date.getFullYear() - 1;
  return `${start}–${start + 1}`;
};

router.get('/', asyncHandler(async (req, res) => {
  const scope = parentScope(req.user);
  const school = schoolScope(req.user, 'g');
  const filters = [scope.sql, school.sql];
  const params = [...scope.params, ...school.params];
  if (req.query.studentId) { filters.push('g.student_id = ?'); params.push(req.query.studentId); }
  if (req.query.term) { filters.push('g.term = ?'); params.push(req.query.term); }
  if (req.query.subject) { filters.push('g.subject = ?'); params.push(req.query.subject); }
  const items = all(
    `SELECT g.id, g.student_id AS studentId, g.subject, g.term, g.score, g.coefficient, g.kind,
            g.evaluated_at AS evaluatedAt, g.comment,
            s.first_name || ' ' || s.last_name AS studentName
       FROM grades g JOIN students s ON s.id = g.student_id
      WHERE ${filters.join(' AND ')}
      ORDER BY g.evaluated_at DESC LIMIT 300`,
    ...params,
  );
  res.json({ items, kinds: EVALUATION_KINDS });
}));

router.post('/', asyncHandler(async (req, res) => {
  if (!canManageGrades(req.user)) throw forbidden('Votre rôle ne permet pas de modifier les notes.');
  const data = parseBody(schema, req.body);
  const school = schoolScope(req.user);
  if (!get(`SELECT id FROM students s WHERE s.id = ? AND ${school.sql}`, data.studentId, ...school.params)) {
    throw badRequest('Élève introuvable.');
  }
  if (data.kind && !isKind(data.kind)) throw badRequest('Type d’évaluation inconnu.');
  const id = uid('grd');
  const ts = now();
  run(
    `INSERT INTO grades (id, student_id, subject, term, score, max_score, coefficient, kind, evaluated_at,
       teacher_id, comment, school_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 20, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id, data.studentId, data.subject, data.term, data.score, data.coefficient,
    isKind(data.kind) ? data.kind : 'devoir',
    data.evaluatedAt || new Date().toISOString(), data.teacherId || null, data.comment ?? null,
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
    classId: z.string().max(60).nullable().optional(),
    title: z.string().max(160).nullable().optional(),
    body: z.string().max(1000).nullable().optional(),
    limit: z.coerce.number().int().min(1).max(400).default(200),
  }), req.body ?? {});

  const term = data.term || termNow();
  const classId = data.classId || '';
  const catalog = subjectCatalog(schoolIdOf(req.user));
  const rows = gradeRows({ user: req.user, term, classId });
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
    `INSERT INTO result_publications (id, tenant_id, term, class_id, class_name, title, body,
       published_by, published_by_name, recipients, published_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    publicationId, schoolIdOf(req.user), term, classId || null, className, title, intro,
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
    after: { term, classId: classId || null, eleves: targets.length, ignores: skipped },
  });

  res.status(201).json({
    publication: {
      id: publicationId, term, classId: classId || null, className, title, body: intro,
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
       WHERE s.guardian_user_id = ? OR lower(s.guardian_email) = lower(?)))`;
    params.push(req.user.id, req.user.email ?? '');
  }
  const items = all(
    `SELECT p.* FROM result_publications p WHERE ${filter} ORDER BY p.published_at DESC LIMIT 40`,
    ...params,
  ).map((row) => ({
    id: row.id, term: row.term, classId: row.class_id, className: row.class_name,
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
        WHERE s.guardian_user_id = ? OR lower(s.guardian_email) = lower(?)`,
      req.user.id, req.user.email ?? '',
    );
    for (const child of mine) {
      const classRows = child.classId
        ? all(
          `SELECT g.id, g.student_id AS studentId, s.first_name AS firstName, s.last_name AS lastName,
                  s.matricule, s.class_id AS classId, c.name AS className, c.level,
                  g.subject, g.score, g.coefficient, g.kind, g.comment, g.evaluated_at AS evaluatedAt
             FROM grades g
             JOIN students s ON s.id = g.student_id
             LEFT JOIN classes c ON c.id = s.class_id
            WHERE g.term = ? AND s.class_id = ? AND (s.school_id = ? OR s.tenant_id = ?)
              AND (s.status IS NULL OR s.status = 'actif')`,
          items[0].term, child.classId, schoolId ?? '', schoolId ?? '',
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
