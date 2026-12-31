/**
 * Données de connexion qui changent à chaque tentative : compteurs d'échecs
 * (anti force brute, partagés entre instances) et journal de connexion.
 *
 * Elles ne sont pas dans l'instantané : en production elles vivent dans les tables
 * Supabase `login_attempt_counters` et `login_journal` (voir la migration
 * 20261101120000). Hors Supabase (développement), on retombe sur les tables locales.
 */
import { all, get, now, run, uid } from './db.js';
import { rest, supabaseConfigured } from './supabase.js';

const LOGIN_JOURNAL_LIMIT = 10;

/** Nombre d'échecs de la fenêtre courante (0 si la fenêtre est expirée). */
export async function loginFailures(key, windowMs) {
  if (supabaseConfigured) {
    // Lecture par fonction RPC (et non par GET sur la table) : même chemin que l'écriture.
    const rows = await rest('/rpc/peek_login_failures', {
      method: 'POST',
      body: { p_key: key, p_window_ms: windowMs },
      timeout: 5_000,
    });
    const row = Array.isArray(rows) ? rows[0] : rows;
    const count = Number(row?.out_attempts ?? 0);
    return { count, since: Number(row?.out_since_ms ?? Date.now()) };
  }
  const current = get('SELECT count, since FROM auth_attempt_limits WHERE key = ?', key);
  return current && Date.now() - Number(current.since) < windowMs
    ? { count: Number(current.count), since: Number(current.since) }
    : { count: 0, since: Date.now() };
}

/**
 * Enregistre un échec et renvoie le total de la fenêtre. Lève une erreur si le
 * stockage partagé ne répond pas : l'appelant doit alors refuser la connexion.
 */
export async function addLoginFailure(key, windowMs) {
  if (supabaseConfigured) {
    const rows = await rest('/rpc/register_login_failure', {
      method: 'POST',
      body: { p_key: key, p_window_ms: windowMs },
      timeout: 5_000,
    });
    const row = Array.isArray(rows) ? rows[0] : rows;
    return Number(row?.out_attempts ?? 1);
  }
  const current = get('SELECT count, since FROM auth_attempt_limits WHERE key = ?', key);
  const fresh = current && Date.now() - Number(current.since) < windowMs;
  const count = fresh ? Number(current.count) + 1 : 1;
  const since = fresh ? Number(current.since) : Date.now();
  run(`INSERT INTO auth_attempt_limits (key, count, since) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET count = excluded.count, since = excluded.since`, key, count, since);
  run('DELETE FROM auth_attempt_limits WHERE since < ?', Date.now() - 24 * 60 * 60 * 1000);
  return count;
}

/** Efface les échecs d'une clé (connexion réussie). Non bloquant : une fenêtre restante expire seule. */
export async function clearLoginFailures(key) {
  if (supabaseConfigured) {
    await rest('/rpc/clear_login_failures', { method: 'POST', body: { p_key: key }, timeout: 5_000 }).catch((error) => {
      console.warn('[login] remise à zéro des échecs non confirmée :', error?.message ?? error);
    });
    return;
  }
  run('DELETE FROM auth_attempt_limits WHERE key = ?', key);
}

/**
 * Ajoute une ligne au journal de connexion. Non bloquant : une erreur ne doit jamais
 * empêcher une connexion (ni la révéler à l'utilisateur).
 */
export async function writeLoginJournal({ user, email, ip, userAgent, status, method }) {
  const userId = user?.id ?? null;
  // Le journal se lit toujours par compte (readLoginJournal filtre sur user_id,
  // colonne obligatoire). Une tentative sans compte connu — e-mail inconnu ou
  // compte déjà supprimé — n'a aucun destinataire : on ne tente pas de
  // l'enregistrer, ce qui évitait une insertion vouée à échouer et un
  // avertissement trompeur « NOT NULL constraint failed: login_events.user_id ».
  if (!userId) return;
  const row = {
    id: uid('lg'),
    user_id: userId,
    email: user?.email ?? email ?? null,
    method,
    ip: ip || null,
    user_agent: userAgent || null,
    status,
    created_at: now(),
  };
  try {
    if (supabaseConfigured) {
      await rest('/login_journal', { method: 'POST', body: row, headers: { Prefer: 'return=minimal' }, timeout: 5_000 });
      return;
    }
    run(
      `INSERT INTO login_events (id, user_id, email, method, ip, user_agent, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      row.id, row.user_id, row.email, row.method, row.ip, row.user_agent, row.status, row.created_at,
    );
  } catch (error) {
    console.warn('[login] journal de connexion non enregistré :', error?.message ?? error);
  }
}

/** Dernières connexions d'un compte (10 au plus), du plus récent au plus ancien. */
export async function readLoginJournal(userId) {
  if (supabaseConfigured) {
    const rows = await rest(
      `/login_journal?user_id=eq.${encodeURIComponent(userId)}&order=created_at.desc&limit=${LOGIN_JOURNAL_LIMIT}`
      + '&select=status,method,ip,user_agent,created_at',
      { timeout: 5_000 },
    );
    return (Array.isArray(rows) ? rows : []).map((row) => ({
      status: row.status, method: row.method, ip: row.ip, userAgent: row.user_agent, createdAt: row.created_at,
    }));
  }
  return all(
    `SELECT status, method, ip, user_agent AS userAgent, created_at AS createdAt
       FROM login_events WHERE user_id = ? ORDER BY created_at DESC LIMIT ${LOGIN_JOURNAL_LIMIT}`,
    userId,
  );
}

/**
 * Efface le journal d'un ou plusieurs comptes supprimés. Doit être appelé lors de la
 * suppression d'un compte ou d'un établissement : le journal contient l'e-mail et l'adresse IP.
 * Renvoie false si le stockage partagé n'a pas confirmé l'effacement.
 */
export async function forgetLoginJournal(userIds) {
  const ids = [...new Set((userIds ?? []).filter(Boolean))];
  if (!ids.length) return true;
  if (!supabaseConfigured) {
    for (const id of ids) run('DELETE FROM login_events WHERE user_id = ?', id);
    return true;
  }
  try {
    for (let index = 0; index < ids.length; index += 100) {
      const chunk = ids.slice(index, index + 100).map((id) => encodeURIComponent(id)).join(',');
      await rest(`/login_journal?user_id=in.(${chunk})`, { method: 'DELETE', timeout: 8_000 });
    }
    return true;
  } catch (error) {
    console.error('[login] effacement du journal de connexion non confirmé :', error?.message ?? error);
    return false;
  }
}

/** Retire l'e-mail du journal d'un compte anonymisé (membre retiré de l'équipe). Renvoie false si non confirmé. */
export async function anonymizeLoginJournal(userIds) {
  const ids = [...new Set((userIds ?? []).filter(Boolean))];
  if (!ids.length) return true;
  if (!supabaseConfigured) {
    for (const id of ids) run('UPDATE login_events SET email = NULL WHERE user_id = ?', id);
    return true;
  }
  try {
    for (const id of ids) {
      await rest(`/login_journal?user_id=eq.${encodeURIComponent(id)}`, { method: 'PATCH', body: { email: null }, timeout: 8_000 });
    }
    return true;
  } catch (error) {
    console.error('[login] anonymisation du journal de connexion non confirmée :', error?.message ?? error);
    return false;
  }
}
