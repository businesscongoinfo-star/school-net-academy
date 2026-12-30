/**
 * Persistance de l'état applicatif dans Supabase.
 *
 * Sur Vercel, le système de fichiers est éphémère : la base SQLite vit dans /tmp
 * et chaque instance repart de zéro. On conserve donc un instantané compressé
 * de la base dans la table Supabase `app_state` (colonne `payload`, base64+zlib) :
 *
 *   • au démarrage  → `restore()` réécrit le fichier local avant l'ouverture ;
 *   • après écriture → `flush()` renvoie l'instantané (débounce + waitUntil).
 *
 * Le mode est transparent : sans Supabase configuré, l'application fonctionne
 * exactement comme avant (SQLite locale).
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { rest, supabaseConfigured, logEvent } from './supabase.js';
import { DatabaseSync } from 'node:sqlite';
import { db, dbFile, isDirty, clearDirty, closeDatabase } from './db.js';

/**
 * Tables purement éphémères (journaux, métriques) : elles grossissent vite et ne
 * sont pas des données métier. On les vide **dans la copie** envoyée à Supabase
 * (jamais dans la base active) pour garder l'instantané léger — un instantané
 * trop volumineux ne pouvait plus être lu/écrit sur le plan gratuit, ce qui
 * bloquait la connexion. Les données métier ne sont jamais touchées ici.
 */
// Plafonds par table (nombre de lignes conservées) dans la COPIE envoyée à
// Supabase. Les files d'envoi (email/SMS) gardent EN PLUS toutes les lignes non
// envoyées, pour ne jamais perdre une relance en attente.
const SNAPSHOT_KEEP = {
  platform_metrics: 2000,
  login_events: 1000,
  audit_log: 1000,
  email_outbox: 150,
  sms_outbox: 150,
};

function pruneSnapshotFile(file) {
  let snap;
  try {
    snap = new DatabaseSync(file);
    const has = (t) => Boolean(snap.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t));
    const cols = (t) => snap.prepare(`PRAGMA table_info("${t}")`).all().map((r) => r.name);
    const run = (sql) => { try { snap.exec(sql); } catch (e) { console.error('[persist] purge partielle ignorée :', e?.message ?? e); } };
    for (const [t, keep] of Object.entries(SNAPSHOT_KEEP)) {
      if (!has(t)) continue;
      const keepPending = (t === 'email_outbox' || t === 'sms_outbox') && cols(t).includes('status');
      // Garde les `keep` lignes les plus récentes (par rowid), et pour les files
      // d'envoi, garde aussi toutes les lignes encore à traiter (status <> 'sent').
      const guard = keepPending ? "status = 'sent' AND " : '';
      run(`DELETE FROM "${t}" WHERE ${guard}rowid NOT IN (SELECT rowid FROM "${t}" ORDER BY rowid DESC LIMIT ${keep})`);
    }
    run('VACUUM');
  } catch (error) {
    // La purge n'est qu'une optimisation : en cas d'échec, on publie la copie complète.
    console.error('[persist] purge de l’instantané ignorée :', error?.message ?? error);
  } finally {
    try { snap?.close(); } catch { /* déjà fermé */ }
  }
}

/**
 * Identifiant de l'instantané. Deux déploiements distincts (Vercel et Render,
 * par exemple) doivent utiliser des identifiants différents : sinon ils
 * partageraient le même état et se remplaceraient l'un l'autre.
 */
const STATE_ID = (process.env.SNAPSHOT_ID || 'main').trim() || 'main';
let localVersion = 0;
let restoredOnce = false;
let timer = null;
let flushing = null;
let lastSyncAt = null;
let lastError = null;
let lastPullAt = 0;
/** Dernière copie d'historique conservée (une toutes les 30 minutes). */
let lastHistoryAt = 0;

/**
 * Identité de cette instance (processus). Elle sert de propriétaire du verrou
 * d'écriture : un seul serveur publie un instantané à la fois, les autres
 * attendent puis repartent de la version fraîche.
 */
const HOLDER = `${(process.env.VERCEL_REGION || 'node')}:${process.pid}:${Math.random().toString(36).slice(2, 8)}`;
const LEASE_TTL_MS = Number(process.env.WRITE_LEASE_TTL_MS || 120_000);
/** null = pas encore testé, true = RPC disponible, false = projet sans verrou. */
let lockSupported = null;
let lockWarned = false;
let leased = false;
let leaseRenewal = null;
/** Vrai pendant qu'une requête écrit : les sauvegardes différées sont retenues. */
let writeInFlight = 0;
/** File d'attente des écritures au sein du processus. */
let writeQueue = Promise.resolve();

const TMP_SNAPSHOT = () => path.join(path.dirname(dbFile()), `.snapshot-${process.pid}.db`);

export const persistenceMode = () => (supabaseConfigured ? 'supabase' : 'local');

async function fetchState(timeout) {
  const rows = await rest(`/app_state?id=eq.${STATE_ID}&select=version,payload,updated_at`, timeout ? { timeout } : {});
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

/** Version distante seule (contrôle anti-écrasement, réponse minuscule). */
async function remoteVersion(timeout) {
  const rows = await rest(`/app_state?id=eq.${STATE_ID}&select=version`, timeout ? { timeout } : {});
  return Array.isArray(rows) && rows[0] ? Number(rows[0].version ?? 0) : 0;
}

/** Recharge l'instantané distant dans le fichier SQLite local (avant ouverture). */
export async function restore() {
  if (!supabaseConfigured) return { restored: false, mode: 'local' };
  try {
    // L'instantané complet (toute la base gzippée) peut peser plusieurs Mo. Sur
    // une instance gratuite, deux téléchargements en parallèle se partageaient la
    // bande passante et se ralentissaient mutuellement : un instantané de ~17 Mo
    // dépassait alors le délai et le service démarrait sur une base VIDE, ce qui
    // refusait toutes les connexions (« identifiants incorrects »). On télécharge
    // donc UN SEUL flux à la fois, avec un délai large et paramétrable
    // (SUPABASE_RESTORE_TIMEOUT_MS), et on réessaie en cas d'échec réseau.
    const perAttempt = Math.min(300_000, Math.max(20_000, Number(process.env.SUPABASE_RESTORE_TIMEOUT_MS || 180_000)));
    const maxRounds = Math.min(4, Math.max(1, Number(process.env.SUPABASE_RESTORE_RETRIES || 1)));
    const attempts = [];
    // Préchauffage léger de la connexion (DNS, réveil) sans télécharger le payload.
    void remoteVersion(8_000).catch(() => null);
    let state = null;
    const started = Date.now();
    for (let round = 1; round <= maxRounds && !state?.payload; round += 1) {
      try {
        state = await fetchState(perAttempt);
        // Résolu sans erreur mais sans instantané : base neuve → démarrer tout de
        // suite sur une base vierge, inutile de réessayer.
        if (!state?.payload) {
          attempts.push(`instantané absent (essai ${round}, ${Date.now() - started} ms)`);
          break;
        }
      } catch (error) {
        attempts.push(`${error?.errors?.map((e) => e?.message).join(' | ') || error.message} (essai ${round}, ${Date.now() - started} ms)`);
        // Pause avant une nouvelle tentative (Supabase lent ou réveil en cours).
        if (round < maxRounds) await new Promise((resolve) => setTimeout(resolve, 2_000));
      }
    }
    if (!state?.payload) {
      lastError = attempts.join(' · ') || 'instantané distant introuvable';
      console.error('[persist] restauration impossible :', lastError);
      return { restored: false, mode: 'supabase', version: 0, attempts };
    }
    const buffer = zlib.gunzipSync(Buffer.from(state.payload, 'base64'));
    fs.mkdirSync(path.dirname(dbFile()), { recursive: true });
    // La base a pu être ouverte avant la fin du téléchargement (purge des
    // métriques, amorçage de modules…) : on referme pour que le fichier
    // restauré soit bien celui que le processus lira ensuite.
    closeDatabase();
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(`${dbFile()}${suffix}`, { force: true });
    fs.writeFileSync(dbFile(), buffer);
    localVersion = Number(state.version ?? 0);
    restoredOnce = true;
    lastSyncAt = new Date().toISOString();
    return { restored: true, mode: 'supabase', version: localVersion, bytes: buffer.length };
  } catch (error) {
    lastError = String(error.message);
    console.error('[persist] restauration impossible :', error.message);
    return { restored: false, mode: 'supabase', error: lastError };
  }
}

/**
 * Recharge l'instantané distant dans la base locale, sans redémarrer : utilisé
 * quand une autre instance a publié des données plus récentes que les nôtres.
 */
async function reloadRemote(expectedVersion) {
  const state = await fetchState();
  if (!state?.payload) return { reloaded: false };
  const version = Number(state.version ?? 0);
  if (version && expectedVersion && version < expectedVersion) return { reloaded: false };

  const buffer = zlib.gunzipSync(Buffer.from(state.payload, 'base64'));
  const target = path.join(path.dirname(dbFile()), `.reload-${process.pid}.db`);
  const escape = (value) => value.replace(/'/g, "''");
  fs.writeFileSync(target, buffer);

  // La copie est appliquée **dans une transaction** : en cas d'incompatibilité
  // de schéma, la base locale reste intacte au lieu d'être vidée à moitié.
  db.exec('PRAGMA foreign_keys = OFF;');
  try {
    db.exec(`ATTACH DATABASE '${escape(target)}' AS fresh;`);
    try {
      const tables = db.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
      ).all().map((row) => row.name);
      db.exec('BEGIN IMMEDIATE;');
      try {
        for (const table of tables) {
          db.exec(`DELETE FROM main."${table}";`);
          db.exec(`INSERT INTO main."${table}" SELECT * FROM fresh."${table}";`);
        }
        db.exec('COMMIT;');
      } catch (error) {
        try { db.exec('ROLLBACK;'); } catch { /* rien à annuler */ }
        throw error;
      }
    } finally {
      try { db.exec('DETACH DATABASE fresh;'); } catch { /* déjà détachée */ }
    }
    localVersion = version || localVersion;
    restoredOnce = true;
    clearDirty();
    lastSyncAt = new Date().toISOString();
    // Un instantané publié par une instance plus ancienne peut ne pas contenir
    // les dernières tables ou colonnes : on rejoue la migration tout de suite,
    // sinon une page récente (Équipe, Cantine…) répondrait 500 après le
    // rechargement, jusqu'au prochain démarrage à froid.
    try {
      const { migrate } = await import('./db.js');
      migrate();
    } catch (error) {
      lastError = `migration après rechargement : ${error?.message ?? error}`;
    }
    // La migration et ses rattachements sont idempotents : chaque instance les rejoue au
    // démarrage et au rechargement. Ne pas les republier ici : sinon chaque connexion après
    // une publication d'une autre instance renvoyait tout l'instantané (boucle de publications).
    clearDirty();
    return { reloaded: true, version };
  } catch (error) {
    lastError = `rechargement impossible : ${error.message}`;
    console.error('[persist]', lastError);
    return { reloaded: false, error: lastError };
  } finally {
    db.exec('PRAGMA foreign_keys = ON;');
    fs.rmSync(target, { force: true });
  }
}

/** Vrai pendant qu'une écriture (de n'importe quelle requête) est en cours. */
export const writeBusy = () => writeInFlight > 0;

/**
 * Se met à niveau avec l'instantané distant le plus récent, sans restriction de
 * fréquence. Utilisé juste avant une écriture : on ne publie jamais une copie
 * construite sur un état périmé (c'est ce qui faisait disparaître un compte
 * fraîchement créé).
 */
export async function forceReload() {
  if (!supabaseConfigured) return { reloaded: false, mode: 'local' };
  try {
    const version = await remoteVersion(6_000);
    if (!version || version <= localVersion) return { reloaded: false, upToDate: true };
    return await reloadRemote(version);
  } catch (error) {
    return { reloaded: false, error: String(error?.message ?? error) };
  }
}

/**
 * Abandonne un changement local non publié et recharge exactement le dernier
 * instantané durable. Utilisé quand une préparation d'archive ou une suppression
 * ne peut pas confirmer sa publication sur le stockage partagé.
 */
export async function restorePublishedSnapshot() {
  if (!supabaseConfigured) return { reloaded: false, mode: 'local' };
  try {
    const state = await fetchState();
    if (!state?.payload) return { reloaded: false, error: 'instantané durable introuvable' };
    return { ...(await reloadRemote(Number(state.version ?? 0))), mode: 'supabase' };
  } catch (error) {
    return { reloaded: false, error: String(error?.message ?? error), mode: 'supabase' };
  }
}

/* ------------------------- Verrou d'écriture (bail) ----------------------- */

async function claimLease(timeoutMs) {
  if (!supabaseConfigured) return { held: false, mode: 'local' };
  if (lockSupported === false) return { held: false, mode: 'unsupported' };
  const deadline = Date.now() + Math.max(1_000, timeoutMs);
  let wait = 150;
  for (;;) {
    try {
      const claimed = await rest('/rpc/claim_lock', {
        method: 'POST',
        body: { p_id: STATE_ID, p_holder: HOLDER, p_ttl_ms: LEASE_TTL_MS },
        timeout: 6_000,
      });
      lockSupported = true;
      if (claimed === true || claimed?.claim_lock === true) return { held: true, mode: 'lease' };
    } catch (error) {
      const message = String(error?.message ?? error);
      // Projet Supabase sans la fonction (migration non appliquée) : on continue
      // sans verrou plutôt que de bloquer toutes les écritures.
      // Toute réponse 4xx (fonction absente, droits refusés, schéma en cache
      // obsolète) est définitive : inutile de réessayer à chaque écriture.
      if (/^Supabase 4\d\d/.test(message) || /does not exist|schema cache|PGRST202/i.test(message)) {
        if (lockSupported !== true) {
          lockSupported = false;
          if (!lockWarned) {
            lockWarned = true;
            console.warn('[persist] verrou d’écriture indisponible (migration app_locks non appliquée) : écritures protégées uniquement par le contrôle de version.');
          }
        }
        return { held: false, mode: 'unsupported' };
      }
      // Incident réseau : on réessaie jusqu'à l'échéance.
    }
    if (Date.now() >= deadline) return { held: false, mode: 'timeout' };
    await new Promise((resolve) => setTimeout(resolve, wait));
    wait = Math.min(500, Math.round(wait * 1.4));
  }
}

async function releaseLease(holder = HOLDER) {
  if (!supabaseConfigured || lockSupported === false) return false;
  try {
    await rest('/rpc/release_lock', {
      method: 'POST',
      body: { p_id: STATE_ID, p_holder: holder },
      timeout: 5_000,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Ouvre une fenêtre d'écriture exclusive :
 *   1. file d'attente dans le processus (une écriture à la fois) ;
 *   2. bail inter-instances dans Supabase ;
 *   3. remise à niveau sur l'instantané le plus récent.
 * `commit()` publie, `release()` rend le bail (toujours, même en cas d'erreur).
 */
export async function beginWrite({ timeoutMs = 4_000 } = {}) {
  if (!supabaseConfigured) {
    return {
      durable: false,
      leased: false,
      reload: { reloaded: false, mode: 'local' },
      commit: async () => ({ ok: true, published: false, mode: 'local' }),
      release() {},
    };
  }

  // 1. Sérialisation dans le processus.
  const previous = writeQueue;
  let releaseQueue = () => {};
  writeQueue = new Promise((resolve) => { releaseQueue = resolve; });
  await previous.catch(() => {});

  writeInFlight += 1;
  const lease = await claimLease(timeoutMs);
  leased = lease.held;

  // 2. Bail renouvelé tant que la requête dure (import de plusieurs centaines
  //    de lignes, export massif…) pour qu'aucune autre instance ne prenne le
  //    relais au milieu d'une écriture.
  if (lease.held) {
    leaseRenewal = setInterval(() => {
      void rest('/rpc/claim_lock', {
        method: 'POST',
        body: { p_id: STATE_ID, p_holder: HOLDER, p_ttl_ms: LEASE_TTL_MS },
        timeout: 5_000,
      }).catch(() => null);
    }, Math.max(10_000, Math.round(LEASE_TTL_MS / 3)));
    leaseRenewal.unref?.();
  }

  // 3. On part toujours de l'état le plus récent.
  const reload = await forceReload().catch((error) => ({ reloaded: false, error: String(error?.message ?? error) }));

  let released = false;
  return {
    durable: true,
    leased: lease.held,
    leaseMode: lease.mode,
    reload,
    async commit() {
      if (!isDirty()) return { ok: true, published: false };
      const result = await flush();
      if (result?.saved) return { ok: true, published: true, version: result.version };
      if (result?.stale) {
        return { ok: false, published: false, stale: true, error: result.error || 'instantané distant plus récent' };
      }
      return { ok: false, published: false, error: result?.error || 'publication impossible' };
    },
    release() {
      if (released) return;
      released = true;
      if (leaseRenewal) { clearInterval(leaseRenewal); leaseRenewal = null; }
      writeInFlight = Math.max(0, writeInFlight - 1);
      if (lease.held) void releaseLease().catch(() => null);
      leased = false;
      releaseQueue();
    },
  };
}

/**
 * Middleware Express : toute requête qui modifie l'état passe par une fenêtre
 * d'écriture exclusive et **la réponse n'est envoyée qu'une fois l'instantané
 * publié**. Le client ne reçoit donc jamais « c'est enregistré » pour une
 * écriture qui n'a pas survécu (c'était la cause des comptes qui disparaissent
 * et des « identifiants incorrects » juste après une inscription).
 */
export function writeGuard() {
  const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
  return async function durableWrites(req, res, next) {
    const path = String(req.path || req.url || '');
    // Le compteur n'accepte aucune donnée de requête; son incrément est atomique
    // directement dans Supabase et ne doit pas sérialiser les pages visitées.
    if (req.method === 'POST' && path === '/api/page-views') return next();
    // Déconnexion : la révocation est écrite tout de suite dans la base locale,
    // la réponse part sans attendre le verrou ni la publication. La synchro
    // différée (markDirty → scheduleSync) puis la fin de réponse la publient.
    if (req.method === 'POST' && path === '/api/auth/logout') return next();
    // Connexion : pas de verrou ni de publication avant réponse. Une connexion réussie
    // n'écrit que son journal et sa date (publiés en différé, voir scheduleSync). Les écritures
    // critiques d'un échec (compteur partagé anti force brute) et l'usage d'un code sont faites
    // sous verrou dans la route (withLockedWrite), avant la réponse.
    if (req.method === 'POST' && path === '/api/auth/login') return next();
    const oauthCallback = req.method === 'GET' && path === '/api/auth/oauth/google/callback';
    const gmailOAuthCallback = req.method === 'GET' && path === '/api/platform/gmail-inbox/oauth/callback';
    const gmailInboxCron = req.method === 'GET' && path === '/api/cron/gmail-inbox';
    const gmailInboxMutation = MUTATING.has(req.method) && /^\/api\/platform\/gmail-inbox(?:\/|$)/.test(path);
    const durableRead = oauthCallback || gmailOAuthCallback || gmailInboxCron;
    if (!supabaseConfigured || (!MUTATING.has(req.method) && !durableRead) || !path.startsWith('/api')) return next();

    const financialArchive = req.method === 'POST' && /^\/api\/platform\/financial-records\/(subscription|school_payment)\/[^/]+\/(archive|restore)$/.test(path);
    const emailCodeMutation = req.method === 'POST' && /^\/api\/auth\/email-code\/(verify|resend)$/.test(path);
    const withdrawalMutation = req.method === 'POST' && /^\/api\/finance\/withdrawals(?:\/challenge)?$/.test(path);
    const closureMutation = (req.method === 'POST' && /^\/api\/schools\/[^/]+\/(closure-code|closure-request)$/.test(path))
      || (req.method === 'DELETE' && /^\/api\/schools\/[^/]+$/.test(path));
    const tenantArchivePreparation = req.method === 'POST' && /^\/api\/platform\/tenants\/[^/]+\/archive$/.test(path);
    const tenantDeletion = req.method === 'DELETE' && /^\/api\/platform\/tenants\/[^/]+$/.test(path);
    const impersonationMutation = req.method === 'POST'
      && /^\/api\/platform\/tenants\/[^/]+\/impersonate(?:\/confirm)?$/.test(path);
    const protectedAuth = ['/api/auth/mfa/verify', '/api/platform/signup'].includes(path)
      || oauthCallback || gmailOAuthCallback || gmailInboxCron || gmailInboxMutation
      || financialArchive || emailCodeMutation || withdrawalMutation || closureMutation
      || tenantArchivePreparation || tenantDeletion || impersonationMutation;
    const protectedError = financialArchive || tenantArchivePreparation ? 'Archivage temporairement indisponible. Réessayez.'
      : tenantDeletion
        ? 'Suppression sécurisée temporairement indisponible. Aucune suppression n’a été confirmée; réessayez.'
        : gmailOAuthCallback || gmailInboxCron || gmailInboxMutation
          ? 'Synchronisation Gmail temporairement indisponible. Réessayez dans un instant.'
          : withdrawalMutation || closureMutation || impersonationMutation
            ? 'Opération sécurisée temporairement indisponible. Réessayez dans un instant.'
            : 'Connexion temporairement indisponible. Réessayez dans un instant.';
    let ctx;
    try {
      ctx = await beginWrite();
    } catch {
      if (protectedAuth) return res.status(503).json({ error: protectedError });
      return next();
    }

    // Pour les limites de connexion, refuser les tentatives si le verrou partagé
    // est indisponible : un compteur local ne protège pas les autres instances.
    if (protectedAuth && (!ctx.leased || ctx.reload?.error)) {
      ctx.release();
      return res.status(503).json({ error: protectedError });
    }
    let done = false;
    const originalEnd = res.end.bind(res);

    const release = () => {
      if (done) return;
      done = true;
      try { ctx.release(); } catch { /* ignoré */ }
    };

    const sendPersistenceFailure = (detail) => {
      try {
        const payload = JSON.stringify({
          error: tenantDeletion
            ? "La suppression n'a pas pu être confirmée dans le stockage partagé. L'archive préalable reste la copie de sécurité; actualisez et vérifiez l'état avant de réessayer."
            : "L'enregistrement n'a pas pu être confirmé. Vos données n'ont pas été modifiées : réessayez dans un instant.",
          code: 'PERSISTANCE_NON_CONFIRMEE',
          detail: detail ? String(detail).slice(0, 300) : null,
        });
        res.statusCode = 503;
        res.removeHeader('Content-Length');
        res.removeHeader('ETag');
        res.removeHeader('Set-Cookie');
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        originalEnd(payload, 'utf8');
      } catch {
        try { originalEnd(); } catch { /* ignoré */ }
      }
    };

    res.end = (chunk, encoding, callback) => {
      if (done) return originalEnd(chunk, encoding, callback);
      Promise.resolve()
        .then(() => ctx.commit())
        .then((result) => {
          if (result?.ok || (res.statusCode >= 400 && !protectedAuth)) {
            // Une réponse en erreur n'a rien promis : on la laisse passer.
            release();
            return originalEnd(chunk, encoding, callback);
          }
          release();
          return sendPersistenceFailure(result?.error);
        })
        .catch((error) => {
          release();
          sendPersistenceFailure(error?.message);
        });
      return res;
    };

    res.on('close', release);
    res.on('error', release);
    next();
  };
}

/** Produit un instantané cohérent de la base (VACUUM INTO) et le téléverse. */
async function pushSnapshot() {
  if (!supabaseConfigured || !isDirty()) return { saved: false };

  /**
   * Toute publication est sérialisée : celle d'une requête utilisateur tient déjà
   * le bail (voir beginWrite), mais une sauvegarde de démarrage ou du minuteur
   * doit aussi l'obtenir. Sans cela, deux instances peuvent publier en même
   * temps et une copie légèrement plus ancienne peut atterrir la dernière.
   */
  let ownLease = false;
  if (!leased) {
    const got = await claimLease(3_000).catch(() => ({ held: false, mode: 'error' }));
    if (got.held) {
      ownLease = true;
      leased = true;
    } else if (got.mode !== 'unsupported') {
      // Une autre instance publie : on réessaiera (minuteur ou requête suivante).
      return { saved: false, deferred: true, error: 'publication en cours sur une autre instance' };
    }
  }
  try {
    return await publishSnapshot();
  } finally {
    if (ownLease) {
      leased = false;
      await releaseLease().catch(() => null);
    }
  }
}

/** Corps de la publication (le bail est déjà tenu par l'appelant). */
async function publishSnapshot() {

  /**
   * Anti-écrasement : l'instantané est une copie **entière** de la base. Si une
   * autre instance a publié une version plus récente que celle chargée ici
   * (inscription, paiement, note saisis sur une autre instance serverless),
   * publier notre copie effacerait ces données. On refuse donc la publication
   * et on recharge l'instantané distant : la prochaine requête repartira d'une
   * base à jour. Mieux vaut perdre l'écriture locale (souvent une session) que
   * les données d'un autre utilisateur.
   */
  try {
    const version = await remoteVersion();
    if (version > localVersion) {
      lastError = `instantané distant plus récent (v${version} > v${localVersion}) : écriture locale non publiée`;
      console.error('[persist]', lastError);
      void reloadRemote(version).catch(() => null);
      return { saved: false, error: lastError, stale: true };
    }
  } catch (error) {
    lastError = `Vérification de version impossible : publication suspendue (${String(error?.message ?? error).slice(0, 120)})`;
    return { saved: false, error: lastError, blocked: true };
  }

  /**
   * Garde-fou de dernier recours : si la restauration a échoué alors qu'un
   * instantané existe déjà, la base locale est vide et la publier effacerait
   * définitivement les données de l'établissement. On refuse.
   */
  if (!restoredOnce) {
    try {
      const existing = await fetchState(6_000);
      if (existing?.payload) {
        lastError = 'restauration non confirmée : publication bloquée pour ne pas écraser un instantané existant';
        console.error('[persist]', lastError);
        return { saved: false, error: lastError, blocked: true };
      }
    } catch (error) {
      lastError = `Vérification de restauration impossible : publication suspendue (${String(error?.message ?? error).slice(0, 120)})`;
      return { saved: false, error: lastError, blocked: true };
    }
  }

  const target = TMP_SNAPSHOT();
  try {
    fs.rmSync(target, { force: true });
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    // Allège la COPIE (jamais la base active) avant l'envoi : journaux et métriques retirés.
    pruneSnapshotFile(target);
    const raw = fs.readFileSync(target);
    const payload = zlib.gzipSync(raw, { level: 6 }).toString('base64');
    const version = Math.max(Date.now(), localVersion + 1);
    // Deux tentatives : un incident réseau passager ne doit pas se traduire par
    // un « enregistré » qui n'a jamais atteint Supabase.
    let attempt = 0;
    for (;;) {
      try {
        await rest(`/app_state?on_conflict=id`, {
          method: 'POST',
          body: { id: STATE_ID, version, payload, updated_at: new Date().toISOString() },
          headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
        });
        break;
      } catch (error) {
        attempt += 1;
        const message = String(error?.message ?? error);
        const fatal = /^Supabase 4\d\d/.test(message);
        if (fatal || attempt >= 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    }
    localVersion = version;
    restoredOnce = true;
    lastSyncAt = new Date().toISOString();
    lastError = null;
    clearDirty();
    await logEvent('snapshot', { bytes: raw.length, gz: payload.length, version });
    // Copie d'historique : si une publication devait un jour écraser de bonnes
    // données, la version précédente reste récupérable (voir docs/PERSISTANCE…).
    // Une copie toutes les 30 minutes suffit : une copie à chaque écriture
    // doublait le volume envoyé à Supabase sans rien apporter de plus.
    if (Date.now() - lastHistoryAt > 30 * 60_000) {
      lastHistoryAt = Date.now();
      void keepHistory(version, payload).catch(() => null);
    }
    return { saved: true, bytes: raw.length };
  } catch (error) {
    lastError = String(error.message);
    console.error('[persist] sauvegarde impossible :', error.message);
    return { saved: false, error: lastError };
  } finally {
    fs.rmSync(target, { force: true });
  }
}

/**
 * Conserve les dernières sauvegardes sous des identifiants `main#<version>`.
 * Ce n'est jamais lu automatiquement : c'est une roue de secours, utilisable
 * depuis le tableau de bord SQL de Supabase pour revenir en arrière.
 */
async function keepHistory(version, payload, keep = 10) {
  if (!supabaseConfigured || !payload) return { kept: false };
  await rest('/app_state?on_conflict=id', {
    method: 'POST',
    body: { id: `${STATE_ID}#${version}`, version, payload, updated_at: new Date().toISOString() },
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
  });
  // Purge : on ne garde que les `keep` plus récentes.
  const rows = await rest(
    `/app_state?select=id,version&id=like.${encodeURIComponent(`${STATE_ID}#%`)}&order=version.desc`,
  );
  if (Array.isArray(rows) && rows.length > keep) {
    for (const row of rows.slice(keep)) {
      await rest(`/app_state?id=eq.${encodeURIComponent(row.id)}`, { method: 'DELETE' }).catch(() => null);
    }
  }
  return { kept: true, count: Array.isArray(rows) ? Math.min(rows.length, keep) : null };
}

/** Déclenche une sauvegarde différée (regroupement des écritures d'une requête). */
export function scheduleSync(delay = 1200) {
  if (!supabaseConfigured) return;
  // Une écriture est en cours : elle publiera elle-même (commit). Publier ici
  // enverrait un état intermédiaire, puis un autre serveur pourrait le reprendre.
  if (writeInFlight > 0) return;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    // Une écriture a commencé entre-temps : elle publiera elle-même (commit).
    if (writeInFlight > 0) return;
    void flush();
  }, delay);
  timer.unref?.();
}

/**
 * Écriture critique sous verrou : rechargement, écriture, publication confirmée,
 * puis libération. Lève une erreur (code VERROU_INDISPONIBLE ou PUBLICATION_NON_CONFIRMEE)
 * si le verrou ou la publication manquent : l'appelant ne doit alors pas confirmer l'action.
 */
export async function withLockedWrite(fn, { timeoutMs = 8_000 } = {}) {
  const ctx = await beginWrite({ timeoutMs });
  try {
    if (ctx.durable && (!ctx.leased || ctx.reload?.error)) {
      throw Object.assign(new Error('verrou ou rechargement indisponible'), { code: 'VERROU_INDISPONIBLE' });
    }
    const result = await fn();
    const committed = await ctx.commit();
    if (!committed.ok) {
      throw Object.assign(new Error(committed.error || 'publication non confirmée'), { code: 'PUBLICATION_NON_CONFIRMEE' });
    }
    return result;
  } finally {
    ctx.release();
  }
}

/** Sauvegarde immédiate (sérialisée). */
export async function flush() {
  if (!supabaseConfigured) return { saved: false };
  if (flushing) return flushing;
  flushing = pushSnapshot().finally(() => { flushing = null; });
  return flushing;
}

/**
 * Récupère le dernier instantané distant si cette instance n'a rien à publier.
 * Utilisé avant une connexion : un compte créé sur une autre instance est ainsi
 * visible immédiatement, sans attendre un redémarrage à froid.
 */
export async function pullLatest({ force = false } = {}) {
  if (!supabaseConfigured) return { reloaded: false, mode: 'local' };
  if (isDirty() && !force) return { reloaded: false, dirty: true };
  // Un rechargement complet coûte un téléchargement d'instantané : on limite à
  // un toutes les 20 secondes (les tentatives de connexion infructueuses ne
  // doivent pas marteler Supabase).
  if (!force && Date.now() - lastPullAt < 20_000) return { reloaded: false, throttled: true };
  lastPullAt = Date.now();
  try {
    const version = await remoteVersion(5_000);
    if (version && version <= localVersion) return { reloaded: false, upToDate: true };
    const result = await reloadRemote(version || null);
    return { ...result, mode: 'supabase' };
  } catch (error) {
    return { reloaded: false, error: String(error?.message ?? error) };
  }
}

/** Écriture critique : on attend la publication de l'instantané avant de répondre. */
export async function persistNow() {
  if (!supabaseConfigured) return { saved: false };
  try {
    return await flush();
  } catch (error) {
    lastError = String(error?.message ?? error);
    return { saved: false, error: lastError };
  }
}

export function persistenceStatus() {
  return {
    mode: persistenceMode(),
    version: localVersion || null,
    lastSyncAt,
    lastError,
    dirty: isDirty(),
    // Diagnostic du verrou d'écriture (voir /api/health) : un bail non pris
    // signifie que deux instances pourraient écrire en même temps.
    lease: {
      supported: lockSupported,
      held: leased,
      busy: writeInFlight > 0,
      holder: HOLDER,
    },
  };
}
