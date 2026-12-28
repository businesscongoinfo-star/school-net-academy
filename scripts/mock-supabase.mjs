/**
 * Faux PostgREST : suffisant pour tester la persistance (instantané, verrou
 * d'écriture, journal) sans toucher au vrai projet Supabase.
 *
 * Utilisé par `scripts/check-durability.mjs` : deux instances de l'application
 * partagent cet état, comme deux fonctions serverless en production.
 */
import http from 'node:http';

const state = {
  rows: new Map(), // id -> { version, payload, updated_at }
  locks: new Map(), // id -> { holder, expiresAt (ms) }
  counters: new Map(), // clé -> { attempts, since_ms }
  journal: [], // lignes de login_journal
};
const main = () => state.rows.get('main') ?? null;

const now = () => Date.now();

function json(res, status, body) {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
    });
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const body = req.method === 'GET' || req.method === 'HEAD' ? {} : await readBody(req);

  // Sonde de test : permet de lire l'instantané publié sans passer par l'appli.
  if (url.pathname === '/__dump') {
    const row = main();
    const history = [...state.rows.keys()].filter((id) => id.startsWith('main#')).length;
    return json(res, 200, {
      version: row?.version ?? 0,
      payload: row?.payload ?? null,
      updatedAt: row?.updated_at ?? null,
      bytes: row?.payload ? row.payload.length : 0,
      history,
    });
  }

  // Journal / tables annexes : on accepte sans rien stocker.
  if (url.pathname === '/rest/v1/access_events') return json(res, 201);

  // Compteurs d'échecs et journal de connexion (tables dédiées, hors instantané).
  if (url.pathname === '/rest/v1/rpc/register_login_failure') {
    if (process.env.MOCK_FAIL_COUNTERS === '1') return json(res, 500, { message: 'panne simulée' });
    const { p_key: key, p_window_ms: windowMs } = body;
    const current = state.counters.get(key);
    const fresh = current && now() - current.since_ms < Number(windowMs);
    const next = fresh ? { attempts: current.attempts + 1, since_ms: current.since_ms } : { attempts: 1, since_ms: now() };
    state.counters.set(key, next);
    return json(res, 200, [{ out_attempts: next.attempts, out_since_ms: next.since_ms }]);
  }
  if (url.pathname === '/rest/v1/rpc/peek_login_failures') {
    if (process.env.MOCK_FAIL_COUNTERS === '1') return json(res, 500, { message: 'panne simulée' });
    const current = state.counters.get(body.p_key);
    const fresh = current && now() - current.since_ms < Number(body.p_window_ms);
    return json(res, 200, [{ out_attempts: fresh ? current.attempts : 0, out_since_ms: fresh ? current.since_ms : now() }]);
  }
  if (url.pathname === '/rest/v1/rpc/clear_login_failures') {
    if (process.env.MOCK_FAIL_COUNTERS === '1') return json(res, 500, { message: 'panne simulée' });
    state.counters.delete(body.p_key);
    return json(res, 200);
  }
  if (url.pathname === '/rest/v1/login_attempt_counters') {
    if (process.env.MOCK_FAIL_COUNTERS === '1') return json(res, 500, { message: 'panne simulée' });
    const key = (url.searchParams.get('key') ?? '').replace(/^eq\./, '');
    if (req.method === 'DELETE') { state.counters.delete(key); return json(res, 204); }
    const row = state.counters.get(key);
    return json(res, 200, row ? [row] : []);
  }
  if (url.pathname === '/rest/v1/login_journal') {
    if (req.method === 'POST') { state.journal.push(body); return json(res, 201); }
    const userFilter = url.searchParams.get('user_id') ?? '';
    const match = (row) => {
      if (userFilter.startsWith('eq.')) return row.user_id === userFilter.slice(3);
      if (userFilter.startsWith('in.(')) return userFilter.slice(4, -1).split(',').includes(row.user_id);
      return true;
    };
    if (req.method === 'DELETE') { state.journal = state.journal.filter((row) => !match(row)); return json(res, 204); }
    if (req.method === 'PATCH') { state.journal.filter(match).forEach((row) => { row.email = body.email ?? null; }); return json(res, 204); }
    const rows = state.journal.filter(match).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return json(res, 200, rows.slice(0, Number(url.searchParams.get('limit') ?? rows.length)));
  }

  if (url.pathname === '/rest/v1/app_state') {
    if (req.method === 'GET') {
      const idFilter = url.searchParams.get('id') ?? 'eq.main';
      const select = (url.searchParams.get('select') || 'version,payload,updated_at').trim();
      const pick = (row) => (select === 'version' ? { version: row.version } : { ...row });
      if (idFilter.startsWith('eq.')) {
        const row = state.rows.get(idFilter.slice(3));
        return json(res, 200, row ? [pick(row)] : []);
      }
      if (idFilter.startsWith('like.')) {
        const pattern = idFilter.slice(5).replace(/%+$/, '');
        const rows = [...state.rows.entries()]
          .filter(([id]) => id.startsWith(pattern))
          .map(([, row]) => pick(row))
          .sort((a, b) => Number(b.version) - Number(a.version));
        return json(res, 200, rows);
      }
      return json(res, 200, []);
    }
    if (req.method === 'POST') {
      // Upsert (on_conflict=id)
      if (Number(body.version) <= 0) return json(res, 400, { message: 'version invalide' });
      state.rows.set(String(body.id ?? 'main'), {
        version: Number(body.version),
        payload: body.payload,
        updated_at: body.updated_at ?? new Date().toISOString(),
      });
      return json(res, 201);
    }
    if (req.method === 'DELETE') {
      const idFilter = url.searchParams.get('id') ?? '';
      if (idFilter.startsWith('eq.')) state.rows.delete(idFilter.slice(3));
      return json(res, 204);
    }
  }

  if (url.pathname === '/rest/v1/rpc/claim_lock') {
    const { p_id: id, p_holder: holder, p_ttl_ms: ttl = 120000 } = body;
    const current = state.locks.get(id);
    const free = !current || current.expiresAt <= now() || current.holder === holder;
    if (!free) return json(res, 200, false);
    state.locks.set(id, { holder, expiresAt: now() + Number(ttl) });
    return json(res, 200, true);
  }

  if (url.pathname === '/rest/v1/rpc/release_lock') {
    const current = state.locks.get(body.p_id);
    if (current && current.holder === body.p_holder) state.locks.set(body.p_id, { holder: current.holder, expiresAt: 0 });
    return json(res, 200, true);
  }

  // Supabase Auth (miroir) : création/idempotence factices.
  if (url.pathname === '/auth/v1/admin/users') return json(res, 200, { id: `auth_${Math.random().toString(36).slice(2, 8)}` });
  if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
    // Simulation de Supabase Auth : un seul compte, mot de passe et date de modification fixés par l'environnement.
    const ok = body.email === process.env.MOCK_AUTH_EMAIL && body.password === process.env.MOCK_AUTH_PASSWORD;
    if (!ok) return json(res, 400, { error: 'invalid_grant', error_description: 'Invalid login credentials' });
    return json(res, 200, { access_token: 'x', user: { id: 'auth_qa', email: body.email, updated_at: process.env.MOCK_AUTH_UPDATED } });
  }
  if (url.pathname.startsWith('/auth/v1/')) return json(res, 200, { ok: true });
  if (url.pathname.startsWith('/rest/v1/')) return json(res, 201, []);

  return json(res, 404, { message: `route inconnue ${req.method} ${url.pathname}` });
});

const port = Number(process.env.MOCK_PORT || 3610);
server.listen(port, '127.0.0.1', () => {
  console.log(`[mock-supabase] écoute sur http://127.0.0.1:${port}`);
});

export const mockState = state;
