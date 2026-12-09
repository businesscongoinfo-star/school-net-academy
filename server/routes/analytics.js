import { Router } from 'express';
import { all, get } from '../db.js';
import { asyncHandler, parentScope, termNow, schoolScope } from '../helpers.js';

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
  const scope = parentScope(req.user);
  const school = schoolScope(req.user);
  const sc = { sql: `${scope.sql} AND ${school.sql}`, params: [...scope.params, ...school.params] };
  const term = typeof req.query.term === 'string' && req.query.term ? req.query.term : termNow();
  const since90 = isoDay(90);
  const since30 = isoDay(30);

  const students = get(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN s.status = 'actif' THEN 1 ELSE 0 END), 0) AS actifs,
            COALESCE(SUM(CASE WHEN s.enrolled_at >= ? THEN 1 ELSE 0 END), 0) AS nouveaux
       FROM students s WHERE ${sc.sql}`,
    since30, ...sc.params,
  );

  const attendance = all(
    `SELECT a.status, COUNT(*) AS count
       FROM attendance a JOIN students s ON s.id = a.student_id
      WHERE a.date >= ? AND ${sc.sql}
      GROUP BY a.status`,
    since90, ...sc.params,
  );
  const attendanceTotal = attendance.reduce((sum, row) => sum + row.count, 0);
  const presentTotal = attendance.reduce((sum, row) => sum + (PRESENT.has(row.status) ? row.count : 0), 0);
  const attendanceByStatus = Object.fromEntries(attendance.map((row) => [row.status, row.count]));

  const money = get(
    `SELECT COALESCE(SUM(CASE WHEN p.status IN ('paye', 'rembourse') THEN p.amount ELSE 0 END), 0) AS encaisse,
            COALESCE(SUM(CASE WHEN p.status = 'en_attente' THEN p.amount ELSE 0 END), 0) AS attente,
            COALESCE(SUM(CASE WHEN p.status = 'retard' THEN p.amount ELSE 0 END), 0) AS retard,
            COUNT(*) AS transactions
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE ${sc.sql}`,
    ...sc.params,
  );

  // Le total facturé est la somme de ce qui est encaissé et de ce qui reste dû
  // (factures en attente ou en retard) : le taux de recouvrement est fiable même
  // quand plusieurs tranches ont été réglées.
  const collected = Number(money.encaisse) || 0;
  const pending = Number(money.attente) || 0;
  const overdue = Number(money.retard) || 0;
  const outstanding = pending + overdue;
  const expected = collected + outstanding;

  const grades = get(
    `SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2) AS moyenne,
            COUNT(DISTINCT g.student_id) AS eleves,
            COUNT(*) AS notes
       FROM grades g JOIN students s ON s.id = g.student_id
      WHERE g.term = ? AND ${sc.sql}`,
    term, ...sc.params,
  );

  const success = get(
    `SELECT COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN moyenne >= 10 THEN 1 ELSE 0 END), 0) AS reussite
       FROM (
         SELECT g.student_id,
                SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0) AS moyenne
           FROM grades g JOIN students s ON s.id = g.student_id
          WHERE g.term = ? AND ${sc.sql}
          GROUP BY g.student_id
       )`,
    term, ...sc.params,
  );

  /* ------------------------- Séries des 6 mois ------------------------- */

  const months = lastMonths(6);
  const firstKey = months[0].key;
  const revenueRows = all(
    `SELECT substr(p.paid_at, 1, 7) AS month, COALESCE(SUM(p.amount), 0) AS total
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE p.status = 'paye' AND p.paid_at IS NOT NULL AND substr(p.paid_at, 1, 7) >= ? AND ${sc.sql}
      GROUP BY month`,
    firstKey, ...sc.params,
  );
  const enrollRows = all(
    `SELECT substr(s.enrolled_at, 1, 7) AS month, COUNT(*) AS total
       FROM students s
      WHERE s.enrolled_at IS NOT NULL AND substr(s.enrolled_at, 1, 7) >= ? AND ${sc.sql}
      GROUP BY month`,
    firstKey, ...sc.params,
  );
  const attendanceRows = all(
    `SELECT substr(a.date, 1, 7) AS month,
            COUNT(*) AS total,
            COALESCE(SUM(CASE WHEN a.status IN ('present', 'retard') THEN 1 ELSE 0 END), 0) AS present
       FROM attendance a JOIN students s ON s.id = a.student_id
      WHERE a.date >= ? AND ${sc.sql}
      GROUP BY month`,
    `${firstKey}-01`, ...sc.params,
  );

  const series = months.map((month) => {
    const revenue = revenueRows.find((row) => row.month === month.key);
    const enrolled = enrollRows.find((row) => row.month === month.key);
    const presence = attendanceRows.find((row) => row.month === month.key);
    const total = Number(presence?.total) || 0;
    return {
      month: month.label,
      key: month.key,
      encaisse: Number(revenue?.total) || 0,
      inscriptions: Number(enrolled?.total) || 0,
      presence: total > 0 ? share(Number(presence?.present) || 0, total) : null,
    };
  });

  /* -------------------------- Par classe ------------------------------ */

  const classesRaw = all(
    `SELECT c.id, c.name, c.level, COALESCE(c.tuition_fee, 0) AS fee
       FROM classes c ORDER BY c.level, c.name`,
  );
  const classes = classesRaw.map((klass) => {
    const row = get(
      `SELECT COUNT(*) AS effectif,
              COALESCE(SUM(CASE WHEN s.status = 'actif' THEN 1 ELSE 0 END), 0) AS actifs
         FROM students s WHERE s.class_id = ?`,
      klass.id,
    );
    const moyenne = get(
      `SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2) AS moyenne
         FROM grades g JOIN students s ON s.id = g.student_id
        WHERE s.class_id = ? AND g.term = ?`,
      klass.id, term,
    );
    const presence = get(
      `SELECT COUNT(*) AS total,
              COALESCE(SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END), 0) AS present
         FROM attendance a JOIN students s ON s.id = a.student_id
        WHERE s.class_id = ? AND a.date >= ?`,
      klass.id, since90,
    );
    const paye = get(
      `SELECT COALESCE(SUM(CASE WHEN p.status IN ('paye', 'rembourse') THEN p.amount ELSE 0 END), 0) AS encaisse,
              COALESCE(SUM(CASE WHEN p.status IN ('en_attente', 'retard') THEN p.amount ELSE 0 END), 0) AS du
         FROM payments p JOIN students s ON s.id = p.student_id
        WHERE s.class_id = ?`,
      klass.id,
    );
    const encaisse = Number(paye.encaisse) || 0;
    const du = Number(paye.du) || 0;
    const facture = encaisse + du;
    const pointages = Number(presence.total) || 0;
    return {
      id: klass.id,
      name: klass.name,
      level: klass.level,
      effectif: Number(row.effectif) || 0,
      actifs: Number(row.actifs) || 0,
      moyenne: moyenne.moyenne ?? null,
      presence: pointages > 0 ? share(Number(presence.present) || 0, pointages) : null,
      recouvrement: facture > 0 ? share(encaisse, facture) : null,
      encaisse,
      du,
      facture,
    };
  }).filter((klass) => klass.effectif > 0)
    .sort((a, b) => b.effectif - a.effectif);

  /* ---------------------- Risque de décrochage ------------------------ */

  const riskRaw = all(
    `SELECT s.id, s.matricule, s.first_name AS firstName, s.last_name AS lastName,
            c.name AS className, s.guardian_name AS guardianName, s.guardian_phone AS guardianPhone,
            (SELECT COUNT(*) FROM attendance a
              WHERE a.student_id = s.id AND a.status = 'absent' AND a.date >= ?) AS absences,
            (SELECT COUNT(*) FROM attendance a
              WHERE a.student_id = s.id AND a.status = 'retard' AND a.date >= ?) AS retards,
            COALESCE((SELECT SUM(p.amount) FROM payments p
              WHERE p.student_id = s.id AND p.status = 'paye'), 0) AS paid,
            COALESCE(c.tuition_fee, p2.tuition_fee, 0) AS fee,
            (SELECT SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0)
               FROM grades g WHERE g.student_id = s.id AND g.term = ?) AS average
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN programs p2 ON p2.id = s.program_id
      WHERE s.status = 'actif' AND ${sc.sql}`,
    since90, since90, term, ...sc.params,
  );

  const risk = riskRaw
    .map((row) => {
      const evaluated = riskScore(row);
      return {
        studentId: row.id,
        matricule: row.matricule,
        name: `${row.firstName} ${row.lastName}`,
        className: row.className ?? 'Sans classe',
        guardianName: row.guardianName ?? null,
        guardianPhone: row.guardianPhone ?? null,
        ...evaluated,
      };
    })
    .filter((row) => row.score >= 18)
    .sort((a, b) => b.score - a.score);

  const distribution = [
    { level: 'critique', label: 'Critique', count: risk.filter((row) => row.level === 'critique').length, tone: 'danger' },
    { level: 'eleve', label: 'Élevé', count: risk.filter((row) => row.level === 'eleve').length, tone: 'amber' },
    { level: 'moyen', label: 'Modéré', count: risk.filter((row) => row.level === 'moyen').length, tone: 'info' },
  ];

  const presenceRate = share(presentTotal, attendanceTotal);
  const recoveryRate = expected > 0 ? Math.min(100, share(collected, expected)) : 0;
  const average = grades.moyenne ?? null;
  const successRate = share(Number(success.reussite) || 0, Number(success.total) || 0);

  /* --------------------------- Recommandations ------------------------ */

  const insights = [];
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
  if (attendanceTotal > 0 && presenceRate < 90) {
    insights.push({
      tone: 'danger',
      title: 'Présence à surveiller',
      body: `Le taux de présence sur 90 jours est de ${presenceRate} %. ${Number(attendanceByStatus.absent) || 0} absences ont été enregistrées : identifiez les élèves concernés dans le tableau des risques.`,
    });
  } else if (attendanceTotal > 0) {
    insights.push({
      tone: 'success',
      title: 'Assiduité solide',
      body: `Le taux de présence atteint ${presenceRate} % sur les 90 derniers jours.`,
    });
  }
  if (risk.filter((row) => row.level === 'critique').length) {
    insights.push({
      tone: 'danger',
      title: `${risk.filter((row) => row.level === 'critique').length} élèves en risque critique`,
      body: 'Ces élèves cumulent absences, impayés ou résultats fragiles : un entretien avec les familles est recommandé cette semaine.',
    });
  }
  if (average !== null && average >= 12) {
    insights.push({
      tone: 'success',
      title: `Moyenne générale de ${round(average, 2)} / 20`,
      body: `${successRate} % des élèves notés atteignent la moyenne au ${term.toLowerCase()}.`,
    });
  } else if (average !== null) {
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
    kpis: {
      effectif: Number(students.total) || 0,
      actifs: Number(students.actifs) || 0,
      nouveaux: Number(students.nouveaux) || 0,
      presence: presenceRate,
      presences: presentTotal,
      pointages: attendanceTotal,
      absences: Number(attendanceByStatus.absent) || 0,
      retards: Number(attendanceByStatus.retard) || 0,
      recouvrement: recoveryRate,
      encaisse: collected,
      attente: pending,
      retard: overdue,
      impayes: outstanding,
      attendu: expected,
      transactions: Number(money.transactions) || 0,
      moyenne: average,
      elevesNotes: Number(grades.eleves) || 0,
      reussite: successRate,
      risques: risk.length,
      risquesCritiques: risk.filter((row) => row.level === 'critique').length,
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
