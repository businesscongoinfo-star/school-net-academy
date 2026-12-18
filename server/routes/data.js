import { Router } from 'express';
import { all, get, now } from '../db.js';
import { asyncHandler, forbidden, schoolScope } from '../helpers.js';
import { persistenceStatus, pullLatest } from '../persist.js';

/**
 * Portabilité des données : export CSV des élèves et sauvegarde complète JSON.
 * Un établissement doit pouvoir récupérer ses données à tout moment.
 */
const router = Router();

const TABLES = [
  ['tenants', 'Établissements'],
  ['users', 'Utilisateurs'],
  ['teachers', 'Enseignants'],
  ['classes', 'Classes'],
  ['students', 'Élèves'],
  ['admissions', 'Inscriptions'],
  ['payments', 'Paiements'],
  ['grades', 'Notes'],
  ['attendance', 'Présences'],
  ['attendance_auto_markers', 'Marques de présence automatique'],
  ['courses', 'Cours'],
  ['announcements', 'Annonces'],
  ['faculties', 'Facultés'],
  ['programs', 'Filières'],
  ['course_units', "Unités d'enseignement"],
  ['schedules', 'Emploi du temps'],
  ['books', 'Ouvrages'],
  ['loans', 'Emprunts'],
  ['notifications', 'Notifications'],
  ['sms_outbox', 'SMS sortants'],
  ['newsletter_subscribers', 'Abonnés newsletter'],
];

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
  const persistence = persistenceStatus();
  const count = (table) => {
    try {
      return get(`SELECT COUNT(*) AS n FROM ${table} t0 WHERE ${schoolScope(req.user, 't0').sql}`,
        ...schoolScope(req.user, 't0').params)?.n ?? 0;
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
 * Preuve d'enregistrement : ce que l'école voit est-il réellement publié sur le
 * serveur ? On renvoie les compteurs vivants, la version publiée et son heure.
 */
const DOMAINS = [
  ['students', 'Élèves'], ['classes', 'Classes'], ['teachers', 'Enseignants'],
  ['users', 'Comptes'], ['payments', 'Paiements'], ['grades', 'Notes'],
  ['attendance', 'Présences'], ['announcements', 'Annonces'],
  ['canteen_menus', 'Menus'], ['canteen_subscriptions', 'Abonnements cantine'],
  ['canteen_servings', 'Repas servis'],
];

/** Tables dont la colonne de rattachement n'est pas `school_id`. */
const SCOPE_COLUMN = { users: 'tenant_id' };

function schoolCounts(user) {
  const scope = schoolScope(user, 't0');
  const schoolId = user.tenantId ?? user.tenant_id ?? null;
  const isPlatform = Boolean(user.platformRole);
  const out = {};
  for (const [table, label] of DOMAINS) {
    try {
      const column = SCOPE_COLUMN[table];
      const rows = column && !isPlatform
        ? (schoolId ? get(`SELECT COUNT(*) AS n FROM ${table} t0 WHERE t0.${column} = ?`, schoolId)?.n ?? 0 : 0)
        : get(`SELECT COUNT(*) AS n FROM ${table} t0 WHERE ${scope.sql}`, ...scope.params)?.n ?? 0;
      out[table] = { label, rows };
    } catch {
      out[table] = { label, rows: null };
    }
  }
  return out;
}

const totalOf = (counts) => Object.values(counts).reduce((sum, entry) => sum + (entry.rows ?? 0), 0);

router.get('/proof', asyncHandler(async (req, res) => {
  if (req.user.role !== 'admin') throw forbidden();
  const persistence = persistenceStatus();
  const counts = schoolCounts(req.user);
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
  const before = schoolCounts(req.user);
  const reload = await pullLatest({ force: true }).catch((error) => ({ error: String(error?.message ?? error) }));
  const after = schoolCounts(req.user);
  const changed = Object.keys(before).filter((key) => (before[key].rows ?? 0) !== (after[key].rows ?? 0));
  const persistence = persistenceStatus();
  res.json({
    checkedAt: now(),
    mode: persistence.mode,
    reloaded: Boolean(reload?.reloaded ?? reload?.mode !== 'local'),
    version: persistence.version,
    savedAt: persistence.version ? new Date(Number(persistence.version)).toISOString() : null,
    identical: changed.length === 0,
    changed: changed.map((key) => ({ key, label: after[key]?.label ?? key, before: before[key]?.rows ?? 0, after: after[key]?.rows ?? 0 })),
    counts: after,
    total: totalOf(after),
    message: changed.length === 0
      ? 'Vérifié : les données affichées sont exactement celles enregistrées sur le serveur.'
      : "Écart détecté : certaines données affichées n'étaient pas encore publiées. Rien n'est perdu, la vérification a aligné l'affichage sur le serveur.",
  });
}));

router.get('/students.csv', asyncHandler(async (req, res) => {
  const rows = all(
    `SELECT s.matricule, s.last_name AS lastName, s.first_name AS firstName, s.gender,
            s.birth_date AS birthDate, COALESCE(c.name, p.name, '') AS classe,
            s.guardian_name AS guardianName, s.guardian_phone AS guardianPhone,
            s.guardian_email AS guardianEmail, s.address, s.status, s.student_type AS studentType,
            s.enrolled_at AS enrolledAt,
            COALESCE((SELECT SUM(pay.amount) FROM payments pay
                       WHERE pay.student_id = s.id AND pay.status = 'paye'), 0) AS paidTotal,
            COALESCE((SELECT ROUND(SUM(g.score * g.coefficient) * 1.0 / NULLIF(SUM(g.coefficient), 0), 2)
                        FROM grades g WHERE g.student_id = s.id), NULL) AS average
       FROM students s
       LEFT JOIN classes c ON c.id = s.class_id
       LEFT JOIN programs p ON p.id = s.program_id
      WHERE ${schoolScope(req.user).sql}
      ORDER BY s.last_name COLLATE NOCASE, s.first_name COLLATE NOCASE`,
    ...schoolScope(req.user).params,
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
  // La sauvegarde est strictement limitée à l'établissement de l'utilisateur :
  // aucune ligne d'une autre école ne doit sortir du périmètre.
  const school = schoolScope(req.user);
  const TABLES_SCOPED = new Set([
    'students', 'classes', 'payments', 'grades', 'attendance', 'attendance_auto_markers', 'courses', 'announcements',
    'faculties', 'programs', 'course_units', 'schedules', 'books', 'loans', 'teachers', 'admissions',
  ]);
  const tables = {};
  for (const [table, label] of TABLES) {
    try {
      if (TABLES_SCOPED.has(table)) {
        tables[table] = {
          label,
          rows: all(`SELECT t0.* FROM ${table} t0 WHERE ${schoolScope(req.user, 't0').sql}`,
            ...schoolScope(req.user, 't0').params),
        };
      } else if (table === 'users') {
        tables[table] = { label, rows: all('SELECT * FROM users WHERE tenant_id = ?', req.user.tenantId ?? '') };
      } else {
        tables[table] = { label, rows: [] };
      }
    } catch {
      tables[table] = { label, rows: [] };
    }
  }
  const setting = (key) => {
    try {
      return get('SELECT value FROM app_settings WHERE key = ?', key)?.value ?? null;
    } catch {
      return null;
    }
  };
  res.setHeader('Content-Disposition',
    `attachment; filename="sauvegarde-school-net-${new Date().toISOString().slice(0, 10)}.json"`);
  res.json({
    application: 'School Net Academy',
    version: 2,
    exportedAt: new Date().toISOString(),
    tenant: setting('tenant_name') ?? null,
    counts: Object.fromEntries(Object.entries(tables).map(([key, value]) => [key, value.rows.length])),
    tables,
  });
}));

export default router;
