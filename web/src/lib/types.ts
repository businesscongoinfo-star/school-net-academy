export type Role = 'admin' | 'teacher' | 'parent' | 'staff' | 'student';

export type PlatformRole = 'owner' | 'manager' | 'support' | 'finance' | 'marketing' | 'closer' | 'technique' | 'conformite' | 'relation_client' | 'centre_correction';

export interface TenantSummary {
  id: string;
  name: string;
  kind: 'ecole' | 'universite' | 'mixte' | string;
  institutionType?: string;
  country: string;
  countryCode: string;
  currency: string;
  email?: string | null;
  phone?: string | null;
  status: 'essai' | 'actif' | 'expire' | 'suspendu' | string;
  plan?: string | null;
  seats?: number | null;
  trialEndsAt?: string | null;
  createdAt?: string | null;
  access?: AccessState;
}

export interface AccessState {
  status: 'essai' | 'essai_expire' | 'actif' | 'expire' | 'suspendu' | string;
  blocked: boolean;
  daysLeft: number | null;
}

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  phone?: string | null;
  title?: string | null;
  avatarColor?: string | null;
  profilePhoto?: string | null;
  platformRole?: PlatformRole | null;
  /** Accès d'assistance en cours (session ouverte par la super administration). */
  impersonation?: { active: boolean } | null;
  /** Espace ministère : renseigné pour un compte ministère (périmètre lu côté serveur). */
  ministryId?: string | null;
  ministryUnitId?: string | null;
  ministryRoleId?: string | null;
  tenantId?: string | null;
  tenant?: TenantSummary | null;
  access?: AccessState | null;
  // Personnel : fiche de poste et domaines autorisés (menu filtré).
  staffRole?: string | null;
  staffRoleLabel?: string | null;
  staffModules?: string[] | null;
  staffPermissions?: string[] | null;
  status?: 'actif' | 'suspendu';
  mustChangePassword?: boolean;
}

export type StudentStatus = 'actif' | 'suspendu' | 'diplome' | 'parti';

export interface Student {
  id: string;
  matricule: string;
  firstName: string;
  lastName: string;
  gender: 'F' | 'M';
  birthDate?: string | null;
  classId?: string | null;
  guardianName?: string | null;
  guardianPhone?: string | null;
  guardianEmail?: string | null;
  studentEmail?: string | null;
  address?: string | null;
  status: StudentStatus;
  enrolledAt?: string | null;
  notes?: string | null;
  className?: string | null;
  level?: string | null;
  tuitionFee?: number | null;
  paidTotal: number;
  average?: number | null;
  studentType?: 'eleve' | 'etudiant';
  programId?: string | null;
  programName?: string | null;
  academicLevel?: string | null;
  programFee?: number | null;
  photo?: string | null;
  photoThumb?: string | null;
  offlinePending?: boolean;
  offlineStatus?: 'pending' | 'failed' | 'blocked' | 'conflict';
}

export interface Payment {
  id: string;
  reference: string;
  studentId?: string;
  studentName?: string;
  firstName?: string;
  lastName?: string;
  matricule?: string;
  className?: string | null;
  amount: number;
  currency?: string;
  type: string;
  method: string;
  status: 'paye' | 'en_attente' | 'retard' | 'rembourse';
  paidAt?: string | null;
  dueDate?: string | null;
  term?: string | null;
  note?: string | null;
  invoiceId?: string | null;
  receiptNumber?: string | null;
}

export interface ClassRoom {
  id: string;
  name: string;
  level: string;
  room?: string | null;
  teacherId?: string | null;
  teacherName?: string | null;
  capacity: number;
  tuitionFee: number;
  schedule?: string | null;
  studentCount: number;
  collected?: number;
  average?: number | null;
}

/** Fiche enseignant complète (identité, contrat, rémunération, photo). */
export interface Teacher {
  id: string;
  employeeNumber?: string | null;
  /** Signature, cachet et signataire de l'établissement (direction uniquement). */
  signature?: string | null;
  stamp?: string | null;
  signerName?: string | null;
  signerTitle?: string | null;
  firstName: string;
  lastName: string;
  fullName?: string;
  gender?: 'M' | 'F' | null;
  birthDate?: string | null;
  birthPlace?: string | null;
  nationality?: string | null;
  maritalStatus?: 'celibataire' | 'marie' | 'divorce' | 'veuf' | null;
  email: string | null;
  phone?: string | null;
  address?: string | null;
  city?: string | null;
  subject: string;
  specialty?: string | null;
  diploma?: string | null;
  idType?: 'CNI' | 'passeport' | 'permis' | 'autre' | null;
  idNumber?: string | null;
  contractType?: 'CDI' | 'CDD' | 'vacation' | 'stage' | 'benevolat' | null;
  status: 'actif' | 'conge' | 'parti';
  hiredAt?: string | null;
  notes?: string | null;
  emergencyName?: string | null;
  emergencyPhone?: string | null;
  photo?: string | null;
  photoThumb?: string | null;
  cardCode?: string | null;
  cardNfcTag?: string | null;
  cardIssuedAt?: string | null;
  schoolName?: string | null;
  salaryMinor?: number | null;
  salary?: number | null;
  currency?: string | null;
  bankName?: string | null;
  bankAccount?: string | null;
  classCount?: number | null;
  courseCount?: number | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface Admission {
  id: string;
  reference: string;
  studentName: string;
  birthDate?: string | null;
  gender: 'F' | 'M';
  level: string;
  guardianName: string;
  guardianPhone?: string | null;
  guardianEmail?: string | null;
  previousSchool?: string | null;
  status: 'en_attente' | 'en_revue' | 'acceptee' | 'refusee' | 'inscrite';
  source?: string | null;
  submittedAt: string;
  decisionAt?: string | null;
  notes?: string | null;
  decisionNote?: string | null;
  photoThumb?: string | null;
  publicToken?: string | null;
  documentCount?: number;
  testFee?: number | null;
  testFeeStatus?: 'non_requis' | 'a_payer' | 'en_attente' | 'paye' | 'exonere' | null;
  testFeeMethod?: string | null;
  testDate?: string | null;
  testTime?: string | null;
  testPlace?: string | null;
  testNote?: string | null;
}

/** Pièce jointe d'un dossier d'inscription. */
export interface AdmissionDocument {
  id: string;
  kind: string;
  label: string;
  fileName: string;
  mime: string;
  size: number;
  createdAt: string;
}

/** Paiement des frais de test d'un dossier. */
export interface AdmissionPayment {
  reference: string;
  amount: number;
  currency: string;
  method: string;
  provider?: string | null;
  phone?: string | null;
  status: string;
  createdAt: string;
  confirmedAt?: string | null;
}

/** Leçon ou chapitre du programme détaillé d'un cours. */
export interface CourseLesson {
  id: string;
  title: string;
  kind: 'chapitre' | 'lecon' | 'exercice' | 'quiz' | 'ressource' | 'live';
  durationMinutes: number;
  status: 'publie' | 'brouillon';
  resourceUrl?: string | null;
  meetingUrl?: string | null;
  liveAt?: string | null;
  summary?: string | null;
  position: number;
}

export interface Course {
  id: string;
  title: string;
  subject: string;
  level: string;
  teacherId?: string | null;
  teacherName?: string | null;
  status: 'publie' | 'brouillon' | 'archive';
  lessonsCount: number;
  durationHours: number;
  enrolledCount: number;
  description?: string | null;
  color?: string | null;
  createdAt?: string;
  updatedAt?: string;
  outlineCount?: number;
  outlineMinutes?: number;
  effectiveLessons?: number;
  effectiveHours?: number;
  coverId?: string | null;
  coverUrl?: string | null;
  supports?: MediaSupportFile[];
}

export interface Announcement {
  id: string;
  title: string;
  body: string;
  category: 'annonce' | 'communique';
  audience: 'tous' | 'parents' | 'enseignants' | 'eleves';
  status: 'publie' | 'brouillon';
  publishedAt?: string | null;
  createdAt?: string;
  authorName?: string | null;
  authorColor?: string | null;
}

export interface Grade {
  id: string;
  studentId?: string;
  studentName?: string;
  subject: string;
  term: string;
  academicYear?: string | null;
  score: number;
  coefficient: number;
  comment?: string | null;
  evaluatedAt?: string | null;
  teacherName?: string | null;
}

export interface Meta {
  classes: (Pick<ClassRoom, 'id' | 'name' | 'level' | 'capacity' | 'tuitionFee'> & { studentCount: number })[];
  teachers: { id: string; name: string; subject: string; status: string }[];
  students: {
    id: string; name: string; matricule: string; classId: string | null; className: string | null;
    status: string; studentType?: string; programId?: string | null; programName?: string | null;
    academicLevel?: string | null; offlinePending?: boolean; offlineStatus?: 'pending' | 'failed' | 'blocked' | 'conflict';
  }[];
  subjects: string[];
  levels: string[];
  institutionType?: string;
  kind?: string;
  higherEducation?: boolean;
  terms: string[];
  currentTerm: string;
  currentAcademicYear: string;
  paymentTypes: string[];
  paymentMethods: string[];
  admissionSources: string[];
  faculties: { id: string; name: string; code: string }[];
  programs: {
    id: string; name: string; code: string; degree: string; facultyId: string;
    facultyName?: string | null; tuitionFee: number; totalCredits: number; studentCount: number;
  }[];
  degrees: string[];
  academicLevels: string[];
  days: string[];
  attendanceSessions: string[];
  scheduleKinds: string[];
  school?: { name: string; title?: string } | null;
}

export interface ListResponse<T> {
  items: T[];
  stats?: Record<string, number>;
}

export interface DashboardSchool {
  id: string;
  name: string;
  kind?: string;
  institutionType?: string;
}

export interface DashboardData {
  role: Role;
  enabledServices: string[];
  /** Établissement du compte — `null` si le rattachement manque. */
  school: DashboardSchool | null;
  term: string;
  comms?: { unreadMessages: number; securityMessages: number; openSupportTickets: number };
  kpis: {
    students: number; newStudents: number; teachers: number; classes: number; courses: number;
    collected: number; pending: number; late: number; collected30d: number; payments30d: number;
    growth: number | null; admissionsPending: number; average: number | null; transactions: number;
    universityStudents: number; programs: number; courseUnits: number; credits: number;
  };
  university: {
    faculties: number; programs: number; students: number; courseUnits: number; credits: number;
    library: { books: number; copies: number; available: number; activeLoans: number; lateLoans: number };
  };
  today: {
    day: string;
    schedule: {
      id: string; title: string; room?: string | null; day: string; startTime: string; endTime: string;
      kind: string; className?: string | null; programName?: string | null; teacherName?: string | null;
    }[];
    attendance: { date: string; total: number; present: number; absent: number; late: number };
  };
  revenueSeries: { month: string; total: number }[];
  studentsByLevel: { level: string; total: number }[];
  paymentMethods: { method: string; total: number; count: number }[];
  admissions: Record<string, number>;
  recentActivity: {
    kind: string; id: string; subject: string; detail: string; status: string;
    amount?: number | null; detail_type?: string | null; detail_level?: string | null;
    created_at: string; occurred_at: string; at?: string;
  }[];
  upcomingDues: {
    id: string; reference: string; amount: number; dueDate?: string | null; status: string;
    type: string; studentName: string; studentId: string; className?: string | null;
  }[];
  topClasses: { id: string; name: string; level: string; studentCount: number; collected: number }[];
  announcements: { id: string; title: string; body: string; category?: 'annonce' | 'communique'; audience: string; publishedAt?: string | null; authorName?: string | null }[];
}

/* --------------------- Tableaux de bord par métier ---------------------- */

/** Séance d'emploi du temps telle que l'affiche un tableau de bord. */
export interface DashboardSession {
  id: string; title: string; room?: string | null; day: string; startTime: string; endTime: string;
  kind: string; className?: string | null; programName?: string | null; teacherName?: string | null;
}

export interface DashboardAnnouncement {
  id: string; title: string; body: string; category?: 'annonce' | 'communique'; audience?: string; publishedAt?: string | null;
  createdAt?: string; authorName?: string | null;
}

/** Vue « enseignant » : ses classes, ses séances, ses notes — aucun montant. */
export interface TeacherDashboardData {
  role: 'teacher';
  teacherDashboard: true;
  enabledServices: string[];
  school: DashboardSchool | null;
  teacher: { id: string; name: string; subject: string } | null;
  myPrograms?: { id: string; name: string; degree: string; studentCount: number; unitCount: number }[];
  myUnits?: { id: string; code: string; title: string; semester: number; credits: number; hours: number; programId: string; programName: string; degree: string }[];
  term: string;
  kpis: {
    students: number; classes: number; courses: number; coursesTotal: number;
    average: number | null; gradesEntered: number; sessionsToday: number;
    attendanceRate: number | null; collected: number; pending: number; late: number;
  };
  today: {
    day: string;
    schedule: DashboardSession[];
    attendance: { date: string; total: number; present: number; absent: number; late: number };
  };
  myClasses: { id: string; name: string; level: string; room?: string | null; students: number; average: number | null }[];
  myCourses?: { id: string; title: string; subject: string; level: string; status: string; lessonsCount: number; enrolledCount: number }[];
  recentGrades?: { id: string; subject: string; score: number; coefficient: number; term: string; evaluatedAt?: string | null; studentName: string; className?: string | null; programName?: string | null }[];
  absents: { firstName: string; lastName: string; className?: string | null; programName?: string | null; status: string; session?: string | null }[];
  announcements: DashboardAnnouncement[];
}

/** Vue « parent » : uniquement ses enfants. */
export interface ParentChild {
  id: string; firstName: string; lastName: string; matricule: string;
  photo?: string | null; studentType?: 'eleve' | 'etudiant' | null; academicLevel?: string | null;
  className?: string | null; average: number | null; paid: number; due: number;
  attendanceRate: number | null;
}

export interface ParentDashboardData {
  role: 'parent';
  parentDashboard: true;
  enabledServices: string[];
  school: DashboardSchool | null;
  term: string;
  kpis: { students: number; children: number; average: number | null; paid: number; pending: number; late: number; collected: number };
  children: ParentChild[];
  upcomingDues: DashboardData['upcomingDues'];
  recentGrades: {
    id: string; subject: string; score: number; maxScore: number; coefficient: number;
    term: string; evaluatedAt?: string | null; comment?: string | null; studentName: string;
  }[];
  recentAttendance?: {
    id: string; date: string; session?: string | null; status: string; note?: string | null;
    studentName: string; className?: string | null;
  }[];
  today?: { day: string; schedule: DashboardSession[] };
  openSupportTickets?: number;
  announcements: DashboardAnnouncement[];
}

/** Vue « personnel » : les domaines ouverts par le rôle (cantine, caisse…). */
export interface StaffDashboardData {
  staffDashboard: true;
  role: 'staff';
  enabledServices: string[];
  school: DashboardSchool | null;
  staffRole: string | null;
  staffRoleLabel: string | null;
  staffModules: string[];
  kpis: {
    students: number; activeStudents: number; attendanceToday: number; presentToday: number;
    collected: number; late: number;
  };
  counts: { students: number; activeStudents: number; attendanceToday: number; presentToday: number };
  library: {
    activeLoans: number; lateLoans: number; available: number;
    overdueItems?: { id: string; bookTitle: string; studentName: string; dueAt: string }[];
  } | null;
  canteen: {
    subscribers: number; servedToday: number;
    menus?: { meal: string; title: string; priceMinor: number }[];
  } | null;
  admissions?: {
    pending: number;
    recent: { id: string; reference: string; studentName: string; level: string; status: string; submittedAt: string }[];
  } | null;
  absents?: { firstName: string; lastName: string; className?: string | null; status: string; session?: string | null }[];
  cash: { collectedToday: number; late: number } | null;
  university: {
    faculties: number; programs: number; courseUnits: number; students: number | null;
  } | null;
  today: { day: string; schedule: DashboardSession[] };
  announcements: DashboardAnnouncement[];
}

export interface StudentDetail {
  student: Student & {
    annualFee: number; outstanding: number; guardian_user_id?: string | null;
    mainTeacher?: string | null; facultyName?: string | null; degree?: string | null;
    programFee?: number | null;
  };
  /** Résumé limité au parent rattaché : aucun mot de passe n'est renvoyé ici. */
  childAccess?: {
    available: boolean;
    status: 'indisponible' | 'non_cree' | 'a_verifier' | 'actif' | 'suspendu' | 'fiche_inactive' | string;
    enabled: boolean;
    loginId: string | null;
    lastLoginAt: string | null;
    studentStatus: string;
    schoolName: string | null;
  };
  payments: Payment[];
  grades: Grade[];
  averages: { term: string; average: number | null; subjects: { subject: string; average: number; count: number; coefficient: number }[] }[];
  /** Accès financier et dérogation en cours (finance/direction/pointage). */
  feeAccess?: StudentFeeAccess | null;
}

export interface StudentHistoryDocument {
  id: string;
  title: string;
  kind: string;
  fileName: string;
  mime: string;
  size: number;
  createdAt: string;
  source: 'admission' | 'portail_etudiant';
  admissionId?: string | null;
  admissionReference?: string | null;
  url: string;
}

export interface StudentHistoryResponse {
  student: Omit<Partial<Student>, 'paidTotal'> & {
    id: string; matricule: string; firstName: string; lastName: string;
    gender: 'F' | 'M'; status: StudentStatus; paidTotal: number | null;
    outstanding: number | null; annualFee: number | null; restrictedScopes?: string[];
  };
  schooling: {
    schoolName: string | null; currency: string | null; studentType: string;
    status: string; enrolledAt: string | null; className: string | null;
    level: string | null; programName: string | null; degree: string | null;
    facultyName: string | null; annualFee: number | null;
  };
  grades: (Grade & { maxScore: number; kind: string; weight: number })[];
  attendance: (AttendanceRecord & { createdAt?: string })[];
  payments: (Payment & { createdAt?: string })[];
  documents: StudentHistoryDocument[];
  permissions: { canViewDocuments: boolean; canViewFinance: boolean };
}

export interface ResultRow {
  studentId: string;
  studentName: string;
  matricule: string;
  className?: string | null;
  level?: string | null;
  subjects: Record<string, { id: string; score: number; coefficient: number; comment?: string | null }>;
  average: number | null;
  appreciation: string;
}

/* ----------------------------- Université ------------------------------- */

export interface Faculty {
  id: string;
  name: string;
  code: string;
  dean?: string | null;
  building?: string | null;
  phone?: string | null;
  email?: string | null;
  description?: string | null;
  programCount: number;
  unitCount: number;
  studentCount: number;
}

export type Degree = 'Licence' | 'Master' | 'Doctorat' | 'BTS' | 'Certificat';

export interface Program {
  id: string;
  name: string;
  code: string;
  facultyId: string;
  facultyName?: string | null;
  facultyCode?: string | null;
  degree: Degree;
  durationYears: number;
  totalCredits: number;
  tuitionFee: number | null;
  status: 'ouverte' | 'fermee' | 'brouillon';
  description?: string | null;
  studentCount: number;
  unitCount: number;
  creditedUnits: number;
}

export interface CourseUnit {
  id: string;
  programId: string;
  programName?: string | null;
  facultyCode?: string | null;
  degree?: string | null;
  code: string;
  title: string;
  semester: number;
  credits: number;
  hours: number;
  teacherId?: string | null;
  teacherName?: string | null;
  description?: string | null;
  status: 'actif' | 'archive';
}

export interface Schedule {
  id: string;
  title: string;
  classId?: string | null;
  className?: string | null;
  programId?: string | null;
  programName?: string | null;
  degree?: string | null;
  teacherId?: string | null;
  teacherName?: string | null;
  room?: string | null;
  day: string;
  startTime: string;
  endTime: string;
  kind: 'Cours' | 'TD' | 'TP' | 'Examen' | 'Soutenance';
}

export interface MediaSupportFile {
  id: string;
  title: string | null;
  fileName: string;
  mime: string;
  size: number;
  url: string;
}

export interface Book {
  id: string;
  title: string;
  author?: string | null;
  isbn?: string | null;
  category?: string | null;
  copiesTotal: number;
  copiesAvailable: number;
  shelf?: string | null;
  activeLoans: number;
  coverId?: string | null;
  coverUrl?: string | null;
  supports?: MediaSupportFile[];
}

export interface Loan {
  id: string;
  bookId: string;
  studentId: string;
  bookTitle: string;
  bookAuthor?: string | null;
  studentName: string;
  firstName: string;
  lastName: string;
  matricule: string;
  className?: string | null;
  programName?: string | null;
  loanedAt: string;
  dueAt: string;
  returnedAt?: string | null;
  status: 'en_cours' | 'rendu' | 'retard';
  late?: boolean;
}

export interface AttendanceRecord {
  id: string;
  studentId: string;
  studentName: string;
  firstName: string;
  lastName: string;
  matricule: string;
  classId?: string | null;
  className?: string | null;
  programId?: string | null;
  programName?: string | null;
  date: string;
  session?: string | null;
  status: 'present' | 'absent' | 'retard' | 'excuse';
  note?: string | null;
  offlinePending?: boolean;
  offlineStatus?: 'pending' | 'failed' | 'blocked' | 'conflict';
}

/* ------------------------- Cartes scolaires / pointage ------------------------- */

export type CardDocumentType = 'eleve' | 'etudiant' | 'etudiants' | 'apprenant';

export interface SchoolCard {
  studentId: string;
  firstName: string;
  lastName: string;
  matricule: string;
  gender: 'F' | 'M';
  birthDate?: string | null;
  status: StudentStatus;
  studentType?: 'eleve' | 'etudiant' | null;
  /** Type de libellé imprimé : élève, étudiant, étudiants d’institut ou apprenant. */
  cardType?: CardDocumentType;
  institutionType?: string | null;
  institutionKind?: 'ecole' | 'universite' | 'mixte' | string | null;
  academicLevel?: string | null;
  cardCode: string | null;
  nfcTag: string | null;
  issuedAt: string | null;
  validFrom: string;
  validUntil: string;
  validityStatus?: 'valid' | 'expired' | 'not-yet-valid';
  guardianName?: string | null;
  guardianPhone?: string | null;
  classId?: string | null;
  className?: string | null;
  level?: string | null;
  programId?: string | null;
  programName?: string | null;
  age?: number | null;
  schoolName: string;
  schoolShort: string;
  /** Logo, signature et cachet déposés par l'établissement (data URL). */
  logo?: string | null;
  signature?: string | null;
  stamp?: string | null;
  signerName?: string | null;
  signerTitle?: string | null;
  /** Nom de la plateforme qui édite la carte (toujours affiché). */
  platformName?: string;
  platformShort?: string;
  city: string;
  schoolYear: string;
  scanPath: string | null;
  signPath?: string | null;
  photo?: string | null;
}

export interface CardAttendance {
  id: string;
  date: string;
  session: string | null;
  status: 'present' | 'absent' | 'retard' | 'excuse';
  note?: string | null;
  createdAt: string;
  /** Heure du dernier scan formatée dans le fuseau de l’établissement. */
  localTime?: string;
}

export interface CardsResponse {
  items: SchoolCard[];
  date: string;
  stats: { total: number; issued: number; missing: number; nfc: number; scansToday: number };
}

export interface StudentFeeAccess {
  allowed: boolean;
  status: 'a_jour' | 'impaye' | 'derogation' | 'indisponible' | string;
  categories: ('scolarite' | 'examen')[];
  counts: { scolarite: number; examen: number };
  fees: { category: 'scolarite' | 'examen'; label: string; balanceMinor?: number; currency?: string }[];
  override: { validUntil: string; reason?: string } | null;
}

export interface CardScanResult {
  card: SchoolCard;
  attendance: CardAttendance | null;
  alreadyMarked: boolean;
  previousStatus?: string | null;
  access: StudentFeeAccess;
  attendanceSummary?: {
    schoolYear: string;
    lates: number;
    absences: number;
    lastLate: string | null;
    recent: { date: string; status: 'retard' | 'absent' }[];
  };
}

/* ------------------------------ Plateforme ------------------------------- */

export interface Plan {
  id: 'essentiel' | 'pro' | 'universite' | string;
  name: string;
  priceFcfa?: number;
  price?: number;
  currency?: string;
  localPrice?: number;
  localCurrency?: string;
  period: string;
  tagline: string;
  features: string[];
  seats: number;
  popular?: boolean;
  trialDays: number;
  manualOnly?: boolean;
}

export interface CatalogResponse {
  plans: Plan[];
  trialDays: number;
  baseCurrency: string;
  rates?: Record<string, number>;
  currencies?: string[];
}

export interface SubscriptionInvoice {
  id: string;
  reference: string;
  tenantId?: string;
  tenantName?: string;
  tenantCountry?: string;
  plan: string;
  amount: number;
  amountFcfa?: number | null;
  currency: string;
  method: string;
  status: string;
  periodStart?: string | null;
  periodEnd?: string | null;
  createdAt: string;
}

export interface BillingInvoice {
  id: string;
  reference: string;
  plan: string;
  amount?: number | null;
  amountFcfa?: number | null;
  currency: string;
  method: string;
  status: string;
  periodStart?: string | null;
  periodEnd?: string | null;
  createdAt: string;
}

export interface BillingResponse {
  tenant: TenantSummary | null;
  access: AccessState;
  paymentControls?: { subscriptionOnline: boolean };
  optgatewayCard?: { currencies: string[]; methods: { card: boolean; mobile_money: boolean }; prices: Record<string, Partial<Record<'USD' | 'CDF', number | null>>> } | null;
  currentSubscription?: {
    planId: string | null;
    planName: string;
    period: string | null;
    features: string[];
    reference: string | null;
    method: string | null;
    periodStart: string | null;
    periodEnd: string | null;
    daysLeft: number | null;
  } | null;
  teamUsage?: { used: number; limit: number; remaining: number | null; unlimited: boolean; percent: number } | null;
  plans: Plan[];
  invoices: BillingInvoice[];
  currency?: string;
  baseCurrency?: string;
  rates?: Record<string, number>;
}

export interface PlatformOverview {
  kpis: {
    tenants: number;
    actifs: number;
    essais: number;
    bloques: number;
    mrr: number;
    revenue: number;
    revenue30d: number;
    subscribers: number;
    staff: number;
  };
  trials: TenantSummary[];
  tenants: TenantSummary[];
  invoices: SubscriptionInvoice[];
  staff: { id: string; name: string; email: string; platformRole: PlatformRole }[];
}

export interface PlatformTenant extends TenantSummary {
  /** URL sécurisée/servie séparément pour afficher le logo sans alourdir la liste. */
  logoUrl?: string | null;
  owner?: { name: string; email: string } | null;
  users?: number;
  lastSubscription?: { reference: string; amount: number; plan: string; createdAt: string; periodEnd: string } | null;
}

export interface PlatformCustomRole {
  id: string;
  label: string;
  scope: string;
  baseRole: PlatformRole;
  baseLabel: string;
  status: 'actif' | 'archive';
}

export interface PlatformStaff {
  id: string;
  name: string;
  email: string;
  phone?: string | null;
  title?: string | null;
  avatarColor?: string | null;
  platformRole: PlatformRole;
  /** Rôle personnalisé attribué (le rôle de base `platformRole` garde les droits). */
  customRoleId?: string | null;
  customRoleLabel?: string | null;
  roleLabel?: string | null;
  lastLoginAt?: string | null;
  createdAt: string;
  active?: boolean;
  /** `suspendu` coupe la connexion sans supprimer l'historique de l'agent. */
  status?: 'actif' | 'suspendu' | string | null;
}

export interface NotificationItem {
  id: string;
  kind: string;
  title: string;
  body?: string | null;
  link?: string | null;
  readAt?: string | null;
  createdAt: string;
}

export interface NewsletterSubscriber {
  id: string;
  email: string;
  name?: string | null;
  countryCode?: string | null;
  source?: string | null;
  status: 'actif' | 'desinscrit' | string;
  createdAt: string;
}

export interface NewsletterCampaign {
  imageUrl?: string | null;
  id: string;
  subject: string;
  body: string;
  audience: string;
  status: 'brouillon' | 'envoyee' | string;
  recipients: number;
  sentAt?: string | null;
  createdAt: string;
}

export interface SmsMessage {
  id: string;
  to: string;
  body: string;
  sensitive?: boolean;
  status: 'envoye' | 'simule' | 'echec' | string;
  provider?: string | null;
  error?: string | null;
  createdAt: string;
  sentAt?: string | null;
}

/* --------------------- Analyses & recherche globale --------------------- */

export interface AnalyticsSeriesPoint {
  month: string;
  key: string;
  encaisse: number | null;
  inscriptions: number | null;
  presence: number | null;
}

export interface AnalyticsClassRow {
  id: string;
  name: string;
  level: string;
  effectif: number;
  actifs: number;
  moyenne: number | null;
  presence: number | null;
  recouvrement: number | null;
  encaisse: number | null;
  du: number | null;
  facture: number | null;
}

export interface RiskStudent {
  studentId: string;
  matricule: string;
  name: string;
  className: string;
  guardianName: string | null;
  guardianPhone: string | null;
  score: number;
  level: 'critique' | 'eleve' | 'moyen' | 'faible';
  reasons: string[];
  absences: number | null;
  retards: number | null;
  outstanding: number | null;
  average: number | null;
}

export interface AnalyticsInsight {
  tone: 'success' | 'amber' | 'danger';
  title: string;
  body: string;
}

export interface AnalyticsOverview {
  generatedAt: string;
  term: string;
  period: { from: string; to: string; days: number };
  permissions: {
    canViewFinance: boolean;
    canViewAttendance: boolean;
    canViewGrades: boolean;
    canViewStudents: boolean;
    canViewGuardianContacts: boolean;
  };
  kpis: {
    effectif: number | null; actifs: number | null; nouveaux: number | null;
    presence: number | null; presences: number | null; pointages: number | null; absences: number | null; retards: number | null;
    recouvrement: number | null; encaisse: number | null; attente: number | null; retard: number | null; impayes: number | null;
    attendu: number | null; transactions: number | null;
    moyenne: number | null; elevesNotes: number | null; reussite: number | null;
    risques: number | null; risquesCritiques: number | null;
  };
  series: AnalyticsSeriesPoint[];
  classes: AnalyticsClassRow[];
  risk: RiskStudent[];
  distribution: { level: string; label: string; count: number; tone: string }[];
  insights: AnalyticsInsight[];
  bestClass: { name: string; moyenne: number | null } | null;
}

export interface SearchItem {
  id: string;
  title: string;
  subtitle?: string;
  href: string;
  tone?: string;
}

export interface SearchGroup {
  key: string;
  label: string;
  icon: string;
  items: SearchItem[];
}

export interface SearchResult {
  q: string;
  total: number;
  groups: SearchGroup[];
  hints?: string[];
}

export interface ImportPreviewRow {
  line: number;
  name: string;
  className: string;
  guardianPhone?: string | null;
  status?: string;
}

export interface ImportResult {
  dryRun: boolean;
  received: number;
  ready: number;
  created: number;
  skipped: { line: number; name: string; reason: string }[];
  credentialDelivery?: {
    emailSent: number; emailFailed: number; smsSent: number; smsFailed: number; smsNotSent: number;
  };
  parentAccessIssues?: {
    line: number; name: string; status: string;
    emailStatus?: string; emailError?: string | null;
    smsStatus?: string; smsError?: string | null;
  }[];
  preview?: ImportPreviewRow[];
  students?: { id: string; matricule: string; firstName: string; lastName: string }[];
}

/* --------------------- Plateforme : modules, santé, support --------------------- */

export type ModuleCode =
  | 'communication' | 'paiements' | 'presences' | 'notes' | 'emploi_du_temps'
  | 'cours_en_ligne' | 'bibliotheque' | 'boutique_ressources' | 'universite'
  | 'vie_scolaire' | 'cantine' | 'analytique' | 'api' | 'hors_ligne';

export interface PlatformModule {
  code: ModuleCode;
  label: string;
  description: string;
  plans: string[];
  inPlan: boolean;
  /** Préférence éventuelle de l'établissement, null si elle n'a rien choisi. */
  override: boolean | null;
  /** Décision prioritaire de la super-administration, null si non imposée. */
  platformOverride: boolean | null;
  enabled: boolean;
  source: 'plan' | 'defaut' | 'ecole' | 'plateforme' | 'offre' | 'complement';
  schoolsOptIn?: number;
}

/** Contrôle transversal imposé par la super-administration (e-mail, SMS, paiements, assistance). */
export type TenantFeatureCode =
  | 'email' | 'sms' | 'assistant_pedagogique' | 'paiements_famille_en_ligne' | 'abonnement_saas_en_ligne';

export interface TenantFeature {
  code: TenantFeatureCode;
  label: string;
  description: string;
  enabled: boolean;
  platformOverride: boolean | null;
  source: 'defaut' | 'plateforme';
  updatedAt?: string | null;
}

export interface TenantModulesResponse {
  tenant: TenantSummary;
  modules: PlatformModule[];
  features: TenantFeature[];
  stats: { total: number; actifs: number; horsPlan: number; coupes: number; featuresActives?: number; featuresTotal?: number };
}

export interface ModuleCatalog {
  modules: PlatformModule[];
  total: number;
  enforce: boolean;
  features?: { code: TenantFeatureCode; label: string; description: string }[];
}

export interface MonitorCheck {
  key: string;
  label: string;
  status: 'ok' | 'attention' | 'ko';
  detail: string;
  latencyMs?: number;
}

export interface MonitorRoute {
  method: string;
  route: string;
  count: number;
  avgMs: number;
  maxMs: number;
  errors: number;
}

export interface MonitorSnapshot {
  window: string;
  generatedAt: string;
  uptimeSeconds: number;
  uptime: string;
  startedAt: string;
  totals: {
    requests: number; liveRequests: number; avgMs: number; p95Ms: number; slowestMs: number;
    serverErrors: number; clientErrors: number; errorRate: number; slowRequests: number;
    slowThreshold: number; routes: number;
  };
  routes: MonitorRoute[];
  slowest: MonitorRoute[];
  timeline: { hour: string; count: number; avgMs: number; errors: number }[];
  errors: { at: string; method: string; route: string; status: number; ms: number }[];
  persistedBuckets: number;
}

export interface MonitorResponse {
  probe: {
    status: 'ok' | 'attention' | 'ko';
    checkedAt: string;
    checks: MonitorCheck[];
    memory: { rssMb: number; heapUsedMb: number };
    runtime: { node: string; platform: string; pid: number; env: string };
  };
  metrics: MonitorSnapshot;
  budgets: { page: number; api: number; slowRequestMs: number };
  persistence: { mode: string; version?: number | null; lastSyncAt?: string | null };
}

export interface SupportMessage {
  id: string;
  authorId?: string | null;
  authorName: string | null;
  authorKind: 'agent' | 'ecole' | 'parent';
  body: string;
  createdAt: string;
}

export interface SupportTicket {
  id: string;
  reference: string;
  tenantId: string | null;
  tenantName?: string | null;
  subject: string;
  category: string;
  priority: 'basse' | 'normale' | 'haute' | 'urgente';
  status: 'ouvert' | 'en_cours' | 'en_attente' | 'resolu' | 'ferme';
  requesterName: string | null;
  requesterEmail: string | null;
  requesterRole?: string | null;
  assigneeId?: string | null;
  assigneeName?: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  messageCount?: number;
  lastMessageAt?: string | null;
  messages?: SupportMessage[];
}

export interface SupportTicketsResponse {
  items: SupportTicket[];
  stats: { total: number; ouverts: number; enCours: number; urgents: number; resolus: number };
}

export interface AuditEntry {
  id: string;
  action: string;
  entity: string | null;
  entityId: string | null;
  userName: string | null;
  userId: string | null;
  userRole: string | null;
  schoolId: string | null;
  /** Établissement d'origine du compte (retour après bascule). */
  homeTenantId?: string | null;
  tenantId: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface AuditResponse {
  items: AuditEntry[];
  total: number;
  actions: string[];
}

/** Carte du personnel (administration de l'établissement ou équipe plateforme). */
export interface StaffCard {
  id: string;
  firstName: string;
  lastName: string;
  email: string | null;
  phone: string | null;
  /** Photo affichée : choisie pour la carte, sinon celle du profil. */
  photoSource: 'carte' | 'profil' | null;
  cardPhotoManual: boolean;
  subject: string;
  employeeNumber: string | null;
  photo: string | null;
  cardCode: string | null;
  cardNfcTag: string | null;
  cardIssuedAt: string | null;
  schoolName: string;
  signature: string | null;
  stamp: string | null;
  signerName: string | null;
  signerTitle: string | null;
  status: string;
  kind: 'etablissement' | 'plateforme';
}
