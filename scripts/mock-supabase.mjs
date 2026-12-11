/**
 * Faux PostgREST : suffisant pour tester la persistance (instantané, verrou
 * d'écriture, journal) sans toucher au vrai projet Supabase.
 *
 * Utilisé par `scripts/check-durability.mjs` : deux instances de l'application
 * partagent cet état, comme deux fonctions serverless en production.
 */
import http from 'node:http';

const state = {
  version: 0,
  payload: null,
  updatedAt: null,
  locks: new Map(), // id -> { holder, expiresAt (ms) }
};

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
    return json(res, 200, { version: state.version, payload: state.payload, updatedAt: state.updatedAt, bytes: state.payload ? state.payload.length : 0 });
  }

  // Journal / tables annexes : on accepte sans rien stocker.
  if (url.pathname === '/rest/v1/access_events') return json(res, 201);

  if (url.pathname === '/rest/v1/app_state') {
    if (req.method === 'GET') {
      if (!state.payload) return json(res, 200, []);
      const select = url.searchParams.get('select') || 'version,payload,updated_at';
      if (select.trim() === 'version') return json(res, 200, [{ version: state.version }]);
      return json(res, 200, [{ version: state.version, payload: state.payload, updated_at: state.updatedAt }]);
    }
    if (req.method === 'POST') {
      // Upsert (on_conflict=id)
      if (Number(body.version) <= 0) return json(res, 400, { message: 'version invalide' });
      state.version = Number(body.version);
      state.payload = body.payload;
      state.updatedAt = body.updated_at ?? new Date().toISOString();
      return json(res, 201);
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
  if (url.pathname.startsWith('/auth/v1/')) return json(res, 200, { ok: true });
  if (url.pathname.startsWith('/rest/v1/')) return json(res, 201, []);

  return json(res, 404, { message: `route inconnue ${req.method} ${url.pathname}` });
});

const port = Number(process.env.MOCK_PORT || 3610);
server.listen(port, '127.0.0.1', () => {
  console.log(`[mock-supabase] écoute sur http://127.0.0.1:${port}`);
});

export const mockState = state;
