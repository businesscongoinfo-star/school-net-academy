/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * Réponses calculées pour la démo statique (aucun serveur) :
 * analyses de pilotage et recherche globale, dérivées de l'instantané.
 */
type Json = Record<string, any>;

const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const monthLabel = (key: string) => {
  const [year, month] = key.split('-');
  return `${MONTHS[Number(month) - 1]} ${year.slice(2)}`;
};
const lastMonths = (count: number) => {
  const out: string[] = [];
  const cursor = new Date();
  cursor.setUTCDate(1);
  for (let index = 0; index < count; index += 1) {
    out.unshift(cursor.toISOString().slice(0, 7));
    cursor.setUTCMonth(cursor.getUTCMonth() - 1);
  }
  return out;
};
const share = (part: number, total: number) => (total > 0 ? Math.round((part / total) * 1000) / 10 : 0);
const since = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

export function demoAnalytics(data: Json, views: Json, term: string) {
  const students: Json[] = views.students?.items ?? [];
  const payments: Json[] = views.payments?.items ?? [];
  const classes: Json[] = data.classes?.items ?? [];
  const attendance: Json[] = (data.attendance ?? []).filter((row: Json) => row.date >= since(90));

  const actifs = students.filter((row) => row.status === 'actif');
  const present = attendance.filter((row) => row.status === 'present' || row.status === 'retard').length;
  const absences = attendance.filter((row) => row.status === 'absent').length;
  const retards = attendance.filter((row) => row.status === 'retard').length;

  const encaisse = payments
    .filter((row) => row.status === 'paye' || row.status === 'rembourse')
    .reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
  const attente = payments.filter((row) => row.status === 'en_attente').reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
  const retard = payments.filter((row) => row.status === 'retard').reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
  const impayes = attente + retard;
  const facture = encaisse + impayes;

  const months = lastMonths(6);
  const series = months.map((key) => {
    const revenue = payments
      .filter((row) => row.status === 'paye' && String(row.paidAt ?? '').slice(0, 7) === key)
      .reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const inscriptions = students.filter((row) => String(row.enrolledAt ?? '').slice(0, 7) === key).length;
    const monthAttendance = attendance.filter((row) => String(row.date ?? '').slice(0, 7) === key);
    const monthPresent = monthAttendance.filter((row) => row.status === 'present' || row.status === 'retard').length;
    return {
      month: monthLabel(key),
      key,
      encaisse: revenue,
      inscriptions,
      presence: monthAttendance.length ? share(monthPresent, monthAttendance.length) : null,
    };
  });

  const classRows = classes.map((klass) => {
    const inClass = actifs.filter((row) => row.classId === klass.id);
    const ids = new Set(inClass.map((row) => row.id));
    const classPayments = payments.filter((row) => ids.has(row.studentId));
    const paid = classPayments.filter((row) => row.status === 'paye').reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const due = classPayments.filter((row) => row.status === 'en_attente' || row.status === 'retard')
      .reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const classAttendance = attendance.filter((row) => row.classId === klass.id);
    const classPresent = classAttendance.filter((row) => row.status === 'present' || row.status === 'retard').length;
    return {
      id: klass.id,
      name: klass.name,
      level: klass.level,
      effectif: students.filter((row) => row.classId === klass.id).length,
      actifs: inClass.length,
      moyenne: null as number | null,
      presence: classAttendance.length ? share(classPresent, classAttendance.length) : null,
      recouvrement: paid + due > 0 ? share(paid, paid + due) : null,
      encaisse: paid,
      du: due,
      facture: paid + due,
    };
  }).filter((klass) => klass.effectif > 0).sort((a, b) => b.effectif - a.effectif);

  const riskOf = (student: Json) => {
    const mine = attendance.filter((row) => row.studentId === student.id);
    const myAbsences = mine.filter((row) => row.status === 'absent').length;
    const myRetards = mine.filter((row) => row.status === 'retard').length;
    const minePaid = payments.filter((row) => row.studentId === student.id && row.status === 'paye')
      .reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const mineDue = payments.filter((row) => row.studentId === student.id && (row.status === 'retard' || row.status === 'en_attente'))
      .reduce((sum, row) => sum + Number(row.amount ?? 0), 0);
    const reasons: string[] = [];
    const absencePoints = Math.min(32, myAbsences * 8);
    if (myAbsences > 0) reasons.push(`${myAbsences} absence${myAbsences > 1 ? 's' : ''}`);
    const latePoints = Math.min(12, myRetards * 3);
    if (myRetards >= 3) reasons.push(`${myRetards} retards`);
    const total = minePaid + mineDue;
    const debtPoints = total > 0 ? Math.min(30, Math.round((mineDue / total) * 30)) : 0;
    if (mineDue > 0 && total > 0 && mineDue / total >= 0.5) {
      reasons.push(`impayé de ${Math.round(mineDue).toLocaleString('fr-FR')} FCFA`);
    }
    const score = Math.min(100, Math.round(absencePoints + latePoints + debtPoints));
    return {
      studentId: student.id,
      matricule: student.matricule,
      name: `${student.firstName} ${student.lastName}`,
      className: student.className ?? 'Sans classe',
      guardianName: student.guardianName ?? null,
      guardianPhone: student.guardianPhone ?? null,
      score,
      level: score >= 60 ? 'critique' : score >= 35 ? 'eleve' : score >= 18 ? 'moyen' : 'faible',
      reasons,
      absences: myAbsences,
      retards: myRetards,
      outstanding: mineDue,
      average: null as number | null,
    };
  };

  const risk = actifs.map(riskOf).filter((row) => row.score >= 18).sort((a, b) => b.score - a.score);
  const presence = share(present, attendance.length);
  const recouvrement = facture > 0 ? share(encaisse, facture) : 0;

  const insights = [
    {
      tone: recouvrement >= 80 ? 'success' : 'amber',
      title: recouvrement >= 80 ? 'Recouvrement satisfaisant' : 'Recouvrement à consolider',
      body: `${recouvrement} % des frais attendus sont encaissés (${Math.round(impayes).toLocaleString('fr-FR')} FCFA restants).`,
    },
    {
      tone: presence >= 90 ? 'success' : 'danger',
      title: presence >= 90 ? 'Assiduité solide' : 'Présence à surveiller',
      body: `Le taux de présence sur 90 jours est de ${presence} % avec ${absences} absence(s) enregistrée(s).`,
    },
  ];
  if (risk.length) {
    insights.push({
      tone: 'danger',
      title: `${risk.length} élèves à accompagner`,
      body: 'Ces élèves cumulent absences, impayés ou résultats fragiles : un entretien avec les familles est recommandé.',
    });
  }

  return {
    generatedAt: new Date().toISOString(),
    term,
    period: { from: since(90), to: since(0), days: 90 },
    kpis: {
      effectif: students.length,
      actifs: actifs.length,
      nouveaux: students.filter((row) => String(row.enrolledAt ?? '') >= since(30)).length,
      presence,
      presences: present,
      pointages: attendance.length,
      absences,
      retards,
      recouvrement,
      encaisse,
      attente,
      retard,
      impayes,
      attendu: facture,
      transactions: payments.length,
      moyenne: null,
      elevesNotes: 0,
      reussite: 0,
      risques: risk.length,
      risquesCritiques: risk.filter((row) => row.level === 'critique').length,
    },
    series,
    classes: classRows,
    risk: risk.slice(0, 40),
    distribution: [
      { level: 'critique', label: 'Critique', count: risk.filter((row) => row.level === 'critique').length, tone: 'danger' },
      { level: 'eleve', label: 'Élevé', count: risk.filter((row) => row.level === 'eleve').length, tone: 'amber' },
      { level: 'moyen', label: 'Modéré', count: risk.filter((row) => row.level === 'moyen').length, tone: 'info' },
    ],
    insights,
    bestClass: null,
  };
}

export function demoSearch(data: Json, views: Json, role: string, term: string) {
  const q = term.trim();
  if (q.length < 2) return { q, total: 0, groups: [], hints: ['Élèves', 'Enseignants', 'Classes', 'Filières', 'Paiements'] };
  const needle = q.toLowerCase();
  const matches = (values: unknown[]) => values.some((value) => String(value ?? '').toLowerCase().includes(needle));

  const students = (views.students?.items ?? [])
    .filter((row: Json) => matches([row.firstName, row.lastName, row.matricule, row.guardianName, row.className]))
    .slice(0, 5)
    .map((row: Json) => ({
      id: row.id,
      title: `${row.firstName} ${row.lastName}`,
      subtitle: `${row.matricule} · ${row.className ?? 'Sans classe'}`,
      href: `/app/eleves?open=${row.id}`,
      tone: 'success',
    }));

  const teachers = role === 'parent' ? [] : (data.teachers?.items ?? [])
    .filter((row: Json) => matches([row.firstName, row.lastName, row.subject, row.email]))
    .slice(0, 5)
    .map((row: Json) => ({
      id: row.id,
      title: `${row.firstName} ${row.lastName}`,
      subtitle: [row.subject, row.email].filter(Boolean).join(' · '),
      href: '/app/enseignants',
      tone: 'neutral',
    }));

  const classes = role === 'parent' ? [] : (data.classes?.items ?? [])
    .filter((row: Json) => matches([row.name, row.level, row.room]))
    .slice(0, 5)
    .map((row: Json) => ({
      id: row.id,
      title: row.name,
      subtitle: `${row.level} · ${row.capacity ?? 0} places`,
      href: '/app/classes',
      tone: 'info',
    }));

  const programs = role === 'parent' ? [] : (data.programs?.items ?? [])
    .filter((row: Json) => matches([row.name, row.code, row.degree]))
    .slice(0, 5)
    .map((row: Json) => ({
      id: row.id,
      title: row.name,
      subtitle: [row.code, row.degree].filter(Boolean).join(' · '),
      href: '/app/filieres',
      tone: 'violet',
    }));

  const payments = role === 'teacher' ? [] : (views.payments?.items ?? [])
    .filter((row: Json) => matches([row.reference, row.firstName, row.lastName, row.type]))
    .slice(0, 5)
    .map((row: Json) => ({
      id: row.id,
      title: `${row.reference} · ${Math.round(Number(row.amount ?? 0)).toLocaleString('fr-FR')} FCFA`,
      subtitle: `${row.firstName ?? ''} ${row.lastName ?? ''} · ${row.type ?? ''}`.trim(),
      href: '/app/paiements',
      tone: row.status === 'paye' ? 'success' : row.status === 'retard' ? 'danger' : 'warning',
    }));

  const groups = [
    { key: 'eleves', label: 'Élèves', icon: 'users', items: students },
    { key: 'enseignants', label: 'Enseignants', icon: 'teacher', items: teachers },
    { key: 'classes', label: 'Classes', icon: 'school', items: classes },
    { key: 'filieres', label: 'Filières', icon: 'layers', items: programs },
    { key: 'paiements', label: 'Paiements', icon: 'wallet', items: payments },
  ].filter((group) => group.items.length > 0);

  return { q, total: groups.reduce((sum, group) => sum + group.items.length, 0), groups };
}
