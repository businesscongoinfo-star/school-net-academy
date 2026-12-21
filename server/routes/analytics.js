import { Router } from 'express';
import { all, get } from '../db.js';
import { asyncHandler, forbidden, parentScope, termNow, schoolScope } from '../helpers.js';
import { userCanAccessStaffModule, userHasStaffPermission } from '../roles.js';
import { enabledModuleCodesForUser } from '../modules.js';

/**
 * Analytique avancée : indicateurs de pilotage, séries mensuelles, performance
 * par classe et score de risque de décrochage par élève.
 *
 * Le score est calculé localement (aucune dépendance externe) à partir de
 * quatre signaux : absences non justifiées, retards répétés, impayés et
 * moyenne scolaire. Il est destiné à déclencher une action (relance, entretien).
 */
const router = Router();

const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const PRESENT = new Set(['present', 'retard']);

const isoDay = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
const monthKey = (date) => date.toISOString().slice(0, 7);
const round = (value, digits = 1) => {
  const factor = 10 ** digits;
  return Math.round((Number(value) || 0) * factor) / factor;
};
const share = (part, total) => (total > 0 ? round((part / total) * 100) : 0);

function lastMonths(count = 6) {
  const out = [];
  const cursor = new Date();
  cursor.setUTCDate(1);
  for (let index = 0; index < count; index += 1) {
    out.unshift({ key: monthKey(cursor), label: `${MONTHS[cursor.getUTCMonth()]} ${String(cursor.getUTCFullYear()).slice(2)}` });
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }
  return out;
}

function analyticsPermissions(user) {
  const services = enabledModuleCodesForUser(user);
  const isParent = user?.role === 'parent';
  const canViewFinance = services.has('paiements') && (
    isParent || userHasStaffPermission(user, 'finance.manage')
  );
  const canViewAttendance = services.has('presences') && (
    isParent || userCanAccessStaffModule(user, 'attendance')
  );
  const canViewGrades = services.has('notes') && (
    isParent || userCanAccessStaffModule(user, 'grades')
  );
  const canViewStudents = isParent || userCanAccessStaffModule(user, 'students');
  const canViewGuardianContacts = isParent || userHasStaffPermission(user, 'students.manage');
  return {
    canViewFinance, canViewAttendance, canViewGrades, canViewStudents, canViewGuardianContacts,
  };
}

/** Score 0–100 : plus il est élevé, plus l'élève est en difficulté. */
function riskScore(row) {
  const reasons = [];
  const absences = Number(row.absences) || 0;
  const retards = Number(row.retards) || 0;
  const fee = Number(row.fee) || 0;
  const paid = Number(row.paid) || 0;
  const average = row.average === null || row.average === undefined ? null : Number(row.average);

  // Absences : 8 % du score par absence non justifiée (plafond 32).
  const absencePoints = Math.min(32, absences * 8);
  if (absences >= 3) reasons.push(`${absences} absences non justifiées`);
  else if (absences > 0) reasons.push(`${absences} absence${absences > 1 ? 's' : ''}`);

  // Retards récurrents (plafond 12).
  const latePoints = Math.min(12, retards * 3);
  if (retards >= 3) reasons.push(`${retards} retards`);

  // Impayés (plafond 30).
  const outstanding = fee > 0 ? Math.max(0, fee - paid) : 0;
  const debtPoints = fee > 0 ? Math.min(30, Math.round((outstanding / fee) * 30)) : 0;
  if (fee > 0 && outstanding / fee >= 0.5) reasons.push(`impayé de ${Math.round(outstanding).toLocaleString('fr-FR')} FCFA`);

  // Résultats scolaires (plafond 26).
  let gradePoints = 0;
  if (average !== null) {
    if (average < 8) gradePoints = 26;
    else if (average < 10) gradePoints = 20;
    else if (average < 12) gradePoints = 10;
    if (average < 10) reasons.push(`moyenne de ${round(average)} / 20`);
  }

  const score = Math.min(100, Math.round(absencePoints + latePoints + debtPoints + gradePoints));
  const level = score >= 60 ? 'critique' : score >= 35 ? 'eleve' : score >= 18 ? 'moyen' : 'faible';
  return { score, level, reasons, absences, retards, outstanding, average };
}

router.get('/overview', asyncHandler(async (req, res) => {
  const isParent = req.user?.role === 'parent';
  if (!isParent && !userCanAccessStaffModule(req.user, 'analytics')) {
    throw forbidden('Votre rôle ne permet pas de consulter les rapports analytiques.');
  }
  const permissions = analyticsPermissions(req.user);
  const { canViewFinance, canViewAttendance, canViewGrades, canViewStudents, canViewGuardianContacts } = permissions;
  const scope = parentScope(req.user);
  const school = schoolScope(req.user);
  const sc = { sql: `${scope.sql} AND ${school.sql}`, params: [...scope.params, ...school.params] };
  const term = typeof req.query.term === 'string' && req.query.term ? req.query.term : termNow();
  const since90 = isoDay(90);
  const since30 = isoDay(30);

  const students = canViewStudents ? get(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN s.status = 'actif' THEN 1 ELSE 0 END), 0) AS actifs,
            COALESCE(SUM(CASE WHEN s.enrolled_at >= ? THEN 1 ELSE 0 END), 0) AS nouveaux
       FROM students s WHERE ${sc.sql}`,
    since30, ...sc.params,
  ) : { total: 0, actifs: 0, nouveaux: 0 };

  const attendance = canViewAttendance ? all(
    `SELECT a.status, COUNT(*) AS count
       FROM attendance a JOIN students s ON s.id = a.student_id AND s.school_id = a.school_id
      WHERE a.date >= ? AND ${sc.sql}
      GROUP BY a.status`,
    since90, ...sc.params,
  ) : [];
  const attendanceTotal = attendance.reduce((sum, row) => sum + row.count, 0);
  const presentTotal = attendance.reduce((sum, row) => sum + (PRESENT.has(row.status) ? row.count : 0), 0);
  const attendanceByStatus = Object.fromEntries(attendance.map((row) => [row.status, row.count]));

  const money = canViewFinance ? get(
    `SELECT COALESCE(SUM(CASE WHEN p.status IN ('paye', 'rembourse') THEN p.amount ELSE 0 END), 0) AS encaisse,
            COALESCE(SUM(CASE WHEN p.status = 'en_attente' THEN p.amount ELSE 0 END), 0) AS attente,
            COALESCE(SUM(CASE WHEN p.status = 'retard' THEN p.amount ELSE 0 END), 0) AS retard,
            COUNT(*) AS transactions
       FROM payments p JOIN students s ON s.id = p.student_id AND s.school_id = p.school_id
      WHERE ${sc.sql}`,
    ...sc.params,
  ) : { encaisse: 0, attente: 0, retard: 0, transactions: 0 };

  // Le total facturé est la somme encaissée et de ce qui reste dû. Les montants
  // restent nuls en interne pour les profils non financiers, sans requête SQL.
  const collected = canViewFinance ? Number(money.encaisse) || 0 : null;
  const pending = canViewFinance ? Number(money.attente) || 0 : null;
  const overdue = canViewFinance ? Number(money.retard) || 0 : null;
  const outstanding = canViewFinance ? pending + overdue : null;
  const expected = canViewFinance ? collected + outstanding : null;

  const grades = canViewGrades ? get(
    `SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2) AS moyenne,
            COUNT(DISTINCT g.student_id) AS eleves,
            COUNT(*) AS notes
       FROM grades g JOIN students s ON s.id = g.student_id AND s.school_id = g.school_id
      WHERE g.term = ? AND ${sc.sql}`,
    term, ...sc.params,
  ) : { moyenne: null, eleves: 0, notes: 0 };

  const success = canViewGrades ? get(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN moyenne >= 10 THEN 1 ELSE 0 END), 0) AS reussite
       FROM (
         SELECT g.student_id,
                SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0) AS moyenne
           FROM grades g JOIN students s ON s.id = g.student_id AND s.school_id = g.school_id
          WHERE g.term = ? AND ${sc.sql}
          GROUP BY g.student_id
       )`,
    term, ...sc.params,
  ) : { total: 0, reussite: 0 };

  /* ------------------------- Séries des 6 mois ------------------------- */

  const months = lastMonths(6);
  const firstKey = months[0].key;
  const revenueRows = canViewFinance ? all(
    `SELECT substr(p.paid_at, 1, 7) AS month, COALESCE(SUM(p.amount), 0) AS total
       FROM payments p JOIN students s ON s.id = p.student_id AND s.school_id = p.school_id
      WHERE p.status = 'paye' AND p.paid_at IS NOT NULL AND substr(p.paid_at, 1, 7) >= ? AND ${sc.sql}
      GROUP BY month`,
    firstKey, ...sc.params,
  ) : [];
  const enrollRows = canViewStudents ? all(
    `SELECT substr(s.enrolled_at, 1, 7) AS month, COUNT(*) AS total
       FROM students s
      WHERE s.enrolled_at IS NOT NULL AND substr(s.enrolled_at, 1, 7) >= ? AND ${sc.sql}
      GROUP BY month`,
    firstKey, ...sc.params,
  ) : [];
  const attendanceRows = canViewAttendance ? all(
    `SELECT substr(a.date, 1, 7) AS month,
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN a.status IN ('present', 'retard') THEN 1 ELSE 0 END), 0) AS present
       FROM attendance a JOIN students s ON s.id = a.student_id AND s.school_id = a.school_id
      WHERE a.date >= ? AND ${sc.sql}
      GROUP BY month`,
    `${firstKey}-01`, ...sc.params,
  ) : [];

  const series = months.map((month) => {
    const revenue = revenueRows.find((row) => row.month === month.key);
    const enrolled = enrollRows.find((row) => row.month === month.key);
    const presence = attendanceRows.find((row) => row.month === month.key);
    const total = Number(presence?.total) || 0;
    return {
      month: month.label,
      key: month.key,
      encaisse: canViewFinance ? Number(revenue?.total) || 0 : null,
      inscriptions: canViewStudents ? Number(enrolled?.total) || 0 : null,
      presence: canViewAttendance && total > 0 ? share(Number(presence?.present) || 0, total) : null,
    };
  });

  /* -------------------------- Par classe ------------------------------ */

  const classesRaw = canViewStudents ? all(
    `SELECT DISTINCT c.id, c.school_id, c.name, c.level
       FROM classes c
       JOIN students s ON s.class_id = c.id AND s.school_id = c.school_id
      WHERE ${sc.sql}
      ORDER BY c.level, c.name`,
    ...sc.params,
  ) : [];
  const classes = classesRaw.map((klass) => {
    const classFilter = `s.class_id = ? AND ${sc.sql}`;
    const classParams = [klass.id, ...sc.params];
    const row = get(
      `SELECT COUNT(*) AS effectif,
              COALESCE(SUM(CASE WHEN s.status = 'actif' THEN 1 ELSE 0 END), 0) AS actifs
         FROM students s WHERE ${classFilter}`,
      ...classParams,
    );
    const moyenne = canViewGrades ? get(
      `SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2) AS moyenne
         FROM grades g JOIN students s ON s.id = g.student_id AND s.school_id = g.school_id
        WHERE s.class_id = ? AND g.term = ? AND ${sc.sql}`,
      klass.id, term, ...sc.params,
    ) : { moyenne: null };
    const presence = canViewAttendance ? get(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END), 0) AS present
         FROM attendance a JOIN students s ON s.id = a.student_id AND s.school_id = a.school_id
        WHERE s.class_id = ? AND a.date >= ? AND ${sc.sql}`,
      klass.id, since90, ...sc.params,
    ) : { total: 0, present: 0 };
    const paye = canViewFinance ? get(
      `SELECT COALESCE(SUM(CASE WHEN p.status IN ('paye', 'rembourse') THEN p.amount ELSE 0 END), 0) AS encaisse,
              COALESCE(SUM(CASE WHEN p.status IN ('en_attente', 'retard') THEN p.amount ELSE 0 END), 0) AS du
         FROM payments p JOIN students s ON s.id = p.student_id AND s.school_id = p.school_id
        WHERE s.class_id = ? AND ${sc.sql}`,
      klass.id, ...sc.params,
    ) : { encaisse: 0, du: 0 };
    const encaisse = canViewFinance ? Number(paye.encaisse) || 0 : null;
    const du = canViewFinance ? Number(paye.du) || 0 : null;
    const facture = canViewFinance ? encaisse + du : null;
    const pointages = Number(presence.total) || 0;
    return {
      id: klass.id,
      name: klass.name,
      level: klass.level,
      effectif: Number(row.effectif) || 0,
      actifs: Number(row.actifs) || 0,
      moyenne: canViewGrades ? moyenne.moyenne ?? null : null,
      presence: canViewAttendance && pointages > 0 ? share(Number(presence.present) || 0, pointages) : null,
      recouvrement: canViewFinance && facture > 0 ? share(encaisse, facture) : null,
      encaisse,
      du,
      facture,
    };
  }).filter((klass) => klass.effectif > 0)
    .sort((a, b) => b.effectif - a.effectif);

  /* ---------------------- Risque de décrochage ------------------------ */

  const guardianColumns = canViewGuardianContacts
    ? 's.guardian_name AS guardianName, s.guardian_phone AS guardianPhone,'
    : 'NULL AS guardianName, NULL AS guardianPhone,';
  const attendanceSignals = canViewAttendance
    ? `(SELECT COUNT(*) FROM attendance a
          WHERE a.student_id = s.id AND a.school_id = s.school_id AND a.status = 'absent' AND a.date >= ?) AS absences,
       (SELECT COUNT(*) FROM attendance a
          WHERE a.student_id = s.id AND a.school_id = s.school_id AND a.status = 'retard' AND a.date >= ?) AS retards,`
    : '0 AS absences, 0 AS retards,';
  const financialSignals = canViewFinance
    ? `COALESCE((SELECT SUM(p.amount) FROM payments p
          WHERE p.student_id = s.id AND p.school_id = s.school_id AND p.status = 'paye'), 0) AS paid,
       COALESCE(c.tuition_fee, p2.tuition_fee, 0) AS fee,`
    : '0 AS paid, 0 AS fee,';
  const gradeSignal = canViewGrades
    ? `(SELECT SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0)
          FROM grades g WHERE g.student_id = s.id AND g.school_id = s.school_id AND g.term = ?) AS average`
    : 'NULL AS average';
  const riskParams = [
    ...(canViewAttendance ? [since90, since90] : []),
    ...(canViewGrades ? [term] : []),
    ...sc.params,
  ];
  const riskRaw = canViewStudents ? all(
    `SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName,
            c.name AS className, ${guardianColumns}
            ${attendanceSignals}
            ${financialSignals}
            ${gradeSignal}
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
       LEFT JOIN programs p2 ON p2.id = s.program_id AND p2.school_id = s.school_id
      WHERE s.status = 'actif' AND ${sc.sql}`,
    ...riskParams,
  ) : [];

  const risk = riskRaw
    .map((row) => {
      const evaluated = riskScore(row);
      return {
        studentId: row.id,
        matricule: row.matricule,
        name: `${row.firstName} ${row.lastName}`,
        className: row.className ?? 'Sans classe',
        guardianName: canViewGuardianContacts ? row.guardianName ?? null : null,
        guardianPhone: canViewGuardianContacts ? row.guardianPhone ?? null : null,
        score: evaluated.score,
        level: evaluated.level,
        reasons: evaluated.reasons,
        absences: canViewAttendance ? evaluated.absences : null,
        retards: canViewAttendance ? evaluated.retards : null,
        outstanding: canViewFinance ? evaluated.outstanding : null,
        average: canViewGrades ? evaluated.average : null,
      };
    })
    .filter((row) => row.score >= 18)
    .sort((a, b) => b.score - a.score);

  const distribution = [
    { level: 'critique', label: 'Critique', count: risk.filter((row) => row.level === 'critique').length, tone: 'danger' },
    { level: 'eleve', label: 'Élevé', count: risk.filter((row) => row.level === 'eleve').length, tone: 'amber' },
    { level: 'moyen', label: 'Modéré', count: risk.filter((row) => row.level === 'moyen').length, tone: 'info' },
  ];

  const presenceRate = canViewAttendance ? share(presentTotal, attendanceTotal) : null;
  const recoveryRate = canViewFinance
    ? expected > 0 ? Math.min(100, share(collected, expected)) : 0
    : null;
  const average = canViewGrades ? grades.moyenne ?? null : null;
  const successRate = canViewGrades
    ? share(Number(success.reussite) || 0, Number(success.total) || 0)
    : null;

  /* --------------------------- Recommandations ------------------------ */

  const insights = [];
  if (canViewFinance) {
    if (recoveryRate < 80) {
      insights.push({
        tone: 'amber',
        title: 'Recouvrement à consolider',
        body: `Seuls ${recoveryRate} % des frais attendus sont encaissés (${Math.round(outstanding).toLocaleString('fr-FR')} FCFA restants). Une campagne de rappel ciblée sur les familles en retard peut être lancée depuis Paiements.`,
      });
    } else {
      insights.push({
        tone: 'success',
        title: 'Recouvrement satisfaisant',
        body: `${recoveryRate} % des frais attendus sont encaissés. Continuez les relances automatiques pour maintenir ce niveau.`,
      });
    }
  }
  if (canViewAttendance && attendanceTotal > 0 && presenceRate < 90) {
    insights.push({
      tone: 'danger',
      title: 'Présence à surveiller',
      body: `Le taux de présence sur 90 jours est de ${presenceRate} %. ${Number(attendanceByStatus.absent) || 0} absences ont été enregistrées : identifiez les élèves concernés dans le tableau des risques.`,
    });
  } else if (canViewAttendance && attendanceTotal > 0) {
    insights.push({
      tone: 'success',
      title: 'Assiduité solide',
      body: `Le taux de présence atteint ${presenceRate} % sur les 90 derniers jours.`,
    });
  }
  const criticalRiskCount = risk.filter((row) => row.level === 'critique').length;
  if (canViewStudents && criticalRiskCount) {
    const availableSignals = [
      canViewAttendance ? 'absences' : null,
      canViewFinance ? 'impayés' : null,
      canViewGrades ? 'résultats' : null,
    ].filter(Boolean).join(', ');
    insights.push({
      tone: 'danger',
      title: `${criticalRiskCount} élèves en risque critique`,
      body: `Les signaux autorisés (${availableSignals}) appellent un accompagnement ciblé cette semaine.`,
    });
  }
  if (canViewGrades && average !== null && average >= 12) {
    insights.push({
      tone: 'success',
      title: `Moyenne générale de ${round(average, 2)} / 20`,
      body: `${successRate} % des élèves notés atteignent la moyenne au ${term.toLowerCase()}.`,
    });
  } else if (canViewGrades && average !== null) {
    insights.push({
      tone: 'amber',
      title: `Moyenne générale de ${round(average, 2)} / 20`,
      body: `Un accompagnement pédagogique ciblé est conseillé : ${100 - successRate} % des élèves notés sont sous la moyenne.`,
    });
  }

  const bestClass = [...classes].filter((klass) => klass.moyenne !== null)
    .sort((a, b) => Number(b.moyenne) - Number(a.moyenne))[0] ?? null;

  res.json({
    generatedAt: new Date().toISOString(),
    term,
    period: { from: since90, to: isoDay(0), days: 90 },
    permissions,
    kpis: {
      effectif: canViewStudents ? Number(students.total) || 0 : null,
      actifs: canViewStudents ? Number(students.actifs) || 0 : null,
      nouveaux: canViewStudents ? Number(students.nouveaux) || 0 : null,
      presence: presenceRate,
      presences: canViewAttendance ? presentTotal : null,
      pointages: canViewAttendance ? attendanceTotal : null,
      absences: canViewAttendance ? Number(attendanceByStatus.absent) || 0 : null,
      retards: canViewAttendance ? Number(attendanceByStatus.retard) || 0 : null,
      recouvrement: recoveryRate,
      encaisse: collected,
      attente: pending,
      retard: overdue,
      impayes: outstanding,
      attendu: expected,
      transactions: canViewFinance ? Number(money.transactions) || 0 : null,
      moyenne: average,
      elevesNotes: canViewGrades ? Number(grades.eleves) || 0 : null,
      reussite: successRate,
      risques: canViewStudents ? risk.length : null,
      risquesCritiques: canViewStudents ? criticalRiskCount : null,
    },
    series,
    classes,
    risk: risk.slice(0, 40),
    distribution,
    insights,
    bestClass: bestClass ? { name: bestClass.name, moyenne: bestClass.moyenne } : null,
  });
}));

export default router;
