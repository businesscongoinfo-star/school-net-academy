import { Router } from 'express';
import { all } from '../db.js';
import { asyncHandler, parentScope, schoolScope, schoolIdOf } from '../helpers.js';
import { userCanAccessStaffModule, userHasStaffPermission } from '../roles.js';
import { enabledModuleCodesForUser } from '../modules.js';

/**
 * Recherche globale (palette de commandes ⌘K).
 * Un seul appel renvoie les meilleurs résultats de chaque famille de données,
 * filtrés selon le profil (un parent ne voit que ses enfants).
 */
const router = Router();

const clean = (value) => String(value ?? '').trim();

router.get('/', asyncHandler(async (req, res) => {
  const q = clean(req.query.q);
  const limit = Math.min(8, Math.max(3, Number(req.query.limit) || 5));
  if (q.length < 2) {
    return res.json({
      q,
      total: 0,
      groups: [],
      hints: ['Élèves', 'Enseignants', 'Classes', 'Filières', 'Paiements', 'Annonces'],
    });
  }

  const like = `%${q}%`;
  const begins = `${q}%`;
  const scope = parentScope(req.user);
  const school = schoolScope(req.user);
  const sc = { sql: `${scope.sql} AND ${school.sql}`, params: [...scope.params, ...school.params] };

  const user = req.user;
  const services = enabledModuleCodesForUser(user);
  const canSearchStudents = user.role === 'parent' || userCanAccessStaffModule(user, 'students');
  const canSearchTeachers = userCanAccessStaffModule(user, 'teachers');
  const canSearchClasses = userCanAccessStaffModule(user, 'classes');
  const canSearchPrograms = userCanAccessStaffModule(user, 'university') && services.has('universite');
  const canSearchPayments = services.has('paiements')
    && (user.role === 'parent'
      || userHasStaffPermission(user, 'payments.manage')
      || userHasStaffPermission(user, 'finance.manage'));
  const canSearchAnnouncements = services.has('communication')
    && (user.role === 'parent' || userCanAccessStaffModule(user, 'announcements'));
  const canViewTeacherContact = userHasStaffPermission(user, 'teachers.hr_view');
  const canManageAnnouncements = userHasStaffPermission(user, 'announcements.manage');

  const students = canSearchStudents ? all(
    `SELECT s.id, s.matricule, s.first_name || ' ' || s.last_name AS name,
            COALESCE(c.name, p.name, 'Sans classe') AS context, s.status, c.name AS className
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
       LEFT JOIN programs p ON p.id = s.program_id AND p.school_id = s.school_id
      WHERE ${sc.sql}
        AND (s.first_name LIKE ? OR s.last_name LIKE ? OR s.matricule LIKE ?
             OR s.guardian_name LIKE ? OR (s.first_name || ' ' || s.last_name) LIKE ?)
      ORDER BY CASE WHEN s.last_name LIKE ? THEN 0 ELSE 1 END, s.last_name
      LIMIT ?`,
    ...sc.params, like, like, like, like, like, begins, limit,
  ) : [];

  const teacherSearchFilters = canViewTeacherContact
    ? '(t.first_name LIKE ? OR t.last_name LIKE ? OR t.subject LIKE ? OR t.email LIKE ?)'
    : '(t.first_name LIKE ? OR t.last_name LIKE ? OR t.subject LIKE ?)';
  const teacherSearchParams = canViewTeacherContact
    ? [like, like, like, like]
    : [like, like, like];
  const teachers = canSearchTeachers ? all(
    `SELECT t.id, t.first_name || ' ' || t.last_name AS name, t.subject,
            ${canViewTeacherContact ? 't.email' : 'NULL AS email'}, t.status
       FROM teachers t
      WHERE t.school_id = ? AND ${teacherSearchFilters}
      ORDER BY t.last_name LIMIT ?`,
    schoolIdOf(user), ...teacherSearchParams, limit,
  ) : [];

  const classes = canSearchClasses ? all(
    `SELECT c.id, c.name, c.level, c.room,
            (SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.school_id = c.school_id) AS effectif
       FROM classes c
      WHERE c.school_id = ? AND (c.name LIKE ? OR c.level LIKE ?)
      ORDER BY c.level, c.name LIMIT ?`,
    schoolIdOf(user), like, like, limit,
  ) : [];

  const programs = canSearchPrograms ? all(
    `SELECT p.id, p.name, p.code, p.degree, f.name AS faculty
       FROM programs p LEFT JOIN faculties f ON f.id = p.faculty_id AND f.school_id = p.school_id
      WHERE p.school_id = ? AND (p.name LIKE ? OR p.code LIKE ? OR f.name LIKE ?)
      ORDER BY p.name LIMIT ?`,
    schoolIdOf(user), like, like, like, limit,
  ) : [];

  const payments = canSearchPayments ? all(
    `SELECT p.id, COALESCE(p.reference, p.id) AS reference, p.amount, p.status,
            p.type, s.first_name || ' ' || s.last_name AS student
       FROM payments p JOIN students s ON s.id = p.student_id AND s.school_id = p.school_id
      WHERE ${sc.sql} AND (p.reference LIKE ? OR s.first_name LIKE ? OR s.last_name LIKE ? OR p.type LIKE ?)
      ORDER BY p.created_at DESC LIMIT ?`,
    ...sc.params, like, like, like, like, limit,
  ) : [];

  const announcementAudience = user.role === 'parent' ? ['tous', 'parents']
    : user.role === 'teacher' ? ['tous', 'enseignants']
      : ['tous', 'enseignants'];
  const announcementFilters = ['a.school_id = ?', '(a.title LIKE ? OR a.body LIKE ?)'];
  const announcementParams = [schoolIdOf(user), like, like];
  if (!canManageAnnouncements) {
    announcementFilters.push(`a.status = 'publie'`, `a.audience IN (${announcementAudience.map(() => '?').join(',')})`);
    announcementParams.push(...announcementAudience);
  }
  const announcements = canSearchAnnouncements ? all(
    `SELECT a.id, a.title, a.audience, a.status, a.published_at
       FROM announcements a
      WHERE ${announcementFilters.join(' AND ')}
      ORDER BY COALESCE(a.published_at, a.created_at) DESC LIMIT ?`,
    ...announcementParams, limit,
  ) : [];

  const groups = [
    {
      key: 'eleves',
      label: 'Élèves',
      icon: 'users',
      items: students.map((row) => ({
        id: row.id,
        title: row.name,
        subtitle: `${row.matricule} · ${row.className ?? row.context}`,
        href: `/app/eleves?open=${row.id}`,
        tone: row.status === 'actif' ? 'success' : 'neutral',
      })),
    },
    {
      key: 'enseignants',
      label: 'Enseignants',
      icon: 'teacher',
      items: teachers.map((row) => ({
        id: row.id,
        title: row.name,
        subtitle: [row.subject, row.email].filter(Boolean).join(' · '),
        href: '/app/enseignants',
        tone: row.status === 'actif' ? 'success' : 'neutral',
      })),
    },
    {
      key: 'classes',
      label: 'Classes',
      icon: 'school',
      items: classes.map((row) => ({
        id: row.id,
        title: row.name,
        subtitle: `${row.level} · ${row.effectif} élève(s)`,
        href: '/app/classes',
        tone: 'info',
      })),
    },
    {
      key: 'filieres',
      label: 'Filières',
      icon: 'layers',
      items: programs.map((row) => ({
        id: row.id,
        title: row.name,
        subtitle: [row.code, row.faculty, row.degree].filter(Boolean).join(' · '),
        href: '/app/filieres',
        tone: 'violet',
      })),
    },
    {
      key: 'paiements',
      label: 'Paiements',
      icon: 'wallet',
      items: payments.map((row) => ({
        id: row.id,
        title: `${row.reference ?? row.id} · ${Math.round(row.amount).toLocaleString('fr-FR')} FCFA`,
        subtitle: `${row.student} · ${row.type}`,
        href: '/app/paiements',
        tone: row.status === 'paye' ? 'success' : row.status === 'retard' ? 'danger' : 'amber',
      })),
    },
    {
      key: 'annonces',
      label: 'Annonces',
      icon: 'megaphone',
      items: announcements.map((row) => ({
        id: row.id,
        title: row.title,
        subtitle: [row.status === 'publie' ? 'Publiée' : 'Brouillon', row.audience].filter(Boolean).join(' · '),
        href: '/app/annonces',
        tone: 'neutral',
      })),
    },
  ].filter((group) => group.items.length > 0);

  res.json({
    q,
    total: groups.reduce((sum, group) => sum + group.items.length, 0),
    groups,
  });
}));

export default router;
