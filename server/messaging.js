/**
 * Messagerie de l'école — notifications des deux côtés.
 *
 * Un fil relie une famille et l'école. Chaque message prévient l'autre partie :
 * - message d'un parent  → direction et enseignants (in-app + e-mail) ;
 * - réponse de l'école  → parents de l'élève (in-app + e-mail + SMS).
 *
 * Les envois sont « best-effort » : une panne du fournisseur d'e-mail ne doit
 * jamais empêcher la famille d'écrire à l'école.
 */
import { all, get } from './db.js';
import { notify, sendSms } from './platform.js';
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
    if (thread.created_by === user.id) return true;
    const student = thread.student_id
      ? get('SELECT guardian_user_id AS guardianUserId, guardian_email AS guardianEmail, guardian_phone AS guardianPhone FROM students WHERE id = ?', thread.student_id)
      : null;
    if (!student) return false;
    if (student.guardianUserId === user.id) return true;
    return Boolean(student.guardianEmail && user.email
      && student.guardianEmail.toLowerCase() === String(user.email).toLowerCase());
  }
  return (thread.tenant_id ?? null) === (user.schoolId ?? user.tenantId ?? null);
}

/** Parents destinataires d'un fil (comptes rattachés à l'élève). */
function parentUsersOf(studentId) {
  if (!studentId) return [];
  const student = get('SELECT guardian_user_id AS guardianUserId, guardian_email AS guardianEmail FROM students WHERE id = ?', studentId);
  if (!student) return [];
  const ids = new Set();
  if (student.guardianUserId) ids.add(student.guardianUserId);
  if (student.guardianEmail) {
    all("SELECT id FROM users WHERE role = 'parent' AND lower(email) = lower(?)", student.guardianEmail)
      .forEach((row) => ids.add(row.id));
  }
  return [...ids].map((id) => get('SELECT id, name, email FROM users WHERE id = ?', id)).filter(Boolean);
}

/**
 * Prévient les destinataires d'un nouveau message.
 * @param {object} options thread, message, from ('parent'|'staff'), schoolId
 */
export async function notifyThreadMessage({ thread, message, from, schoolId }) {
  const tenantId = thread.tenant_id ?? schoolId ?? null;
  const title = from === 'parent'
    ? `Message d’un parent · ${thread.subject}`
    : `Réponse de l’école · ${thread.subject}`;
  const body = `${message.author_name ?? 'École'} : ${snippet(message.body, 220)}`;
  const sms = from === 'parent'
    ? null
    : `School Net : l'école a répondu à votre message « ${snippet(thread.subject, 40)} ». Consultez votre espace.`;

  if (from === 'parent') {
    // L'école (direction, enseignants et personnel) doit voir le message tout de suite.
    await notifyStaff({
      schoolId: tenantId, title, body, kind: 'message', link: '/app/messages',
      roles: ['admin', 'teacher', 'staff'],
      excludeUserId: message.author_id ?? null, ctaLabel: 'Ouvrir la messagerie',
    }).catch(() => null);
    return 1;
  }

  const emailAllowed = channelEnabled('message', 'email');
  const smsAllowed = channelEnabled('message', 'sms');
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
  if (smsAllowed && sms && parents.length) {
    const phone = (thread.student_id
      ? get('SELECT guardian_phone AS phone FROM students WHERE id = ?', thread.student_id)?.phone
      : null) || phoneForUser(parents[0]);
    if (phone) await sendSms({ tenantId, to: phone, body: sms }).catch(() => null);
  }
  // Fil créé par un parent sans élève rattaché (ou autre compte auteur) :
  // on répond aussi directement au compte qui a ouvert le fil (in-app, e-mail et SMS).
  if (thread.created_by && !notifiedIds.has(thread.created_by)) {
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
      if (smsAllowed && sms) {
        const phone = phoneForUser(author);
        if (phone) await sendSms({ tenantId, to: phone, body: sms }).catch(() => null);
      }
    }
  }
  return parents.length || 1;
}

/** Nombre de fils non lus pour l'utilisateur courant (badge du menu). */
export function unreadThreads(user) {
  if (!user) return 0;
  if (user.role === 'parent') {
    return get(
      `SELECT COUNT(*) AS c FROM message_threads
        WHERE status = 'ouvert' AND parent_unread > 0
          AND (created_by = ? OR student_id IN (
            SELECT id FROM students WHERE guardian_user_id = ? OR lower(guardian_email) = lower(?)))`,
      user.id, user.id, user.email ?? '',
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
