/**
 * Messagerie de l'école — notifications des deux côtés.
 *
 * Un fil relie une famille et l'école. Chaque message prévient l'autre partie :
 * - message d'un parent  → direction et enseignants (in-app + e-mail) ;
 * - réponse de l'école  → parents de l'élève (in-app + e-mail + SMS/WhatsApp optionnel).
 *
 * Les envois sont « best-effort » : une panne du fournisseur d'e-mail ne doit
 * jamais empêcher la famille d'écrire à l'école.
 */
import { all, db, get } from './db.js';
import { studentIdentity } from './studentPortal.js';
import { notify, sendSms, sendWhatsApp } from './platform.js';
import { emailTo, notifyStaff, phoneForUser, staffOf } from './notify.js';
import { channelEnabled } from './settings.js';

/** Catégories proposées aux familles (libellé français, identifiant stable). */
export const CATEGORIES = [
  { id: 'support', label: 'Support de l’école', description: 'Problème d’accès, de compte, de plateforme.' },
  { id: 'scolarite', label: 'Scolarité', description: 'Notes, absences, classe, devoirs.' },
  { id: 'securite', label: 'Sécurité', description: 'Sécurité de l’école, incidents, transport.' },
  { id: 'sante', label: 'Santé', description: 'Infirmerie, traitement, allergie.' },
  { id: 'paiement', label: 'Paiement', description: 'Frais scolaires, reçus, échéances.' },
  { id: 'autre', label: 'Autre demande', description: 'Tout autre sujet.' },
];

export const CATEGORY_IDS = CATEGORIES.map((item) => item.id);
export const CATEGORY_LABEL = Object.fromEntries(CATEGORIES.map((item) => [item.id, item.label]));

const firstNameOf = (name = '') => String(name).trim().split(/\s+/)[0] || '';
const snippet = (text = '', size = 140) => {
  const clean = String(text).replace(/\s+/g, ' ').trim();
  return clean.length > size ? `${clean.slice(0, size - 1)}…` : clean;
};

/** Le fil appartient-il à cet utilisateur ? (parent : ses fils ; école : son tenant) */
export function threadVisibleTo(thread, user) {
  if (!thread) return false;
  if (user.role === 'parent') {
    const schoolId = user.schoolId ?? user.tenantId ?? null;
    if (!schoolId || thread.tenant_id !== schoolId || thread.created_by_role === 'student') return false;
    if (!thread.student_id) return thread.created_by === user.id;
    return Boolean(get('SELECT id FROM students WHERE id = ? AND school_id = ? AND guardian_user_id = ?', thread.student_id, schoolId, user.id));
  }
  if (user.role === 'student') {
    const student = studentIdentity(db, user.id);
    // Seuls les fils créés par cet étudiant sont visibles dans son portail.
    // Un fil familial rattaché à sa fiche ne devient pas un message privé étudiant.
    return Boolean(student && thread.tenant_id === student.school_id && thread.student_id === student.id
      && thread.created_by_role === 'student' && thread.created_by === user.id);
  }
  if (!['admin', 'teacher', 'staff'].includes(user.role)) return false;
  return Boolean(user.schoolId ?? user.tenantId) && (thread.tenant_id ?? null) === (user.schoolId ?? user.tenantId ?? null);
}

/** Parents destinataires d'un fil (comptes rattachés à l'élève). */
function parentUsersOf(studentId) {
  if (!studentId) return [];
  return all(`SELECT u.id, u.name, u.email FROM students s
    JOIN users u ON u.id = s.guardian_user_id AND u.role = 'parent' AND u.tenant_id = s.school_id
    WHERE s.id = ?`, studentId);
}

/**
 * Prévient les destinataires d'un nouveau message.
 * @param {object} options thread, message, from ('parent'|'staff'), schoolId
 */
export async function notifyThreadMessage({ thread, message, from, schoolId }) {
  const tenantId = thread.tenant_id ?? schoolId ?? null;
  const title = from === 'student'
    ? `Message d’un étudiant · ${thread.subject}`
    : from === 'parent' ? `Message d’un parent · ${thread.subject}` : `Réponse de l’école · ${thread.subject}`;
  const body = `${message.author_name ?? 'École'} : ${snippet(message.body, 220)}`;
  const sms = from === 'parent'
    ? null
    : `School Net : l'école a répondu à votre message « ${snippet(thread.subject, 40)} ». Consultez votre espace.`;

  if (from === 'parent' || from === 'student') {
    // L'école (direction, enseignants et personnel) doit voir le message tout de suite.
    await notifyStaff({
      schoolId: tenantId, title, body, kind: 'message', link: '/app/messages',
      roles: ['admin', 'teacher', 'staff'],
      excludeUserId: message.author_id ?? null, ctaLabel: 'Ouvrir la messagerie',
    }).catch(() => null);
    return 1;
  }

  const emailAllowed = channelEnabled('message', 'email', tenantId);
  if (from === 'studentDesk') {
    const account = thread.student_id ? get(`SELECT u.id,u.name,u.email,a.login_id FROM student_accounts a
      JOIN users u ON u.id=a.user_id AND u.role='student' AND u.status='actif'
        AND u.tenant_id=a.school_id
      WHERE a.student_id=? AND a.school_id=?`, thread.student_id, tenantId) : null;
    const identity = account ? studentIdentity(db, account.id) : null;
    const student = identity?.id === thread.student_id ? account : null;
    if (student) {
      try { notify({ userId: student.id, tenantId, kind: 'message', title, body, link: '/espace-etudiant?section=messages' }); }
      catch { /* la messagerie reste disponible même si les notifications échouent */ }
      // Un élève scolaire connecté par alias ne dispose pas forcément d'une
      // boîte e-mail : sa notification reste dans son espace, sans tentative
      // d'envoi vers l'adresse technique en .invalid.
      if (emailAllowed && !account.login_id) await emailTo({
        to: student.email, name: student.name, title, body, kind: 'message',
        ctaPath: '/espace-etudiant?section=messages', ctaLabel: 'Lire la réponse',
        footnote: 'Vous recevez ce message dans le cadre de vos échanges avec votre établissement.',
      }).catch(() => null);
    }
    return student ? 1 : 0;
  }
  const smsAllowed = channelEnabled('message', 'sms', tenantId);
  const whatsappAllowed = channelEnabled('message', 'whatsapp', tenantId);
  const parents = parentUsersOf(thread.student_id);
  const notifiedIds = new Set();
  parents.forEach((parent) => {
    notifiedIds.add(parent.id);
    try {
      notify({ userId: parent.id, tenantId, kind: 'message', title, body, link: '/app/messages' });
    } catch { /* la boîte in-app ne doit jamais bloquer la réponse */ }
  });
  if (emailAllowed && parents.length) {
    await Promise.all(parents.map((parent) => emailTo({
      to: parent.email, name: parent.name, title, body, kind: 'message',
      ctaPath: '/app/messages', ctaLabel: 'Répondre à l’école',
      footnote: 'Vous recevez ce message car votre enfant est inscrit dans cet établissement.',
    }).catch(() => null)));
  }
  if ((smsAllowed || whatsappAllowed) && sms && parents.length) {
    const phone = (thread.student_id
      ? get('SELECT guardian_phone AS phone FROM students WHERE id = ?', thread.student_id)?.phone
      : null) || phoneForUser(parents[0]);
    if (phone && smsAllowed) await sendSms({
      tenantId, to: phone, body: sms, recipientType: 'parent', notificationKind: 'message',
    }).catch(() => null);
    if (phone && whatsappAllowed) await sendWhatsApp({
      tenantId, to: phone, body: sms, recipientType: 'parent', notificationKind: 'message',
    }).catch(() => null);
  }
  // Fil créé par un parent sans élève rattaché (ou autre compte auteur) :
  // on répond aussi directement au compte qui a ouvert le fil (in-app, e-mail et SMS).
  if (!thread.student_id && thread.created_by && !notifiedIds.has(thread.created_by)) {
    const author = get('SELECT id, name, email, role, phone, tenant_id AS tenantId FROM users WHERE id = ?', thread.created_by);
    if (author) {
      try {
        notify({ userId: author.id, tenantId, kind: 'message', title, body, link: '/app/messages' });
      } catch { /* non bloquant */ }
      if (emailAllowed) {
        await emailTo({
          to: author.email, name: author.name, title, body, kind: 'message',
          ctaPath: '/app/messages', ctaLabel: 'Répondre à l’école',
          footnote: 'Réponse à votre demande adressée à l’établissement.',
        }).catch(() => null);
      }
      if ((smsAllowed || whatsappAllowed) && sms) {
        const phone = phoneForUser(author);
        if (phone && smsAllowed) await sendSms({
          tenantId, to: phone, body: sms,
          recipientType: author.role === 'parent' ? 'parent' : 'staff',
          notificationKind: author.role === 'parent' ? 'message' : null,
        }).catch(() => null);
        if (phone && whatsappAllowed) await sendWhatsApp({
          tenantId, to: phone, body: sms,
          recipientType: author.role === 'parent' ? 'parent' : 'staff',
          notificationKind: author.role === 'parent' ? 'message' : null,
        }).catch(() => null);
      }
    }
  }
  return parents.length || 1;
}

/** Nombre de fils non lus pour l'utilisateur courant (badge du menu). */
export function unreadThreads(user) {
  if (!user) return 0;
  if (user.role === 'student') {
    const student = studentIdentity(db, user.id);
    if (!student) return 0;
    return get("SELECT COUNT(*) AS c FROM message_threads WHERE tenant_id=? AND student_id=? AND created_by_role='student' AND created_by=? AND status='ouvert' AND parent_unread>0",
      student.school_id, student.id, user.id)?.c ?? 0;
  }
  if (user.role === 'parent') {
    const schoolId = user.schoolId ?? user.tenantId ?? null;
    if (!schoolId) return 0;
    return get(
      `SELECT COUNT(*) AS c FROM message_threads
        WHERE tenant_id = ? AND status = 'ouvert' AND parent_unread > 0
          AND ((student_id IS NULL AND created_by = ?) OR student_id IN (
            SELECT id FROM students WHERE guardian_user_id = ? AND school_id = ?))`,
      schoolId, user.id, user.id, schoolId,
    )?.c ?? 0;
  }
  const schoolId = user.schoolId ?? user.tenantId ?? null;
  if (!schoolId) return 0;
  return get(
    "SELECT COUNT(*) AS c FROM message_threads WHERE tenant_id = ? AND status = 'ouvert' AND staff_unread > 0",
    schoolId,
  )?.c ?? 0;
}

/** Destinataires internes capables de répondre (pour l'affichage côté parent). */
export function schoolDesk(schoolId) {
  return staffOf(schoolId, ['admin', 'staff']).map((user) => ({
    name: user.name, role: user.role,
  }));
}

export { firstNameOf };
