import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { db, get, run, runLocalOnly, now, uid, markDirty, isDirty } from '../db.js';
import {
  addLoginFailure, clearLoginFailures, loginFailures, readLoginJournal, writeLoginJournal,
} from '../loginStore.js';
import {
  verifyPassword, hashPassword, digestPasswordResetToken, createSession, destroySession, sessionCookie, clearCookie, requireAuth, parseCookies,
  createMfaTicket, readMfaTicket, revokeAllSessions, sessionEpochOf, mfaLoginCookie, clearMfaLoginCookie,
} from '../auth.js';
import {
  sendEmailCode, consumeEmailCode, inspectEmailCodeTicket, clearEmailCodeSendLimit,
  emailLoginCookie, clearEmailLoginCookie,
} from '../emailAuth.js';
import {
  generateSecret, verifyTotp, otpauthUri, generateRecoveryCodes, hashRecoveryCode, consumeRecoveryCode,
} from '../totp.js';
import { recordAudit } from '../audit.js';
import { parseBody, asyncHandler, HttpError, badRequest, forbidden } from '../helpers.js';
import { tenantPublic, accessStateFor, tenantOf } from '../platform.js';
import {
  supabaseAuthEnabled, requestPasswordRecovery, userFromAccessToken, setPasswordWithAccessToken,
  syncAuthUser, updateAuthPassword, logEvent, signInWithPassword,
} from '../supabase.js';
import { sendMail, resetEmail, passwordChangedEmail, renderEmail } from '../mailer.js';
import { supportContact } from '../content.js';
import { persistenceMode, persistNow, pullLatest, forceReload, withLockedWrite, writeBusy } from '../persist.js';
import { staffModulesOf, staffPermissionsOf, staffRoleLabel } from '../roles.js';
import { studentPortalEnabled } from '../flags.js';
import { studentIdentity } from '../studentPortal.js';
import { publicAppUrl } from '../env.js';
import { deferSuperAdminAlert } from '../superadmin-alerts.js';
import { deferNotification, notifyStaff } from '../notify.js';
import { confirmSchoolJoinEmail, isSchoolJoinEmailPending } from '../schoolJoin.js';

const router = Router();

const loginSchema = z.object({
  email: z.string().min(3, 'Adresse e-mail requise.').max(160),
  password: z.string().min(1, 'Mot de passe requis.'),
});

const UNKNOWN_USER_HASH = hashPassword(crypto.randomBytes(32).toString('hex'));

function passwordResetRow(token) {
  // L'alternative brute garde temporairement valides les liens créés par les
  // versions précédentes, jusqu'à leur expiration, sans stocker de nouveaux jetons en clair.
  return get('SELECT * FROM password_resets WHERE token = ? OR token = ? LIMIT 1', digestPasswordResetToken(token), token);
}

function passwordResetIsActive(row) {
  const expiresAt = Date.parse(row?.expires_at ?? '');
  return Boolean(row && !row.used_at && Number.isFinite(expiresAt) && expiresAt > Date.now());
}

function accessTokenExpiry(token) {
  const payload = String(token).split('.')[1];
  if (payload) {
    try {
      const expiresAt = Number(JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))?.exp) * 1000;
      if (Number.isFinite(expiresAt) && expiresAt > Date.now()) return new Date(expiresAt).toISOString();
    } catch { /* certains fournisseurs utilisent un jeton opaque */ }
  }
  return new Date(Date.now() + 30 * 60 * 1000).toISOString();
}

async function persistCredentialChange() {
  const result = await persistNow();
  if (persistenceMode() === 'supabase' && result?.saved !== true) {
    throw new HttpError(503, 'Le nouveau mot de passe n’a pas pu être enregistré durablement. Réessayez ou contactez le support.');
  }
  return result;
}

/** Les comptes d'élèves pilotés par leur parent utilisent un identifiant de
 * fiche (pas l'adresse e-mail du parent) ; les autres profils gardent l'e-mail. */
function userForLogin(identifier) {
  const byEmail = get('SELECT * FROM users WHERE lower(email) = ?', identifier);
  if (byEmail || !studentPortalEnabled()) return byEmail;
  const accounts = get("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='student_accounts'");
  if (!accounts) return null;
  return get(`SELECT u.* FROM student_accounts a
    JOIN users u ON u.id=a.user_id AND u.role='student' AND u.tenant_id=a.school_id
    JOIN students s ON s.id=a.student_id AND s.school_id=a.school_id
    WHERE lower(a.login_id)=? LIMIT 1`, identifier);
}

/** Code d'accès en attente pour un compte élève (null si aucun ou table absente). */
function studentCodeState(userId) {
  try {
    return get('SELECT access_code_expires_at AS expiresAt, access_code_used_at AS usedAt FROM student_accounts WHERE user_id = ?', userId) ?? null;
  } catch {
    return null;
  }
}

function isParentManagedStudent(userId) {
  const table = get("SELECT 1 AS present FROM sqlite_master WHERE type='table' AND name='student_accounts'");
  return Boolean(table && get('SELECT 1 AS present FROM student_accounts WHERE user_id=? AND login_id IS NOT NULL', userId));
}

// Les compteurs suivent la base et son verrou de publication inter-instances.
// Les adresses ne sont pas conservées en clair dans cette table.
function limitKey(kind, value) {
  return crypto.createHash('sha256').update(`${kind}:${value}`).digest('hex');
}
const LOGIN_WINDOW_MS = 5 * 60 * 1000;
const MFA_WINDOW_MS = 10 * 60 * 1000;

/**
 * Compteur d'échecs local à cette instance. Sert de repli quand le compteur
 * partagé (Supabase) ne répond pas : la connexion reste possible et la limite
 * continue de s'appliquer. Il n'est jamais écrit dans l'instantané (pas de publication).
 */
const localFailureCounts = new Map();

function localFailureRecord(key, windowMs) {
  const current = localFailureCounts.get(key);
  return current && Date.now() - current.since < windowMs ? current : { count: 0, since: Date.now() };
}

function localFailureAdd(key, windowMs) {
  const current = localFailureRecord(key, windowMs);
  const next = { count: current.count + 1, since: current.since };
  localFailureCounts.set(key, next);
  if (localFailureCounts.size > 10_000) {
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [k, v] of localFailureCounts) if (v.since < cutoff) localFailureCounts.delete(k);
  }
  return next.count;
}

/** Lit le nombre d'échecs : le plus élevé du partagé et du local ; repli local si le partagé est muet. */
async function counterRead(key, windowMs, step) {
  const local = localFailureRecord(key, windowMs);
  try {
    const shared = await loginFailures(key, windowMs);
    return shared.count >= local.count ? shared : local;
  } catch (error) {
    console.warn(`[login] LOGIN-${step} : compteur partagé indisponible, limite locale appliquée :`, error?.message ?? error);
    return local;
  }
}

/** Enregistre un échec (partagé + local) et renvoie le total le plus élevé. Ne bloque jamais la réponse. */
async function counterAdd(key, windowMs, step) {
  const local = localFailureAdd(key, windowMs);
  try {
    const shared = await addLoginFailure(key, windowMs);
    return Math.max(shared, local);
  } catch (error) {
    console.warn(`[login] LOGIN-${step} : échec non enregistré côté partagé, limite locale appliquée :`, error?.message ?? error);
    return local;
  }
}

/** Journal de connexion (succès, échec, étape 2FA) : non bloquant, hors instantané. */
function recordLogin(user, req, status, method = 'mot de passe') {
  void writeLoginJournal({
    user,
    email: user?.email,
    ip: String(req.ip ?? req.socket?.remoteAddress ?? '').slice(0, 60),
    userAgent: String(req.headers['user-agent'] ?? '').slice(0, 180),
    status,
    method,
  });
}

/** Gabarit d'alerte de sécurité (2FA activée/désactivée). */
async function securityAlert(user, { title, body }) {
  if (!user?.email) return;
  await sendMail({
    to: user.email, kind: 'securite', subject: title,
    html: renderEmail({
      title,
      intro: `Bonjour ${String(user.name ?? '').split(/\s+/)[0] || ''},`,
      blocks: [{ text: body }, { text: `Compte : ${user.email}` }],
      footnote: 'Si vous n’êtes pas à l’origine de ce changement, changez immédiatement votre mot de passe.',
    }),
  }).catch(() => null);
}

async function completeLogin(user, req, res, { method = 'mot de passe', recoveryLeft } = {}) {
  res.setHeader('Cache-Control', 'no-store');
  runLocalOnly('UPDATE users SET last_login_at = ? WHERE id = ?', now(), user.id);
  recordLogin(user, req, 'succes', method);
  if (supabaseAuthEnabled && !isParentManagedStudent(user.id)) {
    logEvent('login', { email: user.email, platform: process.env.VERCEL ? 'vercel' : 'node' });
  }
  const { token, expiresAt } = createSession(user.id);
  res.setHeader('Set-Cookie', [sessionCookie(token), clearEmailLoginCookie(), clearMfaLoginCookie()]);
  const tenant = tenantOf(user) ? tenantPublic(tenantOf(user)) : null;
  res.json({
    user: {
      id: user.id, email: user.email, name: user.name, role: user.role,
      phone: user.phone, title: user.title, avatarColor: user.avatar_color, profilePhoto: user.profile_photo ?? null,
      platformRole: user.platform_role ?? null,
      staffRole: user.staff_role ?? null,
      staffRoleLabel: user.staff_role ? staffRoleLabel(user.staff_role) : null,
      staffModules: user.staff_role ? staffModulesOf(user.staff_role) : null,
      staffPermissions: user.staff_role ? staffPermissionsOf(user.staff_role) : null,
      mustChangePassword: Number(user.must_change_password) === 1,
      tenant,
      // Le client lit `user.access` (garde d'abonnement) : on l'expose aussi dans l'objet utilisateur.
      access: accessStateFor(user, tenant ? tenantOf(user) : null),
    },
    access: accessStateFor(user, tenant ? tenantOf(user) : null),
    expiresAt,
    recoveryLeft,
  });
}

function startMfaLogin(user, req, res, source = 'mot de passe') {
  const ticket = createMfaTicket(user.id, source);
  const sourceLabel = source === 'Google' ? 'Google' : source === 'inscription' ? 'inscription confirmée' : 'mot de passe';
  recordLogin(user, req, 'mfa_attente', `${sourceLabel} + TOTP requis`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Set-Cookie', [mfaLoginCookie(ticket), clearEmailLoginCookie()]);
  res.json({
    mfaRequired: true,
    ticket,
    email: user.email,
    emailHint: user.email,
    message: 'Saisissez le code à 6 chiffres de votre application d’authentification.',
  });
}

/**
 * Écriture critique d'une connexion (échec comptabilisé, usage d'un code) : publiée
 * sous verrou avant la réponse. Si le verrou partagé ou la publication manquent, on
 * refuse la connexion plutôt que de confirmer une action non enregistrée.
 */
async function lockedLoginWrite(fn) {
  try {
    return await withLockedWrite(fn);
  } catch (error) {
    if (error?.code === 'VERROU_INDISPONIBLE' || error?.code === 'PUBLICATION_NON_CONFIRMEE') {
      console.error('[login] LOGIN-CODE : verrou ou publication non confirmé :', error?.message ?? error);
      throw new LoginStepError(503, 'CODE');
    }
    throw error;
  }
}

/** Erreur de connexion dont l'étape est connue : le message affiche son code (LOGIN-ÉTAPE). */
class LoginStepError extends Error {
  constructor(status, step) {
    super(`LOGIN-${step}`);
    this.status = status;
    this.step = step;
  }
}

/**
 * Repli quand le mot de passe local ne correspond pas : Supabase Auth accepte-t-il
 * ce mot de passe pour ce compte ? Accepté seulement si le compte Supabase n'a pas
 * été modifié avant le dernier changement local : un ancien mot de passe ne peut
 * donc pas rétablir un changement local plus récent (réinitialisation par l'administration).
 */
async function passwordConfirmedBySupabase(user, password) {
  if (!supabaseAuthEnabled || user.role === 'student' || isParentManagedStudent(user.id)) return false;
  const remote = await signInWithPassword(user.email, password);
  if (!remote) return false;
  const remoteAt = Date.parse(remote.updated_at ?? remote.created_at ?? '') || 0;
  const localAt = Date.parse(user.updated_at ?? '') || 0;
  return !(localAt && remoteAt < localAt);
}

/** Aligne la copie locale sur le mot de passe confirmé par Supabase (non bloquant). */
function resyncLocalPassword(user, password) {
  try {
    const nextHash = hashPassword(password);
    run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', nextHash, now(), user.id);
    markDirty();
    user.password_hash = nextHash;
  } catch (error) {
    console.warn('[login] resynchronisation du mot de passe local non enregistrée :', error?.message ?? error);
  }
}

async function loginHandler(req, res, trace) {
  const { email, password } = parseBody(loginSchema, req.body);
  trace.step = 'DONNEES';
  const key = email.toLowerCase().trim();
  const limit = limitKey('login', key);
  // Version distante lue sans verrou : un compte créé ailleurs est pris en compte.
  // Pas de rechargement si une écriture locale est en attente (elle serait effacée).
  if (!isDirty() && !writeBusy()) await forceReload().catch(() => null);
  trace.step = 'COMPTEUR';
  const record = await counterRead(limit, LOGIN_WINDOW_MS, 'COMPTEUR');
  if (record.count >= 8) {
    throw new HttpError(429, 'Trop de tentatives. Réessayez dans quelques minutes.');
  }

  trace.step = 'COMPTE';
  let user = userForLogin(key);
  // Compte créé sur une autre instance serverless (inscription ou création par
  // la plateforme) : on recharge l'instantané distant et on réessaie, plutôt que
  // d'afficher « identifiants incorrects » à un compte qui existe. Le
  // rechargement est forcé : juste après une inscription, la limite de fréquence
  // renvoyait « compte inconnu » pendant vingt secondes.
  if (!user) {
    const pull = await pullLatest({ force: true }).catch(() => null);
    if (pull?.reloaded) user = userForLogin(key);
  }
  // Même réponse pour une adresse inconnue ou un mot de passe erroné : ne pas
  // permettre l'énumération des comptes. Toujours effectuer un calcul scrypt.
  trace.step = 'MDP';
  let passwordOk = Boolean(user) && verifyPassword(password, user.password_hash);
  if (user && !passwordOk) {
    // Copie locale désynchronisée (restauration, changement ailleurs) : on vérifie
    // auprès de Supabase Auth, qui reçoit le mot de passe à chaque connexion réussie.
    passwordOk = await passwordConfirmedBySupabase(user, password);
    if (passwordOk) resyncLocalPassword(user, password);
  }
  if (!user || !passwordOk) {
    if (!user) verifyPassword(password, UNKNOWN_USER_HASH);
    trace.step = 'ECHEC';
    const attempts = await counterAdd(limit, LOGIN_WINDOW_MS, 'ECHEC');
    recordLogin(user ?? { email: key }, req, 'echec', 'identifiants');
    if (user && attempts === 8) {
      deferSuperAdminAlert({
        eventKey: `login-lockout:${user.id}:${Date.now()}`,
        title: 'Verrouillage temporaire après échecs de connexion',
        body: `Le compte ${user.email} a atteint huit tentatives de connexion échouées. Les nouvelles tentatives sont temporairement bloquées pendant cinq minutes.`,
        category: 'securite',
        tenantId: user.tenant_id ?? null,
      }, res);
    }
    throw new HttpError(401, 'Adresse e-mail ou mot de passe incorrect.');
  }
  trace.step = 'STATUT';
  if (String(user.status ?? 'actif') !== 'actif') {
    const status = String(user.status ?? 'actif');
    const code = status === 'a_confirmer' ? 'EMAIL_NON_CONFIRME'
      : status === 'en_attente' ? 'DEMANDE_EN_ATTENTE' : 'COMPTE_SUSPENDU';
    const message = status === 'a_confirmer'
      ? 'Confirmez d’abord votre adresse e-mail depuis le formulaire « Rejoindre un établissement ».'
      : status === 'en_attente'
        ? 'Votre demande de rattachement est en attente de validation par la direction.'
        : "Votre accès a été suspendu par la direction de l'établissement. Contactez-la pour le réactiver.";
    recordLogin(user, req, 'echec', code.toLowerCase());
    throw new HttpError(403, message, { code });
  }
  if (user.role === 'student' && isParentManagedStudent(user.id)
      && (!studentPortalEnabled() || !studentIdentity(db, user.id))) {
    recordLogin(user, req, 'echec', 'fiche scolaire ou lien inactif');
    throw new HttpError(403, 'La fiche scolaire ou l’accès individuel est suspendu. Contactez votre parent ou votre établissement.');
  }
  // Code d'accès donné par le parent : valable 48 h, consommé à la première
  // connexion réussie (l'enfant doit alors choisir son mot de passe).
  trace.step = 'CODE';
  if (user.role === 'student' && Number(user.must_change_password) === 1) {
    const codeState = studentCodeState(user.id);
    if (codeState?.expiresAt) {
      if (Date.parse(codeState.expiresAt) <= Date.now()) {
        recordLogin(user, req, 'echec', 'code d’accès expiré');
        throw new HttpError(401, 'Ce code d’accès a expiré. Demandez un nouveau code à votre parent.');
      }
      if (codeState.usedAt) {
        recordLogin(user, req, 'echec', 'code d’accès déjà utilisé');
        throw new HttpError(401, 'Ce code d’accès a déjà servi. Demandez un nouveau code à votre parent.');
      }
      // Usage unique : vérifié et consommé sous verrou, pour qu'un même code ne serve pas deux fois.
      const consumed = await lockedLoginWrite(() => {
        const fresh = studentCodeState(user.id);
        if (fresh?.usedAt) return false;
        run('UPDATE student_accounts SET access_code_used_at = ? WHERE user_id = ?', now(), user.id);
        markDirty();
        return true;
      });
      if (!consumed) {
        throw new HttpError(401, 'Ce code d’accès a déjà servi. Demandez un nouveau code à votre parent.');
      }
    }
  }
  trace.step = 'SESSION';
  localFailureCounts.delete(limit);
  await clearLoginFailures(limit);

  // Miroir Supabase Auth (asynchrone) : garantit qu'un e-mail de réinitialisation
  // pourra être envoyé à ce compte, même s'il a été créé avant l'intégration.
  // Les identifiants enfants sont des alias internes sans boîte e-mail réelle :
  // ne jamais tenter de les créer dans Supabase Auth.
  if (supabaseAuthEnabled && !isParentManagedStudent(user.id)) {
    syncAuthUser({ email: user.email, password, name: user.name }).catch(() => {});
  }

  // La 2FA facultative reste entièrement indépendante de l'e-mail. Les comptes
  // qui l'ont activée doivent valider TOTP; les autres ouvrent leur session
  // immédiatement après le mot de passe, même si le fournisseur e-mail est en panne.
  if (Number(user.mfa_enabled) === 1) {
    startMfaLogin(user, req, res);
    return;
  }
  await completeLogin(user, req, res, { method: 'mot de passe' });
}

router.post('/login', asyncHandler(async (req, res) => {
  const trace = { step: 'ENTREE' };
  try {
    await loginHandler(req, res, trace);
  } catch (error) {
    if (error instanceof HttpError) throw error;
    // Erreur sans étape connue : on renvoie tout de même l'étape où elle a eu lieu.
    const step = error instanceof LoginStepError ? error.step : trace.step;
    const status = error instanceof LoginStepError ? error.status : 500;
    const code = `LOGIN-${step}`;
    console.error(`[login] ${code} :`, error);
    if (!res.headersSent) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(status).json({
        error: `Connexion impossible pour le moment (code ${code}). Réessayez dans un instant ; si le problème persiste, communiquez ce code.`,
        diagnostic: code,
      });
    }
  }
}));

router.get('/email-code/pending', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const ticket = parseCookies(req.headers.cookie).sna_email_login;
  const pending = ticket ? inspectEmailCodeTicket(ticket, 'login', { allowRecipientChange: true }) : null;
  const joinVerificationPending = isSchoolJoinEmailPending(pending?.user);
  if (!pending || (String(pending.user.status ?? 'actif') !== 'actif' && !joinVerificationPending)) {
    throw new HttpError(401, 'La vérification e-mail a expiré. Recommencez votre demande.');
  }
  res.json({ emailCodeRequired: true, ticket, emailHint: pending.emailHint, expiresAt: pending.expiresAt, recipientChanged: pending.recipientChanged });
}));

router.post('/email-code/resend', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ ticket: z.string().min(10) }), req.body);
  const pending = inspectEmailCodeTicket(data.ticket, 'login', { allowRecipientChange: true });
  const joinVerificationPending = isSchoolJoinEmailPending(pending?.user);
  if (!pending || (String(pending.user.status ?? 'actif') !== 'actif' && !joinVerificationPending)) {
    throw new HttpError(401, 'La vérification e-mail a expiré. Recommencez votre demande.');
  }
  const challenge = await sendEmailCode({
    req, user: pending.user, purpose: 'login', tenantId: pending.payload.tenantId ?? null,
  });
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Set-Cookie', emailLoginCookie(challenge.ticket));
  res.json({ emailCodeRequired: true, ...challenge });
}));

router.post('/email-code/verify', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    ticket: z.string().min(10, 'Session de connexion invalide.'),
    code: z.string().regex(/^\d{6}$/, 'Saisissez les 6 chiffres reçus par e-mail.'),
  }), req.body);
  const pending = inspectEmailCodeTicket(data.ticket, 'login');
  if (!pending) throw new HttpError(401, 'La vérification e-mail a expiré. Recommencez la connexion.');
  const verified = consumeEmailCode({
    ticket: data.ticket, code: data.code, purpose: 'login', userId: pending.user.id,
    tenantId: pending.payload.tenantId ?? null,
  });
  let user = verified.user;
  if (String(user.status ?? 'actif') === 'a_confirmer') {
    if (!isSchoolJoinEmailPending(user)) {
      throw new HttpError(403, 'Cette demande ne peut pas être confirmée. Contactez l’établissement concerné.');
    }
    const join = confirmSchoolJoinEmail(user.id);
    if (!join) throw new HttpError(403, 'Cette demande de rattachement a expiré ou a déjà été traitée.');
    clearEmailCodeSendLimit(user.id, 'login');
    if (!join.approved) {
      const isParent = join.requestedRole === 'parent';
      deferNotification(() => notifyStaff({
        schoolId: join.schoolId,
        roles: ['admin'],
        kind: 'access',
        title: isParent ? 'Demande de rattachement parent' : 'Demande d’accès à l’établissement',
        body: `${user.name} · ${user.email} · ${isParent ? 'parent / tuteur' : join.requestedRole === 'teacher' ? 'enseignant' : 'personnel'} — vérification de l’adresse terminée.`,
        link: isParent ? '/app/parents' : '/app/equipe',
        ctaLabel: 'Examiner la demande',
      }), res);
      res.setHeader('Set-Cookie', clearEmailLoginCookie());
      res.json({
        joinPending: true,
        email: user.email,
        schoolName: join.schoolName,
        requestedRole: join.requestedRole,
        message: 'Votre adresse est confirmée. La direction doit valider votre rattachement avant l’ouverture de l’accès.',
      });
      return;
    }
    user = get('SELECT * FROM users WHERE id=?', user.id);
  }
  if (String(user?.status ?? 'actif') !== 'actif') {
    const pendingApproval = String(user?.status ?? '') === 'en_attente';
    throw new HttpError(403, pendingApproval
      ? 'Votre demande de rattachement est en attente de validation par la direction.'
      : "Votre accès a été suspendu par la direction de l'établissement. Contactez-la pour le réactiver.",
    { code: pendingApproval ? 'DEMANDE_EN_ATTENTE' : 'COMPTE_SUSPENDU' });
  }
  if (user.role === 'student' && isParentManagedStudent(user.id)
      && (!studentPortalEnabled() || !studentIdentity(db, user.id))) {
    throw new HttpError(403, 'La fiche scolaire ou l’accès individuel est suspendu. Contactez votre parent ou votre établissement.');
  }
  clearEmailCodeSendLimit(user.id, 'login');
  if (Number(user.mfa_enabled) === 1) {
    // Ce parcours ne concerne que la confirmation d'inscription en attente;
    // les nouvelles connexions n'émettent plus de code e-mail.
    startMfaLogin(user, req, res, 'inscription');
    return;
  }
  await completeLogin(user, req, res, { method: 'adresse d’inscription confirmée' });
}));

router.post('/logout', (req, res) => {
  const cookie = req.headers.cookie ?? '';
  const match = cookie.match(/sna_session=([^;]+)/);
  if (match) destroySession(decodeURIComponent(match[1]));
  res.setHeader('Set-Cookie', [clearCookie(), clearEmailLoginCookie(), clearMfaLoginCookie()]);
  res.json({ ok: true });
});

router.get('/me', requireAuth, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const { token, impersonatedBy, ...user } = req.user;
  void token;
  const tenant = user.tenantId ? tenantOf(user) : null;
  const access = accessStateFor(user, tenant);
  res.json({
    user: { ...user, impersonation: impersonatedBy ? { active: true } : null, tenant: tenantPublic(tenant), access },
    access,
  });
});

/**
 * Mot de passe oublié — envoi d'un lien à usage unique.
 *  1. Envoi prioritaire de notre e-mail de marque avec un jeton local (30 min).
 *  2. Supabase Auth n'envoie son lien qu'en secours si le fournisseur de marque
 *     n'a pas confirmé la livraison, afin d'éviter les deux e-mails concurrents.
 * Le lien n'est JAMAIS renvoyé dans la réponse HTTP en production.
 */
router.post('/forgot', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({ email: z.string().min(4).max(160) }), req.body);
  const email = data.email.toLowerCase().trim();
  const user = get('SELECT id, email, name, tenant_id FROM users WHERE lower(email) = ?', email);
  const generic = {
    ok: true,
    message: "Si un compte existe pour cette adresse, consultez votre boîte e-mail pour la suite de votre demande.",
  };
  if (!user) { res.json(generic); return; }

  const origin = baseUrl(req);
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + 30 * 60 * 1000).toISOString();
  const createdAt = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    run('DELETE FROM password_resets WHERE expires_at <= ?', createdAt);
    // Le nouveau lien remplace les liens précédents encore actifs.
    run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', createdAt, user.id);
    run('INSERT INTO password_resets (token, user_id, expires_at, used_at, created_at) VALUES (?, ?, ?, NULL, ?)',
      digestPasswordResetToken(token), user.id, expires, createdAt);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }

  const localLink = `${origin}/reinitialiser?token=${token}`;
  const results = { sent: false, supabase: false, mail: false };
  let mail = {
    status: 'echec', provider: null,
    error: 'La demande de récupération ne peut pas être enregistrée durablement.',
  };
  const persistence = persistenceMode() === 'supabase' ? await persistNow() : null;
  const recoveryStateSaved = persistenceMode() !== 'supabase' || persistence?.saved === true;

  if (!recoveryStateSaved) {
    // Ne jamais envoyer un lien local dont l’empreinte n’est pas durable :
    // après un redémarrage, ce lien pourrait être impossible à valider.
    run('UPDATE password_resets SET used_at = ? WHERE token = ?', now(), digestPasswordResetToken(token));
  } else {
    mail = await sendMail({
      to: email,
      kind: 'reinitialisation',
      tenantId: user.tenant_id ?? null,
      sensitive: true,
      ...resetEmail({ name: user.name, link: localLink, minutes: 30 }),
    });
    results.mail = mail.status === 'envoye';

    // Préférer l'e-mail School Net Academy. L'e-mail Supabase sert uniquement
    // de secours si le relais de marque n'a pas confirmé l'envoi.
    if (!results.mail && mail.status !== 'simule' && supabaseAuthEnabled) {
      const recovery = await requestPasswordRecovery(email, `${origin}/reinitialiser`);
      results.supabase = recovery.sent;
    }
  }
  // Seul notre propre fournisseur prouve qu'un message est parti : Supabase
  // répond « ok » dès qu'il accepte la demande, même quand son service
  // d'e-mail intégré ne peut pas écrire au destinataire. On ne promet donc
  // « envoyé » que sur une remise confirmée par Resend/SMTP.
  results.sent = results.mail;
  const deliveryIssue = results.mail
    ? null
    : (mail.status === 'en_attente' || !mail.provider ? 'mail-indisponible' : 'mail-refuse');

  // Aucun e-mail parti : la demande est tracée pour que l'équipe (direction ou
  // super administration) puisse rétablir l'accès — l'utilisateur n'est jamais
  // laissé sans solution. On ne crée qu'une demande ouverte par compte.
  let accessRequest = null;
  if (!results.sent) {
    const tenantId = user.tenant_id ?? null;
    const open = get("SELECT * FROM access_requests WHERE user_id = ? AND status = 'ouverte'", user.id);
    if (open) {
      run('UPDATE access_requests SET attempts = attempts + 1, updated_at = ? WHERE id = ?', now(), open.id);
      accessRequest = { id: open.id, attempts: Number(open.attempts) + 1 };
    } else {
      const requestId = uid('access');
      run(
        `INSERT INTO access_requests (id, user_id, email, tenant_id, reason, status, attempts, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'ouverte', 1, ?, ?)`,
        requestId, user.id, email, tenantId, deliveryIssue, now(), now(),
      );
      accessRequest = { id: requestId, attempts: 1 };
    }
  }

  await logEvent('password_recovery', { email, ...results, deliveryIssue, accessRequest: accessRequest?.id ?? null });

  // Lien de secours uniquement hors production (développement local / démo).
  const allowLink = process.env.NODE_ENV !== 'production' || process.env.ALLOW_RESET_LINK === '1';
  if (process.env.NODE_ENV === 'production') return res.json(generic);
  const support = supportContact();
  res.json({
    ...generic,
    delivered: results.sent,
    channels: results,
    deliveryIssue,
    supportEmail: support.email,
    supportPhone: support.phone,
    requestId: accessRequest?.id ?? null,
    ...(allowLink && recoveryStateSaved ? { resetPath: `/reinitialiser?token=${token}`, expiresAt: expires } : {}),
  });
}));

router.post('/reset', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    token: z.string().min(10, 'Lien invalide.'),
    password: z.string().min(8, 'Le mot de passe doit contenir au moins 8 caractères.').max(120),
  }), req.body);
  const initial = passwordResetRow(data.token);
  if (!passwordResetIsActive(initial)) {
    throw badRequest('Ce lien de réinitialisation est invalide ou expiré. Demandez-en un nouveau.');
  }
  const currentUser = get('SELECT password_hash FROM users WHERE id = ?', initial.user_id);
  if (!currentUser) throw badRequest('Ce lien de réinitialisation est invalide ou expiré. Demandez-en un nouveau.');
  if (verifyPassword(data.password, currentUser.password_hash)) {
    throw badRequest('Choisissez un mot de passe différent de celui que vous utilisez actuellement.');
  }
  const nextHash = hashPassword(data.password);
  const timestamp = now();
  db.exec('BEGIN IMMEDIATE');
  let userId = null;
  try {
    const row = passwordResetRow(data.token);
    if (!passwordResetIsActive(row)) {
      throw badRequest('Ce lien de réinitialisation est invalide ou expiré. Demandez-en un nouveau.');
    }
    const user = get('SELECT password_hash FROM users WHERE id = ?', row.user_id);
    if (!user) throw badRequest('Ce lien de réinitialisation est invalide ou expiré. Demandez-en un nouveau.');
    if (verifyPassword(data.password, user.password_hash)) {
      throw badRequest('Choisissez un mot de passe différent de celui que vous utilisez actuellement.');
    }
    userId = row.user_id;
    run('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', nextHash, timestamp, userId);
    run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', timestamp, userId);
    revokeAllSessions(userId);
    run("UPDATE access_requests SET status = 'traitee', resolved_at = ?, resolved_by = 'lien', updated_at = ? WHERE user_id = ? AND status = 'ouverte'",
      timestamp, timestamp, userId);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }

  await persistCredentialChange();

  const owner = get('SELECT email, name FROM users WHERE id = ?', userId);
  if (owner) {
    await sendMail({ to: owner.email, kind: 'securite', ...passwordChangedEmail({ name: owner.name }) });
    if (supabaseAuthEnabled) {
      const authId = await syncAuthUser({ email: owner.email, password: data.password, name: owner.name }).catch(() => null);
      if (authId) await updateAuthPassword(authId, data.password);
    }
  }
  res.json({ ok: true, message: 'Mot de passe mis à jour. Vous pouvez vous connecter.' });
}));

/**
 * Finalise une réinitialisation initiée par Supabase : le lien reçu par e-mail
 * revient sur `/reinitialiser#access_token=…`. Le client transmet ce jeton, le
 * serveur vérifie l'identité auprès de Supabase puis met à jour le mot de passe
 * applicatif ET celui de Supabase Auth.
 */
/**
 * Lien d'accès généré par la direction (« inviter ce membre »).
 *
 *   GET  /api/auth/invitation?token=…  → qui est concerné (écran de bienvenue)
 *   POST /api/auth/invitation          → le membre choisit son mot de passe
 *
 * Aucun mot de passe ne circule : la direction peut régénérer un lien à tout
 * moment, et le lien est à usage unique (72 h par défaut).
 */
router.get('/invitation', asyncHandler(async (req, res) => {
  const token = String(req.query.token ?? '').trim();
  const row = token ? get('SELECT * FROM access_links WHERE token = ?', token) : null;
  if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) {
    res.json({ valid: false, message: "Ce lien d'accès est invalide ou expiré. Demandez-en un nouveau à la direction." });
    return;
  }
  const user = get('SELECT id, email, name, tenant_id, role, status FROM users WHERE id = ?', row.user_id);
  if (!user || String(row.tenant_id ?? '') !== String(user.tenant_id ?? '') || (user.status ?? 'actif') !== 'actif') {
    res.json({ valid: false, message: "Ce lien d'accès n'est plus valable. Demandez-en un nouveau à la direction." });
    return;
  }
  const tenant = user.tenant_id ? get('SELECT name FROM tenants WHERE id = ?', user.tenant_id) : null;
  const studentAccount = user.role === 'student'
    ? get('SELECT login_id FROM student_accounts WHERE user_id = ? AND school_id = ?', user.id, user.tenant_id)
    : null;
  res.json({
    valid: true,
    email: user.email,
    loginId: studentAccount?.login_id ?? null,
    identifier: studentAccount?.login_id ?? user.email,
    name: user.name,
    school: tenant?.name ?? null,
    expiresAt: row.expires_at,
  });
}));

router.post('/invitation', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    token: z.string().min(10, 'Lien invalide.'),
    password: z.string().min(8, 'Le mot de passe doit contenir au moins 8 caractères.').max(120),
  }), req.body);
  const timestamp = now();
  const passwordHash = hashPassword(data.password);
  let user;
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = get('SELECT * FROM access_links WHERE token = ?', data.token);
    if (!row || row.used_at || Date.parse(row.expires_at) <= Date.now()) {
      throw badRequest("Ce lien d'accès est invalide ou expiré. Demandez-en un nouveau à la direction.");
    }
    user = get('SELECT * FROM users WHERE id = ?', row.user_id);
    if (!user || String(row.tenant_id ?? '') !== String(user.tenant_id ?? '')) {
      throw badRequest("Ce lien d'accès n'est plus valable.");
    }
    if ((user.status ?? 'actif') !== 'actif') {
      throw forbidden("Cet accès est suspendu. Contactez la direction de votre établissement.");
    }
    const consumed = run(`UPDATE access_links SET used_at = ?
      WHERE token = ? AND used_at IS NULL AND expires_at > ?`, timestamp, data.token, timestamp);
    if (Number(consumed?.changes ?? 0) !== 1) {
      throw badRequest("Ce lien d'accès est invalide, expiré ou déjà utilisé.");
    }
    run('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', passwordHash, timestamp, user.id);
    revokeAllSessions(user.id);
    run("UPDATE access_requests SET status = 'traitee', resolved_at = ?, resolved_by = 'lien-acces', updated_at = ? WHERE user_id = ? AND status = 'ouverte'",
      timestamp, timestamp, user.id);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà fermée */ }
    throw error;
  }
  if (supabaseAuthEnabled && !String(user.email ?? '').endsWith('.invalid')) {
    void syncAuthUser({ email: user.email, password: data.password, name: user.name }).catch(() => null);
  }
  await logEvent('access_link_used', { email: user.email, school: user.tenant_id ?? null });
  // Le mot de passe doit survivre à l'instance : on publie avant de répondre.
  await persistNow();
  res.json({ ok: true, email: user.email, message: 'Mot de passe créé. Vous pouvez vous connecter.' });
}));

router.post('/reset-supabase', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    accessToken: z.string().min(20, 'Jeton invalide.'),
    type: z.literal('recovery'),
    password: z.string().min(8, 'Le mot de passe doit contenir au moins 8 caractères.').max(120),
  }), req.body);

  const supaUser = await userFromAccessToken(data.accessToken);
  const email = String(supaUser?.email ?? '').toLowerCase().trim();
  if (!email || !supaUser?.id) throw badRequest('Ce lien de réinitialisation est invalide ou a expiré. Demandez-en un nouveau.');

  const user = get('SELECT * FROM users WHERE lower(email) = ?', email);
  if (!user) throw badRequest("Aucun compte School Net Academy n'est associé à cette adresse.");
  if (verifyPassword(data.password, user.password_hash)) {
    throw badRequest('Choisissez un mot de passe différent de celui que vous utilisez actuellement.');
  }

  // Le jeton Supabase n'est pas stocké en clair non plus. Réserver son empreinte
  // dans une transaction empêche deux requêtes concurrentes de le consommer.
  const tokenDigest = digestPasswordResetToken(data.accessToken);
  const reservedAt = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    if (get('SELECT token FROM password_resets WHERE token = ?', tokenDigest)) {
      throw badRequest('Ce lien de réinitialisation a déjà été utilisé. Demandez-en un nouveau.');
    }
    run('INSERT INTO password_resets (token, user_id, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, ?)',
      tokenDigest, user.id, accessTokenExpiry(data.accessToken), reservedAt, reservedAt);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }

  let updated = await setPasswordWithAccessToken(data.accessToken, data.password);
  if (!updated) updated = await updateAuthPassword(supaUser.id, data.password);
  if (!updated) {
    run('DELETE FROM password_resets WHERE token = ? AND user_id = ? AND used_at = ?', tokenDigest, user.id, reservedAt);
    throw new HttpError(503, 'Le service de réinitialisation n’a pas pu enregistrer votre nouveau mot de passe. Demandez un nouveau lien et réessayez.');
  }

  const timestamp = now();
  db.exec('BEGIN IMMEDIATE');
  try {
    const currentUser = get('SELECT id FROM users WHERE id = ?', user.id);
    if (!currentUser) throw badRequest("Aucun compte School Net Academy n'est associé à cette adresse.");
    run('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', hashPassword(data.password), timestamp, user.id);
    run('UPDATE password_resets SET used_at = ? WHERE user_id = ? AND used_at IS NULL', timestamp, user.id);
    revokeAllSessions(user.id);
    run("UPDATE access_requests SET status = 'traitee', resolved_at = ?, resolved_by = 'supabase', updated_at = ? WHERE user_id = ? AND status = 'ouverte'",
      timestamp, timestamp, user.id);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction déjà annulée */ }
    throw error;
  }
  await persistCredentialChange();
  await logEvent('password_reset', { email, channel: 'supabase' });
  res.json({ ok: true, email, message: 'Mot de passe mis à jour. Vous pouvez vous connecter.' });
}));

/**
 * Connexion sociale (OAuth 2.0).
 * - `GET /auth/oauth/:provider` renvoie l'URL d'autorisation (JSON) et redirige le navigateur.
 * - `GET /auth/oauth/:provider/callback` échange le code, récupère l'e-mail puis ouvre la session.
 * Les identifiants restent en variables d'environnement :
 *   GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET, FACEBOOK_APP_ID / FACEBOOK_APP_SECRET.
 */

const OAUTH = {
  google: {
    label: 'Google',
    authorize: 'https://accounts.google.com/o/oauth2/v2/auth',
    token: 'https://oauth2.googleapis.com/token',
    scope: 'openid email profile',
    clientId: () => process.env.GOOGLE_CLIENT_ID,
    clientSecret: () => process.env.GOOGLE_CLIENT_SECRET,
    envHint: 'GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET',
  },
  facebook: {
    label: 'Facebook',
    authorize: 'https://www.facebook.com/v19.0/dialog/oauth',
    token: 'https://graph.facebook.com/v19.0/oauth/access_token',
    scope: 'email public_profile',
    clientId: () => process.env.FACEBOOK_APP_ID,
    clientSecret: () => process.env.FACEBOOK_APP_SECRET,
    envHint: 'FACEBOOK_APP_ID / FACEBOOK_APP_SECRET',
  },
};

// Les liens de récupération et OAuth restent sur l'origine Render configurée,
// sans dépendre d'un Host/Origin arbitraire transmis par le navigateur.
const baseUrl = () => publicAppUrl();

function providerConfig(provider) {
  const config = OAUTH[provider];
  if (!config) return null;
  const clientId = config.clientId();
  const clientSecret = config.clientSecret();
  return clientId && clientSecret ? { ...config, clientId, clientSecret } : { ...config, clientId: null, clientSecret: null };
}

function oauthRedirectUri(req, provider) {
  return `${baseUrl(req)}/api/auth/oauth/${provider}/callback`;
}

function oauthStateCookie(state) {
  return `sna_oauth=${state}; Path=/; HttpOnly; SameSite=Lax; Max-Age=600${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
}

function authorizeUrl(req, provider, config) {
  const state = crypto.randomBytes(16).toString('hex');
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: oauthRedirectUri(req, provider),
    response_type: 'code',
    scope: config.scope,
    state,
  });
  if (provider === 'google') {
    params.set('prompt', 'select_account');
  }
  return { url: `${config.authorize}?${params.toString()}`, state };
}

/**
 * Entrée dans l'espace d'un établissement depuis la super administration
 * (jeton à usage unique de 15 minutes). Ouvre une session au nom du responsable
 * pour accompagner le paramétrage initial ou le support.
 */
router.get('/impersonate', asyncHandler(async (req, res) => {
  const token = String(req.query.token ?? '');
  const row = token ? get('SELECT * FROM impersonation_tokens WHERE token = ?', token) : null;
  if (!row || row.used_at || new Date(row.expires_at).getTime() < Date.now()) {
    res.status(410).send(`<!doctype html><meta charset="utf-8"><title>Lien expiré</title>
      <body style="font-family:system-ui;padding:48px;max-width:520px;margin:auto">
        <h1 style="font-size:20px">Lien expiré</h1>
        <p>Ce lien d'accès est invalide ou a déjà été utilisé. Relancez l'action depuis la super administration.</p>
        <p><a href="/plateforme">Retour à la super administration</a></p>
      </body>`);
    return;
  }
  run('UPDATE impersonation_tokens SET used_at = ? WHERE token = ?', now(), token);
  runLocalOnly('UPDATE users SET last_login_at = ? WHERE id = ?', now(), row.user_id);
  const { token: session } = createSession(row.user_id, undefined, { impersonatedBy: row.created_by });
  res.setHeader('Set-Cookie', sessionCookie(session));
  await logEvent('impersonation_used', { tenantId: row.tenant_id, user: row.user_id, by: row.created_by });
  res.redirect('/app');
}));

router.get('/oauth/:provider', (req, res) => {
  const provider = String(req.params.provider);
  const config = providerConfig(provider);
  if (!config) {
    res.status(404).json({ error: 'Fournisseur de connexion inconnu.', configured: false });
    return;
  }
  if (!config.clientId) {
    const hint = `Renseignez ${config.envHint} dans les variables d’environnement du serveur Render, puis réessayez. En attendant, la connexion par e-mail reste disponible.`;
    res.status(501).json({
      error: `La connexion ${config.label} n'est pas encore configurée sur cette installation.`,
      hint,
      details: { hint },
      configured: false,
      provider,
    });
    return;
  }
  const { url, state } = authorizeUrl(req, provider, config);
  res.setHeader('Set-Cookie', oauthStateCookie(state));
  if (String(req.query.redirect ?? '') === '1') {
    res.redirect(url);
    return;
  }
  res.json({ ok: true, provider, url, configured: true });
});

/** Variante POST utilisée par le formulaire de connexion (évite la navigation directe). */
router.post('/oauth/:provider', (req, res) => {
  const provider = String(req.params.provider);
  const config = providerConfig(provider);
  if (!config) {
    res.status(404).json({ error: 'Fournisseur de connexion inconnu.', configured: false });
    return;
  }
  if (!config.clientId) {
    const hint = `Renseignez ${config.envHint} dans les variables d’environnement du serveur Render, puis réessayez. En attendant, la connexion par e-mail reste disponible.`;
    res.status(501).json({
      error: `La connexion ${config.label} n'est pas encore configurée sur cette installation.`,
      hint,
      details: { hint },
      configured: false,
      provider,
    });
    return;
  }
  const { url, state } = authorizeUrl(req, provider, config);
  res.setHeader('Set-Cookie', oauthStateCookie(state));
  res.json({ ok: true, provider, url, configured: true });
});

async function fetchProfile(provider, config, code, req) {
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: oauthRedirectUri(req, provider),
  });
  const tokenRes = await fetch(config.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
    signal: AbortSignal.timeout(10000),
  });
  const token = await tokenRes.json().catch(() => ({}));
  if (!tokenRes.ok || !token.access_token) {
    throw new Error(token.error_description ?? token.error ?? 'Échange du jeton impossible.');
  }

  if (provider === 'google') {
    const info = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!info.ok) throw new Error('Profil Google illisible.');
    const profile = await info.json();
    if (profile.email_verified !== true || !profile.sub) throw new Error('Adresse Google non vérifiée.');
    if (typeof profile.email !== 'string' || profile.email.length > 160 || !z.string().email().safeParse(profile.email).success || typeof profile.sub !== 'string' || profile.sub.length > 255) throw new Error('Profil Google invalide.');
    return { sub: profile.sub, email: profile.email.toLowerCase().trim(), name: String(profile.name ?? '').slice(0, 80), avatar: null };
  }

  const info = await fetch(
    `https://graph.facebook.com/me?fields=id,name,email&access_token=${encodeURIComponent(token.access_token)}`,
  );
  if (!info.ok) throw new Error('Profil Facebook illisible.');
  const profile = await info.json();
  if (!profile.email) throw new Error("Facebook n'a pas partagé d'adresse e-mail.");
  throw new Error('Connexion Facebook indisponible : vérification de l’adresse impossible.');
}

router.get('/oauth/:provider/callback', asyncHandler(async (req, res) => {
  const provider = String(req.params.provider);
  const config = providerConfig(provider);
  const page = (message, { signup = false } = {}) => {
    const destination = signup ? '/inscription' : '/connexion';
    const linkLabel = signup ? 'Créer un compte avec e-mail' : 'Retour à la connexion';
    const autoRedirect = signup ? '' : '<script>setTimeout(function(){location.href=\'/connexion\'},3500)</script>';
    return `<!doctype html><meta charset="utf-8"><title>Connexion…</title>
      <body style="font-family:system-ui;padding:48px;max-width:520px;margin:auto">
        <h1 style="font-size:20px">Connexion sociale</h1><p>${message}</p>
        <p><a href="${destination}">${linkLabel}</a></p>
        ${autoRedirect}
      </body>`;
  };

  if (!config?.clientId) {
    res.status(501).send(page(`${config?.label ?? 'Ce fournisseur'} n'est pas configuré sur cette installation.`));
    return;
  }
  if (req.query.error) {
    res.status(400).send(page('Autorisation refusée.'));
    return;
  }
  const cookies = parseCookies(req.headers.cookie);
  if (!req.query.state || req.query.state !== cookies.sna_oauth) {
    res.status(400).send(page('État OAuth invalide. Relancez la connexion.'));
    return;
  }
  if (!req.query.code) {
    res.status(400).send(page('Code d’autorisation manquant.'));
    return;
  }

  try {
    const profile = await fetchProfile(provider, config, String(req.query.code), req);
    // Ne jamais rattacher un compte existant par correspondance d'e-mail : seul
    // un sujet Google déjà lié à un compte School Net peut ouvrir une session.
    const identity = get('SELECT user_id FROM google_identities WHERE subject = ?', profile.sub);
    const user = identity ? get('SELECT * FROM users WHERE id = ?', identity.user_id) : null;
    const clearOAuthCookie = 'sna_oauth=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0'
      + (process.env.NODE_ENV === 'production' ? '; Secure' : '');
    if (!user) {
      if (get('SELECT id FROM users WHERE lower(email) = ?', profile.email)) {
        res.setHeader('Set-Cookie', clearOAuthCookie);
        res.status(403).send(page('Un compte existe déjà avec cette adresse. Connectez-vous avec votre mot de passe ; le rattachement Google des comptes existants n’est pas encore disponible.'));
        return;
      }
      res.setHeader('Set-Cookie', clearOAuthCookie);
      res.status(403).send(page('Aucun compte School Net n’est lié à ce compte Google. La création de compte par Google n’est plus disponible ; utilisez le formulaire classique avec votre adresse e-mail et un mot de passe.', { signup: true }));
      return;
    }
    if (String(user.status ?? 'actif') !== 'actif') {
      res.setHeader('Set-Cookie', clearOAuthCookie);
      res.status(403).send(page('Ce compte est suspendu. Contactez votre établissement.'));
      return;
    }
    if (Number(user.mfa_enabled) === 1) {
      const ticket = createMfaTicket(user.id, 'Google');
      recordLogin(user, req, 'mfa_attente', 'Google + TOTP requis');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Set-Cookie', [mfaLoginCookie(ticket), clearEmailLoginCookie(), clearOAuthCookie]);
      res.redirect(`${baseUrl(req)}/connexion?verification=totp`);
      return;
    }
    runLocalOnly('UPDATE users SET last_login_at = ? WHERE id = ?', now(), user.id);
    recordLogin(user, req, 'succes', 'Google');
    const session = createSession(user.id);
    res.setHeader('Set-Cookie', [sessionCookie(session.token), clearEmailLoginCookie(), clearMfaLoginCookie(), clearOAuthCookie]);
    res.redirect(`${baseUrl(req)}/app`);
  } catch (error) {
    res.status(502).send(page('Connexion impossible ou adresse non vérifiée. Réessayez ou utilisez votre mot de passe.'));
  }
}));

router.patch('/profile', requireAuth, asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    name: z.string().min(2, 'Nom trop court.').max(80).optional(),
    email: z.string().email('Adresse e-mail invalide.').max(160).optional(),
    phone: z.string().max(40).nullable().optional(),
    title: z.string().max(80).nullable().optional(),
    // Exigé uniquement quand l'adresse du compte change (voir ci-dessous).
    currentPassword: z.string().max(200).optional(),
  }), req.body);

  if (data.email) {
    const nextEmail = data.email.toLowerCase().trim();
    const current = get('SELECT email, password_hash FROM users WHERE id = ?', req.user.id);
    const changing = nextEmail !== String(current?.email ?? '').toLowerCase().trim();
    if (changing) {
      // L'adresse du compte est un facteur d'identité et de récupération : la
      // changer exige le mot de passe actuel, sinon une session volée suffisait
      // à détourner le compte (puis « mot de passe oublié » sur la nouvelle adresse).
      if (!data.currentPassword || !verifyPassword(data.currentPassword, current?.password_hash)) {
        throw badRequest('Saisissez votre mot de passe actuel pour changer l’adresse e-mail du compte.');
      }
      if (get('SELECT id FROM users WHERE lower(email) = ? AND id <> ?', nextEmail, req.user.id)) {
        throw badRequest('Cette adresse e-mail est déjà utilisée.');
      }
    }
    data.email = nextEmail;
  }

  const fields = [];
  const params = [];
  if (data.name !== undefined) { fields.push('name = ?'); params.push(data.name); }
  if (data.email !== undefined) { fields.push('email = ?'); params.push(data.email.toLowerCase()); }
  if (data.phone !== undefined) { fields.push('phone = ?'); params.push(data.phone); }
  if (data.title !== undefined) { fields.push('title = ?'); params.push(data.title); }
  fields.push('updated_at = ?'); params.push(now());
  params.push(req.user.id);
  run(`UPDATE users SET ${fields.join(', ')} WHERE id = ?`, ...params);

  const user = get('SELECT id, email, name, role, phone, title, avatar_color AS avatarColor FROM users WHERE id = ?', req.user.id);
  res.json({ user });
}));

// Photo propre au compte, jamais un avatar d'élève ou d'établissement.
router.put('/profile/photo', requireAuth, asyncHandler(async (req, res) => {
  const { photo } = parseBody(z.object({ photo: z.string().max(150000).nullable() }), req.body);
  if (photo !== null) {
    const match = /^data:image\/jpeg;base64,([A-Za-z0-9+/]+={0,2})$/.exec(photo);
    if (!match) throw badRequest('Photo JPEG invalide.');
    const image = Buffer.from(match[1], 'base64');
    if (image.length < 4 || image.length > 110000 || image[0] !== 0xff || image[1] !== 0xd8 || image[2] !== 0xff || image[image.length - 2] !== 0xff || image[image.length - 1] !== 0xd9) throw badRequest('Photo invalide ou trop volumineuse.');
  }
  run('UPDATE users SET profile_photo = ?, updated_at = ? WHERE id = ?', photo, now(), req.user.id);
  res.json({ ok: true });
}));

router.post('/password', requireAuth, asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const data = parseBody(z.object({
    currentPassword: z.string().min(1, 'Mot de passe actuel requis.'),
    newPassword: z.string().min(8, 'Le nouveau mot de passe doit contenir au moins 8 caractères.'),
  }), req.body);

  const row = get('SELECT password_hash FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(data.currentPassword, row.password_hash)) {
    throw badRequest('Le mot de passe actuel est incorrect.');
  }
  if (data.newPassword === data.currentPassword) {
    throw badRequest('Choisissez un mot de passe différent de votre mot de passe actuel.');
  }
  const { hashPassword } = await import('../auth.js');
  run('UPDATE users SET password_hash = ?, must_change_password = 0, updated_at = ? WHERE id = ?', hashPassword(data.newPassword), now(), req.user.id);
  // Un changement de mot de passe doit fermer les autres sessions : sinon, une
  // session volée restait valide alors même que la victime change son mot de
  // passe. On incrémente l'époque (révoque tous les jetons) puis on reconduit
  // l'onglet courant avec un cookie frais.
  const epoch = revokeAllSessions(req.user.id);
  const { token, expiresAt } = createSession(req.user.id, epoch);
  res.setHeader('Set-Cookie', sessionCookie(token));
  if (supabaseAuthEnabled) {
    const authId = await syncAuthUser({ email: req.user.email, password: data.newPassword, name: req.user.name }).catch(() => null);
    if (authId) await updateAuthPassword(authId, data.newPassword);
  }
  await persistCredentialChange();
  await sendMail({ to: req.user.email, kind: 'securite', ...passwordChangedEmail({ name: req.user.name }) });
  res.json({ ok: true, expiresAt });
}));


/* --------------------------- Double authentification ---------------------- */

router.get('/mfa', requireAuth, asyncHandler(async (req, res) => {
  const row = get('SELECT mfa_enabled, mfa_recovery, mfa_enabled_at FROM users WHERE id = ?', req.user.id);
  let recoveryLeft = 0;
  try { recoveryLeft = JSON.parse(row?.mfa_recovery || '[]').length; } catch { recoveryLeft = 0; }
  res.json({
    enabled: Number(row?.mfa_enabled) === 1,
    enabledAt: row?.mfa_enabled_at ?? null,
    recoveryLeft,
    method: 'TOTP (Google Authenticator, Authy, 1Password…)',
  });
}));

/** Génère un secret et l'URI otpauth (QR code à scanner). */
router.post('/mfa/setup', requireAuth, asyncHandler(async (req, res) => {
  if (Number(get('SELECT mfa_enabled FROM users WHERE id = ?', req.user.id)?.mfa_enabled) === 1) throw badRequest('La double authentification est déjà active.');
  const secret = generateSecret();
  run('UPDATE users SET mfa_secret = ?, mfa_enabled = 0, updated_at = ? WHERE id = ?', secret, now(), req.user.id);
  res.json({
    secret,
    otpauth: otpauthUri({ secret, account: req.user.email }),
    issuer: 'School Net Academy',
    account: req.user.email,
  });
}));

/** Valide le premier code et active la 2FA ; renvoie les codes de secours. */
router.post('/mfa/enable', requireAuth, asyncHandler(async (req, res) => {
  const { code } = parseBody(z.object({ code: z.string().min(6).max(8) }), req.body);
  const row = get('SELECT mfa_secret, mfa_enabled FROM users WHERE id = ?', req.user.id);
  if (!row?.mfa_secret) throw badRequest('Lancez d’abord la configuration de la double authentification.');
  if (Number(row.mfa_enabled) === 1) throw badRequest('La double authentification est déjà active.');
  if (!verifyTotp(row.mfa_secret, code)) {
    throw badRequest('Code invalide ou expiré. Vérifiez l’heure de votre téléphone et réessayez.');
  }
  const codes = generateRecoveryCodes();
  run(
    'UPDATE users SET mfa_enabled = 1, mfa_recovery = ?, mfa_enabled_at = ?, updated_at = ? WHERE id = ?',
    JSON.stringify(codes.map(hashRecoveryCode)), now(), now(), req.user.id,
  );
  recordAudit({
    req, action: 'securite.2fa_activee', entity: 'user', entityId: req.user.id,
    after: { methode: 'TOTP', codesSecours: codes.length },
  });
  await securityAlert(req.user, {
    title: 'Double authentification activée',
    body: 'La double authentification vient d’être activée sur votre compte. Conservez vos codes de secours.',
  });
  res.json({ ok: true, recoveryCodes: codes });
}));

/** Désactivation : mot de passe + code (ou code de secours). */
router.post('/mfa/disable', requireAuth, asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    password: z.string().min(1, 'Mot de passe requis.'),
    code: z.string().min(6).max(12),
  }), req.body);
  const row = get('SELECT password_hash, mfa_secret FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(data.password, row.password_hash)) throw badRequest('Mot de passe incorrect.');
  const valid = verifyTotp(row.mfa_secret, data.code);
  if (!valid) throw badRequest('Code de vérification invalide.');
  run('UPDATE users SET mfa_enabled = 0, mfa_secret = NULL, mfa_recovery = NULL, mfa_enabled_at = NULL WHERE id = ?', req.user.id);
  recordAudit({ req, action: 'securite.2fa_desactivee', entity: 'user', entityId: req.user.id, before: { methode: 'TOTP' } });
  await securityAlert(req.user, {
    title: 'Double authentification désactivée',
    body: 'La double authentification a été retirée de votre compte. Si vous n’êtes pas à l’origine de cette action, contactez le support.',
  });
  res.json({ ok: true });
}));

/** Régénère les codes de secours (mot de passe exigé). */
router.post('/mfa/recovery', requireAuth, asyncHandler(async (req, res) => {
  const { password } = parseBody(z.object({ password: z.string().min(1, 'Mot de passe requis.') }), req.body);
  const row = get('SELECT password_hash, mfa_enabled FROM users WHERE id = ?', req.user.id);
  if (!verifyPassword(password, row.password_hash)) throw badRequest('Mot de passe incorrect.');
  if (Number(row.mfa_enabled) !== 1) throw badRequest('La double authentification n’est pas active.');
  const codes = generateRecoveryCodes();
  run('UPDATE users SET mfa_recovery = ?, updated_at = ? WHERE id = ?',
    JSON.stringify(codes.map(hashRecoveryCode)), now(), req.user.id);
  recordAudit({ req, action: 'securite.codes_secours', entity: 'user', entityId: req.user.id });
  res.json({ ok: true, recoveryCodes: codes });
}));

/** Restaure l'étape TOTP après le retour OAuth (ticket conservé en cookie HttpOnly). */
router.get('/mfa/pending', asyncHandler(async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const ticket = parseCookies(req.headers.cookie).sna_mfa_login;
  const payload = ticket ? readMfaTicket(ticket) : null;
  const user = payload ? get('SELECT * FROM users WHERE id = ?', payload.uid) : null;
  if (!user || Number(user.mfa_enabled) !== 1 || String(user.status ?? 'actif') !== 'actif') {
    throw new HttpError(401, 'La vérification en deux étapes a expiré. Recommencez la connexion.');
  }
  if (user.role === 'student' && isParentManagedStudent(user.id)
      && (!studentPortalEnabled() || !studentIdentity(db, user.id))) {
    throw new HttpError(403, 'La fiche scolaire ou l’accès individuel est suspendu. Contactez votre parent ou votre établissement.');
  }
  res.json({
    mfaRequired: true,
    ticket,
    emailHint: user.email,
  });
}));

/** Deuxième étape de connexion : ticket (5 min) + code TOTP ou code de secours. */
router.post('/mfa/verify', asyncHandler(async (req, res) => {
  const data = parseBody(z.object({
    ticket: z.string().min(10, 'Session de connexion invalide.'),
    code: z.string().min(6, 'Code requis.').max(14),
  }), req.body);
  const payload = readMfaTicket(data.ticket);
  if (!payload) throw new HttpError(401, 'Session de connexion expirée. Recommencez la connexion.');
  const user = get('SELECT * FROM users WHERE id = ?', payload.uid);
  if (!user || Number(user.mfa_enabled) !== 1 || String(user.status ?? 'actif') !== 'actif') throw new HttpError(401, 'Compte introuvable, suspendu ou 2FA désactivée.');
  if (user.role === 'student' && isParentManagedStudent(user.id)
      && (!studentPortalEnabled() || !studentIdentity(db, user.id))) {
    throw new HttpError(403, 'La fiche scolaire ou l’accès individuel est suspendu. Contactez votre parent ou votre établissement.');
  }
  const limit = limitKey('mfa', user.id);
  const attempt = await counterRead(limit, MFA_WINDOW_MS, 'MFA-COMPTEUR');
  if (attempt.count >= 8) throw new HttpError(429, 'Trop de tentatives de code. Réessayez dans quelques minutes.');

  let valid = verifyTotp(user.mfa_secret, data.code);
  let remaining = null;
  if (!valid && /[A-Za-z]/.test(data.code)) {
    remaining = consumeRecoveryCode(user.mfa_recovery, data.code);
    valid = Boolean(remaining);
  }
  if (!valid) {
    await counterAdd(limit, MFA_WINDOW_MS, 'MFA-ECHEC');
    recordLogin(user, req, 'echec', 'code 2FA');
    throw new HttpError(401, 'Code invalide ou expiré. Réessayez.');
  }
  localFailureCounts.delete(limit);
  await clearLoginFailures(limit);
  if (remaining) {
    run('UPDATE users SET mfa_recovery = ? WHERE id = ?', JSON.stringify(remaining), user.id);
  }
  res.setHeader('Cache-Control', 'no-store');
  const source = payload.source === 'Google' ? 'Google'
    : payload.source === 'inscription' ? 'adresse d’inscription confirmée' : 'mot de passe';
  await completeLogin(user, req, res, {
    method: `${source} + ${remaining ? 'code de secours' : 'TOTP'}`,
    recoveryLeft: remaining ? remaining.length : undefined,
  });
}));

/* ------------------------------ Sécurité ---------------------------------- */

/** Déconnecte toutes les sessions (l'onglet courant est reconduit). */
router.post('/sessions/revoke-all', requireAuth, asyncHandler(async (req, res) => {
  const epoch = revokeAllSessions(req.user.id);
  const { token, expiresAt } = createSession(req.user.id, epoch);
  res.setHeader('Set-Cookie', sessionCookie(token));
  recordAudit({ req, action: 'securite.sessions_revoquees', entity: 'user', entityId: req.user.id });
  res.json({ ok: true, expiresAt });
}));

/** Historique des connexions (10 dernières). */
router.get('/logins', requireAuth, asyncHandler(async (req, res) => {
  const rows = await readLoginJournal(req.user.id);
  res.json({ items: rows, epoch: sessionEpochOf(req.user.id) });
}));

export default router;
