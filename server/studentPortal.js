import { STUDENT_PROFILE_TENANT_SQL } from './institution-types.js';
import { studentFeeAccess, publicStudentFeeAccess } from './studentAccess.js';
import { attachMedia } from './schoolMedia.js';

/** Lectures personnelles et ressources du portail étudiant universitaire. */
export function createStudentPortalTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS student_portal_documents (
    id TEXT PRIMARY KEY,
    student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
    school_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'autre',
    file_name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    data TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_student_documents_owner ON student_portal_documents(school_id, student_id, created_at);`);
}

/** Identité active et liée de façon explicite à un dossier universitaire. */
export function studentIdentity(db, userId) {
  if (!userId) return null;
  return db.prepare(`SELECT s.id, s.school_id, s.first_name, s.last_name, s.matricule,
       s.student_type AS student_type, s.class_id, s.program_id,
       c.name AS class_name, t.name AS school_name,
       COALESCE(NULLIF(trim(c.level),''), s.academic_level) AS level
    FROM student_accounts a
    JOIN users u ON u.id=a.user_id AND u.role='student' AND u.status='actif' AND u.tenant_id=a.school_id
    JOIN students s ON s.id=a.student_id AND s.school_id=a.school_id AND s.status='actif'
      AND s.student_type IN ('eleve','etudiant')
      AND (s.student_type='etudiant' OR a.login_id IS NOT NULL)
    JOIN tenants t ON t.id=a.school_id
      AND (s.student_type='eleve' OR (s.student_type='etudiant' AND ${STUDENT_PROFILE_TENANT_SQL}))
    LEFT JOIN classes c ON c.id=s.class_id AND c.school_id=s.school_id
    WHERE a.user_id=?`).get(userId) ?? null;
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name));
}

export function studentPortalDocuments(db, student) {
  if (!student?.id || !student.school_id) return [];
  const documents = tableExists(db, 'student_portal_documents')
    ? db.prepare(`SELECT id,title,kind,file_name AS fileName,mime,size,created_at AS createdAt
        FROM student_portal_documents WHERE student_id=? AND school_id=? ORDER BY created_at DESC`)
      .all(student.id, student.school_id).map((row) => ({ ...row, source: 'portail_etudiant' }))
    : [];
  if (tableExists(db, 'admission_documents') && tableExists(db, 'admissions')) {
    documents.push(...db.prepare(`SELECT d.id, COALESCE(NULLIF(trim(d.label),''),d.file_name) AS title,
        d.kind,d.file_name AS fileName,d.mime,d.size,d.created_at AS createdAt,
        a.reference AS admissionReference
      FROM admission_documents d JOIN admissions a ON a.id=d.admission_id
      WHERE d.student_id=? AND COALESCE(d.school_id,a.school_id)=?
      ORDER BY d.created_at DESC`).all(student.id, student.school_id)
      .map((row) => ({ ...row, source: 'admission' })));
  }
  return documents.sort((a, b) => String(b.createdAt ?? '').localeCompare(String(a.createdAt ?? '')));
}

/** Vérifier l'identité à chaque requête, y compris après changement de statut. */
export function studentPortalSnapshot(db, userId, { today: schoolDate = new Date().toISOString().slice(0, 10) } = {}) {
  const student = studentIdentity(db, userId);
  if (!student) return null;
  const financialAccess = studentFeeAccess(db, {
    studentId: student.id, schoolId: student.school_id, today: schoolDate,
  });
  const courses = financialAccess.allowed ? db.prepare(`SELECT id,title,subject,level,description FROM courses
    WHERE school_id=? AND status='publie' AND trim(?) <> '' AND lower(trim(level))=lower(trim(?))
    ORDER BY title`).all(student.school_id, student.level ?? '', student.level ?? '') : [];
  attachMedia(courses, { ownerKind: 'course', schoolId: student.school_id, basePath: '/api/student-portal/courses', handle: db });
  const lessons = financialAccess.allowed ? db.prepare(`SELECT l.id,l.course_id AS courseId,l.title,l.kind,l.duration_minutes AS durationMinutes,
      l.summary,l.resource_url AS resourceUrl,l.live_at AS liveAt,l.meeting_url AS meetingUrl
    FROM course_lessons l JOIN courses c ON c.id=l.course_id AND c.school_id=l.school_id
    WHERE c.school_id=? AND c.status='publie' AND l.status='publie' AND trim(?) <> ''
      AND lower(trim(c.level))=lower(trim(?))
    ORDER BY l.position,l.title`).all(student.school_id, student.level ?? '', student.level ?? '').map((lesson) => {
    const safeUrl = (value) => {
      try {
        const url = new URL(value);
        return url.protocol === 'https:' && url.hostname && !url.username && !url.password ? url.href : null;
      } catch { return null; }
    };
    const liveDate = lesson.liveAt ? new Date(lesson.liveAt) : null;
    return {
      ...lesson,
      resourceUrl: safeUrl(lesson.resourceUrl),
      meetingUrl: safeUrl(lesson.meetingUrl),
      liveAt: liveDate && Number.isFinite(liveDate.getTime()) ? liveDate.toISOString() : null,
    };
  }) : [];
  const announcements = db.prepare(`SELECT id,title,body,category,published_at AS publishedAt FROM announcements
    WHERE school_id=? AND status='publie' AND audience IN ('tous','eleves')
    ORDER BY COALESCE(published_at,created_at) DESC LIMIT 100`).all(student.school_id);
  const weekday = new Intl.DateTimeFormat('fr-FR', { weekday: 'long', timeZone: 'Africa/Brazzaville' }).format(new Date());
  const today = weekday.charAt(0).toUpperCase() + weekday.slice(1);
  const todaySchedule = financialAccess.allowed ? db.prepare(`SELECT s.id,s.title,s.day,s.start_time AS startTime,s.end_time AS endTime,s.kind,s.room,
      c.name AS className,p.name AS programName
    FROM schedules s LEFT JOIN classes c ON c.id=s.class_id AND c.school_id=s.school_id
    LEFT JOIN programs p ON p.id=s.program_id AND p.school_id=s.school_id
    WHERE s.school_id=? AND s.day=? AND ((? IS NOT NULL AND s.program_id=?) OR (? IS NOT NULL AND s.class_id=?))
    ORDER BY s.start_time LIMIT 40`).all(student.school_id, today,
    student.program_id ?? null, student.program_id ?? null, student.class_id ?? null, student.class_id ?? null) : [];
  return {
    student: {
      id: student.id, firstName: student.first_name, lastName: student.last_name,
      matricule: student.matricule, level: student.level,
      studentType: student.student_type, className: student.class_name, schoolName: student.school_name,
    },
    today, todaySchedule: todaySchedule.map((row) => ({ ...row })),
    financialAccess: publicStudentFeeAccess(financialAccess, { revealAmounts: true }),
    courses: courses.map((row) => ({ ...row })), lessons,
    documents: studentPortalDocuments(db, student), announcements: announcements.map((row) => ({ ...row })),
  };
}
