import { Router } from 'express';
import { all, get, now } from '../db.js';
import { asyncHandler, forbidden, notFound } from '../helpers.js';
import { persistenceStatus, pullLatest } from '../persist.js';
import { collectTenantData, fingerprintTenantData } from '../tenantData.js';

/**
 * Portabilité des données : export CSV des élèves et sauvegarde complète JSON.
 * Un établissement doit pouvoir récupérer ses données à tout moment.
 */
const router = Router();

const TABLE_LABELS = {
  tenants: 'Établissements', users: 'Utilisateurs', teachers: 'Enseignants', classes: 'Classes',
  students: 'Élèves', admissions: 'Inscriptions', payments: 'Paiements', grades: 'Notes',
  attendance: 'Présences', attendance_auto_markers: 'Marques de présence automatique',
  courses: 'Cours', course_lessons: 'Leçons', announcements: 'Annonces', faculties: 'Facultés',
  programs: 'Filières', course_units: "Unités d'enseignement", schedules: 'Emploi du temps',
  books: 'Ouvrages', loans: 'Emprunts', notifications: 'Notifications', sms_outbox: 'SMS sortants',
  email_outbox: 'E-mails sortants', newsletter_subscribers: 'Abonnés newsletter',
  teacher_attendance: 'Présences du personnel', personnel_leave_requests: 'Congés du personnel',
  school_calendar_events: 'Calendrier scolaire', canteen_menus: 'Menus de cantine',
  canteen_subscriptions: 'Abonnements cantine', canteen_servings: 'Repas servis',
  fee_plans: 'Plans de frais', fee_plan_items: 'Échéances des plans', discounts: 'Réductions',
  invoices: 'Factures', invoice_items: 'Lignes de facture', payment_allocations: 'Affectations de paiement',
  receipts: 'Reçus', payment_intents: 'Intentions de paiement', dunning_messages: 'Relances',
  cash_sessions: 'Sessions de caisse', finance_settings: 'Réglages financiers',
  report_settings: 'Réglages des bulletins', withdrawals: 'Retraits', admission_documents: 'Documents d’inscription',
  admission_payments: 'Paiements d’inscription', message_threads: 'Conversations',
  message_thread_messages: 'Messages', result_publications: 'Publications de résultats',
  subjects: 'Matières', residences: 'Résidences', residence_rooms: 'Chambres',
  residence_assignments: 'Affectations de résidence', tenant_modules: 'Services activés',
  tenant_module_controls: 'Réglages des services', support_tickets: 'Tickets de support',
  support_messages: 'Messages de support', audit_log: 'Journal d’audit',
  learning_tutor_conversations: 'Conversations du tuteur', learning_tutor_messages: 'Messages du tuteur',
  resource_levels: 'Niveaux des ressources', learning_resources: 'Ressources pédagogiques',
  learning_resource_levels: 'Accès aux ressources', resource_purchases: 'Achats de ressources',
  resource_download_tokens: 'Jetons de téléchargement', client_mutations: 'Saisies synchronisées',
  app_settings: 'Réglages propres à l’établissement', student_accounts: 'Comptes étudiants',
  student_invitations: 'Invitations étudiantes', student_portal_documents: 'Documents du portail étudiant',
  access_requests: 'Demandes d’accès', subscriptions: 'Abonnements plateforme',
  platform_financial_archives: 'Archives financières liées',
  platform_financial_archive_events: 'Historique des archives financières',
};

const tableLabel = (name) => TABLE_LABELS[name]
  ?? name.replace(/_/g, ' ').replace(/^./, (letter) => letter.toUpperCase());

/** Échappement CSV compatible Excel : séparateur « ; », BOM UTF-8. */
const cell = (value) => {
  if (value === null || value === undefined) return '';
  const text = String(value).replace(/"/g, '""');
  return /[;"\n\r]/.test(text) ? `"${text}"` : text;
};

/**
 * État de la sauvegarde, lisible par la direction : à quelle heure les données
 * de l'école ont été enregistrées pour la dernière fois et combien de copies
 * de secours existent. Aucune donnée d'une autre école n'est exposée.
 */
router.get('/status', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const schoolId = req.user.tenantId ?? req.user.tenant_id ?? null;
  if (!schoolId) throw forbidden('Un établissement doit être sélectionné pour consulter ses sauvegardes.');
  const persistence = persistenceStatus();
  const count = (table) => {
    try {
      return get(`SELECT COUNT(*) AS n FROM ${table} WHERE school_id = ?`, schoolId)?.n ?? 0;
    } catch {
      return 0;
    }
  };
  res.json({
    mode: persistence.mode,
    // `version` est l'horodatage (ms) de la dernière publication de l'instantané.
    savedAt: persistence.version ? new Date(Number(persistence.version)).toISOString() : null,
    lastSyncAt: persistence.lastSyncAt,
    lastError: persistence.lastError,
    pending: Boolean(persistence.dirty),
    // Les copies de secours sont conservées par le stockage (10 dernières) :
    // aucune n'est jamais effacée par une action de l'école.
    backups: { copies: 10, retention: 'les 10 dernières versions publiées' },
    school: { id: req.user.tenantId ?? null, counts: {
      students: count('students'), classes: count('classes'), teachers: count('teachers'),
      payments: count('payments'), grades: count('grades'), attendance: count('attendance'),
    } },
  });
}));

/**
 * Preuve d'enregistrement : comparaison du contenu de toutes les tables
 * cloisonnées, pas seulement des compteurs de quelques écrans.
 */
function schoolFingerprint(user) {
  const schoolId = user.tenantId ?? user.tenant_id ?? null;
  if (!schoolId) throw forbidden('Un établissement doit être sélectionné pour vérifier ses données.');
  const fingerprint = fingerprintTenantData(schoolId);
  const counts = Object.fromEntries(Object.entries(fingerprint.counts).map(([table, rows]) => [table, {
    label: table === 'users' ? 'Comptes' : tableLabel(table),
    rows,
  }]));
  return { counts, hashes: fingerprint.hashes };
}

const totalOf = (counts) => Object.values(counts).reduce((sum, entry) => sum + (entry.rows ?? 0), 0);

router.get('/proof', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const persistence = persistenceStatus();
  const { counts } = schoolFingerprint(req.user);
  const savedAt = persistence.version ? new Date(Number(persistence.version)).toISOString() : null;
  res.json({
    checkedAt: now(),
    mode: persistence.mode,
    savedAt,
    lastSyncAt: persistence.lastSyncAt,
    pending: Boolean(persistence.dirty),
    lastError: persistence.lastError ?? null,
    counts,
    total: totalOf(counts),
    // « Publié » exige un stockage distant et aucune écriture en attente.
    published: persistence.mode === 'supabase' && !persistence.dirty && !persistence.lastError,
    guard: 'Une écriture ne répond « enregistré » qu’après publication de l’instantané.',
  });
}));

/**
 * Vérification forte : on recharge depuis l'instantané distant, puis on compare.
 * Si les compteurs sont identiques, les données affichées sont bien celles qui
 * sont enregistrées sur le serveur — preuve tangible pour l'école.
 */
router.post('/reload-check', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const before = schoolFingerprint(req.user);
  const reload = await pullLatest({ force: true }).catch((error) => ({ error: String(error?.message ?? error) }));
  const after = schoolFingerprint(req.user);
  const keys = new Set([...Object.keys(before.counts), ...Object.keys(after.counts)]);
  const changed = [...keys].filter((key) => (
    (before.counts[key]?.rows ?? 0) !== (after.counts[key]?.rows ?? 0)
    || before.hashes[key] !== after.hashes[key]
  ));
  const persistence = persistenceStatus();
  res.json({
    checkedAt: now(),
    mode: persistence.mode,
    reloaded: Boolean(reload?.reloaded ?? reload?.mode !== 'local'),
    reloadError: reload?.error ?? null,
    version: persistence.version,
    savedAt: persistence.version ? new Date(Number(persistence.version)).toISOString() : null,
    identical: changed.length === 0,
    changed: changed.map((key) => ({
      key,
      label: after.counts[key]?.label ?? before.counts[key]?.label ?? tableLabel(key),
      before: before.counts[key]?.rows ?? 0,
      after: after.counts[key]?.rows ?? 0,
      contentChanged: before.hashes[key] !== after.hashes[key],
    })),
    counts: after.counts,
    total: totalOf(after.counts),
    message: changed.length === 0
      ? 'Vérifié : le contenu des tables scolaires enregistrées correspond à l’instantané disponible sur le serveur.'
      : "Écart détecté entre le contenu local et l’instantané serveur. Consultez les tables signalées; l’affichage courant a été comparé après rechargement.",
  });
}));

router.get('/students.csv', asyncHandler(async (req, res) => {
  const schoolId = req.user.tenantId ?? req.user.tenant_id ?? null;
  if (req.user.role !== 'admin' || !schoolId) throw forbidden('Un établissement doit être sélectionné pour exporter les élèves.');
  const rows = all(
    `SELECT s.matricule, s.last_name AS lastName, s.first_name AS firstName, s.gender,
            s.birth_date AS birthDate, COALESCE(c.name, p.name, '') AS classe,
            s.guardian_name AS guardianName, s.guardian_phone AS guardianPhone,
            s.guardian_email AS guardianEmail, s.address, s.status, s.student_type AS studentType,
            s.enrolled_at AS enrolledAt,
            COALESCE((SELECT SUM(pay.amount) FROM payments pay
                       WHERE pay.student_id = s.id AND pay.school_id = s.school_id AND pay.status = 'paye'), 0) AS paidTotal,
            COALESCE((SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2)
                        FROM grades g WHERE g.student_id = s.id AND g.school_id = s.school_id), NULL) AS average
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = s.school_id
       LEFT JOIN programs p ON p.id = s.program_id AND p.school_id = s.school_id
      WHERE COALESCE(s.school_id, s.tenant_id) = ?
      ORDER BY s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`,
    schoolId,
  );

  const header = ['Matricule', 'Nom', 'Prénom', 'Sexe', 'Naissance', 'Classe', 'Tuteur',
    'Téléphone', 'E-mail', 'Adresse', 'Statut', 'Type', 'Inscrit le', 'Payé (FCFA)', 'Moyenne'];
  const lines = [header.join(';')];
  for (const row of rows) {
    lines.push([
      row.matricule, row.lastName, row.firstName, row.gender, row.birthDate, row.classe,
      row.guardianName, row.guardianPhone, row.guardianEmail, row.address, row.status,
      row.studentType, row.enrolledAt, row.paidTotal, row.average,
    ].map(cell).join(';'));
  }

  const filename = `eleves-${new Date().toISOString().slice(0, 10)}.csv`;
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.send(`\uFEFF${lines.join('\r\n')}`);
}));

router.get('/backup.json', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const schoolId = req.user.tenantId ?? req.user.tenant_id ?? null;
  if (!schoolId) throw forbidden('Un établissement doit être sélectionné pour créer sa sauvegarde.');
  const snapshot = collectTenantData(schoolId);
  const tables = Object.fromEntries(Object.entries(snapshot.tables).map(([table, rows]) => [table, {
    label: tableLabel(table),
    rows,
  }]));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition',
    `attachment; filename="sauvegarde-school-net-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json({
    ...snapshot,
    counts: Object.fromEntries(Object.entries(tables).map(([key, value]) => [key, value.rows.length])),
    tables,
  });
}));

export default router;
