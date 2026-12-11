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
import { db, dbFile, isDirty, clearDirty } from './db.js';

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
    // Le tout premier appel réseau d'une instance à froid peut rester bloqué
    // plusieurs secondes (résolution DNS, réveil de la fonction). On lance donc
    // deux téléchargements en parallèle : le premier règle la connexion, le
    // second aboutit (`Promise.any` ignore l'appel qui expire).
    const deadline = Date.now() + 25_000;
    const attempts = [];
    void remoteVersion(6_000).catch(() => null);
    const budget = () => Math.min(15_000, Math.max(5_000, deadline - Date.now()));
    let state = null;
    const started = Date.now();
    try {
      state = await Promise.any([
        fetchState(budget()),
        new Promise((resolve) => setTimeout(() => resolve(null), 400)).then(() => fetchState(budget())),
      ]);
      if (!state?.payload) attempts.push(`instantané absent (${Date.now() - started} ms)`);
    } catch (error) {
      attempts.push(`${error?.errors?.map((e) => e?.message).join(' | ') || error.message} (${Date.now() - started} ms)`);
    }
    if (!state?.payload) {
      lastError = attempts.join(' · ') || 'instantané distant introuvable';
      console.error('[persist] restauration impossible :', lastError);
      return { restored: false, mode: 'supabase', version: 0, attempts };
    }
    const buffer = zlib.gunzipSync(Buffer.from(state.payload, 'base64'));
    fs.mkdirSync(path.dirname(dbFile()), { recursive: true });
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

/** Produit un instantané cohérent de la base (VACUUM INTO) et le téléverse. */
async function pushSnapshot() {
  if (!supabaseConfigured || !isDirty()) return { saved: false };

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
  } catch {
    /* contrôle impossible : on tente la sauvegarde */
  }

  const target = TMP_SNAPSHOT();
  try {
    fs.rmSync(target, { force: true });
    db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
    const raw = fs.readFileSync(target);
    const payload = zlib.gzipSync(raw, { level: 6 }).toString('base64');
    const version = Math.max(Date.now(), localVersion + 1);
    await rest(`/app_state?on_conflict=id`, {
      method: 'POST',
      body: { id: STATE_ID, version, payload, updated_at: new Date().toISOString() },
      headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    });
    localVersion = version;
    restoredOnce = true;
    lastSyncAt = new Date().toISOString();
    lastError = null;
    clearDirty();
    await logEvent('snapshot', { bytes: raw.length, gz: payload.length, version });
    return { saved: true, bytes: raw.length };
  } catch (error) {
    lastError = String(error.message);
    console.error('[persist] sauvegarde impossible :', error.message);
    return { saved: false, error: lastError };
  } finally {
    fs.rmSync(target, { force: true });
  }
}

/** Déclenche une sauvegarde différée (regroupement des écritures d'une requête). */
export function scheduleSync(delay = 1200) {
  if (!supabaseConfigured) return;
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    void flush();
  }, delay);
  timer.unref?.();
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
export async function pullLatest() {
  if (!supabaseConfigured) return { reloaded: false, mode: 'local' };
  if (isDirty()) return { reloaded: false, dirty: true };
  // Un rechargement complet coûte un téléchargement d'instantané : on limite à
  // un toutes les 20 secondes (les tentatives de connexion infructueuses ne
  // doivent pas marteler Supabase).
  if (Date.now() - lastPullAt < 20_000) return { reloaded: false, throttled: true };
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
  };
}
