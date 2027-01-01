import { Router } from 'express';
import { all, get } from '../db.js';
import { asyncHandler, parentScope, schoolIdOf, schoolScope } from '../helpers.js';
import { userCanAccessStaffModule, userHasStaffPermission } from '../roles.js';
import { enabledModuleCodesForUser } from '../modules.js';
import { currentAcademicYear } from '../promotions.js';
import { reportProfileFor } from '../reportProfiles.js';
import { isHigherEducationInstitution, normalizeInstitutionType } from '../institution-types.js';
import { publicCountryPublications } from '../ministryCountry.js';

const router = Router();

const SCHOOL_SUBJECTS = [
  'Mathématiques', 'Français', 'Anglais', 'Physique-Chimie', 'SVT', 'Histoire-Géographie',
  'Informatique', 'Philosophie', 'Éducation civique', 'EPS',
];
const SCHOOL_SUBJECT_TYPE_IDS = new Set(['ecole', 'college', 'lycee', 'groupe_mixte']);

function uniqueLabels(values) {
  const seen = new Set();
  return values.map((value) => String(value ?? '').trim())
    .filter((value) => {
      const key = value.toLocaleLowerCase();
      if (!value || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

router.get('/', asyncHandler(async (req, res) => {
  const user = req.user;
  const scope = parentScope(user);
  const schoolId = schoolIdOf(user);
  const institution = schoolId
    ? get('SELECT kind, institution_type FROM tenants WHERE id = ?', schoolId)
    : null;
  const institutionType = institution
    ? normalizeInstitutionType(institution.institution_type, institution.kind)
    : 'ecole';
  const higherEducation = isHigherEducationInstitution(institution);
  const profile = reportProfileFor(schoolId);
  const periodCount = Math.max(1, Math.min(12, Number(profile.howManyPeriods) || 3));
  const terms = Array.from({ length: periodCount }, (_, index) => `${profile.periodLabel} ${index + 1}`);
  const date = new Date();
  const relativeMonth = (date.getMonth() - 8 + 12) % 12;
  const currentPeriod = periodCount === 3
    ? (date.getMonth() >= 8 ? 1 : date.getMonth() <= 2 ? 2 : 3)
    : Math.min(periodCount, Math.floor(relativeMonth * periodCount / 12) + 1);
  const currentTerm = `${profile.periodLabel} ${currentPeriod}`;
  const sq = (alias) => schoolScope(user, alias);
  const services = enabledModuleCodesForUser(user);
  const canViewClasses = user.role === 'parent' || userCanAccessStaffModule(user, 'classes')
    || userCanAccessStaffModule(user, 'students') || userCanAccessStaffModule(user, 'timetable');
  const canViewStudents = user.role === 'parent' || userCanAccessStaffModule(user, 'students');
  const canViewTeachers = userCanAccessStaffModule(user, 'teachers')
    || userCanAccessStaffModule(user, 'timetable') || userCanAccessStaffModule(user, 'courses')
    || userCanAccessStaffModule(user, 'university');
  const canViewUniversity = userCanAccessStaffModule(user, 'university') && services.has('universite');
  const canViewFees = user.role === 'parent' || userHasStaffPermission(user, 'finance.manage');

  const classSchool = sq('c');
  const parentClassScope = parentScope(user, 's');
  const parentClassFilter = user.role === 'parent'
    ? `AND EXISTS (SELECT 1 FROM students s WHERE s.class_id = c.id AND s.school_id = c.school_id AND ${parentClassScope.sql})`
    : '';
  const studentCountColumn = canViewStudents && user.role !== 'parent'
    ? "(SELECT COUNT(*) FROM students s WHERE s.class_id = c.id AND s.school_id = c.school_id AND s.status = 'actif') AS studentCount"
    : 'NULL AS studentCount';
  const classes = canViewClasses ? all(
    `SELECT c.id, c.name, c.level, c.capacity, c.tuition_fee AS tuitionFee, ${studentCountColumn}
       FROM classes c WHERE ${classSchool.sql} ${parentClassFilter}
      ORDER BY c.name COLLATE NOCASE`,
    ...classSchool.params, ...(user.role === 'parent' ? parentClassScope.params : []),
  ).map((item) => ({ ...item, tuitionFee: canViewFees ? item.tuitionFee : null })) : [];
  const studentSchool = sq('s');
  const programStudentCountColumn = canViewStudents && user.role !== 'parent'
    ? "(SELECT COUNT(*) FROM students s WHERE s.program_id = p.id AND s.school_id = p.school_id AND s.status = 'actif') AS studentCount"
    : 'NULL AS studentCount';

  const teachers = canViewTeachers ? all(
    `SELECT id, first_name || ' ' || last_name AS name, subject, status
       FROM teachers t WHERE t.status = 'actif' AND ${sq('t').sql}
      ORDER BY t.last_name COLLATE NOCASE`,
    ...sq('t').params,
  ) : [];

  const students = canViewStudents ? all(
    `SELECT s.id, s.first_name || ' ' || s.last_name AS name, s.matricule,
            s.class_id AS classId, c.name AS className, s.status,
            s.student_type AS studentType, s.program_id AS programId,
            s.academic_level AS academicLevel, p.name AS programName
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
       LEFT JOIN programs p ON p.id = s.program_id AND p.school_id = s.school_id
       WHERE ${scope.sql} AND ${studentSchool.sql}
      ORDER BY s.last_name COLLATE NOCASE`,
    ...scope.params, ...studentSchool.params,
  ) : [];

  const faculties = canViewUniversity ? all(
    `SELECT id, name, code FROM faculties f WHERE ${sq('f').sql} ORDER BY f.name COLLATE NOCASE`,
    ...sq('f').params,
  ) : [];
  const programs = canViewUniversity ? all(
    `SELECT p.id, p.name, p.code, p.degree, p.faculty_id AS facultyId, p.tuition_fee AS tuitionFee,
            p.total_credits AS totalCredits, f.name AS facultyName, ${programStudentCountColumn}
       FROM programs p LEFT JOIN faculties f ON f.id = p.faculty_id AND f.school_id = p.school_id
      WHERE ${sq('p').sql}
      ORDER BY p.name COLLATE NOCASE`,
    ...sq('p').params,
  ).map((item) => ({ ...item, tuitionFee: canViewFees ? item.tuitionFee : null })) : [];

  // Matières et niveaux sont des suggestions, jamais une liste de validation.
  // Les niveaux n'ont aucun jeu de valeurs imposé : l'établissement les crée
  // librement et les réutilise ensuite depuis ses propres données.
  const savedSubjects = schoolId ? all(`
    SELECT subject AS name FROM teachers WHERE school_id = ? AND trim(COALESCE(subject, '')) <> ''
    UNION SELECT name FROM subjects WHERE school_id = ? AND active = 1 AND trim(COALESCE(name, '')) <> ''
    UNION SELECT subject AS name FROM courses WHERE school_id = ? AND trim(COALESCE(subject, '')) <> ''
    UNION SELECT subject AS name FROM grades WHERE school_id = ? AND trim(COALESCE(subject, '')) <> ''
  `, schoolId, schoolId, schoolId, schoolId).map((item) => item.name) : [];
  const savedLevels = schoolId ? all(`
    SELECT level AS name FROM classes WHERE school_id = ? AND trim(COALESCE(level, '')) <> ''
    UNION SELECT level AS name FROM courses WHERE school_id = ? AND trim(COALESCE(level, '')) <> ''
    UNION SELECT academic_level AS name FROM students WHERE school_id = ? AND trim(COALESCE(academic_level, '')) <> ''
    UNION SELECT level AS name FROM admissions WHERE school_id = ? AND trim(COALESCE(level, '')) <> ''
    UNION SELECT level AS name FROM subjects WHERE school_id = ? AND active = 1 AND trim(COALESCE(level, '')) <> ''
    UNION SELECT target_academic_level AS name FROM student_promotions WHERE school_id = ? AND trim(COALESCE(target_academic_level, '')) <> ''
  `, schoolId, schoolId, schoolId, schoolId, schoolId, schoolId).map((item) => item.name) : [];
  const savedAcademicLevels = schoolId ? all(`
    SELECT academic_level AS name FROM students WHERE school_id = ? AND trim(COALESCE(academic_level, '')) <> ''
    UNION SELECT source_academic_level AS name FROM student_promotions WHERE school_id = ? AND trim(COALESCE(source_academic_level, '')) <> ''
    UNION SELECT target_academic_level AS name FROM student_promotions WHERE school_id = ? AND trim(COALESCE(target_academic_level, '')) <> ''
    UNION SELECT level AS name FROM courses WHERE school_id = ? AND trim(COALESCE(level, '')) <> ''
    UNION SELECT level AS name FROM subjects WHERE school_id = ? AND active = 1 AND trim(COALESCE(level, '')) <> ''
    UNION SELECT level AS name FROM admissions WHERE school_id = ? AND trim(COALESCE(level, '')) <> ''
  `, schoolId, schoolId, schoolId, schoolId, schoolId, schoolId).map((item) => item.name) : [];
  const subjects = uniqueLabels([
    ...savedSubjects,
    ...(!higherEducation && SCHOOL_SUBJECT_TYPE_IDS.has(institutionType) ? SCHOOL_SUBJECTS : []),
  ]).sort((left, right) => left.localeCompare(right, 'fr', { sensitivity: 'base' }));
  const levels = uniqueLabels(savedLevels);
  const academicLevels = uniqueLabels(savedAcademicLevels);

  res.json({
    classes,
    teachers,
    students,
    institutionType,
    kind: institution?.kind ?? 'ecole',
    higherEducation,
    subjects,
    levels,
    terms,
    currentTerm,
    currentAcademicYear: currentAcademicYear(),
    paymentTypes: ['Scolarité', 'Inscription', 'Cantine', 'Transport', "Frais d'examen"],
    paymentMethods: ['Mobile Money', 'Espèces', 'Virement bancaire', 'Chèque'],
    admissionSources: ['Site web', 'Formulaire papier', 'Recommandation', 'Visite sur place'],
    faculties,
    programs,
    degrees: ['Licence', 'Master', 'Doctorat', 'BTS', 'Certificat'],
    academicLevels,
    days: ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'],
    attendanceSessions: ['Journée', 'Avant-midi', 'Après-midi', 'Soir', '08:00', '10:00', '14:00'],
    scheduleKinds: ['Cours', 'TD', 'TP', 'Examen', 'Soutenance'],
    school: get("SELECT name, title FROM users WHERE role = 'admin' AND tenant_id = ? LIMIT 1", schoolIdOf(user)) ?? null,
  });
}));

// Informations officielles du ministère de tutelle (selon le pays de l'établissement) :
// nom du ministère, calendrier des examens nationaux publiés et annonces du pays.
// Lecture seule ; renvoie un état vide si aucun ministère n'est encore actif pour ce pays.
router.get('/ministry', asyncHandler(async (req, res) => {
  const schoolId = schoolIdOf(req.user);
  const tenant = schoolId ? get('SELECT country, country_code FROM tenants WHERE id = ?', schoolId) : null;
  const code = tenant?.country_code ?? null;
  if (code) {
    try {
      res.json(publicCountryPublications(code));
      return;
    } catch {
      // Aucun ministère actif pour ce pays : état vide plutôt qu'une erreur.
    }
  }
  res.json({ country: tenant?.country ?? null, ministry: null, today: new Date().toISOString().slice(0, 10), exams: [], announcements: [] });
}));

export default router;
