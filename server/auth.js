import crypto from 'node:crypto';
import { get, run, now } from './db.js';
import { pullLatest } from './persist.js';
import { moduleForPath, staffModulesOf, staffPermissionsOf, staffRoleLabel, userCanAccessStaffModule } from './roles.js';
import { studentPortalEnabled } from './flags.js';
import { studentIdentity } from './studentPortal.js';
import { db } from './db.js';

const SESSION_COOKIE = 'sna_session';
const SESSION_DAYS = 30;

/**
 * En serverless (Vercel), chaque instance a sa propre base SQLite : les sessions
 * doivent donc être vérifiables sans lecture en base. `SESSION_MODE=stateless`
 * signe le jeton (HMAC-SHA256) avec `SESSION_SECRET`, partagé par toutes les instances.
 */
const STATELESS = process.env.SESSION_MODE === 'stateless';
const SECRET = process.env.SESSION_SECRET || (process.env.NODE_ENV === 'production' ? '' : 'school-net-academy-stateless-secret');
if (!SECRET) throw new Error('SESSION_SECRET est requis en production pour protéger les sessions et la double authentification.');

function signToken(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}

function verifyToken(token) {
  const [body, mac] = String(token).split('.');
  if (!body || !mac) return null;
  const expected = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (mac.length !== expected.length) return null;
  if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload?.uid || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}

function selectUser(userId) {
  return get(
    `SELECT id, email, name, role, phone, title, avatar_color, profile_photo, platform_role, tenant_id,
            home_tenant_id, staff_role, status, must_change_password, deleted_at,
            ministry_id, ministry_unit_id, ministry_role_id
       FROM users WHERE id = ?`,
    userId,
  );
}

/**
 * Établissement du compte. Si le rattachement manque (`tenant_id` vide) alors
 * que la personne est propriétaire d'une école, on le retrouve par `owner_id` :
 * sans cela toutes ses données deviennent invisibles (écrans à zéro) alors
 * qu'elles sont bien enregistrées.
 */
function schoolOf(row) {
  if (row.tenant_id) return row.tenant_id;
  try {
    const owned = get('SELECT id FROM tenants WHERE owner_id = ? LIMIT 1', row.id);
    return owned?.id ?? null;
  } catch {
    return null;
  }
}

export function toUser(row) {
  const staffRole = row.staff_role ?? null;
  const schoolId = schoolOf(row);
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    phone: row.phone,
    title: row.title,
    avatarColor: row.avatar_color,
    profilePhoto: row.profile_photo ?? null,
    platformRole: row.platform_role ?? null,
    // Espace ministère : pays, unité et rôle lus en base (jamais envoyés par le client).
    ministryId: row.ministry_id ?? null,
    ministryUnitId: row.ministry_unit_id ?? null,
    ministryRoleId: row.ministry_role_id ?? null,
    tenantId: schoolId,
    schoolId,
    // Établissement d'origine : permet de revenir à son école après avoir
    // ouvert un autre établissement du même compte.
    homeTenantId: row.home_tenant_id || schoolId,
    // Fiche de poste du personnel : libellé lisible et domaines autorisés.
    staffRole,
    staffRoleLabel: staffRoleLabel(staffRole),
    staffModules: staffRole ? staffModulesOf(staffRole) : null,
    staffPermissions: staffRole ? staffPermissionsOf(staffRole) : null,
    status: row.status ?? 'actif',
    mustChangePassword: Number(row.must_change_password) === 1,
  };
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}

export function verifyPassword(password, stored) {
  if (!stored || !stored.includes(':')) return false;
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  if (candidate.length !== expected.length) return false;
  return crypto.timingSafeEqual(candidate, expected);
}

/** Les jetons de récupération ne doivent jamais être stockés en clair. */
export function digestPasswordResetToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/** Numéro d'époque de session : l'incrémenter invalide tous les jetons émis. */
export function sessionEpochOf(userId) {
  return Number(get('SELECT session_epoch FROM users WHERE id = ?', userId)?.session_epoch) || 0;
}

/** Révoque toutes les sessions existantes de l'utilisateur. */
export function revokeAllSessions(userId) {
  run('UPDATE users SET session_epoch = COALESCE(session_epoch, 0) + 1 WHERE id = ?', userId);
  if (!STATELESS) run('DELETE FROM sessions WHERE user_id = ?', userId);
  return sessionEpochOf(userId);
}

/** Ticket court (5 min) entre l'authentification primaire et la validation du TOTP. */
export function createMfaTicket(userId, source = 'mot de passe') {
  const allowedSources = new Set(['mot de passe', 'Google', 'inscription']);
  return signToken({
    uid: userId,
    mfa: true,
    source: allowedSources.has(source) ? source : 'mot de passe',
    ep: sessionEpochOf(userId),
    exp: Date.now() + 5 * 60 * 1000,
  });
}

export function readMfaTicket(ticket) {
  const payload = verifyToken(ticket);
  if (!payload?.mfa || Number(payload.ep ?? -1) !== sessionEpochOf(payload.uid)) return null;
  return payload;
}

/** Ticket temporaire, lié à l'utilisateur, au motif et au code e-mail stocké. */
export function createEmailCodeTicket(userId, challengeId, purpose, tenantId = null) {
  return signToken({
    uid: userId,
    cid: challengeId,
    purpose,
    tenantId: tenantId ?? null,
    emailCode: true,
    ep: sessionEpochOf(userId),
    exp: Date.now() + 10 * 60 * 1000,
  });
}

export function readEmailCodeTicket(ticket, purpose) {
  const payload = verifyToken(ticket);
  if (!payload?.emailCode || !payload?.cid || payload.purpose !== purpose
      || Number(payload.ep ?? -1) !== sessionEpochOf(payload.uid)) return null;
  return payload;
}

/** HMAC interne pour empreintes non réversibles (codes, adresses et contextes). */
export function authFingerprint(value) {
  return crypto.createHmac('sha256', SECRET).update(String(value)).digest('hex');
}

export function createSession(userId, epoch = sessionEpochOf(userId), { impersonatedBy = null } = {}) {
  const created = new Date();
  const expires = new Date(created.getTime() + SESSION_DAYS * 24 * 60 * 60 * 1000);
  if (STATELESS) {
    const token = signToken({
      // `typ: 'session'` distingue un vrai cookie de session des jetons signés à
      // usage unique (code e-mail, ticket TOTP). Sans ce marqueur, un ticket OTP
      // renvoyé dans une réponse JSON pouvait être rejoué comme cookie de session.
      typ: 'session',
      uid: userId, ep: epoch, exp: expires.getTime(), ...(impersonatedBy ? { imp: impersonatedBy } : {}),
    });
    return { token, expiresAt: expires.toISOString() };
  }
  const token = crypto.randomBytes(32).toString('hex');
  run(
    'INSERT INTO sessions (token, user_id, created_at, expires_at, impersonated_by) VALUES (?, ?, ?, ?, ?)',
    token,
    userId,
    created.toISOString(),
    expires.toISOString(),
    impersonatedBy,
  );
  return { token, expiresAt: expires.toISOString() };
}

export function destroySession(token) {
  if (!token) return;
  if (STATELESS) {
    // L’époque partagée révoque aussi un jeton stateless déjà copié par le navigateur.
    const payload = verifyToken(token);
    if (payload && !payload.mfa && !payload.emailCode) revokeAllSessions(payload.uid);
    return;
  }
  run('DELETE FROM sessions WHERE token = ?', token);
}

export function parseCookies(header = '') {
  return header.split(';').reduce((acc, part) => {
    const idx = part.indexOf('=');
    if (idx === -1) return acc;
    const key = part.slice(0, idx).trim();
    if (!key) return acc;
    acc[key] = decodeURIComponent(part.slice(idx + 1).trim());
    return acc;
  }, {});
}

export function sessionCookie(token, maxAgeSeconds) {
  // Cookie de session navigateur : il disparaît à la fermeture du navigateur.
  // `Max-Age` reste optionnel pour une éventuelle session explicitement persistante.
  const maxAge = Number.isFinite(maxAgeSeconds)
    ? `; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`
    : '';
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax${maxAge}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
}

export function clearCookie() {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
}

const MFA_LOGIN_COOKIE = 'sna_mfa_login';
export function mfaLoginCookie(ticket) {
  return `${MFA_LOGIN_COOKIE}=${encodeURIComponent(ticket)}; Path=/api/auth/mfa; HttpOnly; SameSite=Lax; Max-Age=300${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
}

export function clearMfaLoginCookie() {
  return `${MFA_LOGIN_COOKIE}=; Path=/api/auth/mfa; HttpOnly; SameSite=Lax; Max-Age=0${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`;
}

export function userFromRequest(req) {
  const token = parseCookies(req.headers.cookie).sna_session;
  if (!token) return null;

  if (STATELESS) {
    const payload = verifyToken(token);
    // N'accepter qu'un vrai jeton de session : jamais un ticket à usage unique
    // (code e-mail `emailCode`/`cid`/`purpose` ou ticket TOTP `mfa`), même valide
    // et signé. Les sessions récentes portent `typ: 'session'`; les anciennes ne
    // l'ont pas encore, on les tolère tant qu'elles ne portent aucun marqueur de ticket.
    if (!payload || payload.mfa || payload.emailCode || payload.cid || payload.purpose
        || (payload.typ && payload.typ !== 'session') || payload.ep === undefined) return null;
    const user = selectUser(payload.uid);
    if (!user || user.deleted_at) return null;
    // Révocation globale : un jeton d'une époque antérieure n'est plus valable.
    const epoch = Number(get('SELECT session_epoch FROM users WHERE id = ?', user.id)?.session_epoch) || 0;
    if (Number(payload.ep ?? 0) < epoch) return null;
    return { ...toUser(user), impersonatedBy: payload.imp ?? null };
  }

  const row = get(
    `SELECT u.id, u.email, u.name, u.role, u.phone, u.title, u.avatar_color, u.profile_photo,
            u.platform_role, u.tenant_id, u.home_tenant_id, u.staff_role, u.status,
            u.must_change_password, u.deleted_at, u.ministry_id, u.ministry_unit_id,
            u.ministry_role_id, s.expires_at, s.impersonated_by
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token = ?`,
    token,
  );
  if (!row) return null;
  if (row.deleted_at) { destroySession(token); return null; }
  if (new Date(row.expires_at).getTime() < Date.now()) {
    destroySession(token);
    return null;
  }
  return { ...toUser(row), token, impersonatedBy: row.impersonated_by ?? null };
}

/**
 * Pendant un accès support, l'agent ne peut ni retirer de l'argent, ni changer
 * les réglages financiers, ni modifier la sécurité du compte de l'établissement.
 * Les lectures restent ouvertes pour l'assistance.
 */
const SUPPORT_BLOCKED_WRITES = [
  /^\/api\/finance\/(settings|withdrawals)(\/|$)/,
  /^\/api\/auth\/(password|profile|mfa)(\/|$)/,
];

/**
 * Identifiant porté par un jeton signé (mode sans état), même si la ligne de
 * session ou l'utilisateur manquent sur cette instance. Sert à retenter après
 * un rechargement de l'instantané distant.
 */
export function sessionUserId(req) {
  const token = parseCookies(req.headers.cookie).sna_session;
  if (!token) return null;
  const payload = verifyToken(token);
  if (!payload?.uid) return null;
  // Un ticket à usage unique (code e-mail, TOTP) ne doit pas déclencher de
  // rechargement d'instantané comme s'il s'agissait d'une session valide.
  if (payload.mfa || payload.emailCode || payload.cid || payload.purpose
      || (payload.typ && payload.typ !== 'session')) return null;
  // Un profil-témoin est volontairement absent de l'authentification : ne pas
  // tenter de le restaurer depuis un ancien instantané Supabase.
  if (get('SELECT deleted_at FROM users WHERE id = ?', payload.uid)?.deleted_at) return null;
  return payload.uid;
}

/**
 * Le compte peut manquer sur une instance serverless qui a restauré un
 * instantané antérieur : on recharge alors l'instantané distant et on réessaie,
 * au lieu de renvoyer l'utilisateur à l'écran de connexion (déconnexion
 * « surprise » signalée en production).
 */
export async function requireAuth(req, res, next) {
  let user = userFromRequest(req);
  if (!user) {
    const uid = sessionUserId(req);
    if (uid) {
      try {
        const pull = await pullLatest();
        if (pull?.reloaded) user = userFromRequest(req);
      } catch { /* rechargement indisponible : on répond 401 ci-dessous */ }
    }
  }
  if (!user) {
    return res.status(401).json({
      error: 'Votre session a expiré. Reconnectez-vous : votre compte et vos données sont conservés.',
    });
  }
  if (user.status === 'suspendu') {
    return res.status(403).json({
      error: "Votre accès a été suspendu par la direction de l'établissement. Contactez-la pour le réactiver.",
      code: 'COMPTE_SUSPENDU',
    });
  }
  if (user.impersonatedBy && req.method !== 'GET'
      && SUPPORT_BLOCKED_WRITES.some((pattern) => pattern.test(String(req.originalUrl).split('?')[0]))) {
    return res.status(403).json({
      error: "Action bloquée pendant un accès d'assistance : retraits, réglages financiers et sécurité du compte restent réservés à l'établissement.",
      code: 'ACCES_ASSISTANCE_RESTREINT',
    });
  }
  // Un ancien jeton ne doit jamais rouvrir l'espace d'un établissement supprimé,
  // même si une ligne de compte orpheline subsiste dans une copie historique.
  if (user.tenantId && !get('SELECT id FROM tenants WHERE id = ?', user.tenantId)) {
    return res.status(403).json({
      error: "L'établissement lié à ce compte n'est plus disponible. Contactez l'assistance.",
      code: 'ETABLISSEMENT_INDISPONIBLE',
    });
  }
  // Un mot de passe provisoire n'ouvre qu'aux routes de lecture d'état et de
  // changement du mot de passe. Le contrôle côté serveur reste effectif même
  // si le client ignore l'indicateur ou tente une API directement.
  if (user.mustChangePassword) {
    const paths = [req.originalUrl, req.url, `${req.baseUrl ?? ''}${req.url ?? ''}`]
      .filter(Boolean).map((value) => String(value).split('?')[0]);
    const allowed = paths.some((candidate) => candidate === '/api/auth/me'
      || candidate === '/api/auth/password'
      || candidate === '/auth/me'
      || candidate === '/auth/password');
    if (!allowed) {
      return res.status(403).json({
        error: 'Votre mot de passe provisoire doit être remplacé avant d’accéder à l’application.',
        code: 'MUST_CHANGE_PASSWORD',
      });
    }
  }
  // Un rôle non reconnu ne doit pas hériter par défaut des droits direction.
  // Tout futur rôle étudiant nécessite une matrice d'accès explicite avant activation.
  if (user.role === 'student') {
    // Sur Vercel, l'URL publique est réécrite en `/api?__p=…` avant Express :
    // examiner aussi le chemin routé/baseUrl, sans élargir la liste des API.
    const paths = [req.originalUrl, req.url, `${req.baseUrl ?? ''}${req.url ?? ''}`]
      .filter(Boolean).map((value) => String(value).split('?')[0]);
    const hasPath = (path) => paths.some((candidate) => candidate === path || candidate.startsWith(`${path}/`));
    const studentEndpoint = hasPath('/api/auth/me')
      || hasPath('/api/auth/password')
      || hasPath('/api/student-portal')
      || hasPath('/api/resource-shop')
      || hasPath('/api/messages')
      || hasPath('/api/learning/tutor');
    if (!studentPortalEnabled() || !studentEndpoint || !studentIdentity(db, user.id)) {
      return res.status(403).json({ error: 'Ce profil ne dispose pas de cet accès.' });
    }
  } else if (!['admin', 'teacher', 'parent', 'staff'].includes(user.role)) {
    return res.status(403).json({ error: 'Ce profil ne dispose pas encore d’accès.' });
  }
  // Personnel non direction : seuls les domaines de son rôle sont ouverts.
  // Le contrôle est fait ici, une fois, pour toutes les routes authentifiées.
  if (user.role === 'staff' || user.role === 'teacher') {
    const module = moduleForPath(req.originalUrl || req.url);
    if (module && !userCanAccessStaffModule(user, module)) {
      return res.status(403).json({
        error: `Votre rôle (${user.staffRoleLabel ?? 'personnel'}) ne donne pas accès à ce domaine. La direction peut l'élargir depuis Équipe.`,
        code: 'ACCES_MODULE_REFUSE',
      });
    }
  }
  req.user = user;
  next();
}

export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ error: 'Non authentifié.' });
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ error: "Votre profil n'a pas accès à cette action." });
    }
    next();
  };
}

export { SESSION_COOKIE };
