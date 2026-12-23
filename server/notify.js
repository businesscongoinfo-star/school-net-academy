/**
 * Centre de notifications de School Net Academy.
 *
 * Une seule règle : **toute action importante prévient les bonnes personnes**,
 * par les trois canaux disponibles — notification dans l'application, e-mail
 * (Resend/SMTP) et SMS (fournisseur configuré).
 *
 * - `notifyStaff`   : direction + enseignants d'une école (in-app, e-mail optionnel)
 * - `notifyTeacher` : fiche enseignant (personne qui n'a pas forcément de compte)
 * - `notifyGuardian`: parents d'un élève (délégué à `notifyGuardian` de platform.js)
 * - `notifyAnnouncement` : diffusion d'une annonce selon son audience
 * - `emailTo`       : e-mail unitaire au gabarit de la plateforme
 *
 * Tous les envois sont « best-effort » : une panne du fournisseur ne doit jamais
 * faire échouer l'action métier (paiement, note, inscription…).
 */
import { waitUntil } from '@vercel/functions';
import { all, get, isDirty } from './db.js';
import { defaultSmsText, notify, notifyGuardian, sendSms, sendWhatsApp } from './platform.js';
import { renderEmail, sendMail } from './mailer.js';
import { flush } from './persist.js';
import { channelEnabled } from './settings.js';
import { staffCanAccess } from './roles.js';
import { publicAppUrl } from './env.js';

const APP_URL = publicAppUrl();
const appLink = (path = '/app') => `${APP_URL}${path}`;
const firstNameOf = (name = '') => String(name).trim().split(/\s+/)[0] || '';

/** Deliver after the durable HTTP write, and keep delivery plus its outbox writes alive. */
export function deferNotification(work, response = null) {
  const responseFinished = response && !response.writableEnded && !response.finished
    ? new Promise((resolve) => {
      response.once('finish', resolve);
      response.once('close', resolve);
    })
    : Promise.resolve();
  const pending = responseFinished
    .then(() => (typeof work === 'function' ? work() : work))
    .catch(() => null)
    .then(async () => {
      // The request's write guard commits before `finish`; notification outbox
      // rows are written afterwards, so publish them before a serverless task ends.
      if (process.env.VERCEL && isDirty()) {
        try { await flush(); } catch { /* the normal persistence retry can recover */ }
      }
    });
  if (process.env.VERCEL) {
    try { waitUntil(pending); return; } catch { /* laisser la tâche finir dans le processus */ }
  }
  void pending;
}

/** Comptes internes d'une école (direction et/ou enseignants). */
export function staffOf(schoolId, roles = ['admin', 'teacher']) {
  if (!schoolId || !roles.length) return [];
  const placeholders = roles.map(() => '?').join(', ');
  return all(
      `SELECT id, name, email, role, phone, status, staff_role AS staffRole FROM users
      WHERE tenant_id = ? AND role IN (${placeholders}) AND deleted_at IS NULL AND email IS NOT NULL`,
    schoolId, ...roles,
  );
}

/** Téléphone d'un compte utilisateur (fiche user, ou téléphone tuteur d'un enfant). */
export function phoneForUser(user) {
  if (!user) return null;
  if (user.phone) return user.phone;
  if (user.role === 'parent') {
    const row = get(
      `SELECT guardian_phone AS phone FROM students
        WHERE (guardian_user_id = ? OR lower(guardian_email) = lower(?))
          AND guardian_phone IS NOT NULL AND trim(guardian_phone) <> ''
        ORDER BY updated_at DESC LIMIT 1`,
      user.id, user.email ?? '',
    );
    return row?.phone ?? null;
  }
  return null;
}

/** Nom de l'établissement (pour les messages). */
function schoolName(schoolId) {
  return get('SELECT name FROM tenants WHERE id = ?', schoolId)?.name ?? 'votre établissement';
}

/** E-mail unitaire au gabarit de la plateforme. */
export async function emailTo({
  to, name = '', title, body = '', ctaPath = null, ctaLabel = 'Ouvrir mon espace',
  secondaryCtaPath = null, secondaryCtaLabel = 'Voir le justificatif',
  footnote = null, kind = 'transactionnel', blocks = [], sensitive = false, tenantId = null, studentId = null,
}) {
  if (!to || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(to))) return null;
  const content = [
    ...blocks,
    ...(body ? [{ text: body }] : []),
  ];
  return sendMail({
    to,
    kind,
    tenantId,
    studentId,
    sensitive,
    subject: title,
    html: renderEmail({
      title,
      preheader: body || title,
      intro: name ? `Bonjour ${firstNameOf(name)},` : '',
      blocks: content,
      cta: ctaPath ? { label: ctaLabel, url: appLink(ctaPath) } : null,
      secondaryCta: secondaryCtaPath ? { label: secondaryCtaLabel, url: appLink(secondaryCtaPath) } : null,
      footnote: footnote ?? 'Message automatique de School Net Academy.',
    }),
  }).catch(() => null);
}

/**
 * Notifie les comptes internes d'une école.
 * @param {object} options schoolId, title, body, kind, link, roles, excludeUserId, email, ctaLabel
 */
export async function notifyStaff({
  schoolId, title, body = '', kind = 'info', link = '/app', roles = ['admin', 'teacher'],
  excludeUserId = null, email = true, ctaLabel = 'Ouvrir mon espace', permissionModule = null,
}) {
  const recipients = staffOf(schoolId, roles).filter((user) => user.status === 'actif' && user.id !== excludeUserId
    && (!permissionModule || ['admin', 'teacher'].includes(user.role)
      || (user.role === 'staff' && staffCanAccess(user.staffRole, permissionModule))));
  recipients.forEach((user) => {
    try {
      notify({ userId: user.id, tenantId: schoolId, kind, title, body, link });
    } catch { /* notification non bloquante */ }
  });
  if (email) {
    // Envoyer à sendMail même sans fournisseur : l'outbox conserve l'e-mail en
    // attente pour reprise dès qu'une intégration est rétablie.
    await Promise.all(recipients.map((user) => emailTo({
      to: user.email, name: user.name, title, body, kind,
      ctaPath: link, ctaLabel, footnote: `${schoolName(schoolId)} · notification automatique.`,
    })));
  }
  return recipients.length;
}

/**
 * Notifie une personne de la fiche enseignant (e-mail + SMS), même sans compte.
 * @param {object} teacher objet issu de la table `teachers` (snake_case accepté)
 */
export async function notifyTeacher(teacher, { title, body, sms = '', kind = 'enseignant', ctaPath = '/app/enseignants' }) {
  if (!teacher) return null;
  const email = teacher.email;
  const phone = teacher.phone ?? teacher.guardian_phone ?? null;
  const name = teacher.first_name
    ? `${teacher.first_name} ${teacher.last_name ?? ''}`.trim()
    : teacher.name ?? '';
  const tasks = [];
  if (email) {
    tasks.push(emailTo({
      to: email, name, title, body, kind, ctaPath, ctaLabel: 'Ouvrir School Net Academy',
      footnote: 'Vous recevez ce message car votre fiche enseignant est enregistrée dans School Net Academy.',
    }));
  }
  if (sms && phone) {
    tasks.push(sendSms({ tenantId: teacher.school_id ?? null, to: phone, body: sms, recipientType: 'staff' }).catch(() => null));
    if (channelEnabled(kind, 'whatsapp', teacher.school_id ?? null)) tasks.push(sendWhatsApp({
      tenantId: teacher.school_id ?? null, to: phone, body: sms, recipientType: 'staff',
    }).catch(() => null));
  }
  await Promise.all(tasks);
  return { email, phone };
}

/** Envoie l'accès provisoire d'un nouvel enseignant sans conserver le secret. */
export async function notifyTeacherCredentials(teacher, { password }) {
  if (!teacher || !password) return { emailStatus: 'echec', smsStatus: 'non_envoye' };
  const email = String(teacher.email ?? '').trim();
  const phone = String(teacher.phone ?? '').trim();
  const name = `${teacher.first_name ?? ''} ${teacher.last_name ?? ''}`.trim();
  const tenantId = teacher.school_id ?? null;
  const tenant = schoolName(tenantId);
  const emailTask = emailTo({
    to: email,
    tenantId,
    name,
    title: `Bienvenue : votre accès enseignant — ${tenant}`,
    kind: 'acces-enseignant',
    sensitive: true,
    ctaPath: '/connexion',
    ctaLabel: 'Se connecter à School Net Academy',
    footnote: 'Ces identifiants sont confidentiels. Changez le mot de passe provisoire dès votre première connexion.',
    blocks: [
      { text: `Votre compte enseignant pour ${tenant} a été créé.` },
      { text: `Identifiant : ${email}` },
      { text: `Mot de passe provisoire : ${password}` },
      { text: 'Le remplacement du mot de passe est obligatoire à la première connexion, avant l’accès au portail.' },
    ],
  }).catch(() => null);
  const smsText = `School Net Academy — accès enseignant. Identifiant : ${email}. `
    + `Mot de passe provisoire : ${password}. Connexion : ${appLink('/connexion')}. `
    + 'Changez-le dès la première connexion.';
  const smsTask = phone
    ? sendSms({ tenantId, to: phone, body: smsText, sensitive: true, recipientType: 'staff' }).catch(() => null)
    : Promise.resolve({ status: 'non_envoye', provider: null });
  const [emailResult, smsResult] = await Promise.all([emailTask, smsTask]);
  const deliveryStatus = (result) => ['envoye', 'simule', 'en_attente', 'bloque_abonnement', 'non_envoye', 'echec']
    .includes(String(result?.status ?? '')) ? result.status : 'echec';
  return { emailStatus: deliveryStatus(emailResult), smsStatus: deliveryStatus(smsResult) };
}

/** E-mail + SMS au tuteur d'un dossier d'admission (pas encore élève). */
export async function notifyApplicant(admission, {
  title, body, sms = '', kind = 'admission',
  ctaPath = admission?.public_token ? `/dossier/${admission.public_token}` : '/ecoles',
  ctaLabel = admission?.public_token ? 'Suivre mon dossier' : 'Voir les établissements',
}) {
  if (!admission) return null;
  const tasks = [];
  let emailIndex = -1;
  const smsIndexes = [];
  if (admission.guardian_email) {
    emailIndex = tasks.length;
    tasks.push(emailTo({
      to: admission.guardian_email, name: admission.guardian_name ?? '', title, body, kind,
      ctaPath, ctaLabel,
      footnote: `Dossier ${admission.reference ?? ''} · ${schoolName(admission.school_id ?? null)}.`,
    }));
  }
  if (sms && admission.guardian_phone) {
    smsIndexes.push(tasks.length);
    tasks.push(sendSms({
      tenantId: admission.school_id ?? null, to: admission.guardian_phone, body: sms,
      recipientType: 'parent', notificationKind: kind,
    }).catch(() => null));
    if (channelEnabled(kind, 'whatsapp', admission.school_id ?? null)) {
      smsIndexes.push(tasks.length);
      tasks.push(sendWhatsApp({
        tenantId: admission.school_id ?? null, to: admission.guardian_phone, body: sms,
        recipientType: 'parent', notificationKind: kind,
      }).catch(() => null));
    }
  }
  const results = await Promise.all(tasks);
  const delivery = (result) => ({
    status: result?.status ?? 'echec',
    provider: result?.provider ?? null,
    error: result?.error ?? null,
  });
  const smsResults = smsIndexes.map((index) => results[index]).filter(Boolean);
  const smsResult = smsResults.find((result) => result.status === 'envoye') ?? smsResults[0] ?? null;
  return {
    reference: admission.reference ?? null,
    emailDelivery: emailIndex >= 0 ? delivery(results[emailIndex]) : null,
    smsDelivery: smsResult ? delivery(smsResult) : null,
  };
}

/** Diffusion d'une annonce à l'audience choisie (in-app, e-mail et SMS parental). */
export async function notifyAnnouncement({ announcement, schoolId, excludeUserId = null }) {
  if (!announcement) return 0;
  const eventKind = announcement.category === 'communique' ? 'communique' : 'annonce';
  const eventLabel = eventKind === 'communique' ? 'Communiqué' : 'Annonce';
  const audience = announcement.audience ?? 'tous';
  const roles = audience === 'parents' ? ['parent']
    : audience === 'enseignants' ? ['teacher']
      : audience === 'eleves' ? ['student']
        : ['admin', 'teacher', 'parent', 'student'];
  const recipients = staffOf(schoolId, roles).filter((user) => user.id !== excludeUserId && user.status === 'actif');
  recipients.forEach((user) => {
    try {
      notify({
        userId: user.id, tenantId: schoolId, kind: eventKind,
        title: announcement.title, body: announcement.body, link: '/app/annonces',
      });
    } catch { /* non bloquant */ }
  });

  const emailAllowed = channelEnabled(eventKind, 'email', schoolId);
  const smsAllowed = channelEnabled(eventKind, 'sms', schoolId);
  const whatsappAllowed = channelEnabled(eventKind, 'whatsapp', schoolId);
  // Les e-mails sont mis en file même si le fournisseur est momentanément
  // indisponible. Les comptes étudiants avec alias interne `.invalid` n'ont
  // pas de boîte réelle; les comptes avec adresse réelle reçoivent l'annonce.
  const targets = recipients.filter((user) => ['parent', 'teacher', 'admin'].includes(user.role)
    || (user.role === 'student' && !String(user.email ?? '').trim().toLowerCase().endsWith('.invalid')));
  for (let index = 0; index < targets.length; index += 8) {
    const batch = targets.slice(index, index + 8);
    await Promise.all(batch.map(async (user) => {
      const tasks = [];
      if (emailAllowed) {
        tasks.push(emailTo({
          to: user.email, name: user.name, kind: eventKind,
          title: `${eventLabel} : ${announcement.title}`,
          body: announcement.body,
          ctaPath: '/app/annonces', ctaLabel: eventKind === 'communique' ? 'Lire le communiqué' : 'Lire l’annonce',
          footnote: `${schoolName(schoolId)} · ${eventLabel.toLowerCase()} publié sur School Net Academy.`,

        }));
      }
      if ((smsAllowed || whatsappAllowed) && user.role === 'parent') {
        const phone = phoneForUser(user);
        if (phone) {
          const text = defaultSmsText(`${eventLabel} : ${announcement.title}`, announcement.body);
          if (smsAllowed) tasks.push(sendSms({
            tenantId: schoolId, to: phone, body: text,
            recipientType: 'parent', notificationKind: eventKind,
          }).catch(() => null));
          if (whatsappAllowed) tasks.push(sendWhatsApp({
            tenantId: schoolId, to: phone, body: text,
            recipientType: 'parent', notificationKind: eventKind,
          }).catch(() => null));
        }
      }
      await Promise.all(tasks);
    }));
  }
  return recipients.length;
}

/**
 * Prévient l'auteur d'un ticket d'assistance (parent ou membre d'école) :
 * notification dans l'application, e-mail et SMS (si un téléphone existe).
 */
export async function notifyTicketCreator(ticket, { title, body = '', sms = '', link = '/app/assistance' }) {
  if (!ticket?.created_by) return null;
  const user = get(
    'SELECT id, name, email, role, phone, tenant_id AS tenantId FROM users WHERE id = ?',
    ticket.created_by,
  );
  if (!user) return null;
  const tenantId = ticket.tenant_id ?? user.tenantId ?? null;
  try {
    notify({ userId: user.id, tenantId, kind: 'support', title, body, link });
  } catch { /* non bloquant */ }

  const tasks = [];
  if (user.email && channelEnabled('support', 'email', tenantId)) {
    tasks.push(emailTo({
      to: user.email, name: user.name, title, body, kind: 'support',
      ctaPath: link, ctaLabel: 'Voir la réponse',
      footnote: `${schoolName(tenantId)} · ticket ${ticket.reference}.`,
    }));
  }
  const phone = phoneForUser(user);
  if (phone) {
    const message = sms || defaultSmsText(title, body);
    if (channelEnabled('support', 'sms', tenantId)) {
      tasks.push(sendSms({
        tenantId, to: phone, body: message,
        recipientType: user.role === 'parent' ? 'parent' : 'staff',
        notificationKind: user.role === 'parent' ? 'support' : null,
      }).catch(() => null));
    }
    if (channelEnabled('support', 'whatsapp', tenantId)) {
      tasks.push(sendWhatsApp({
        tenantId, to: phone, body: message,
        recipientType: user.role === 'parent' ? 'parent' : 'staff',
        notificationKind: user.role === 'parent' ? 'support' : null,
      }).catch(() => null));
    }
  }
  await Promise.all(tasks);
  return user;
}

/**
 * Point d'entrée unique pour « l'école fait quelque chose pour un élève » :
 * le tuteur est prévenu in-app et par e-mail, avec SMS si le canal est activé;
 * le compte d'un étudiant universitaire actif reçoit aussi sa notification.
 *
 * @param {object} options studentId, kind, title, body, sms, link, email
 */
export async function notifyStudent(studentId, {
  kind, title, body = '', sms = '', link = '/app/mes-enfants', email = true,
}) {
  if (!studentId) return null;
  // Les étudiants universitaires actifs reçoivent aussi les notifications qui
  // les concernent directement; les élèves du secondaire restent notifiés via
  // leur famille (includeStudent est ignoré pour studentType !== 'etudiant').
  return notifyGuardian(studentId, {
    kind, title, body: body || title, sms, link, email, includeStudent: true,
  }).catch(() => null);
}

/**
 * Prévient les familles d'une classe (ou d'un niveau) : emploi du temps,
 * cours publié, sortie, réunion… Chaque élève déclenche son propre e-mail,
 * avec le nom de l'élève dans le message.
 */
export async function notifyClassParents({
  schoolId, classId = null, programId = null, level = null,
  kind, title, body = '', link = '/app/mes-enfants', sms = '', limit = 400,
}) {
  const filters = [];
  const params = [];
  if (classId) { filters.push('s.class_id = ?'); params.push(classId); }
  if (programId) { filters.push('s.program_id = ?'); params.push(programId); }
  if (level) { filters.push('c.level = ?'); params.push(level); }
  if (schoolId) { filters.push("COALESCE(s.school_id, s.tenant_id) = ?"); params.push(schoolId); }
  if (!filters.length) return 0;
  const rows = all(
    `SELECT s.id FROM students s LEFT JOIN classes c ON c.id = s.class_id
      WHERE ${filters.join(' AND ')}
        AND (s.status IS NULL OR s.status NOT IN ('parti', 'archive'))
      LIMIT ?`,
    ...params, limit,
  );
  // Par paquets de 8 : un envoi Resend par famille, sans saturer le fournisseur
  // ni dépasser le temps d'exécution de la fonction.
  let sent = 0;
  for (let index = 0; index < rows.length; index += 8) {
    const batch = rows.slice(index, index + 8);
    const results = await Promise.all(batch.map((row) => notifyStudent(row.id, {
      kind, title, body, link, sms,
    })));
    sent += results.filter(Boolean).length;
  }
  return sent;
}

/** Note saisie ou modifiée → tuteur prévenu (in-app + e-mail ; pas de SMS : non urgent). */
export async function notifyGrade({ studentId, subject, score, term, schoolId }) {
  if (!studentId) return null;
  return notifyGuardian(studentId, {
    kind: 'note',
    title: `Nouvelle note en ${subject}`,
    body: `Une note de ${score}/20 a été enregistrée en ${subject} (${term}).`,
    link: '/app/mes-enfants',
    includeStudent: true,
  }).catch(() => null);
}

/**
 * Alertes de pointage destinées uniquement au personnel qui suit l'élève :
 * enseignant titulaire / enseignants présents à l'emploi du temps de sa classe,
 * plus la direction de son établissement. Ne diffuse pas le dossier à tous les
 * enseignants ni aux rôles financiers; les adresses sont dédupliquées.
 */
async function notifyAttendanceStaff({ studentId, title, body, schoolId }) {
  const student = get(`SELECT s.class_id AS classId, s.program_id AS programId,
      COALESCE(s.school_id, s.tenant_id) AS schoolId,
      s.first_name AS firstName, s.last_name AS lastName,
      c.name AS className, t.name AS schoolName
    FROM students s
    LEFT JOIN classes c ON c.id = s.class_id AND c.school_id = COALESCE(s.school_id, s.tenant_id)
    LEFT JOIN tenants t ON t.id = COALESCE(s.school_id, s.tenant_id)
    WHERE s.id = ?`, studentId);
  const tenantId = String(student?.schoolId ?? '').trim();
  if (!student || !tenantId || (schoolId && tenantId !== String(schoolId))) return { users: 0, emails: 0 };

  const assignedTeachers = all(`
    SELECT DISTINCT t.id, t.first_name AS firstName, t.last_name AS lastName,
           t.email AS teacherEmail, t.user_id AS userId,
           u.email AS accountEmail, u.name AS accountName, u.role AS accountRole,
           u.staff_role AS staffRole, u.status AS accountStatus
      FROM teachers t
      LEFT JOIN users u ON u.id = t.user_id AND u.tenant_id = t.school_id AND u.deleted_at IS NULL
     WHERE t.school_id = ? AND t.status = 'actif'
       AND (
         (? IS NOT NULL AND (
           t.id = (SELECT c.teacher_id FROM classes c WHERE c.id = ? AND c.school_id = ?)
           OR EXISTS (SELECT 1 FROM schedules sc WHERE sc.school_id = ? AND sc.class_id = ? AND sc.teacher_id = t.id)
         ))
         OR (? IS NOT NULL AND EXISTS (
           SELECT 1 FROM schedules sp WHERE sp.school_id = ? AND sp.program_id = ? AND sp.teacher_id = t.id
         ))
       )
     ORDER BY t.id`,
  tenantId, student.classId, student.classId, tenantId, tenantId, student.classId,
  student.programId, tenantId, student.programId);
  const direction = all(`SELECT id, name, email FROM users
      WHERE tenant_id = ? AND role = 'admin' AND status = 'actif' AND deleted_at IS NULL`, tenantId);

  const inAppRecipients = new Map();
  const emails = new Map();
  const addEmail = (value, name) => {
    const address = String(value ?? '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) || address.toLowerCase().endsWith('.invalid')) return;
    const key = address.toLowerCase();
    if (!emails.has(key)) emails.set(key, { address, name: String(name ?? '').trim() });
  };
  const staffBody = `${student.firstName} ${student.lastName}${student.className ? ` · ${student.className}` : ''} — ${body}`;

  for (const teacher of assignedTeachers) {
    const accountRole = String(teacher.accountRole ?? '');
    const hasAttendanceRole = accountRole === 'admin'
      || (accountRole === 'teacher' && (!teacher.staffRole || staffCanAccess(teacher.staffRole, 'attendance')))
      || (accountRole === 'staff' && staffCanAccess(teacher.staffRole, 'attendance'));
    const accountAllowed = teacher.accountStatus === 'actif' && hasAttendanceRole;
    // A linked finance/support account is not an attendance recipient just
    // because an old teacher profile still points at it.
    if (accountRole && !accountAllowed) continue;
    if (accountAllowed && teacher.userId) inAppRecipients.set(teacher.userId, teacher.accountRole);
    addEmail(accountAllowed ? teacher.accountEmail || teacher.teacherEmail : teacher.teacherEmail,
      teacher.accountName || `${teacher.firstName} ${teacher.lastName}`);
  }
  for (const user of direction) {
    inAppRecipients.set(user.id, 'admin');
    addEmail(user.email, user.name);
  }

  inAppRecipients.forEach((_role, userId) => {
    try {
      notify({ userId, tenantId, studentId, kind: 'presence', title, body: staffBody, link: '/app/presences' });
    } catch { /* une alerte interne ne doit jamais bloquer l'action métier */ }
  });
  await Promise.all([...emails.values()].map((recipient) => emailTo({
    to: recipient.address, name: recipient.name, title: `${title} — ${student.firstName} ${student.lastName}`,
    body: staffBody, kind: 'presence', tenantId, studentId, ctaPath: '/app/presences',
    footnote: `${student.schoolName ?? schoolName(tenantId)} · alerte réservée au personnel concerné.`,
  })));
  return { users: inAppRecipients.size, emails: emails.size };
}

/** Tout changement de pointage → e-mail au personnel concerné et e-mail/SMS à la famille, avec copie au compte étudiant universitaire actif. */
export async function notifyAttendance({
  studentId, status, date, session, schoolId, includeStudent = true, localTime = null, source = null,
}) {
  if (!studentId) return null;
  const labels = {
    present: 'présent(e)', absent: 'absent(e)', retard: 'en retard', excuse: 'excusé(e)',
    supprime: 'supprimé',
  };
  const label = labels[status] ?? status;
  const student = get('SELECT first_name AS firstName,last_name AS lastName FROM students WHERE id=?', studentId);
  const studentName = `${student?.firstName ?? ''} ${student?.lastName ?? ''}`.trim();
  const time = localTime ? ` à ${localTime}` : '';
  const origin = source ? ` (pointage ${source})` : '';
  const title = status === 'supprime' ? 'Pointage supprimé' : `Présence : ${label}`;
  const body = status === 'supprime'
    ? `Le pointage du ${date} (${session}) a été supprimé par l’établissement${time}${origin}.`
    : `Le pointage de l’élève est « ${label} » le ${date} (${session})${time}${origin}. `
      + 'Contactez l’établissement si ce statut doit être corrigé.';
  const sms = defaultSmsText(title, `${studentName ? `${studentName} · ` : ''}${date} (${session})${time}${origin}`);
  const superAdminAlert = import('./superadmin-alerts.js')
    .then(({ alertAttendanceSuperAdmins }) => alertAttendanceSuperAdmins({
      tenantId: schoolId, studentId, studentName, title, body,
    }))
    .catch(() => null);
  const [family] = await Promise.all([
    notifyGuardian(studentId, {
      kind: 'presence', title, body, sms,
      link: '/app/mes-enfants', email: true,
      includeStudent, studentAccountOnly: includeStudent,
      // Le pointage impose l'e-mail/SMS même si l'école les désactive; WhatsApp
      // reste facultatif. Les contrôles plateforme (abonnement/passerelle) restent actifs.
      channels: ['email', 'sms', ...(channelEnabled('presence', 'whatsapp', schoolId) ? ['whatsapp'] : [])],
    }).catch(() => null),
    notifyAttendanceStaff({ studentId, title, body, schoolId }).catch(() => null),
    superAdminAlert,
  ]);
  return family;
}

/** Cours publié → enseignant responsable prévenu. */
export async function notifyCoursePublished({ course, teacher, schoolId, excludeUserId = null }) {
  if (!course) return 0;
  const body = `Le cours « ${course.title} » (${course.subject}, ${course.level}) est désormais visible des apprenants.`;
  await notifyStaff({
    schoolId, roles: ['admin'], title: 'Cours publié', body,
    kind: 'cours', link: '/app/cours', excludeUserId, email: false,
  });
  if (teacher) {
    await notifyTeacher(teacher, {
      title: `Cours publié : ${course.title}`,
      body,
      sms: `School Net : le cours "${course.title}" est publie.`,
      kind: 'cours',
    });
    const account = teacher.email
      ? get("SELECT id FROM users WHERE lower(email) = lower(?) AND role IN ('teacher','admin')", teacher.email)
      : null;
    if (account) {
      try {
        notify({
          userId: account.id, tenantId: schoolId, kind: 'cours', title: `Cours publié : ${course.title}`,
          body, link: '/app/cours',
        });
      } catch { /* non bloquant */ }
    }
  }
  const recipients = staffOf(schoolId, ['teacher']).filter((user) => user.id !== excludeUserId);
  recipients.forEach((user) => {
    try {
      notify({
        userId: user.id, tenantId: schoolId, kind: 'cours',
        title: `Nouveau cours publié : ${course.title}`, body, link: '/app/cours',
      });
    } catch { /* non bloquant */ }
  });
  return recipients.length;
}
