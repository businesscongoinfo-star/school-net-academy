import { all, get } from './db.js';
import { deferNotification } from './notify.js';
import { renderEmail, sendMail } from './mailer.js';
import { publicAppUrl } from './env.js';
import { userCanAccessStaffModule } from './roles.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const EMAIL_KIND = 'mouvement-etablissement';
const MAX_EVENTS_PER_REQUEST = 40;
const MAX_TARGET_IDS = 500;

const requestRules = [
  // Dossiers scolaires. Les identifiants d'accès et mots de passe des familles
  // restent dans leurs parcours existants, sans nouvelle alerte de mouvement.
  {
    pattern: /^\/api\/students\/import$/,
    methods: ['POST'], module: 'students', label: 'Dossiers des élèves', entity: 'student', classScoped: true,
    skip: (req) => req.body?.dryRun === true,
    responsePredicate: (body) => Number(body?.created) > 0,
  },
  {
    pattern: /^\/api\/students\/(?<studentId>[^/]+)\/child-access$/,
    methods: ['POST', 'PATCH'], module: 'students', label: 'Accès élève', entity: 'student', classScoped: true,
  },
  {
    pattern: /^\/api\/students\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'students', label: 'Dossier d’élève', entity: 'student', classScoped: true,
  },
  {
    pattern: /^\/api\/students\/?$/,
    methods: ['POST'], module: 'students', label: 'Dossier d’élève', entity: 'student', classScoped: true,
    onlyStatus: [201],
  },
  {
    pattern: /^\/api\/classes\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'classes', label: 'Classe', entity: 'class', classScoped: true,
  },
  {
    pattern: /^\/api\/classes\/?$/,
    methods: ['POST'], module: 'classes', label: 'Classe', entity: 'class', classScoped: true,
  },
  {
    pattern: /^\/api\/teachers\/(?<entityId>[^/]+)\/card$/,
    methods: ['POST'], module: 'teachers', label: 'Carte de personnel', entity: 'teacher', classScoped: false,
  },
  {
    pattern: /^\/api\/teachers\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'teachers', label: 'Fiche enseignant', entity: 'teacher', classScoped: false,
  },
  {
    pattern: /^\/api\/teachers\/?$/,
    methods: ['POST'], module: 'teachers', label: 'Fiche enseignant', entity: 'teacher', classScoped: false,
  },
  {
    pattern: /^\/api\/admissions\/(?<entityId>[^/]+)\/fee$/,
    methods: ['POST'], module: 'payments', label: 'Frais d’admission', entity: 'admission', classScoped: false,
  },
  {
    pattern: /^\/api\/admissions\/(?<entityId>[^/]+)\/enroll$/,
    methods: ['POST'], modules: ['admissions', 'students'], label: 'Inscription finalisée', entity: 'admission', classScoped: true,
  },
  {
    pattern: /^\/api\/admissions\/(?<entityId>[^/]+)\/test$/,
    methods: ['POST'], module: 'admissions', label: 'Décision de test d’admission', entity: 'admission', classScoped: false,
  },
  {
    pattern: /^\/api\/admissions\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'admissions', label: 'Dossier d’admission', entity: 'admission', classScoped: false,
  },
  {
    pattern: /^\/api\/admissions\/?$/,
    methods: ['POST'], module: 'admissions', label: 'Dossier d’admission', entity: 'admission', classScoped: false,
  },
  {
    pattern: /^\/api\/public\/schools\/(?<schoolId>[^/]+)\/admissions$/,
    methods: ['POST'], module: 'admissions', label: 'Demande d’admission en ligne', entity: 'admission', classScoped: false,
    onlyStatus: [201],
  },
  {
    pattern: /^\/api\/payments\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'payments', label: 'Paiement scolaire', entity: 'payment', classScoped: false,
  },
  {
    pattern: /^\/api\/payments\/?$/,
    methods: ['POST'], module: 'payments', label: 'Paiement scolaire', entity: 'payment', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/(?:admission-fee|settings)$/,
    methods: ['PUT'], module: 'payments', label: 'Paramètres financiers', entity: 'finance_setting', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/(?:fee-plans|discounts)(?:\/(?<entityId>[^/]+))?$/,
    methods: ['POST', 'PATCH', 'DELETE'], module: 'payments', label: 'Tarifs et remises', entity: 'fee_plan', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/invoices\/(?<entityId>[^/]+)\/cancel$/,
    methods: ['POST'], module: 'payments', label: 'Annulation de facture', entity: 'invoice', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/invoices\/(?<entityId>[^/]+)\/checkout$/,
    methods: ['POST'], module: 'payments', label: 'Paiement de facture', entity: 'invoice', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/invoices\/(?<entityId>[^/]+)\/checkout-session$/,
    methods: ['POST'], module: 'payments', label: 'Demande de paiement', entity: 'invoice', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/invoices\/?$/,
    methods: ['POST'], module: 'payments', label: 'Facture scolaire', entity: 'invoice', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/payments\/?$/,
    methods: ['POST'], module: 'payments', label: 'Paiement de facture', entity: 'invoice', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/reconciliation\/(?<entityId>[^/]+)$/,
    methods: ['POST'], module: 'payments', label: 'Rapprochement de paiement', entity: 'payment', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/cashbook\/(?:open|close)$/,
    methods: ['POST'], module: 'payments', label: 'Caisse', entity: 'cash_session', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/withdrawals$/,
    methods: ['POST'], module: 'payments', label: 'Demande de retrait', entity: 'withdrawal', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/family\/payment-intents\/(?<entityId>[^/]+)\/(?:authorize|confirm|abandon)$/,
    methods: ['POST'], module: 'payments', label: 'Demande de paiement familial', entity: 'payment_intent', classScoped: false,
  },
  {
    pattern: /^\/api\/finance\/momo\/intents(?:\/(?<entityId>[^/]+)\/simulate)?$/,
    methods: ['POST'], module: 'payments', label: 'Paiement Mobile Money', entity: 'payment_intent', classScoped: false,
  },
  {
    pattern: /^\/api\/grades\/promotions\/(?:settings|close)$/,
    methods: ['PUT', 'PATCH', 'POST'], module: 'grades', label: 'Décision annuelle', entity: 'promotion_closure', classScoped: false,
  },
  {
    pattern: /^\/api\/grades\/publish$/,
    methods: ['POST'], module: 'grades', label: 'Publication des résultats', entity: 'result_publication', classScoped: true,
  },
  {
    pattern: /^\/api\/grades\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'grades', label: 'Note', entity: 'grade', classScoped: true,
  },
  {
    pattern: /^\/api\/grades\/?$/,
    methods: ['POST'], module: 'grades', label: 'Note', entity: 'grade', classScoped: true,
  },
  {
    pattern: /^\/api\/subjects\/import$/,
    methods: ['POST'], module: 'grades', label: 'Catalogue des matières', entity: 'subject', classScoped: false,
    skip: (req) => req.body?.dryRun === true,
    responsePredicate: (body) => Number(body?.created) > 0,
  },
  {
    pattern: /^\/api\/subjects\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'grades', label: 'Matière', entity: 'subject', classScoped: false,
  },
  {
    pattern: /^\/api\/subjects\/?$/,
    methods: ['POST'], module: 'grades', label: 'Matière', entity: 'subject', classScoped: false,
  },
  {
    pattern: /^\/api\/faculties(?:\/(?<entityId>[^/]+))?\/?$/,
    methods: ['POST', 'PATCH', 'DELETE'], module: 'university', label: 'Faculté', entity: 'faculty', classScoped: true,
  },
  {
    pattern: /^\/api\/programs(?:\/(?<entityId>[^/]+))?\/?$/,
    methods: ['POST', 'PATCH', 'DELETE'], module: 'university', label: 'Filière universitaire', entity: 'program', classScoped: true,
  },
  {
    pattern: /^\/api\/course-units(?:\/(?<entityId>[^/]+))?\/?$/,
    methods: ['POST', 'PATCH', 'DELETE'], module: 'university', label: 'Unité d’enseignement', entity: 'course_unit', classScoped: true,
  },
  {
    pattern: /^\/api\/courses\/(?<courseId>[^/]+)\/lessons(?:\/(?<entityId>[^/]+))?$/,
    methods: ['POST', 'PATCH', 'DELETE'], module: 'courses', label: 'Leçon de cours', entity: 'course_lesson', classScoped: true,
  },
  {
    pattern: /^\/api\/courses\/(?<entityId>[^/]+)\/publish$/,
    methods: ['POST'], module: 'courses', label: 'Publication de cours', entity: 'course', classScoped: true,
  },
  {
    pattern: /^\/api\/courses\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'courses', label: 'Cours', entity: 'course', classScoped: true,
  },
  {
    pattern: /^\/api\/courses\/?$/,
    methods: ['POST'], module: 'courses', label: 'Cours', entity: 'course', classScoped: true,
  },
  {
    pattern: /^\/api\/schedules\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'timetable', label: 'Emploi du temps', entity: 'schedule', classScoped: true,
  },
  {
    pattern: /^\/api\/schedules\/?$/,
    methods: ['POST'], module: 'timetable', label: 'Emploi du temps', entity: 'schedule', classScoped: true,
  },
  {
    pattern: /^\/api\/attendance\/automation$/,
    methods: ['PUT'], module: 'attendance', label: 'Automatisation des présences', entity: 'attendance_setting', classScoped: false,
  },
  {
    pattern: /^\/api\/attendance\/team\/leaves(?:\/(?<entityId>[^/]+))?$/,
    methods: ['POST', 'PATCH', 'DELETE'], module: 'attendance', label: 'Demande de congé ou d’absence', entity: 'personnel_leave_request', classScoped: true,
  },
  {
    pattern: /^\/api\/attendance\/team\/calendar(?:\/(?<entityId>[^/]+))?$/,
    methods: ['POST', 'DELETE'], module: 'attendance', label: 'Calendrier scolaire', entity: 'school_calendar_event', classScoped: false,
  },
  {
    pattern: /^\/api\/attendance\/team\/(?:self|scan)$/,
    methods: ['POST'], module: 'attendance', label: 'Pointage du personnel', entity: 'teacher_attendance', classScoped: true,
    responsePredicate: (body) => Boolean(body?.record) && body?.alreadyMarked !== true,
  },
  {
    pattern: /^\/api\/attendance\/(?:mark|bulk)$/,
    methods: ['POST'], module: 'attendance', label: 'Présence d’élève', entity: 'attendance', classScoped: true,
  },
  {
    pattern: /^\/api\/attendance\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'attendance', label: 'Présence d’élève', entity: 'attendance', classScoped: true,
  },
  {
    pattern: /^\/api\/cards\/scan$/,
    methods: ['POST'], module: 'attendance', label: 'Pointage par carte scolaire', entity: 'student', classScoped: true,
    responsePredicate: (body) => Boolean(body?.attendance) && body?.alreadyMarked !== true,
  },
  {
    pattern: /^\/api\/cards\/(?<studentId>[^/]+)\/(?:issue|nfc|access-override|sign)$/,
    methods: ['POST', 'PATCH', 'DELETE'], module: 'attendance', label: 'Carte ou accès scolaire', entity: 'student', classScoped: true,
    responsePredicate: (body, req) => !requestPath(req).endsWith('/sign')
      || (Boolean(body?.attendance) && body?.alreadyMarked !== true),
  },
  {
    pattern: /^\/api\/residences\/assignments\/(?<entityId>[^/]+)\/checkout$/,
    methods: ['POST'], module: 'residences', label: 'Libération d’hébergement', entity: 'residence_assignment', classScoped: false,
  },
  {
    pattern: /^\/api\/residences\/(?<residenceId>[^/]+)\/assignments$/,
    methods: ['POST'], module: 'residences', label: 'Affectation en résidence', entity: 'residence_assignment', classScoped: false,
  },
  {
    pattern: /^\/api\/residences\/rooms(?:\/(?<entityId>[^/]+))?$/,
    methods: ['PATCH', 'DELETE'], module: 'residences', label: 'Chambre', entity: 'residence_room', classScoped: false,
  },
  {
    pattern: /^\/api\/residences\/(?<residenceId>[^/]+)\/rooms$/,
    methods: ['POST'], module: 'residences', label: 'Chambre', entity: 'residence_room', classScoped: false,
  },
  {
    pattern: /^\/api\/residences\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'residences', label: 'Résidence', entity: 'residence', classScoped: false,
  },
  {
    pattern: /^\/api\/residences\/?$/,
    methods: ['POST'], module: 'residences', label: 'Résidence', entity: 'residence', classScoped: false,
  },
  {
    pattern: /^\/api\/library\/(?:books|loans)(?:\/(?<entityId>[^/]+))?$/,
    methods: ['POST', 'PATCH', 'DELETE'], module: 'library', label: 'Bibliothèque', entity: 'loan', classScoped: false,
  },
  {
    pattern: /^\/api\/canteen\/servings\/?$/,
    methods: ['POST'], module: 'canteen', label: 'Cantine', entity: 'canteen_record', classScoped: false,
    onlyStatus: [201],
  },
  {
    pattern: /^\/api\/canteen\/(?:menus|subscriptions)(?:\/(?<entityId>[^/]+))?\/?$/,
    methods: ['POST', 'PATCH'], module: 'canteen', label: 'Cantine', entity: 'canteen_record', classScoped: false,
    allowStatus: [200, 201],
  },
  {
    pattern: /^\/api\/announcements\/(?<entityId>[^/]+)$/,
    methods: ['PATCH', 'DELETE'], module: 'announcements', label: 'Annonce', entity: 'announcement', classScoped: false,
  },
  {
    pattern: /^\/api\/announcements\/?$/,
    methods: ['POST'], module: 'announcements', label: 'Annonce', entity: 'announcement', classScoped: false,
  },
  {
    pattern: /^\/api\/team\/(?<entityId>[^/]+)$/,
    methods: ['PATCH'], module: 'team', label: 'Membre de l’équipe', entity: 'user', classScoped: false,
  },
  {
    pattern: /^\/api\/team\/?$/,
    methods: ['POST'], module: 'team', label: 'Membre de l’équipe', entity: 'user', classScoped: false,
  },
  {
    pattern: /^\/api\/school\/(?:profile|branding|report-profile)$/,
    methods: ['PATCH', 'PUT'], module: 'school', label: 'Paramètres de l’établissement', entity: 'tenant', classScoped: false,
  },
  {
    pattern: /^\/api\/modules\/(?<entityId>[^/]+)$/,
    methods: ['PUT'], module: 'school', label: 'Service de l’établissement', entity: 'tenant_module', classScoped: false,
  },
  {
    pattern: /^\/api\/platform\/tenants\/(?<schoolId>[^/]+)\/(?:activate-manual|modules|archive)$/,
    methods: ['POST', 'PUT'], module: 'school', label: 'Gestion de l’établissement', entity: 'tenant', classScoped: false,
  },
  {
    pattern: /^\/api\/resource-shop\/(?:levels|resources)(?:\/(?<entityId>[^/]+))?$/,
    methods: ['POST', 'PATCH', 'DELETE'], module: 'courses', label: 'Ressource pédagogique', entity: 'learning_resource', classScoped: false,
  },
  {
    pattern: /^\/api\/resource-shop\/resources\/(?<resourceId>[^/]+)\/purchase$/,
    methods: ['POST'], module: 'courses', label: 'Achat de ressource pédagogique', entity: 'resource_purchase', classScoped: false,
    onlyStatus: [201],
  },
  {
    pattern: /^\/api\/resource-shop\/purchases\/(?<entityId>[^/]+)\/confirm$/,
    methods: ['POST'], module: 'courses', label: 'Confirmation d’achat pédagogique', entity: 'resource_purchase', classScoped: false,
    responsePredicate: (body) => body?.state === 'paye' && body?.alreadyConfirmed !== true,
  },
];

const ACTION_EXCLUSIONS = [
  /(?:^|\.)(?:echec|invalide|incoherent|autotest|sessions_revoquees)(?:$|\.)/i,
  /(?:password|2fa|codes_secours|impersonate|parent_verification|parent_code_monerails)/i,
  /^paiement\.(?:webhook_|monerails_|payout_inconnu|rapprochement_echec)/i,
  /^abonnement\.(?:activation_echec|paiement_echec|webhook_)/i,
  /^boutique\.(?:webhook_|achat_echec|achat_deja_confirme)/i,
  /^ecole\.(?:acces_reinitialise|relance)$/i,
];

function normalizePath(value) {
  const raw = String(value ?? '').split('?')[0];
  if (!raw) return '';
  const withApi = raw.startsWith('/api/') || raw === '/api' ? raw : `/api/${raw.replace(/^\/+/, '')}`;
  return withApi.length > 1 ? withApi.replace(/\/+$/, '') : withApi;
}

function requestPath(req) {
  return normalizePath(req?.businessMovementPath ?? req?.path ?? req?.url ?? req?.originalUrl ?? '');
}

function safeDecode(value) {
  try { return decodeURIComponent(String(value ?? '')); } catch { return String(value ?? ''); }
}

function validId(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (!text || text.length > 120 || /[\r\n]/.test(text)) return null;
  return text;
}

function makeScope() {
  return {
    classIds: new Set(), studentIds: new Set(), teacherIds: new Set(),
    programIds: new Set(), userIds: new Set(),
  };
}

function addIds(target, values) {
  if (!Array.isArray(values)) values = [values];
  for (const value of values) {
    const id = validId(value);
    if (id && target.size < MAX_TARGET_IDS) target.add(id);
  }
}

function mergeScope(target, source) {
  if (!source) return target;
  for (const key of Object.keys(target)) addIds(target[key], [...(source[key] ?? [])]);
  return target;
}

function collectScopedIds(value, scope, depth = 0) {
  if (depth > 6 || value == null) return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 1000)) collectScopedIds(item, scope, depth + 1);
    return;
  }
  if (typeof value !== 'object') return;
  for (const [rawKey, item] of Object.entries(value)) {
    const key = String(rawKey).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (['classid', 'classeid', 'sourceclassid', 'targetclassid'].includes(key)) addIds(scope.classIds, item);
    else if (['classids', 'classeids', 'sourceclassids', 'targetclassids'].includes(key)) addIds(scope.classIds, item);
    else if (['studentid', 'eleveid', 'eleve'].includes(key)) addIds(scope.studentIds, item);
    else if (['studentids', 'elevesids'].includes(key)) addIds(scope.studentIds, item);
    else if (['teacherid', 'enseignantid'].includes(key)) addIds(scope.teacherIds, item);
    else if (['teacherids', 'enseignantsids'].includes(key)) addIds(scope.teacherIds, item);
    else if (['programid', 'filiereid'].includes(key)) addIds(scope.programIds, item);
    else if (['programids', 'filiereids'].includes(key)) addIds(scope.programIds, item);
    else if (['userid', 'personnelid', 'decidedby'].includes(key)) addIds(scope.userIds, item);
    else if (['userids', 'personnelids'].includes(key)) addIds(scope.userIds, item);
    if (item && typeof item === 'object') collectScopedIds(item, scope, depth + 1);
  }
}

function requestRuleFor(req) {
  const method = String(req?.method ?? '').toUpperCase();
  if (!MUTATING_METHODS.has(method)) return null;
  const path = requestPath(req);
  for (const rule of requestRules) {
    if (!rule.methods.includes(method)) continue;
    const match = rule.pattern.exec(path);
    if (!match) continue;
    if (rule.skip?.(req, match)) return null;
    return { ...rule, match, path, method };
  }
  return null;
}

function pathGroup(rule, ...names) {
  for (const name of names) {
    const value = validId(rule?.match?.groups?.[name]);
    if (value) return safeDecode(value);
  }
  return null;
}

function schoolIdFor(req, rule = null, event = null) {
  return validId(event?.schoolId)
    ?? validId(rule?.match?.groups?.schoolId)
    ?? validId(req?.businessMovementContext?.schoolId)
    ?? validId(req?.schoolId)
    ?? validId(req?.user?.schoolId)
    ?? validId(req?.user?.tenantId)
    ?? null;
}

function captureRuleScope(req, rule) {
  const scope = makeScope();
  collectScopedIds(req?.body, scope);
  collectScopedIds(req?.params, scope);
  const entityId = pathGroup(rule, 'entityId', 'studentId', 'courseId', 'resourceId', 'residenceId');
  if (entityId) {
    if (rule.entity === 'student') addIds(scope.studentIds, entityId);
    else if (rule.entity === 'class') addIds(scope.classIds, entityId);
    else if (rule.entity === 'teacher') addIds(scope.teacherIds, entityId);
    else if (rule.entity === 'user') addIds(scope.userIds, entityId);
  }
  const schoolId = schoolIdFor(req, rule);
  if (rule.entity === 'course_lesson') {
    const courseId = pathGroup(rule, 'courseId');
    if (courseId) addIds(scope.teacherIds, teacherIdsForCourse(courseId, schoolId));
  }
  resolveEntityScope(rule.entity, entityId, schoolId, scope);
  resolveDirectIds(schoolId, scope);
  return scope;
}

/** Capture existing class/student links before an update or deletion removes them. */
export function captureBusinessMovementContext(req) {
  const rule = requestRuleFor(req);
  if (!rule) return null;
  const schoolId = schoolIdFor(req, rule);
  const scope = captureRuleScope(req, rule);
  req.businessMovementContext = {
    schoolId,
    classIds: [...scope.classIds], studentIds: [...scope.studentIds],
    teacherIds: [...scope.teacherIds], programIds: [...scope.programIds], userIds: [...scope.userIds],
  };
  return req.businessMovementContext;
}

function auditDescriptor(event) {
  const action = String(event?.action ?? '').trim();
  if (!action || ACTION_EXCLUSIONS.some((pattern) => pattern.test(action))) return null;

  if (/^note\.(?:ajoutee|modifiee|supprimee)$/i.test(action)) {
    return { module: 'grades', label: 'Note', entity: event.entity ?? 'grade', classScoped: true };
  }
  if (action === 'resultats.publies') {
    const after = event.after ?? {};
    return { module: 'grades', label: 'Publication des résultats', entity: event.entity ?? 'result_publication', classScoped: Boolean(after.classId ?? after.class_id) };
  }
  if (/^passage\.(?:annee_cloturee|mode_modifie)$/i.test(action)) {
    return { module: 'grades', label: 'Décision annuelle', entity: event.entity ?? 'promotion_closure', classScoped: false };
  }
  if (/^cours\.(?:cree|lecon_creee|lecon_modifiee|lecon_supprimee|statut)$/i.test(action)) {
    return { module: 'courses', label: 'Cours', entity: event.entity ?? 'course', classScoped: true };
  }
  if (/^enseignant\.presence\.(?:arrivee|depart)$/i.test(action)) {
    return { module: 'attendance', label: 'Pointage du personnel', entity: event.entity ?? 'teacher_attendance', classScoped: true };
  }
  if (/^enseignant\.(?:cree|modifie|supprime)$/i.test(action)) {
    return { module: 'teachers', label: 'Fiche enseignant', entity: event.entity ?? 'teacher', classScoped: false };
  }
  if (/^matiere\.(?:ajoutee|modifiee|supprimee)$/i.test(action)) {
    return { module: 'grades', label: 'Matière', entity: event.entity ?? 'subject', classScoped: false };
  }
  if (/^eleve\.derogation_acces(?:_retiree)?$/i.test(action)) {
    return { modules: ['attendance', 'payments'], label: 'Dérogation d’accès élève', entity: event.entity ?? 'student_access_override', classScoped: true };
  }
  if (/^student\.child_access_(?:created|enabled|suspended)$/i.test(action)) {
    return { module: 'students', label: 'Accès individuel élève', entity: event.entity ?? 'student', classScoped: true };
  }
  if (/^personnel\.conge\.(?:demande|annule|approuve|refuse)$/i.test(action)) {
    return { module: 'attendance', label: 'Demande de congé ou d’absence', entity: event.entity ?? 'personnel_leave_request', classScoped: true };
  }
  if (/^calendrier\.fermeture\.(?:cree|supprime)$/i.test(action)) {
    return { module: 'attendance', label: 'Calendrier scolaire', entity: event.entity ?? 'school_calendar_event', classScoped: false };
  }
  if (/^(?:residence\.(?:creee|modifiee|supprimee)|chambre\.(?:creee|supprimee)|hebergement\.(?:affecte|libere))$/i.test(action)) {
    return { module: 'residences', label: 'Résidence ou hébergement', entity: event.entity ?? 'residence', classScoped: false };
  }
  if (/^(?:frais|finance|caisse)\./i.test(action)) {
    return { modules: ['payments', 'finance'], label: 'Finances et paiements', entity: event.entity ?? 'payment', classScoped: false };
  }
  if (/^paiement\./i.test(action)) {
    const allowed = new Set([
      'paiement.encaisse', 'paiement.modifie', 'paiement.momo_confirme', 'paiement.momo_demande',
      'paiement.parent_checkout', 'paiement.parent_demande', 'paiement.rapproche', 'paiement.rembourse',
      'paiement.supprime',
    ]);
    if (!allowed.has(action)) return null;
    return { modules: ['payments', 'finance'], label: 'Paiement scolaire', entity: event.entity ?? 'payment', classScoped: false };
  }
  if (/^abonnement\./i.test(action)) {
    const allowed = new Set([
      'abonnement.demande_hors_ligne', 'abonnement.paiement', 'abonnement.paiement_en_ligne',
      'abonnement.rattrapage_paiements',
    ]);
    if (!allowed.has(action)) return null;
    return { modules: ['payments', 'finance'], label: 'Abonnement de l’établissement', entity: event.entity ?? 'payment_intent', classScoped: false };
  }
  if (/^boutique\./i.test(action)) {
    const allowed = new Set([
      'boutique.achat_demarre', 'boutique.achat_confirme', 'boutique.cible_creee',
      'boutique.cible_supprimee', 'boutique.ressource_creee', 'boutique.ressource_modifiee',
    ]);
    if (!allowed.has(action)) return null;
    return { module: 'courses', label: 'Ressource pédagogique', entity: event.entity ?? 'learning_resource', classScoped: false };
  }
  if (/^ecole\./i.test(action)) {
    // Preparing an archive is a platform operation, not a school movement:
    // its own outbound alert would add a tenant-scoped email after the snapshot
    // and make that just-prepared archive fail the deletion integrity check.
    const allowed = new Set([
      'ecole.activation_manuelle',
      'ecole.modules', 'ecole.supprimee', 'ecole.maj', 'ecole.actif', 'ecole.suspendu',
    ]);
    if (!allowed.has(action)) return null;
    return { module: 'school', label: 'Établissement', entity: event.entity ?? 'tenant', classScoped: false };
  }
  if (/^etablissement\.(?:resiliation_demandee|vide_retire)$/i.test(action)) {
    return { module: 'school', label: 'Établissement', entity: event.entity ?? 'tenant', classScoped: false };
  }
  if (/^support\.(?:creation|maj|message|ouverture|reponse|cloture)$/i.test(action)) {
    return { module: 'support', label: 'Assistance', entity: event.entity ?? 'ticket', classScoped: false };
  }
  if (/^message\.(?:cloture|ouverture)$/i.test(action)) {
    return { module: 'messages', label: 'Messagerie', entity: event.entity ?? 'message', classScoped: false };
  }
  return null;
}

function routeDescriptor(req, rule = requestRuleFor(req)) {
  if (!rule) return null;
  return {
    action: `route.${rule.method.toLowerCase()}`,
    module: rule.module,
    modules: rule.modules,
    label: rule.label,
    entity: rule.entity,
    entityId: pathGroup(rule, 'entityId', 'studentId', 'courseId', 'resourceId', 'residenceId'),
    schoolId: schoolIdFor(req, rule),
    classScoped: Boolean(typeof rule.classScoped === 'function' ? rule.classScoped(req, rule.match) : rule.classScoped),
    requestRule: rule,
    source: 'route',
  };
}

function responseAllowedForRule(req, rule) {
  const status = Number(req?.res?.statusCode);
  if (rule?.onlyStatus && !rule.onlyStatus.includes(status)) return false;
  if (rule?.allowStatus && !rule.allowStatus.includes(status)) return false;
  if (rule?.responsePredicate
      && (!req?.businessMovementResponseChecked || req?.businessMovementResponseAllowed !== true)) return false;
  return true;
}

function movementEventsForRequest(req) {
  if (req?.businessMovementSkip === true) return [];
  const schoolId = schoolIdFor(req, null);
  const capturedScope = makeScope();
  mergeScope(capturedScope, req?.businessMovementContext);
  addIds(capturedScope.studentIds, req?.businessMovementStudentId);
  addIds(capturedScope.teacherIds, req?.businessMovementTeacherId);
  const auditEvents = Array.isArray(req?.businessAuditEvents) ? req.businessAuditEvents : [];
  const routeRule = requestRuleFor(req);
  const events = [];
  for (const audit of auditEvents) {
    const descriptor = auditDescriptor(audit);
    const tenantId = schoolIdFor(req, null, audit) ?? schoolId;
    if (!descriptor || !tenantId) continue;
    const scope = makeScope();
    mergeScope(scope, capturedScope);
    collectScopedIds(audit.before, scope);
    collectScopedIds(audit.after, scope);
    const entityId = validId(audit.entityId);
    if (entityId) {
      if (descriptor.entity === 'student') addIds(scope.studentIds, entityId);
      else if (descriptor.entity === 'class') addIds(scope.classIds, entityId);
      else if (descriptor.entity === 'teacher') addIds(scope.teacherIds, entityId);
      else if (descriptor.entity === 'user') addIds(scope.userIds, entityId);
    }
    events.push({ ...descriptor, ...audit, schoolId: tenantId, scope });
    if (events.length >= MAX_EVENTS_PER_REQUEST) break;
  }
  // Unmapped or explicitly excluded audit actions are authoritative too: route
  // fallback is only for successful mutations that have no audit entry at all.
  // Route-specific success filters still apply when an audit entry is present;
  // this prevents idempotent/no-op responses from alerting through the audit path.
  if (auditEvents.length) {
    if (routeRule && !responseAllowedForRule(req, routeRule)) return [];
    return events;
  }

  const descriptor = routeDescriptor(req, routeRule);
  if (!descriptor?.schoolId || !responseAllowedForRule(req, descriptor.requestRule)) return [];
  const scope = makeScope();
  mergeScope(scope, capturedScope);
  collectScopedIds(req?.body, scope);
  collectScopedIds(req?.params, scope);
  const entityId = validId(descriptor.entityId);
  if (entityId) {
    if (descriptor.entity === 'student') addIds(scope.studentIds, entityId);
    else if (descriptor.entity === 'class') addIds(scope.classIds, entityId);
    else if (descriptor.entity === 'teacher') addIds(scope.teacherIds, entityId);
    else if (descriptor.entity === 'user') addIds(scope.userIds, entityId);
  }
  resolveEntityScope(descriptor.entity, entityId, descriptor.schoolId, scope);
  resolveDirectIds(descriptor.schoolId, scope);
  return [{ ...descriptor, scope }];
}

function resolveDirectIds(schoolId, scope) {
  if (!schoolId) return scope;
  for (const id of [...scope.studentIds]) addStudentScope(id, schoolId, scope);
  for (const id of [...scope.classIds]) addClassScope(id, schoolId, scope);
  for (const id of [...scope.teacherIds]) addTeacherScope(id, schoolId, scope);
  for (const id of [...scope.programIds]) {
    const row = get('SELECT id FROM programs WHERE id = ? AND school_id = ?', id, schoolId);
    if (!row) scope.programIds.delete(id);
  }
  return scope;
}

function addStudentScope(id, schoolId, scope) {
  const row = get('SELECT class_id AS classId, program_id AS programId FROM students WHERE id = ? AND school_id = ?', id, schoolId);
  if (!row) { scope.studentIds.delete(id); return; }
  addIds(scope.classIds, row.classId);
  addIds(scope.programIds, row.programId);
}

function addClassScope(id, schoolId, scope) {
  const row = get('SELECT teacher_id AS teacherId FROM classes WHERE id = ? AND school_id = ?', id, schoolId);
  if (!row) { scope.classIds.delete(id); return; }
  addIds(scope.teacherIds, row.teacherId);
}

function addTeacherScope(id, schoolId, scope) {
  const row = get('SELECT id FROM teachers WHERE id = ? AND school_id = ?', id, schoolId);
  if (!row) { scope.teacherIds.delete(id); return; }
}

function teacherIdsForCourse(courseId, schoolId) {
  if (!courseId || !schoolId) return [];
  try {
    const row = get('SELECT teacher_id AS teacherId FROM courses WHERE id = ? AND school_id = ?', courseId, schoolId);
    return row?.teacherId ? [row.teacherId] : [];
  } catch { return []; }
}

function resolveEntityScope(entity, entityId, schoolId, scope) {
  if (!entityId || !schoolId) return scope;
  try {
    let row = null;
    switch (entity) {
      case 'student':
      case 'student_access_override':
        row = entity === 'student'
          ? get('SELECT id, class_id AS classId, program_id AS programId FROM students WHERE id = ? AND school_id = ?', entityId, schoolId)
          : get('SELECT student_id AS studentId FROM student_access_overrides WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        else if (row?.id) addIds(scope.studentIds, row.id);
        if (row?.classId) addIds(scope.classIds, row.classId);
        if (row?.programId) addIds(scope.programIds, row.programId);
        break;
      case 'class':
        row = get('SELECT id, teacher_id AS teacherId FROM classes WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.id) addIds(scope.classIds, row.id);
        if (row?.teacherId) addIds(scope.teacherIds, row.teacherId);
        break;
      case 'teacher':
        row = get('SELECT id FROM teachers WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.id) addIds(scope.teacherIds, row.id);
        break;
      case 'faculty':
        row = get('SELECT id FROM faculties WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.id) addIds(scope.programIds, all('SELECT id FROM programs WHERE faculty_id = ? AND school_id = ?', row.id, schoolId).map((item) => item.id));
        break;
      case 'program':
        row = get('SELECT id FROM programs WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.id) addIds(scope.programIds, row.id);
        break;
      case 'course_unit':
        row = get('SELECT program_id AS programId, teacher_id AS teacherId FROM course_units WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.programId) addIds(scope.programIds, row.programId);
        if (row?.teacherId) addIds(scope.teacherIds, row.teacherId);
        break;
      case 'grade':
        row = get('SELECT student_id AS studentId, teacher_id AS teacherId FROM grades WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        if (row?.teacherId) addIds(scope.teacherIds, row.teacherId);
        break;
      case 'attendance':
        row = get('SELECT student_id AS studentId, class_id AS classId, program_id AS programId FROM attendance WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        if (row?.classId) addIds(scope.classIds, row.classId);
        if (row?.programId) addIds(scope.programIds, row.programId);
        break;
      case 'teacher_attendance':
        row = get('SELECT teacher_id AS teacherId FROM teacher_attendance WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.teacherId) addIds(scope.teacherIds, row.teacherId);
        break;
      case 'personnel_leave_request':
        row = get('SELECT user_id AS userId, teacher_id AS teacherId FROM personnel_leave_requests WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.userId) addIds(scope.userIds, row.userId);
        if (row?.teacherId) addIds(scope.teacherIds, row.teacherId);
        break;
      case 'course':
        row = get('SELECT teacher_id AS teacherId FROM courses WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.teacherId) addIds(scope.teacherIds, row.teacherId);
        break;
      case 'course_lesson':
        row = get(`SELECT c.teacher_id AS teacherId FROM course_lessons l
          JOIN courses c ON c.id = l.course_id AND c.school_id = l.school_id
          WHERE l.id = ? AND l.school_id = ?`, entityId, schoolId);
        if (row?.teacherId) addIds(scope.teacherIds, row.teacherId);
        break;
      case 'schedule':
        row = get('SELECT class_id AS classId, program_id AS programId, teacher_id AS teacherId FROM schedules WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.classId) addIds(scope.classIds, row.classId);
        if (row?.programId) addIds(scope.programIds, row.programId);
        if (row?.teacherId) addIds(scope.teacherIds, row.teacherId);
        break;
      case 'payment':
        row = get('SELECT student_id AS studentId FROM payments WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        break;
      case 'invoice':
        row = get('SELECT student_id AS studentId FROM invoices WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        break;
      case 'payment_intent':
        row = get('SELECT student_id AS studentId FROM payment_intents WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        break;
      case 'loan':
        row = get('SELECT student_id AS studentId FROM loans WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        break;
      case 'canteen_record':
        row = get('SELECT student_id AS studentId FROM canteen_subscriptions WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        break;
      case 'result_publication':
        row = get('SELECT class_id AS classId FROM result_publications WHERE id = ? AND tenant_id = ?', entityId, schoolId);
        if (row?.classId) addIds(scope.classIds, row.classId);
        else if (row) addIds(scope.classIds, all('SELECT id FROM classes WHERE school_id = ?', schoolId).map((item) => item.id));
        break;
      case 'student_promotion':
        row = get(`SELECT student_id AS studentId, source_class_id AS sourceClassId, target_class_id AS targetClassId,
            source_program_id AS programId FROM student_promotions WHERE id = ? AND school_id = ?`, entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        if (row?.sourceClassId) addIds(scope.classIds, row.sourceClassId);
        if (row?.targetClassId) addIds(scope.classIds, row.targetClassId);
        if (row?.programId) addIds(scope.programIds, row.programId);
        break;
      case 'residence_assignment':
        row = get('SELECT student_id AS studentId FROM residence_assignments WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        break;
      case 'admission':
        row = get('SELECT student_id AS studentId FROM admissions WHERE id = ? AND school_id = ?', entityId, schoolId);
        if (row?.studentId) addIds(scope.studentIds, row.studentId);
        break;
      case 'user':
        row = get('SELECT id FROM users WHERE id = ? AND tenant_id = ? AND platform_role IS NULL', entityId, schoolId);
        if (row?.id) addIds(scope.userIds, row.id);
        break;
      default:
        break;
    }
  } catch { /* Un lien facultatif ou une ancienne base ne doit jamais bloquer l'alerte. */ }
  return scope;
}

function schoolTeacherRecords(user, schoolId) {
  if (!user?.id || !schoolId) return [];
  try {
    return all(`SELECT id FROM teachers WHERE school_id = ? AND (
      user_id = ? OR lower(email) = lower(?)
      OR lower(trim(first_name || ' ' || last_name)) = lower(trim(?))
    ) LIMIT 20`, schoolId, user.id, user.email ?? '', user.name ?? '').map((row) => row.id);
  } catch { return []; }
}

function assignedTeachingScope(user, schoolId) {
  const ids = schoolTeacherRecords(user, schoolId);
  if (!ids.length) return { teacherIds: new Set(), classIds: new Set(), programIds: new Set() };
  const placeholders = ids.map(() => '?').join(',');
  const teacherIds = new Set(ids);
  const classIds = new Set();
  const programIds = new Set();
  try {
    for (const row of all(`SELECT id FROM classes WHERE school_id = ? AND teacher_id IN (${placeholders})`, schoolId, ...ids)) {
      classIds.add(row.id);
    }
    for (const row of all(`SELECT DISTINCT c.id AS classId FROM schedules sc
        JOIN classes c ON c.id = sc.class_id AND c.school_id = sc.school_id
      WHERE sc.school_id = ? AND sc.teacher_id IN (${placeholders})`, schoolId, ...ids)) {
      classIds.add(row.classId);
    }
    for (const row of all(`SELECT DISTINCT program_id AS programId FROM schedules
      WHERE school_id = ? AND teacher_id IN (${placeholders}) AND program_id IS NOT NULL`, schoolId, ...ids)) {
      programIds.add(row.programId);
    }
    for (const row of all(`SELECT DISTINCT cu.program_id AS programId FROM course_units cu
        JOIN programs p ON p.id = cu.program_id AND p.school_id = ?
      WHERE cu.teacher_id IN (${placeholders}) AND cu.program_id IS NOT NULL`, schoolId, ...ids)) {
      programIds.add(row.programId);
    }
  } catch { /* Les liens d'affectation manquants excluent l'enseignant, par sécurité. */ }
  return { teacherIds, classIds, programIds };
}

function teacherMatchesEvent(user, schoolId, event, scope) {
  if (scope.userIds.has(user.id)) return true;
  const assigned = assignedTeachingScope(user, schoolId);
  if ([...scope.teacherIds].some((id) => assigned.teacherIds.has(id))) return true;
  if (event.classScoped !== false) {
    return [...scope.classIds].some((id) => assigned.classIds.has(id))
      || [...scope.programIds].some((id) => assigned.programIds.has(id));
  }
  return true;
}

function recipientCanReceive(user, event, schoolId, scope) {
  if (user.role === 'admin') return true;
  const modules = [...new Set([...(event.modules ?? []), ...(event.module ? [event.module] : [])])];
  if (!modules.length) return false;
  const canAccessDomain = modules.some((module) => userCanAccessStaffModule(user, module));
  if (!canAccessDomain) return false;
  if (user.role === 'teacher') return teacherMatchesEvent(user, schoolId, event, scope);
  return user.role === 'staff';
}

function operationLabel(event) {
  if (event.source === 'route') {
    if (event.requestRule?.label) {
      const suffix = event.method === 'DELETE' ? ' : suppression'
        : event.method === 'PATCH' || event.method === 'PUT' ? ' : modification'
          : event.label.toLowerCase().includes('décision') || event.label.toLowerCase().includes('publication')
            || event.label.toLowerCase().includes('activation') || event.label.toLowerCase().includes('retrait')
            ? ' : décision ou publication' : ' : création ou enregistrement';
      return `${event.label}${suffix}`;
    }
  }
  const action = String(event.action ?? '');
  const suffix = action.split('.').at(-1) ?? '';
  const operation = /(?:supprime|retire|annule|libere)/i.test(suffix) ? 'suppression ou annulation'
    : /(?:modifie|maj|update)/i.test(suffix) ? 'modification'
      : /(?:publie|publication|cloture|decision|approuve|refuse|resilie)/i.test(suffix) ? 'décision ou publication'
        : /(?:cree|creee|ajoute|affecte|encaisse|confirme|demande|ouvre|ferme|paye|activation)/i.test(suffix)
          ? 'création ou enregistrement' : 'mise à jour';
  const label = event.label ?? 'Mouvement métier';
  return `${label} : ${operation}`;
}

const SUPERADMIN_MOVEMENT_MODULES = ['payments', 'finance'];

/**
 * Les propriétaires plateforme (super-administration) ne reçoivent par e-mail
 * que les mouvements de paiements et les demandes. Tout le reste — présence,
 * notes, élèves, personnel, configuration — leur reste silencieux.
 */
export function superAdminMovementAllowed(event) {
  const modules = [...new Set([...(event?.modules ?? []), ...(event?.module ? [event.module] : [])])];
  if (modules.some((module) => SUPERADMIN_MOVEMENT_MODULES.includes(module))) return true;
  const label = String(event?.label ?? event?.requestRule?.label ?? '');
  return /demande/i.test(label) && !modules.includes('attendance');
}

function validEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : null;
}

function schoolInfo(schoolId) {
  return get('SELECT id, name FROM tenants WHERE id = ?', schoolId)
    ?? get('SELECT tenant_id AS id, tenant_name AS name FROM tenant_archives WHERE tenant_id = ?', schoolId)
    ?? null;
}

function addRecipientGroup(groups, schoolId, schoolName, recipient, event) {
  const email = validEmail(recipient?.email);
  if (!email) return;
  const key = `${schoolId}\u0000${email}`;
  if (!groups.has(key)) groups.set(key, { schoolId, schoolName, email, events: [] });
  const group = groups.get(key);
  group.events.push(event);
}

function eventSummaries(events) {
  const seen = new Set();
  const items = [];
  for (const event of events) {
    const summary = operationLabel(event);
    if (summary && !seen.has(summary)) { seen.add(summary); items.push(summary); }
    if (items.length >= 8) break;
  }
  const extra = Math.max(0, events.length - items.length);
  if (extra) items.push(`et ${extra} autre(s) mouvement(s)`);
  return items;
}

async function sendMovementEmail(group) {
  const summaries = eventSummaries(group.events);
  const title = summaries.length > 1 ? 'Nouveaux mouvements d’établissement' : 'Nouveau mouvement d’établissement';
  const subject = `${title} — ${group.schoolName}`.replace(/[\r\n]+/g, ' ').slice(0, 180);
  const appUrl = `${publicAppUrl()}/app`;
  const html = renderEmail({
    title,
    preheader: `${summaries.length} écriture(s) métier enregistrée(s) pour ${group.schoolName}.`,
    intro: `${group.schoolName} a enregistré une ou plusieurs créations, modifications ou décisions.`,
    blocks: [{ list: summaries }],
    cta: { label: 'Ouvrir School Net Academy', url: appUrl },
    footnote: 'Alerte automatique destinée à l’équipe autorisée et à la super-administration. Aucun détail personnel ou financier n’est inclus.',
  });
  const text = [
    title,
    `${group.schoolName} a enregistré une ou plusieurs écritures métier :`,
    ...summaries.map((summary) => `- ${summary}`),
    `Ouvrir School Net Academy : ${appUrl}`,
    'Alerte automatique. Aucun détail personnel ou financier n’est inclus.',
  ].join('\n');
  return sendMail({
    to: group.email, subject, html, text, kind: EMAIL_KIND, tenantId: group.schoolId,
  });
}

/** Résout les destinataires dans le périmètre de l'établissement, puis envoie uniquement par e-mail. */
export async function sendBusinessMovementAlerts(events = []) {
  const groups = new Map();
  const schoolCache = new Map();
  const staffCache = new Map();
  let owners = null;

  for (const event of events.slice(0, MAX_EVENTS_PER_REQUEST)) {
    const schoolId = validId(event?.schoolId);
    if (!schoolId) continue;
    let school = schoolCache.get(schoolId);
    if (!schoolCache.has(schoolId)) {
      school = schoolInfo(schoolId);
      schoolCache.set(schoolId, school);
    }
    if (!school) continue;
    const schoolName = String(school.name ?? 'votre établissement').slice(0, 120);
    const scope = makeScope();
    mergeScope(scope, event.scope);
    collectScopedIds(event.before, scope);
    collectScopedIds(event.after, scope);
    const entityId = validId(event.entityId);
    resolveEntityScope(event.entity, entityId, schoolId, scope);
    resolveDirectIds(schoolId, scope);

    if (!staffCache.has(schoolId)) {
      staffCache.set(schoolId, all(`SELECT id, name, email, role, staff_role AS staffRole
        FROM users
        WHERE (tenant_id = ? OR id = (SELECT owner_id FROM tenants WHERE id = ?))
          AND platform_role IS NULL AND role IN ('admin','teacher','staff')
          AND status = 'actif' AND email IS NOT NULL AND trim(email) <> ''`, schoolId, schoolId));
    }
    for (const recipient of staffCache.get(schoolId)) {
      if (recipientCanReceive(recipient, event, schoolId, scope)) {
        addRecipientGroup(groups, schoolId, schoolName, recipient, event);
      }
    }

    if (!owners) {
      owners = all(`SELECT id, name, email FROM users
        WHERE platform_role = 'owner' AND status = 'actif' AND email IS NOT NULL AND trim(email) <> ''`);
    }
    if (superAdminMovementAllowed(event)) {
      for (const owner of owners) addRecipientGroup(groups, schoolId, schoolName, owner, event);
    }
  }

  const deliveries = [...groups.values()];
  for (let index = 0; index < deliveries.length; index += 8) {
    await Promise.all(deliveries.slice(index, index + 8).map((group) => sendMovementEmail(group).catch(() => null)));
  }
  return { recipients: deliveries.length, events: events.length };
}

function businessMovementEventsForRequest(req) {
  const auditEvents = movementEventsForRequest(req);
  return auditEvents.slice(0, MAX_EVENTS_PER_REQUEST);
}

/**
 * Runs after the response is written. `writeGuard()` finishes the shared
 * snapshot before `finish` is emitted, so movement alerts cannot precede the
 * durable business mutation. `deferNotification` also keeps serverless work
 * alive and persists its email_outbox writes afterwards.
 */
export function businessMovementMiddleware(req, res, next) {
  const path = requestPath(req);
  req.businessMovementPath = path;
  if (!MUTATING_METHODS.has(String(req.method ?? '').toUpperCase()) || !path.startsWith('/api/')) return next();

  const originalJson = res.json;
  if (typeof originalJson === 'function') {
    res.json = function captureBusinessMovementResponse(body, ...args) {
      const rule = requestRuleFor(req);
      if (rule?.responsePredicate) {
        req.businessMovementResponseChecked = true;
        try { req.businessMovementResponseAllowed = Boolean(rule.responsePredicate(body, req)); }
        catch { req.businessMovementResponseAllowed = false; }
      }
      return originalJson.call(this, body, ...args);
    };
  }

  deferNotification(async () => {
    if (!res.writableFinished || Number(res.statusCode) < 200 || Number(res.statusCode) >= 300) return null;
    const events = businessMovementEventsForRequest(req);
    if (!events.length) return null;
    return sendBusinessMovementAlerts(events);
  }, res);
  next();
}
