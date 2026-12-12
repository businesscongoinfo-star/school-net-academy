import { Router } from 'express';
import { all, get } from '../db.js';
import { asyncHandler, parentScope, recentActivity, termNow, schoolScope } from '../helpers.js';

const router = Router();

const MONTHS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];

router.get('/', asyncHandler(async (req, res) => {
  const user = req.user;
  // Personnel (hors direction) : le tableau de bord de l'école contient des
  // montants financiers. On renvoie une vue réduite, sans recettes ni soldes.
  if (user.role === 'staff') {
    const scope = schoolScope(user);
    const counts = get(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN s.status = 'actif' THEN 1 ELSE 0 END) AS actifs
         FROM students s WHERE ${scope.sql}`,
      ...scope.params,
    );
    const attendance = get(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present
         FROM attendance a JOIN students s ON s.id = a.student_id
        WHERE a.date = ? AND ${scope.sql}`,
      new Date().toISOString().slice(0, 10), ...scope.params,
    );
    return res.json({
      staffDashboard: true,
      staffRole: user.staffRole ?? null,
      staffRoleLabel: user.staffRoleLabel ?? null,
      staffModules: user.staffModules ?? [],
      counts: { students: counts?.total ?? 0, activeStudents: counts?.actifs ?? 0,
        attendanceToday: attendance?.total ?? 0, presentToday: attendance?.present ?? 0 },
      announcements: all(
        `SELECT a.id, a.title, a.body, a.created_at AS createdAt
           FROM announcements a WHERE a.status = 'publie' AND ${schoolScope(user, 'a').sql}
          ORDER BY a.created_at DESC LIMIT 5`,
        ...schoolScope(user, 'a').params,
      ),
    });
  }
  const scope = parentScope(user);
  const school = schoolScope(user);
  // Périmètre cumulé : enfants du parent (le cas échéant) + école de l'utilisateur.
  const studentScope = { sql: `${scope.sql} AND ${school.sql}`, params: [...scope.params, ...school.params] };
  const studentFilter = `AND ${school.sql}`;
  const studentParams = [...school.params];

  const students = get(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN s.status = 'actif' THEN 1 ELSE 0 END) AS actifs
       FROM students s WHERE 1 = 1 ${studentFilter}`,
    ...studentParams,
  );

  const newStudents = get(
    `SELECT COUNT(*) AS c FROM students s
      WHERE s.enrolled_at >= ? ${studentFilter}`,
    new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10), ...studentParams,
  );

  const payments = get(
    `SELECT
        COALESCE(SUM(CASE WHEN p.status IN ('paye','rembourse') THEN p.amount ELSE 0 END), 0) AS encaisse,
        COALESCE(SUM(CASE WHEN p.status = 'en_attente' THEN p.amount ELSE 0 END), 0) AS attente,
        COALESCE(SUM(CASE WHEN p.status = 'retard' THEN p.amount ELSE 0 END), 0) AS retard,
        COUNT(*) AS transactions
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE 1 = 1 ${studentFilter}`,
    ...studentParams,
  );

  const day = 86400000;
  const since30 = new Date(Date.now() - 30 * day).toISOString();
  const since60 = new Date(Date.now() - 60 * day).toISOString();

  const collected30d = get(
    `SELECT COALESCE(SUM(p.amount), 0) AS total, COUNT(*) AS count FROM payments p
       JOIN students s ON s.id = p.student_id
      WHERE p.status = 'paye' AND p.paid_at >= ? ${studentFilter}`,
    since30, ...studentParams,
  );
  const collectedPrev30d = get(
    `SELECT COALESCE(SUM(p.amount), 0) AS total FROM payments p
       JOIN students s ON s.id = p.student_id
      WHERE p.status = 'paye' AND p.paid_at >= ? AND p.paid_at < ? ${studentFilter}`,
    since60, since30, ...studentParams,
  ).total;

  const revenueByMonth = all(
    `SELECT substr(p.paid_at, 1, 7) AS month,
            COALESCE(SUM(p.amount), 0) AS total
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE p.status = 'paye' AND p.paid_at IS NOT NULL AND ${studentScope.sql}
      GROUP BY month ORDER BY month`,
    ...studentScope.params,
  ).slice(-6);

  const revenueSeries = revenueByMonth.map((row) => {
    const [year, month] = row.month.split('-');
    return { month: `${MONTHS[Number(month) - 1]} ${year.slice(2)}`, total: row.total };
  });

  const studentsByLevel = all(
    `SELECT COALESCE(c.level, 'Non affecté') AS level, COUNT(*) AS total
       FROM students s LEFT JOIN classes c ON c.id = s.class_id
      WHERE s.status = 'actif' ${studentFilter}
      GROUP BY level
      ORDER BY total DESC`,
    ...studentParams,
  );

  const paymentMethods = all(
    `SELECT p.method, COALESCE(SUM(p.amount), 0) AS total, COUNT(*) AS count
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE p.status = 'paye' AND ${studentScope.sql}
      GROUP BY p.method ORDER BY total DESC`,
    ...studentScope.params,
  );

  const admissionStats = user.role === 'admin'
    ? all(`SELECT a.status, COUNT(*) AS total FROM admissions a WHERE ${schoolScope(user, 'a').sql} GROUP BY a.status`,
      ...schoolScope(user, 'a').params)
    : [];
  const admissions = admissionStats.reduce((acc, row) => {
    acc[row.status] = row.total;
    return acc;
  }, {});

  const teachers = user.role === 'admin'
    ? get(`SELECT COUNT(*) AS c FROM teachers t WHERE t.status = 'actif' AND ${schoolScope(user, 't').sql}`,
      ...schoolScope(user, 't').params).c
    : 0;
  const classes = get(`SELECT COUNT(*) AS c FROM classes c WHERE ${schoolScope(user, 'c').sql}`,
    ...schoolScope(user, 'c').params).c;
  const courses = get(`SELECT COUNT(*) AS c FROM courses c WHERE c.status = 'publie' AND ${schoolScope(user, 'c').sql}`,
    ...schoolScope(user, 'c').params).c;

  const term = termNow();
  const average = get(
    `SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2) AS avg
       FROM grades g JOIN students s ON s.id = g.student_id
      WHERE g.term = ? AND ${studentScope.sql}`,
    term, ...studentScope.params,
  )?.avg ?? null;

  const upcomingDues = all(
    `SELECT p.id, p.reference, p.amount, p.due_date AS dueDate, p.status, p.type,
            s.first_name || ' ' || s.last_name AS studentName, s.id AS studentId,
            c.name AS className
       FROM payments p JOIN students s ON s.id = p.student_id
       LEFT JOIN classes c ON c.id = s.class_id
      WHERE p.status IN ('en_attente', 'retard') AND ${studentScope.sql}
      ORDER BY p.due_date ASC LIMIT 6`,
    ...studentScope.params,
  );

  const topClasses = user.role === 'parent' ? [] : all(
    `SELECT c.id, c.name, c.level,
            COUNT(s.id) AS studentCount,
            COALESCE((SELECT SUM(p.amount) FROM payments p
                        JOIN students s2 ON s2.id = p.student_id
                       WHERE s2.class_id = c.id AND p.status = 'paye'), 0) AS collected
       FROM classes c LEFT JOIN students s ON s.class_id = c.id AND s.status = 'actif'
      WHERE ${schoolScope(user, 'c').sql}
      GROUP BY c.id ORDER BY studentCount DESC LIMIT 5`,
    ...schoolScope(user, 'c').params,
  );

  /* ----- Volet universitaire ----- */
  const facultyCount = get(`SELECT COUNT(*) AS c FROM faculties f WHERE ${schoolScope(user, 'f').sql}`,
    ...schoolScope(user, 'f').params).c;
  const programCount = get(`SELECT COUNT(*) AS c FROM programs p WHERE ${schoolScope(user, 'p').sql}`,
    ...schoolScope(user, 'p').params).c;
  const unitStats = get(
    `SELECT COUNT(*) AS total, COALESCE(SUM(u.credits), 0) AS credits FROM course_units u WHERE ${schoolScope(user, 'u').sql}`,
    ...schoolScope(user, 'u').params,
  );
  const universityStudents = get(
    `SELECT COUNT(*) AS c FROM students s WHERE s.student_type = 'etudiant' AND s.status = 'actif' AND ${school.sql}`,
    ...school.params,
  ).c;
  const library = {
    books: get(`SELECT COUNT(*) AS c FROM books b WHERE ${schoolScope(user, 'b').sql}`,
      ...schoolScope(user, 'b').params).c,
    copies: get(`SELECT COALESCE(SUM(b.copies_total), 0) AS c FROM books b WHERE ${schoolScope(user, 'b').sql}`,
      ...schoolScope(user, 'b').params).c,
    available: get(`SELECT COALESCE(SUM(b.copies_available), 0) AS c FROM books b WHERE ${schoolScope(user, 'b').sql}`,
      ...schoolScope(user, 'b').params).c,
    activeLoans: get(`SELECT COUNT(*) AS c FROM loans l WHERE l.status <> 'rendu' AND ${schoolScope(user, 'l').sql}`,
      ...schoolScope(user, 'l').params).c,
    lateLoans: get(`SELECT COUNT(*) AS c FROM loans l WHERE l.status = 'retard' AND ${schoolScope(user, 'l').sql}`,
      ...schoolScope(user, 'l').params).c,
  };

  const DAY_NAMES = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
  const todayName = DAY_NAMES[new Date().getDay()];
  const todaySchedule = all(
    `SELECT s.id, s.title, s.room, s.day, s.start_time AS startTime, s.end_time AS endTime, s.kind,
            c.name AS className, p.name AS programName,
            t.first_name || ' ' || t.last_name AS teacherName
       FROM schedules s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN programs p ON p.id = s.program_id
       LEFT JOIN teachers t ON t.id = s.teacher_id
      WHERE s.day = ? AND ${schoolScope(user, 's').sql} ORDER BY s.start_time LIMIT 6`,
    todayName, ...schoolScope(user, 's').params,
  );

  const attendanceToday = get(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
            SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
            SUM(CASE WHEN a.status = 'retard' THEN 1 ELSE 0 END) AS late
       FROM attendance a JOIN students s ON s.id = a.student_id
      WHERE a.date = ? AND ${school.sql}`,
    new Date().toISOString().slice(0, 10), ...school.params,
  );

  const audience = user.role === 'parent' ? 'parents' : user.role === 'teacher' ? 'enseignants' : null;
  const announcements = user.role === 'admin'
    ? all(
      `SELECT a.id, a.title, a.body, a.audience, a.published_at AS publishedAt, u.name AS authorName
         FROM announcements a LEFT JOIN users u ON u.id = a.author_id
        WHERE a.status = 'publie' AND ${schoolScope(user, 'a').sql}
        ORDER BY a.published_at DESC LIMIT 3`,
      ...schoolScope(user, 'a').params,
    )
    : all(
      `SELECT a.id, a.title, a.body, a.audience, a.published_at AS publishedAt, u.name AS authorName
         FROM announcements a LEFT JOIN users u ON u.id = a.author_id
        WHERE a.status = 'publie' AND a.audience IN ('tous', ?) AND ${schoolScope(user, 'a').sql}
        ORDER BY a.published_at DESC LIMIT 3`,
      audience, ...schoolScope(user, 'a').params,
    );

  const growth = collectedPrev30d > 0
    ? Math.round(((collected30d.total - collectedPrev30d) / collectedPrev30d) * 1000) / 10
    : null;

  res.json({
    role: user.role,
    // Établissement du compte : si le rattachement manquait, tous les compteurs
    // seraient à zéro. L'écran peut ainsi l'expliquer au lieu de laisser croire
    // à une perte de données.
    school: user.tenantId ? get('SELECT id, name FROM tenants WHERE id = ?', user.tenantId) ?? null : null,
    term,
    kpis: {
      students: students.actifs ?? 0,
      newStudents: newStudents.c,
      teachers,
      classes,
      courses,
      collected: payments.encaisse,
      pending: payments.attente,
      late: payments.retard,
      collected30d: collected30d.total,
      payments30d: collected30d.count,
      growth,
      admissionsPending: (admissions.en_attente ?? 0) + (admissions.en_revue ?? 0),
      average,
      transactions: payments.transactions,
      universityStudents,
      programs: programCount,
      courseUnits: unitStats.total,
      credits: unitStats.credits,
    },
    university: {
      faculties: facultyCount,
      programs: programCount,
      students: universityStudents,
      courseUnits: unitStats.total,
      credits: unitStats.credits,
      library,
    },
    today: {
      day: todayName,
      schedule: todaySchedule,
      attendance: {
        date: new Date().toISOString().slice(0, 10),
        total: attendanceToday.total ?? 0,
        present: attendanceToday.present ?? 0,
        absent: attendanceToday.absent ?? 0,
        late: attendanceToday.late ?? 0,
      },
    },
    revenueSeries,
    studentsByLevel,
    paymentMethods,
    admissions,
    recentActivity: recentActivity(7, user),
    upcomingDues,
    topClasses,
    announcements,
  });
}));

export default router;
