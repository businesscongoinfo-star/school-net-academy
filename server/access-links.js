import crypto from 'node:crypto';
import { now, run } from './db.js';
import { publicAppUrl } from './env.js';
import { renderEmail, sendMail } from './mailer.js';
import { sendSms } from './platform.js';

export const ACCESS_LINK_TTL_MS = 72 * 60 * 60 * 1000;

/** Crée un lien aléatoire à usage unique et révoque les liens encore actifs. */
export function issueAccessLink({ userId, tenantId = null, createdBy = null, kind = 'acces' }) {
  const token = crypto.randomBytes(32).toString('hex');
  const createdAt = now();
  const expiresAt = new Date(Date.now() + ACCESS_LINK_TTL_MS).toISOString();
  run('UPDATE access_links SET used_at = ? WHERE user_id = ? AND used_at IS NULL', createdAt, userId);
  run(`INSERT INTO access_links (token, user_id, tenant_id, created_by, kind, expires_at, used_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?)`,
  token, userId, tenantId, createdBy, kind, expiresAt, createdAt);
  return {
    url: `${publicAppUrl()}/invitation?token=${token}`,
    expiresAt,
  };
}

function deliveryResult(result, fallback = 'echec') {
  return {
    status: ['envoye', 'en_attente', 'echec', 'simule', 'bloque_abonnement', 'non_envoye'].includes(String(result?.status ?? ''))
      ? result.status : fallback,
    provider: result?.provider ?? null,
    error: result?.error ?? null,
  };
}

/** Envoie le lien choisi par la personne, jamais un mot de passe provisoire. */
export async function deliverAccessLink({
  accessLink, toEmail = null, toPhone = null, tenantId = null, studentId = null,
  name = '', schoolName = 'votre établissement', roleLabel = 'votre espace',
  loginIdentifier = null, recipientType = 'other', kind = 'acces-lien',
}) {
  const email = String(toEmail ?? '').trim().toLowerCase();
  const phone = String(toPhone ?? '').trim();
  const accountLine = loginIdentifier ? `Identifiant : ${loginIdentifier}.` : null;
  const emailTask = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
    ? sendMail({
      to: email,
      kind,
      tenantId,
      studentId,
      sensitive: true,
      subject: `Votre accès School Net Academy — ${schoolName}`,
      text: [
        `Bonjour ${String(name).trim().split(/\s+/)[0] || ''},`,
        `Votre accès ${roleLabel} à ${schoolName} est prêt.`,
        accountLine,
        `Lien personnel (choix du mot de passe) — ${accessLink.url}`,
        'Le lien expire dans 72 heures et ne peut être utilisé qu’une seule fois.',
      ].filter(Boolean).join('\n'),
      html: renderEmail({
        title: 'Choisissez votre mot de passe',
        preheader: `Lien d’accès sécurisé à ${schoolName}`,
        intro: `Bonjour ${String(name).trim().split(/\s+/)[0] || 'bonjour'},`,
        blocks: [
          { text: `Votre accès ${roleLabel} à ${schoolName} est prêt.` },
          ...(accountLine ? [{ text: accountLine }] : []),
          { text: 'Ouvrez le lien personnel ci-dessous pour définir le mot de passe que vous seul connaîtrez.' },
        ],
        cta: { label: 'Choisir mon mot de passe', url: accessLink.url, fallbackUrl: accessLink.url },
        secondaryCta: { label: 'Page de connexion', url: `${publicAppUrl()}/connexion` },
        footnote: 'Ce lien personnel expire dans 72 heures et ne peut être utilisé qu’une seule fois. Si vous ne l’avez pas demandé, ignorez ce message.',
      }),
    }).then(deliveryResult).catch((error) => ({
      status: 'echec', provider: null, error: String(error?.message ?? error).slice(0, 300),
    }))
    : Promise.resolve({ status: 'non_envoye', provider: null, error: 'Aucune adresse e-mail de destination valide.' });

  const smsTask = phone
    ? sendSms({
      tenantId,
      to: phone,
      recipientType,
      notificationKind: 'access_link',
      sensitive: true,
      body: [
        `School Net Academy — lien d’accès ${roleLabel} à ${schoolName}.`,
        loginIdentifier ? `Identifiant : ${loginIdentifier}.` : null,
        `Choisissez votre mot de passe (lien unique, valable 72 h) : ${accessLink.url}`,
        `Page de connexion : ${publicAppUrl()}/connexion`,
      ].filter(Boolean).join('\n'),
    }).then(deliveryResult).catch((error) => ({
      status: 'echec', provider: null, error: String(error?.message ?? error).slice(0, 300),
    }))
    : Promise.resolve({ status: 'non_envoye', provider: null, error: 'Aucun numéro de téléphone de destination.' });

  const [emailDelivery, smsDelivery] = await Promise.all([emailTask, smsTask]);
  return { emailDelivery, smsDelivery };
}
