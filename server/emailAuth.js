import crypto from 'node:crypto';
import { get, run, now, uid } from './db.js';
import { createEmailCodeTicket, readEmailCodeTicket, authFingerprint } from './auth.js';
import { HttpError } from './helpers.js';
import { renderEmail, sendMail } from './mailer.js';

export const EMAIL_CODE_TTL_MS = 10 * 60 * 1000;
const MAX_CODE_ATTEMPTS = 5;
const SEND_WINDOW_MS = 15 * 60 * 1000;
const MAX_USER_SENDS = 5;
const IP_SEND_WINDOW_MS = 60 * 60 * 1000;
const MAX_IP_SENDS = 20;
const RESEND_DELAY_MS = 30 * 1000;
const PURPOSES = new Set(['login', 'withdrawal', 'closure', 'impersonation', 'payroll']);
const EMAIL_LOGIN_COOKIE = 'sna_email_login';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function emailLoginCookie(ticket) {
  return `${EMAIL_LOGIN_COOKIE}=${encodeURIComponent(ticket)}; Path=/api/auth/email-code; HttpOnly; SameSite=Lax; Max-Age=600${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
}

export function clearEmailLoginCookie() {
  return `${EMAIL_LOGIN_COOKIE}=; Path=/api/auth/email-code; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
}

function deliverableEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  if (!emailPattern.test(email) || email.length > 160 || email.endsWith('.invalid')) return null;
  return email;
}

/**
 * Les identifiants des élèves gérés par leur parent sont des alias internes
 * `@students.schoolnet.invalid`, sans boîte de réception. Pour ces seuls
 * comptes, on envoie le code à l'adresse propre de l'élève si elle est
 * renseignée, sinon à l'adresse du parent relié explicitement à sa fiche.
 */
export function emailDeliveryTarget(user) {
  if (user?.role === 'student') {
    try {
      const account = get(`SELECT s.id AS student_id, s.student_email,
          guardian.email AS guardian_account_email, s.guardian_email
        FROM student_accounts a
        JOIN students s ON s.id = a.student_id AND s.school_id = a.school_id
        LEFT JOIN users guardian ON guardian.id = s.guardian_user_id AND guardian.role = 'parent'
        WHERE a.user_id = ? LIMIT 1`, user.id);
      if (account) {
        const email = deliverableEmail(account.student_email)
          || deliverableEmail(account.guardian_account_email)
          || deliverableEmail(account.guardian_email);
        if (email) return { email, studentId: account.student_id };
      }
    } catch { /* ancien schéma : essayer l'adresse du compte */ }
  }
  const email = deliverableEmail(user?.email);
  return email ? { email, studentId: null } : null;
}

export function maskEmail(value) {
  const email = deliverableEmail(value);
  if (!email) return null;
  const [local, domain] = email.split('@');
  const parts = domain.split('.');
  const localHint = `${local.slice(0, 1)}${local.length > 1 ? '•••' : ''}`;
  const domainHint = `${parts[0].slice(0, 1)}•••${parts.length > 1 ? `.${parts.at(-1)}` : ''}`;
  return `${localHint}@${domainHint}`;
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value ?? null);
}

function contextDigest(purpose, context) {
  return authFingerprint(`email-code-context:${purpose}:${stableJson(context ?? null)}`);
}

function recipientDigest(email) {
  return authFingerprint(`email-code-recipient:${email}`);
}

function sendLimitKey(scope, value, purpose) {
  return authFingerprint(`email-code-send:${scope}:${value}:${purpose}`);
}

function limitRecord(key, max, windowMs) {
  const timestamp = Date.now();
  const stored = get('SELECT count, since FROM auth_attempt_limits WHERE key = ?', key);
  const record = stored && timestamp - Number(stored.since) < windowMs
    ? stored : { count: 0, since: timestamp };
  if (Number(record.count) >= max) {
    throw new HttpError(429, 'Trop de demandes de code. Attendez quelques minutes avant de réessayer.');
  }
  run(`INSERT INTO auth_attempt_limits (key, count, since) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET count = excluded.count, since = excluded.since`,
  key, Number(record.count) + 1, record.since);
}

function checkSendLimits({ userId, purpose, req }) {
  // Un renvoi trop rapide ne doit pas consommer les quotas de l’utilisateur ou
  // de son IP : seule une demande effectivement autorisée est comptabilisée.
  const pending = get(`SELECT created_at FROM email_code_challenges
    WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL
    ORDER BY created_at DESC LIMIT 1`, userId, purpose);
  const sentAt = pending ? Date.parse(pending.created_at) : NaN;
  if (Number.isFinite(sentAt) && Date.now() - sentAt < RESEND_DELAY_MS) {
    throw new HttpError(429, 'Un code vient déjà d’être envoyé. Attendez 30 secondes avant de le redemander.');
  }

  limitRecord(sendLimitKey('user', userId, purpose), MAX_USER_SENDS, SEND_WINDOW_MS);
  // `req.ip` est fiable derrière le proxy (trust proxy configuré) et non forgeable
  // par l'appelant, contrairement à la première entrée de `x-forwarded-for`.
  const ip = String(req?.ip || req?.socket?.remoteAddress || 'unknown').slice(0, 80);
  limitRecord(sendLimitKey('ip', ip, purpose), MAX_IP_SENDS, IP_SEND_WINDOW_MS);
}

export async function sendEmailCode({ req, user, purpose, tenantId = null, context = null }) {
  if (!PURPOSES.has(purpose)) throw new Error(`Usage de code inconnu : ${purpose}`);
  const target = emailDeliveryTarget(user);
  if (!target) {
    const message = user?.role === 'student'
      ? 'Aucune adresse e-mail joignable n’est associée à ce compte élève. Demandez à votre parent ou à votre établissement de vérifier l’adresse e-mail.'
      : 'Aucune adresse e-mail valide n’est associée à ce compte. Contactez le support avant de vous connecter.';
    throw new HttpError(503, message);
  }

  checkSendLimits({ userId: user.id, purpose, req });
  const id = uid('emc');
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const createdAt = now();
  const expiresAt = new Date(Date.now() + EMAIL_CODE_TTL_MS).toISOString();
  const codeHash = authFingerprint(`email-code:${id}:${purpose}:${code}`);
  const contextHash = contextDigest(purpose, context);

  // Une nouvelle demande révoque le code précédent avant tout nouvel envoi.
  run(`UPDATE email_code_challenges SET consumed_at = ?
    WHERE user_id = ? AND purpose = ? AND consumed_at IS NULL`, createdAt, user.id, purpose);
  run(`INSERT INTO email_code_challenges
      (id, user_id, purpose, tenant_id, recipient_hash, context_hash, code_hash, attempts, created_at, expires_at, consumed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, NULL)`,
  id, user.id, purpose, tenantId, recipientDigest(target.email), contextHash, codeHash, createdAt, expiresAt);

  const subject = purpose === 'login' ? 'Votre code de connexion — School Net Academy'
    : purpose === 'withdrawal' ? 'Confirmez votre demande de retrait — School Net Academy'
      : purpose === 'closure' ? 'Confirmez votre demande de résiliation — School Net Academy'
        : purpose === 'payroll' ? 'Confirmez le lot de paie — School Net Academy'
          : 'Confirmez l’accès de support — School Net Academy';
  const action = purpose === 'login' ? 'votre connexion'
    : purpose === 'withdrawal' ? 'la demande de retrait d’argent'
      : purpose === 'closure' ? 'la demande de résiliation ou de fermeture de l’établissement'
        : purpose === 'payroll' ? 'la validation du lot de paie et, pour Mobile Money, les virements affichés'
          : 'l’autorisation d’accès de support à l’établissement';
  const html = renderEmail({
    title: 'Code de sécurité',
    preheader: `Code à usage unique pour ${action}`,
    intro: 'Voici le code à usage unique demandé :',
    blocks: [
      { html: `<p style="margin:0 0 18px;color:#0f766e;font-size:32px;font-weight:700;letter-spacing:0.18em;line-height:1.4">${code}</p>` },
      { text: `Ce code expire dans 10 minutes et ne peut être utilisé qu'une seule fois. Il confirme ${action}.` },
    ],
    footnote: 'Ne communiquez jamais ce code. Si vous n’êtes pas à l’origine de cette demande, ignorez ce message et changez votre mot de passe.',
  });
  const text = `Votre code School Net Academy est ${code}. Il expire dans 10 minutes et confirme ${action}. Ne le communiquez à personne.`;
  const delivery = await sendMail({
    to: target.email, subject, html, text, kind: 'code-securite',
    tenantId: tenantId ?? user.tenant_id ?? user.tenantId ?? null,
    studentId: target.studentId,
    sensitive: true,
  }).catch(() => ({ status: 'echec' }));

  if (delivery?.status !== 'envoye') {
    run('UPDATE email_code_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL', now(), id);
    throw new HttpError(503, 'L’envoi du code de sécurité a échoué. Aucun accès ni aucune demande n’a été autorisé. Réessayez plus tard.');
  }

  return {
    ticket: createEmailCodeTicket(user.id, id, purpose, tenantId),
    emailHint: maskEmail(target.email),
    emailProvider: delivery.provider ?? null,
    expiresAt,
  };
}

export function inspectEmailCodeTicket(ticket, purpose, { allowRecipientChange = false } = {}) {
  const payload = readEmailCodeTicket(ticket, purpose);
  if (!payload) return null;
  const challenge = get('SELECT * FROM email_code_challenges WHERE id = ? AND user_id = ?', payload.cid, payload.uid);
  const user = get('SELECT * FROM users WHERE id = ?', payload.uid);
  const target = user ? emailDeliveryTarget(user) : null;
  if (!challenge || !user || !target
      || challenge.purpose !== purpose
      || String(challenge.tenant_id ?? '') !== String(payload.tenantId ?? '')
      || challenge.consumed_at
      || Date.parse(challenge.expires_at) <= Date.now()
      || Number(challenge.attempts) >= MAX_CODE_ATTEMPTS) return null;
  const recipientChanged = challenge.recipient_hash !== recipientDigest(target.email);
  if (recipientChanged && !allowRecipientChange) return null;
  return {
    payload,
    user,
    emailHint: maskEmail(target.email),
    recipientChanged,
    expiresAt: challenge.expires_at,
  };
}

export function consumeEmailCode({ ticket, code, purpose, userId, tenantId = null, context = null }) {
  const inspected = inspectEmailCodeTicket(ticket, purpose);
  if (!inspected || inspected.payload.uid !== userId
      || String(inspected.payload.tenantId ?? '') !== String(tenantId ?? '')) {
    throw new HttpError(401, 'Code invalide ou expiré. Demandez un nouveau code et réessayez.');
  }

  const challenge = get('SELECT * FROM email_code_challenges WHERE id = ?', inspected.payload.cid);
  if (!challenge || challenge.context_hash !== contextDigest(purpose, context)) {
    throw new HttpError(401, 'Ce code ne correspond pas à cette demande. Demandez un nouveau code et réessayez.');
  }
  const actual = authFingerprint(`email-code:${challenge.id}:${purpose}:${String(code ?? '')}`);
  const expectedBuffer = Buffer.from(challenge.code_hash, 'hex');
  const actualBuffer = Buffer.from(actual, 'hex');
  const valid = expectedBuffer.length === actualBuffer.length
    && crypto.timingSafeEqual(expectedBuffer, actualBuffer);
  if (!valid) {
    const timestamp = now();
    run(`UPDATE email_code_challenges
      SET attempts = attempts + 1,
          consumed_at = CASE WHEN attempts + 1 >= ? THEN ? ELSE consumed_at END
      WHERE id = ? AND consumed_at IS NULL AND attempts < ?`,
    MAX_CODE_ATTEMPTS, timestamp, challenge.id, MAX_CODE_ATTEMPTS);
    if (Number(challenge.attempts) + 1 >= MAX_CODE_ATTEMPTS) {
      throw new HttpError(429, 'Trop de codes incorrects. Demandez un nouveau code.');
    }
    throw new HttpError(401, 'Code de vérification incorrect. Réessayez.');
  }

  const consumed = run(`UPDATE email_code_challenges SET consumed_at = ?
    WHERE id = ? AND user_id = ? AND purpose = ? AND tenant_id IS ?
      AND consumed_at IS NULL AND attempts < ? AND expires_at > ?`,
  now(), challenge.id, userId, purpose, tenantId, MAX_CODE_ATTEMPTS, now());
  if (Number(consumed?.changes ?? 0) !== 1) {
    throw new HttpError(401, 'Code invalide ou déjà utilisé. Demandez un nouveau code.');
  }
  return { user: inspected.user, payload: inspected.payload };
}

export function clearEmailCodeSendLimit(userId, purpose) {
  run('DELETE FROM auth_attempt_limits WHERE key = ?', sendLimitKey('user', userId, purpose));
}

/**
 * Bypass réservé aux anciens bancs d'intégration locaux, jamais accepté en
 * production. Les tests du parcours e-mail réel ne définissent pas cette
 * variable et vérifient l'expiration, l'envoi et la consommation du code.
 */
export function emailCodeTestBypassEnabled() {
  return process.env.NODE_ENV !== 'production' && process.env.EMAIL_CODE_TEST_BYPASS === '1';
}
