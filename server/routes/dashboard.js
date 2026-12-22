import { Router } from 'express';
import { all, get } from '../db.js';
import { asyncHandler, parentScope, recentActivity, termNow, schoolScope, schoolIdOf } from '../helpers.js';
import { fromMinor } from '../money.js';
import { supportsStudentProfiles } from '../institution-types.js';
import { staffCanAccess, staffModulesForServices } from '../roles.js';
import { enabledModuleCodesForUser } from '../modules.js';

const router = Router();

const DAY_NAMES = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
const todayISO = () => new Date().toISOString().slice(0, 10);

/**
 * Tableaux de bord par rôle.
 *
 * Chaque profil ouvre sur **son** travail, et sur rien d'autre :
 *   · direction  → l'établissement entier (effectifs, recouvrement, vie scolaire) ;
 *   · enseignant → ses classes, ses séances, ses notes, ses cours (jamais les
 *                  montants encaissés par les familles) ;
 *   · personnel  → les domaines ouverts par son rôle (cantine, bibliothèque,
 *                  caisse…), sans les autres ;
 *   · parent     → ses enfants uniquement (notes, présences, échéances).
 *
 * Le serveur construit lui-même chaque vue : une donnée non autorisée n'est
 * jamais envoyée au navigateur, elle n'est pas seulement masquée à l'écran.
 */

/**
 * Fiche enseignant liée au compte.
 *
 * L'ordre de recherche suit la fiabilité du lien : identifiant direct
 * (`teachers.user_id`, posé par le rattrapage au démarrage), puis e-mail, puis
 * nom complet dans la même école.
 */
function teacherRecordOf(user) {
  const schoolId = schoolIdOf(user);
  if (!schoolId) return null;
  const colonnes = 't.id, t.first_name AS firstName, t.last_name AS lastName, t.subject';
  return get(
    `SELECT ${colonnes} FROM teachers t WHERE t.user_id = ? LIMIT 1`,
    user.id,
  ) ?? get(
    `SELECT ${colonnes} FROM teachers t
      WHERE t.school_id = ? AND lower(t.email) = lower(?)
      ORDER BY CASE WHEN t.status = 'actif' THEN 0 ELSE 1 END, t.created_at
      LIMIT 1`,
    schoolId, user.email,
  ) ?? get(
    `SELECT ${colonnes} FROM teachers t
      WHERE t.school_id = ? AND lower(trim(t.first_name || ' ' || t.last_name)) = lower(trim(?))
      ORDER BY CASE WHEN t.status = 'actif' THEN 0 ELSE 1 END, t.created_at
      LIMIT 1`,
    schoolId, user.name ?? '',
  ) ?? null;
}

/** École du compte (nom affiché en en-tête du tableau de bord). */
function schoolOf(user) {
  return user.tenantId
    ? get('SELECT id, name, kind, institution_type AS institutionType FROM tenants WHERE id = ?', user.tenantId) ?? null
    : null;
}

/** Classes d'un enseignant : celles dont il est titulaire ou où il a une séance. */
function teacherClasses(user, teacherId, term, includeAverages = true) {
  const scope = schoolScope(user, 'c');
  const averageColumn = includeAverages
    ? `(SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2)
         FROM grades g JOIN students s2 ON s2.id = g.student_id
        WHERE s2.class_id = c.id AND g.term = ?) AS average`
    : 'NULL AS average';
  const params = includeAverages ? [term, ...scope.params, teacherId, teacherId] : [...scope.params, teacherId, teacherId];
  return all(
    `SELECT c.id, c.name, c.level, c.room,
            (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.status = 'actif') AS students,
            ${averageColumn}
       FROM classes c
      WHERE ${scope.sql}
        AND (c.teacher_id = ?
             OR EXISTS (SELECT 1 FROM schedules sc WHERE sc.class_id = c.id AND sc.teacher_id = ?))
      ORDER BY c.name COLLATE NOCASE`,
    ...params,
  );
}

function teacherDashboard(user, enabledServices) {
  // Une fiche enseignant spécialisée reçoit le même périmètre que les routes
  // métiers; les comptes historiques sans fiche gardent le rôle « enseignant ».
  const effectiveModules = staffModulesForServices(user.staffRole ?? 'enseignant', enabledServices);
  const hasModule = (code) => effectiveModules.includes('*') || effectiveModules.includes(code);
  const hasService = (code) => enabledServices.has(code);
  const canUse = (module, service) => hasModule(module) && hasService(service);
  const term = termNow();
  const me = teacherRecordOf(user);
  const school = schoolOf(user);
  const earlyChildhood = ['creche', 'garderie'].includes(String(school?.institutionType ?? '').trim());
  const classes = me && hasModule('classes')
    ? teacherClasses(user, me.id, term, !earlyChildhood && canUse('grades', 'notes'))
    : [];
  const classIds = classes.map((row) => row.id);
  const classMarks = classIds.map(() => '?').join(', ');
  const supportsAcademicPrograms = supportsStudentProfiles(school) && canUse('university', 'universite');
  const programScope = schoolScope(user, 'p');
  const unitScope = schoolScope(user, 'u');
  const programs = me && supportsAcademicPrograms
    ? all(`SELECT p.id, p.name, p.degree,
              (SELECT COUNT(DISTINCT s.id) FROM students s
                WHERE s.program_id=p.id AND s.school_id=p.school_id AND s.status='actif') AS studentCount,
              (SELECT COUNT(*) FROM course_units u
                WHERE u.program_id=p.id AND u.teacher_id=?) AS unitCount
         FROM programs p
        WHERE ${programScope.sql}
          AND (EXISTS (SELECT 1 FROM course_units u WHERE u.program_id=p.id AND u.teacher_id=?)
            OR EXISTS (SELECT 1 FROM schedules sc WHERE sc.program_id=p.id AND sc.teacher_id=?))
        ORDER BY p.name COLLATE NOCASE LIMIT 30`,
    me.id, ...programScope.params, me.id, me.id)
    : [];
  const programIds = programs.map((program) => program.id);
  const programMarks = programIds.map(() => '?').join(', ');
  const learnerFilters = [];
  const learnerParams = [];
  if (classIds.length) {
    learnerFilters.push(`s.class_id IN (${classMarks})`);
    learnerParams.push(...classIds);
  }
  if (programIds.length) {
    learnerFilters.push(`s.program_id IN (${programMarks})`);
    learnerParams.push(...programIds);
  }
  const learnerWhere = hasModule('students') && learnerFilters.length ? `(${learnerFilters.join(' OR ')})` : null;
  const scopeS = schoolScope(user, 's');

  const students = learnerWhere
    ? get(`SELECT COUNT(DISTINCT s.id) AS c FROM students s
            WHERE s.status='actif' AND ${scopeS.sql} AND ${learnerWhere}`,
    ...scopeS.params, ...learnerParams).c
    : 0;

  const attendance = learnerWhere && canUse('attendance', 'presences')
    ? get(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
              SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
              SUM(CASE WHEN a.status = 'retard' THEN 1 ELSE 0 END) AS late
         FROM attendance a JOIN students s ON s.id = a.student_id
        WHERE a.date = ? AND ${scopeS.sql} AND ${learnerWhere}`,
      todayISO(), ...scopeS.params, ...learnerParams,
    )
    : { total: 0, present: 0, absent: 0, late: 0 };

  const average = learnerWhere && !earlyChildhood && canUse('grades', 'notes')
    ? get(
      `SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2) AS avg
         FROM grades g JOIN students s ON s.id = g.student_id
        WHERE g.term = ? AND ${scopeS.sql} AND ${learnerWhere}`,
      term, ...scopeS.params, ...learnerParams,
    )?.avg ?? null
    : null;

  const gradesEntered = learnerWhere && !earlyChildhood && canUse('grades', 'notes')
    ? get(
      `SELECT COUNT(*) AS c FROM grades g JOIN students s ON s.id = g.student_id
        WHERE g.term = ? AND ${scopeS.sql} AND ${learnerWhere}`,
      term, ...scopeS.params, ...learnerParams,
    ).c
    : 0;

  const courses = me && canUse('courses', 'cours_en_ligne')
    ? get(`SELECT COUNT(*) AS total,
                  SUM(CASE WHEN status = 'publie' THEN 1 ELSE 0 END) AS publies
             FROM courses c WHERE c.teacher_id = ? AND ${schoolScope(user, 'c').sql}`,
      me.id, ...schoolScope(user, 'c').params)
    : { total: 0, publies: 0 };

  const todaySchedule = me && canUse('timetable', 'emploi_du_temps')
    ? all(
      `SELECT s.id, s.title, s.room, s.day, s.start_time AS startTime, s.end_time AS endTime, s.kind,
              c.name AS className, p.name AS programName
         FROM schedules s
         LEFT JOIN classes c ON c.id = s.class_id
         LEFT JOIN programs p ON p.id = s.program_id
        WHERE s.day = ? AND s.teacher_id = ? AND ${schoolScope(user, 's').sql}
        ORDER BY s.start_time LIMIT 8`,
      DAY_NAMES[new Date().getDay()], me.id, ...schoolScope(user, 's').params,
    )
    : [];

  // Absences du jour dans ses classes : le motif d'une relance au titulaire.
  const absents = learnerWhere && canUse('attendance', 'presences')
    ? all(
      `SELECT s.first_name AS firstName, s.last_name AS lastName, c.name AS className,
              p.name AS programName, a.status, a.session
         FROM attendance a
         JOIN students s ON s.id = a.student_id
         LEFT JOIN classes c ON c.id = s.class_id
         LEFT JOIN programs p ON p.id = s.program_id
        WHERE a.date = ? AND a.status IN ('absent', 'retard')
          AND ${scopeS.sql} AND ${learnerWhere}
        ORDER BY a.status, s.last_name LIMIT 8`,
      todayISO(), ...scopeS.params, ...learnerParams,
    )
    : [];

  const announcements = canUse('announcements', 'communication') ? all(
    `SELECT a.id, a.title, a.body, a.category, a.audience, a.published_at AS publishedAt, u.name AS authorName
       FROM announcements a LEFT JOIN users u ON u.id = a.author_id
      WHERE a.status = 'publie' AND a.audience IN ('tous', 'enseignants') AND ${schoolScope(user, 'a').sql}
      ORDER BY a.published_at DESC LIMIT 3`,
    ...schoolScope(user, 'a').params,
  ) : [];

  const myCourses = me && canUse('courses', 'cours_en_ligne')
    ? all(
      `SELECT c.id, c.title, c.subject, c.level, c.status,
              c.lessons_count AS lessonsCount, c.enrolled_count AS enrolledCount
         FROM courses c
        WHERE c.teacher_id = ? AND ${schoolScope(user, 'c').sql}
        ORDER BY c.updated_at DESC LIMIT 5`,
      me.id, ...schoolScope(user, 'c').params,
    )
    : [];

  const myUnits = me && supportsAcademicPrograms
    ? all(`SELECT u.id, u.code, u.title, u.semester, u.credits, u.hours,
                  p.id AS programId, p.name AS programName, p.degree
             FROM course_units u JOIN programs p ON p.id=u.program_id
            WHERE u.teacher_id=? AND ${unitScope.sql} AND ${programScope.sql}
            ORDER BY p.name, u.semester, u.code LIMIT 20`,
    me.id, ...unitScope.params, ...programScope.params)
    : [];

  const recentGrades = learnerWhere && !earlyChildhood && canUse('grades', 'notes')
    ? all(
      `SELECT g.id, g.subject, g.score, g.coefficient, g.term, g.evaluated_at AS evaluatedAt,
              s.first_name || ' ' || s.last_name AS studentName,
              c.name AS className, p.name AS programName
         FROM grades g
         JOIN students s ON s.id = g.student_id
         LEFT JOIN classes c ON c.id = s.class_id
         LEFT JOIN programs p ON p.id = s.program_id
        WHERE ${scopeS.sql} AND ${learnerWhere}
        ORDER BY COALESCE(g.evaluated_at, g.created_at) DESC LIMIT 5`,
      ...scopeS.params, ...learnerParams,
    )
    : [];

  return {
    role: 'teacher',
    teacherDashboard: true,
    enabledServices: [...enabledServices],
    school,
    teacher: me ? { id: me.id, name: `${me.firstName} ${me.lastName}`, subject: me.subject } : null,
    term,
    kpis: {
      students,
      classes: classes.length,
      courses: courses.publies ?? 0,
      coursesTotal: courses.total ?? 0,
      average,
      gradesEntered,
      sessionsToday: todaySchedule.length,
      attendanceRate: attendance?.total ? Math.round((attendance.present / attendance.total) * 100) : null,
      // Clés neutres : un tableau de bord d'enseignant ne contient aucun montant.
      collected: 0,
      pending: 0,
      late: 0,
    },
    today: {
      day: DAY_NAMES[new Date().getDay()],
      schedule: todaySchedule,
      attendance: {
        date: todayISO(),
        total: attendance?.total ?? 0,
        present: attendance?.present ?? 0,
        absent: attendance?.absent ?? 0,
        late: attendance?.late ?? 0,
      },
    },
    myClasses: classes,
    myPrograms: programs,
    myUnits,
    myCourses,
    recentGrades,
    absents,
    announcements,
  };
}

function parentDashboard(user, enabledServices) {
  const hasService = (code) => enabledServices.has(code);
  const hasPayments = hasService('paiements');
  const hasGrades = hasService('notes');
  const hasAttendance = hasService('presences');
  const hasSchedule = hasService('emploi_du_temps');
  const term = termNow();
  const scope = parentScope(user, 's');
  const since = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);

  const childSummaryParams = [];
  const averageExpression = hasGrades
    ? '(SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2) FROM grades g WHERE g.student_id = s.id AND g.term = ?)'
    : 'NULL';
  if (hasGrades) childSummaryParams.push(term);
  const paidExpression = hasPayments
    ? "(SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.student_id = s.id AND p.status = 'paye' AND COALESCE(p.invoice_id, '') = '')"
    : '0';
  const dueExpression = hasPayments
    ? "(SELECT COALESCE(SUM(p.amount), 0) FROM payments p WHERE p.student_id = s.id AND p.status IN ('en_attente', 'retard') AND COALESCE(p.invoice_id, '') = '')"
    : '0';
  const attendanceExpression = hasAttendance
    ? '(SELECT ROUND(100.0 * SUM(a.status = \'present\') / NULLIF(COUNT(*), 0)) FROM attendance a WHERE a.student_id = s.id AND a.date >= ?)'
    : 'NULL';
  if (hasAttendance) childSummaryParams.push(since);
  const childRows = all(
    `SELECT s.id, s.first_name AS firstName, s.last_name AS lastName, s.matricule,
            s.photo_thumb AS photo, s.student_type AS studentType, s.academic_level AS academicLevel,
            s.class_id AS classId, s.program_id AS programId,
            c.name AS className,
            ${averageExpression} AS average,
            ${paidExpression} AS paid,
            ${dueExpression} AS due,
            ${attendanceExpression} AS attendanceRate
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
      WHERE ${scope.sql}
      ORDER BY s.last_name COLLATE NOCASE, s.first_name`,
    ...childSummaryParams, ...scope.params,
  );

  const ids = childRows.map((child) => child.id);
  const marks = ids.map(() => '?').join(', ') || 'NULL';
  const schoolId = schoolIdOf(user);
  const invoiceTotals = new Map();
  const invoiceTotalsRows = hasPayments && ids.length && schoolId ? all(
    `SELECT i.student_id AS studentId, i.currency,
            SUM(i.paid_minor) AS paidMinor,
            SUM(MAX(0, i.net_minor - i.paid_minor)) AS dueMinor
       FROM invoices i
      WHERE i.school_id = ? AND i.status <> 'annulee' AND i.student_id IN (${marks})
      GROUP BY i.student_id, i.currency`,
    schoolId, ...ids,
  ) : [];
  for (const row of invoiceTotalsRows) {
    const current = invoiceTotals.get(row.studentId) ?? { paid: 0, due: 0 };
    current.paid += fromMinor(row.paidMinor, row.currency);
    current.due += fromMinor(row.dueMinor, row.currency);
    invoiceTotals.set(row.studentId, current);
  }
  const children = childRows.map((child) => {
    const invoices = invoiceTotals.get(child.id) ?? { paid: 0, due: 0 };
    return {
      ...child,
      average: hasGrades ? child.average : null,
      paid: hasPayments ? (Number(child.paid) || 0) + invoices.paid : 0,
      due: hasPayments ? (Number(child.due) || 0) + invoices.due : 0,
      attendanceRate: hasAttendance ? child.attendanceRate : null,
    };
  });

  const legacyDues = hasPayments && ids.length ? all(
    `SELECT p.id, p.reference, p.amount, p.due_date AS dueDate, p.status, p.type,
            s.id AS studentId, s.first_name || ' ' || s.last_name AS studentName, c.name AS className
       FROM payments p
       JOIN students s ON s.id = p.student_id
       LEFT JOIN classes c ON c.id = s.class_id
      WHERE p.status IN ('en_attente', 'retard') AND COALESCE(p.invoice_id, '') = ''
        AND s.id IN (${marks})
      ORDER BY p.due_date ASC LIMIT 12`,
    ...ids,
  ) : [];
  const invoiceDueRows = hasPayments && ids.length && schoolId ? all(
    `SELECT ii.id, i.reference, ii.amount_minor - ii.paid_minor AS amountMinor,
            i.currency, COALESCE(ii.due_date, i.due_date) AS dueDate,
            s.id AS studentId, s.first_name || ' ' || s.last_name AS studentName,
            c.name AS className, COALESCE(p.name, ii.label, 'Frais scolaires') AS type
       FROM invoice_items ii
       JOIN invoices i ON i.id = ii.invoice_id
       JOIN students s ON s.id = i.student_id
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN fee_plans p ON p.id = i.plan_id
      WHERE i.school_id = ? AND i.status <> 'annulee' AND ii.amount_minor > ii.paid_minor
        AND s.id IN (${marks})
      ORDER BY COALESCE(ii.due_date, i.due_date) ASC LIMIT 20`,
    schoolId, ...ids,
  ) : [];
  const invoiceDues = invoiceDueRows.map((row) => ({
    id: row.id,
    reference: row.reference,
    amount: fromMinor(row.amountMinor, row.currency),
    dueDate: row.dueDate,
    status: row.dueDate && row.dueDate < new Date().toISOString().slice(0, 10) ? 'retard' : 'en_attente',
    type: row.type,
    studentId: row.studentId,
    studentName: row.studentName,
    className: row.className,
  }));
  const upcomingDues = [...legacyDues, ...invoiceDues]
    .sort((a, b) => String(a.dueDate ?? '9999-12-31').localeCompare(String(b.dueDate ?? '9999-12-31')))
    .slice(0, 6);

  const recentGrades = hasGrades && ids.length
    ? all(
      `SELECT g.id, g.subject, g.score, g.max_score AS maxScore, g.coefficient, g.term,
              g.evaluated_at AS evaluatedAt, g.comment,
              s.first_name || ' ' || s.last_name AS studentName
         FROM grades g JOIN students s ON s.id = g.student_id
        WHERE s.id IN (${marks})
        ORDER BY COALESCE(g.evaluated_at, g.created_at) DESC LIMIT 6`,
      ...ids,
    )
    : [];

  const recentAttendance = hasAttendance && ids.length
    ? all(
      `SELECT a.id, a.date, a.session, a.status, a.note,
              s.first_name || ' ' || s.last_name AS studentName, c.name AS className
         FROM attendance a
         JOIN students s ON s.id = a.student_id
         LEFT JOIN classes c ON c.id = s.class_id
        WHERE a.student_id IN (${marks}) AND a.status IN ('absent', 'retard', 'excuse')
        ORDER BY a.date DESC LIMIT 5`,
      ...ids,
    )
    : [];

  const classIds = [...new Set(children.map((child) => child.classId).filter(Boolean))];
  const programIds = [...new Set(children.map((child) => child.programId).filter(Boolean))];
  const scheduleParts = [];
  const scheduleParams = [DAY_NAMES[new Date().getDay()]];
  if (classIds.length) {
    scheduleParts.push(`s.class_id IN (${classIds.map(() => '?').join(', ')})`);
    scheduleParams.push(...classIds);
  }
  if (programIds.length) {
    scheduleParts.push(`s.program_id IN (${programIds.map(() => '?').join(', ')})`);
    scheduleParams.push(...programIds);
  }
  const todaySchedule = hasSchedule && scheduleParts.length
    ? all(
      `SELECT s.id, s.title, s.room, s.day, s.start_time AS startTime, s.end_time AS endTime, s.kind,
              c.name AS className, p.name AS programName,
              t.first_name || ' ' || t.last_name AS teacherName
         FROM schedules s
         LEFT JOIN classes c ON c.id = s.class_id
         LEFT JOIN programs p ON p.id = s.program_id
         LEFT JOIN teachers t ON t.id = s.teacher_id
        WHERE s.day = ? AND (${scheduleParts.join(' OR ')})
        ORDER BY s.start_time LIMIT 6`,
      ...scheduleParams,
    )
    : [];

  const openSupportTickets = get(
    "SELECT COUNT(*) AS c FROM support_tickets WHERE created_by = ? AND status NOT IN ('resolu', 'ferme')",
    user.id,
  )?.c ?? 0;

  const announcements = hasService('communication') ? all(
    `SELECT a.id, a.title, a.body, a.category, a.audience, a.published_at AS publishedAt, u.name AS authorName
       FROM announcements a LEFT JOIN users u ON u.id = a.author_id
      WHERE a.status = 'publie' AND a.audience IN ('tous', 'parents') AND ${schoolScope(user, 'a').sql}
      ORDER BY a.published_at DESC LIMIT 3`,
    ...schoolScope(user, 'a').params,
  ) : [];

  const withAverage = children.filter((child) => child.average !== null && child.average !== undefined);
  const average = withAverage.length
    ? Math.round((withAverage.reduce((sum, child) => sum + child.average, 0) / withAverage.length) * 100) / 100
    : null;
  const due = children.reduce((sum, child) => sum + (child.due ?? 0), 0);
  const paid = children.reduce((sum, child) => sum + (child.paid ?? 0), 0);

  return {
    role: 'parent',
    parentDashboard: true,
    enabledServices: [...enabledServices],
    school: schoolOf(user),
    term,
    kpis: {
      students: children.length,
      children: children.length,
      average,
      paid,
      pending: due,
      late: 0,
      collected: 0,
    },
    children,
    upcomingDues,
    recentGrades,
    recentAttendance,
    today: {
      day: DAY_NAMES[new Date().getDay()],
      schedule: todaySchedule,
    },
    openSupportTickets,
    announcements,
  };
}

function staffDashboard(user, enabledServices) {
  const scope = schoolScope(user);
  const assignedModules = user.staffModules ?? [];
  const modules = staffModulesForServices(user.staffRole, enabledServices);
  const has = (name) => (assignedModules.includes('*') || assignedModules.includes(name))
    && modules.includes(name);

  const canSeeStudents = has('students');
  const canSeeAttendance = has('attendance');
  const counts = canSeeStudents ? get(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN s.status = 'actif' THEN 1 ELSE 0 END) AS actifs
       FROM students s WHERE ${scope.sql}`,
    ...scope.params,
  ) : { total: 0, actifs: 0 };
  const attendance = canSeeAttendance ? get(
    `SELECT COUNT(*) AS total, SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present
       FROM attendance a JOIN students s ON s.id = a.student_id
      WHERE a.date = ? AND ${scope.sql}`,
    todayISO(), ...scope.params,
  ) : { total: 0, present: 0 };

  const library = has('library')
    ? {
      activeLoans: get(`SELECT COUNT(*) AS c FROM loans l WHERE l.status <> 'rendu' AND ${schoolScope(user, 'l').sql}`,
        ...schoolScope(user, 'l').params).c,
      lateLoans: get(`SELECT COUNT(*) AS c FROM loans l WHERE l.status = 'retard' AND ${schoolScope(user, 'l').sql}`,
        ...schoolScope(user, 'l').params).c,
      available: get(`SELECT COALESCE(SUM(b.copies_available), 0) AS c FROM books b WHERE ${schoolScope(user, 'b').sql}`,
        ...schoolScope(user, 'b').params).c,
      overdueItems: all(
        `SELECT l.id, b.title AS bookTitle, s.first_name || ' ' || s.last_name AS studentName, l.due_at AS dueAt
           FROM loans l
           JOIN books b ON b.id = l.book_id
           JOIN students s ON s.id = l.student_id
          WHERE l.status = 'retard' AND ${schoolScope(user, 'l').sql}
          ORDER BY l.due_at ASC LIMIT 4`,
        ...schoolScope(user, 'l').params,
      ),
    }
    : null;

  const canteen = has('canteen')
    ? {
      subscribers: get(`SELECT COUNT(*) AS c FROM canteen_subscriptions cs
                         WHERE cs.status = 'actif' AND ${schoolScope(user, 'cs').sql}`,
      ...schoolScope(user, 'cs').params).c,
      servedToday: get(`SELECT COUNT(*) AS c FROM canteen_servings cv
                         WHERE cv.day = ? AND ${schoolScope(user, 'cv').sql}`,
      todayISO(), ...schoolScope(user, 'cv').params).c,
      menus: all(
        `SELECT meal, title, price_minor AS priceMinor FROM canteen_menus m
          WHERE m.day = ? AND ${schoolScope(user, 'm').sql}
          ORDER BY meal LIMIT 4`,
        todayISO(), ...schoolScope(user, 'm').params,
      ),
    }
    : null;

  const admissions = has('admissions')
    ? {
      pending: get(`SELECT COUNT(*) AS c FROM admissions a WHERE a.status IN ('en_attente', 'en_revue') AND ${schoolScope(user, 'a').sql}`,
        ...schoolScope(user, 'a').params).c,
      recent: all(
        `SELECT a.id, a.reference, a.student_name AS studentName, a.level, a.status, a.submitted_at AS submittedAt
           FROM admissions a WHERE a.status IN ('en_attente', 'en_revue') AND ${schoolScope(user, 'a').sql}
          ORDER BY a.submitted_at DESC LIMIT 4`,
        ...schoolScope(user, 'a').params,
      ),
    }
    : null;

  const absents = has('attendance')
    ? all(
      `SELECT s.first_name AS firstName, s.last_name AS lastName, c.name AS className, a.status, a.session
         FROM attendance a
         JOIN students s ON s.id = a.student_id
         LEFT JOIN classes c ON c.id = s.class_id
        WHERE a.date = ? AND a.status IN ('absent', 'retard') AND ${scope.sql}
        ORDER BY a.status, s.last_name LIMIT 6`,
      todayISO(), ...scope.params,
    )
    : [];

  // La caisse et les soldes ne sont ouverts qu'aux rôles financiers.
  const cash = has('payments') || has('finance')
    ? {
      collectedToday: get(
        `SELECT COALESCE(SUM(p.amount), 0) AS total FROM payments p JOIN students s ON s.id = p.student_id
          WHERE p.status = 'paye' AND substr(p.paid_at, 1, 10) = ? AND ${scope.sql}`,
        todayISO(), ...scope.params,
      ).total,
      late: get(
        `SELECT COALESCE(SUM(p.amount), 0) AS total FROM payments p JOIN students s ON s.id = p.student_id
          WHERE p.status = 'retard' AND ${scope.sql}`,
        ...scope.params,
      ).total,
    }
    : null;

  const university = has('university')
    ? {
      faculties: get(`SELECT COUNT(*) AS c FROM faculties f WHERE ${schoolScope(user, 'f').sql}`,
        ...schoolScope(user, 'f').params).c,
      programs: get(`SELECT COUNT(*) AS c FROM programs p WHERE ${schoolScope(user, 'p').sql}`,
        ...schoolScope(user, 'p').params).c,
      courseUnits: get(`SELECT COUNT(*) AS c FROM course_units u WHERE ${schoolScope(user, 'u').sql}`,
        ...schoolScope(user, 'u').params).c,
      students: canSeeStudents ? get(
        `SELECT COUNT(*) AS c FROM students s WHERE s.student_type = 'etudiant' AND s.status = 'actif' AND ${schoolScope(user, 's').sql}`,
        ...schoolScope(user, 's').params,
      ).c : null,
    }
    : null;

  const todaySchedule = has('timetable')
    ? all(
      `SELECT s.id, s.title, s.room, s.day, s.start_time AS startTime, s.end_time AS endTime, s.kind,
              c.name AS className, p.name AS programName,
              t.first_name || ' ' || t.last_name AS teacherName
         FROM schedules s
         LEFT JOIN classes c ON c.id = s.class_id
         LEFT JOIN programs p ON p.id = s.program_id
         LEFT JOIN teachers t ON t.id = s.teacher_id
        WHERE s.day = ? AND ${schoolScope(user, 's').sql}
        ORDER BY s.start_time LIMIT 8`,
      DAY_NAMES[new Date().getDay()], ...schoolScope(user, 's').params,
    )
    : [];

  const announcements = has('announcements') ? all(
    `SELECT a.id, a.title, a.body, a.category, a.created_at AS createdAt
       FROM announcements a WHERE a.status = 'publie' AND ${schoolScope(user, 'a').sql}
      ORDER BY a.created_at DESC LIMIT 5`,
    ...schoolScope(user, 'a').params,
  ) : [];

  return {
    staffDashboard: true,
    role: 'staff',
    school: schoolOf(user),
    staffRole: user.staffRole ?? null,
    staffRoleLabel: user.staffRoleLabel ?? null,
    staffModules: modules,
    enabledServices: [...enabledServices],
    kpis: {
      students: counts?.total ?? 0,
      activeStudents: counts?.actifs ?? 0,
      attendanceToday: attendance?.total ?? 0,
      presentToday: attendance?.present ?? 0,
      collected: cash?.collectedToday ?? 0,
      late: cash?.late ?? 0,
    },
    counts: {
      students: counts?.total ?? 0,
      activeStudents: counts?.actifs ?? 0,
      attendanceToday: attendance?.total ?? 0,
      presentToday: attendance?.present ?? 0,
    },
    library,
    canteen,
    admissions,
    absents,
    cash,
    university,
    today: { day: DAY_NAMES[new Date().getDay()], schedule: todaySchedule },
    announcements,
  };
}

router.get('/', asyncHandler(async (req, res) => {
  const user = req.user;
  const enabledServices = enabledModuleCodesForUser(user);
  // Chaque rôle reçoit uniquement les données de son travail (voir l'en-tête).
  if (user.role === 'teacher') return res.json(teacherDashboard(user, enabledServices));
  if (user.role === 'parent') return res.json(parentDashboard(user, enabledServices));
  if (user.role === 'staff') return res.json(staffDashboard(user, enabledServices));

  const hasPayments = enabledServices.has('paiements');
  const hasGrades = enabledServices.has('notes');
  const hasAnalytics = enabledServices.has('analytique');
  const hasUniversity = enabledServices.has('universite');
  const hasLibrary = enabledServices.has('bibliotheque');
  const hasSchedule = enabledServices.has('emploi_du_temps');
  const hasAttendance = enabledServices.has('presences');
  const hasCommunication = enabledServices.has('communication');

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

  const payments = hasPayments ? get(
    `SELECT
        COALESCE(SUM(CASE WHEN p.status IN ('paye','rembourse') THEN p.amount ELSE 0 END), 0) AS encaisse,
        COALESCE(SUM(CASE WHEN p.status = 'en_attente' THEN p.amount ELSE 0 END), 0) AS attente,
        COALESCE(SUM(CASE WHEN p.status = 'retard' THEN p.amount ELSE 0 END), 0) AS retard,
        COUNT(*) AS transactions
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE 1 = 1 ${studentFilter}`,
    ...studentParams,
  ) : { encaisse: 0, attente: 0, retard: 0, transactions: 0 };

  const day = 86400000;
  const since30 = new Date(Date.now() - 30 * day).toISOString();
  const since60 = new Date(Date.now() - 60 * day).toISOString();

  const collected30d = hasPayments ? get(
    `SELECT COALESCE(SUM(p.amount), 0) AS total, COUNT(*) AS count FROM payments p
       JOIN students s ON s.id = p.student_id
      WHERE p.status = 'paye' AND p.paid_at >= ? ${studentFilter}`,
    since30, ...studentParams,
  ) : { total: 0, count: 0 };
  const collectedPrev30d = hasPayments ? get(
    `SELECT COALESCE(SUM(p.amount), 0) AS total FROM payments p
       JOIN students s ON s.id = p.student_id
      WHERE p.status = 'paye' AND p.paid_at >= ? AND p.paid_at < ? ${studentFilter}`,
    since60, since30, ...studentParams,
  ).total : 0;

  const revenueByMonth = hasPayments ? all(
    `SELECT substr(p.paid_at, 1, 7) AS month,
            COALESCE(SUM(p.amount), 0) AS total
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE p.status = 'paye' AND p.paid_at IS NOT NULL AND ${studentScope.sql}
      GROUP BY month ORDER BY month`,
    ...studentScope.params,
  ).slice(-6) : [];

  // Keep a locale-neutral key; the browser formats month names using the selected language.
  const revenueSeries = revenueByMonth.map((row) => ({ month: row.month, total: row.total }));

  const studentsByLevel = hasAnalytics ? all(
    `SELECT COALESCE(c.level, 'Non affecté') AS level, COUNT(*) AS total
       FROM students s LEFT JOIN classes c ON c.id = s.class_id
      WHERE s.status = 'actif' ${studentFilter}
      GROUP BY level
      ORDER BY total DESC`,
    ...studentParams,
  ) : [];

  const paymentMethods = hasPayments ? all(
    `SELECT p.method, COALESCE(SUM(p.amount), 0) AS total, COUNT(*) AS count
       FROM payments p JOIN students s ON s.id = p.student_id
      WHERE p.status = 'paye' AND ${studentScope.sql}
      GROUP BY p.method ORDER BY total DESC`,
    ...studentScope.params,
  ) : [];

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
  const courses = enabledServices.has('cours_en_ligne')
    ? get(`SELECT COUNT(*) AS c FROM courses c WHERE c.status = 'publie' AND ${schoolScope(user, 'c').sql}`,
      ...schoolScope(user, 'c').params).c
    : 0;

  const term = termNow();
  const average = hasGrades ? get(
    `SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2) AS avg
       FROM grades g JOIN students s ON s.id = g.student_id
      WHERE g.term = ? AND ${studentScope.sql}`,
    term, ...studentScope.params,
  )?.avg ?? null : null;

  const upcomingDues = hasPayments ? all(
    `SELECT p.id, p.reference, p.amount, p.due_date AS dueDate, p.status, p.type,
            s.first_name || ' ' || s.last_name AS studentName, s.id AS studentId,
            c.name AS className
       FROM payments p JOIN students s ON s.id = p.student_id
       LEFT JOIN classes c ON c.id = s.class_id
      WHERE p.status IN ('en_attente', 'retard') AND ${studentScope.sql}
      ORDER BY p.due_date ASC LIMIT 6`,
    ...studentScope.params,
  ) : [];

  const topClasses = hasAnalytics ? all(
    `SELECT c.id, c.name, c.level,
            COUNT(s.id) AS studentCount,
            ${hasPayments ? `COALESCE((SELECT SUM(p.amount) FROM payments p
                        JOIN students s2 ON s2.id = p.student_id
                       WHERE s2.class_id = c.id AND p.status = 'paye'), 0)` : '0'} AS collected
       FROM classes c LEFT JOIN students s ON s.class_id = c.id AND s.status = 'actif'
      WHERE ${schoolScope(user, 'c').sql}
      GROUP BY c.id ORDER BY studentCount DESC LIMIT 5`,
    ...schoolScope(user, 'c').params,
  ) : [];

  /* ----- Volet universitaire et bibliothèque ----- */
  const facultyCount = hasUniversity
    ? get(`SELECT COUNT(*) AS c FROM faculties f WHERE ${schoolScope(user, 'f').sql}`,
      ...schoolScope(user, 'f').params).c : 0;
  const programCount = hasUniversity
    ? get(`SELECT COUNT(*) AS c FROM programs p WHERE ${schoolScope(user, 'p').sql}`,
      ...schoolScope(user, 'p').params).c : 0;
  const unitStats = hasUniversity ? get(
    `SELECT COUNT(*) AS total, COALESCE(SUM(u.credits), 0) AS credits FROM course_units u WHERE ${schoolScope(user, 'u').sql}`,
    ...schoolScope(user, 'u').params,
  ) : { total: 0, credits: 0 };
  const universityStudents = hasUniversity ? get(
    `SELECT COUNT(*) AS c FROM students s WHERE s.student_type = 'etudiant' AND s.status = 'actif' AND ${school.sql}`,
    ...school.params,
  ).c : 0;
  const library = hasLibrary ? {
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
  } : { books: 0, copies: 0, available: 0, activeLoans: 0, lateLoans: 0 };

  const DAY_NAMES = ['Dimanche', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];
  const todayName = DAY_NAMES[new Date().getDay()];
  const todaySchedule = hasSchedule ? all(
    `SELECT s.id, s.title, s.room, s.day, s.start_time AS startTime, s.end_time AS endTime, s.kind,
            c.name AS className, p.name AS programName,
            t.first_name || ' ' || t.last_name AS teacherName
       FROM schedules s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN programs p ON p.id = s.program_id
       LEFT JOIN teachers t ON t.id = s.teacher_id
      WHERE s.day = ? AND ${schoolScope(user, 's').sql} ORDER BY s.start_time LIMIT 6`,
    todayName, ...schoolScope(user, 's').params,
  ) : [];

  const attendanceToday = hasAttendance ? get(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN a.status = 'present' THEN 1 ELSE 0 END) AS present,
            SUM(CASE WHEN a.status = 'absent' THEN 1 ELSE 0 END) AS absent,
            SUM(CASE WHEN a.status = 'retard' THEN 1 ELSE 0 END) AS late
       FROM attendance a JOIN students s ON s.id = a.student_id
      WHERE a.date = ? AND ${school.sql}`,
    new Date().toISOString().slice(0, 10), ...school.params,
  ) : { total: 0, present: 0, absent: 0, late: 0 };

  const announcements = hasCommunication ? all(
    `SELECT a.id, a.title, a.body, a.category, a.audience, a.published_at AS publishedAt, u.name AS authorName
       FROM announcements a LEFT JOIN users u ON u.id = a.author_id
      WHERE a.status = 'publie' AND ${schoolScope(user, 'a').sql}
      ORDER BY a.published_at DESC LIMIT 3`,
    ...schoolScope(user, 'a').params,
  ) : [];

  const growth = collectedPrev30d > 0
    ? Math.round(((collected30d.total - collectedPrev30d) / collectedPrev30d) * 1000) / 10
    : null;

  const schoolId = schoolIdOf(user);
  const comms = schoolId
    ? {
      unreadMessages: hasCommunication ? get(
        "SELECT COUNT(*) AS c FROM message_threads WHERE tenant_id = ? AND status = 'ouvert' AND staff_unread > 0",
        schoolId,
      )?.c ?? 0 : 0,
      securityMessages: hasCommunication ? get(
        "SELECT COUNT(*) AS c FROM message_threads WHERE tenant_id = ? AND status = 'ouvert' AND category = 'securite' AND staff_unread > 0",
        schoolId,
      )?.c ?? 0 : 0,
      openSupportTickets: get(
        "SELECT COUNT(*) AS c FROM support_tickets WHERE tenant_id = ? AND status NOT IN ('resolu', 'ferme')",
        schoolId,
      )?.c ?? 0,
    }
    : { unreadMessages: 0, securityMessages: 0, openSupportTickets: 0 };

  res.json({
    role: user.role,
    enabledServices: [...enabledServices],
    // Établissement du compte : si le rattachement manquait, tous les compteurs
    // seraient à zéro. L'écran peut ainsi l'expliquer au lieu de laisser croire
    // à une perte de données.
    school: schoolOf(user),
    term,
    comms,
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
    recentActivity: recentActivity(7, user, enabledServices),
    upcomingDues,
    topClasses,
    announcements,
  });
}));

export default router;
