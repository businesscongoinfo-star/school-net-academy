/**
 * Moteur de notation.
 *
 * Un élève peut avoir **plusieurs évaluations** par matière et par période
 * (devoir, composition, examen, oral, TP). Chaque évaluation porte un poids ;
 * la moyenne de la matière est la moyenne pondérée des évaluations, et la
 * moyenne générale est la moyenne des matières pondérée par leur coefficient
 * officiel (catalogue `subjects`).
 *
 * Les crédits (ECTS) servent au volet universitaire : sans modèle de bulletin
 * explicite, une matière est validée à 10/20 ; les routes de résultat peuvent
 * substituer le seuil de l’établissement. La moyenne créditée pondère les notes
 * par les crédits.
 */
import { all, get } from './db.js';
import { decisionFor, mentionFor, toScale } from './reportProfiles.js';

export const EVALUATION_KINDS = [
  { id: 'devoir', label: 'Devoir' },
  { id: 'composition', label: 'Composition' },
  { id: 'examen', label: 'Examen' },
  { id: 'oral', label: 'Oral' },
  { id: 'tp', label: 'Travaux pratiques' },
  { id: 'participation', label: 'Participation' },
];

const kindLabel = (kind) => EVALUATION_KINDS.find((item) => item.id === kind)?.label ?? 'Devoir';

/** Arrondi à deux décimales, sans flottants surprenants. */
export const round2 = (value) => (value === null || value === undefined ? null : Math.round(value * 100) / 100);

export function mentionOf(average) {
  if (average === null || average === undefined) return 'Non évalué';
  if (average >= 16) return 'Très bien';
  if (average >= 14) return 'Bien';
  if (average >= 12) return 'Assez bien';
  if (average >= 10) return 'Passable';
  return 'Insuffisant';
}

/** Décision de passage proposée à partir de la moyenne générale. */
export function decisionOf(average, { university = false } = {}) {
  if (average === null || average === undefined) return 'En attente d’évaluation';
  if (average >= 10) return university ? 'Semestre validé' : 'Admis(e) en classe supérieure';
  if (average >= 8.5) return university ? 'Rattrapage' : 'Admis(e) sous réserve';
  return university ? 'Semestre non validé' : 'Redoublement conseillé';
}

/** Catalogue des matières de l'école (coefficient et crédits officiels). */
export function subjectCatalog(schoolId) {
  const rows = all(
    'SELECT name, level, coefficient, credits FROM subjects WHERE school_id = ? AND active = 1',
    schoolId,
  );
  const map = new Map();
  for (const row of rows) {
    const key = row.name.toLowerCase();
    const current = map.get(key);
    // Une entrée sans niveau sert de valeur par défaut.
    if (!current || (row.level === null && current.level !== null)) {
      map.set(key, {
        name: row.name, level: row.level ?? null,
        coefficient: Number(row.coefficient) || 1, credits: Number(row.credits) || 0,
      });
    }
  }
  return map;
}

export function catalogEntry(catalog, subject) {
  return catalog.get(String(subject).toLowerCase()) ?? null;
}

/**
 * Regroupe des lignes de notes par élève puis par matière.
 * Chaque ligne attendue : studentId, studentName, matricule, className, level,
 * subject, score, coefficient (poids de l'évaluation), id, comment, kind.
 */
export function groupResults(rows, catalog, { profile } = {}) {
  const byStudent = new Map();
  for (const row of rows) {
    let student = byStudent.get(row.studentId);
    if (!student) {
      student = {
        studentId: row.studentId, studentName: row.studentName, matricule: row.matricule,
        className: row.className, classId: row.classId ?? null, level: row.level,
        subjects: {}, total: 0, coef: 0, credits: 0, creditsValidated: 0, evaluations: 0,
      };
      byStudent.set(row.studentId, student);
    }
    const weight = Number(row.coefficient) || 1;
    const subject = String(row.subject);
    let entry = student.subjects[subject];
    if (!entry) {
      const official = catalogEntry(catalog, subject);
      entry = {
        id: row.id, score: null, coefficient: official?.coefficient ?? weight, credits: official?.credits ?? 0,
        comment: null, count: 0, weight: 0, points: 0,
        evaluations: [],
      };
      student.subjects[subject] = entry;
    }
    entry.count += 1;
    entry.weight += weight;
    entry.points += Number(row.score) * weight;
    entry.id = row.id;
    entry.comment = row.comment ?? entry.comment;
    entry.evaluations.push({
      id: row.id ?? null, score: Number(row.score), coefficient: weight,
      kind: row.kind ?? 'devoir', kindLabel: kindLabel(row.kind),
      evaluatedAt: row.evaluatedAt ?? null, academicYear: row.academicYear ?? null,
      comment: row.comment ?? null,
    });
  }

  for (const student of byStudent.values()) {
    for (const entry of Object.values(student.subjects)) {
      entry.score = entry.weight ? round2(entry.points / entry.weight) : null;
      entry.evaluations.sort((a, b) => String(a.evaluatedAt ?? '').localeCompare(String(b.evaluatedAt ?? '')));
      if (entry.score === null) continue;
      student.total += entry.score * entry.coefficient;
      student.coef += entry.coefficient;
      student.evaluations += entry.count;
      student.credits += entry.credits;
      const validated = profile
        ? toScale(entry.score, profile.scale) >= profile.passing
        : entry.score >= 10;
      if (validated) student.creditsValidated += entry.credits;
    }
    student.average = student.coef ? round2(student.total / student.coef) : null;
    student.mention = profile ? mentionFor(student.average, profile) : mentionOf(student.average);
    student.decision = profile
      ? decisionFor(student.average, { university: student.credits > 0, profile })
      : decisionOf(student.average, { university: student.credits > 0 });
  }
  return byStudent;
}

/** Statistiques par matière pour une liste d'élèves résumés. */
export function subjectStats(students, subjects, profile = null) {
  const stats = new Map();
  for (const subject of subjects) {
    const scores = [];
    for (const student of students) {
      const entry = student.subjects[subject];
      if (entry?.score !== null && entry?.score !== undefined) scores.push(entry.score);
    }
    const average = scores.length ? round2(scores.reduce((sum, value) => sum + value, 0) / scores.length) : null;
    stats.set(subject, {
      average,
      best: scores.length ? Math.max(...scores) : null,
      worst: scores.length ? Math.min(...scores) : null,
      evaluated: scores.length,
      successRate: scores.length ? Math.round((scores.filter((score) => profile
        ? toScale(score, profile.scale) >= profile.passing
        : score >= 10).length / scores.length) * 100) : 0,
    });
  }
  return stats;
}

/** Rang de chaque élève (mêmes moyennes = même rang). */
export function ranksOf(students) {
  const ranked = [...students].filter((s) => s.average !== null).sort((a, b) => b.average - a.average);
  const ranks = new Map();
  let previous = null;
  let rank = 0;
  ranked.forEach((student, index) => {
    if (previous === null || student.average < previous) rank = index + 1;
    previous = student.average;
    ranks.set(student.studentId, rank);
  });
  return { ranks, size: ranked.length, ranked };
}

/** Absences et retards de la classe sur la période (approximatif : par élève). */
export function attendanceSummary(studentId) {
  const row = get(
    `SELECT
       SUM(CASE WHEN status = 'absent' THEN 1 ELSE 0 END) AS absences,
       SUM(CASE WHEN status = 'retard' THEN 1 ELSE 0 END) AS retards,
       SUM(CASE WHEN status = 'excuse' THEN 1 ELSE 0 END) AS excuses
     FROM attendance WHERE student_id = ?`,
    studentId,
  ) ?? {};
  return { absences: Number(row.absences ?? 0), retards: Number(row.retards ?? 0), excuses: Number(row.excuses ?? 0) };
}
