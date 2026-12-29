#!/usr/bin/env node
/**
 * Connexion et accès à toute heure : aucune restriction horaire ne doit bloquer une
 * direction (connexion par mot de passe, session, lecture du tableau de bord).
 * Le temps est simulé : 7 h, 12 h, 18 h, 21 h, 23 h et 3 h (heure de Brazzaville).
 */
import assert from 'node:assert/strict';
// Vérification : une session de direction garde-t-elle l'accès à toute heure ?
Object.assign(process.env, {
  NODE_ENV: 'test', DB_FILE: ':memory:', SEED_DEMO: '0', STUDENT_PORTAL_PILOT: '0',
  SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_SECRET_KEY: '',
  MAIL_PROVIDER: 'none', MAIL_RELAY_URL: '', MAIL_RELAY_SECRET: '', SMS_PROVIDER: '',
  SUPERADMIN_EMAIL: 'hours-owner@example.test', SUPERADMIN_PASSWORD: 'HoursSuperAdmin2026!',
  APP_URL: 'https://schoolnet.local.test', EMAIL_CODE_TEST_BYPASS: '1',
});
const { app, ready } = await import('../server/app.js');
await ready;
const { run } = await import('../server/db.js');
const { createSession, SESSION_COOKIE, hashPassword } = await import('../server/auth.js');
const PASSWORD = 'HoursDirection2026!';

const ts = new Date().toISOString();
run(`INSERT INTO tenants(id,name,kind,institution_type,country,country_code,currency,status,plan,created_at,updated_at)
     VALUES('tnt_h','École H','ecole','ecole','Congo-Brazzaville','CG','XAF','actif','essentiel',?,?)`, ts, ts);
run(`INSERT INTO users(id,email,password_hash,name,role,platform_role,tenant_id,home_tenant_id,created_at,updated_at,staff_role,status,must_change_password)
     VALUES('usr_h','direction-h@example.test','x','Direction H','admin',NULL,'tnt_h','tnt_h',?,?,NULL,'actif',0)`, ts, ts);
run("UPDATE users SET password_hash = ? WHERE id = 'usr_h'", hashPassword(PASSWORD));
const token = createSession('usr_h').token;
const { get: getRow } = await import('../server/db.js');

const realNow = Date.now;
let offset = 0;
class FakeDate extends Date {
  constructor(...args) { if (args.length === 0) super(realNow() + offset); else super(...args); }
  static now() { return realNow() + offset; }
}
globalThis.Date = FakeDate;

const server = app.listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;

// Heures locales de Brazzaville (UTC+1), à partir de maintenant.
const hourLocal = (h) => {
  const d = new FakeDate(realNow());
  const utcHour = (h - 1 + 24) % 24;
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), utcHour, 0, 0));
  return target.getTime() - realNow();
};
let passed = 0;
for (const h of [7, 12, 18, 21, 23, 3]) {
  offset = hourLocal(h);
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'direction-h@example.test', password: PASSWORD }) });
  assert.equal(login.status, 200, `connexion refusée à ${h} h : ${login.status}`);
  const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0] || `${SESSION_COOKIE}=${token}`;
  const me = await fetch(`${base}/api/auth/me`, { headers: { Cookie: cookie } });
  assert.equal(me.status, 200, `session refusée à ${h} h`);
  const dash = await fetch(`${base}/api/dashboard`, { headers: { Cookie: cookie } });
  assert.equal(dash.status, 200, `tableau de bord refusé à ${h} h : ${dash.status}`);
  passed += 1;
  console.log(`✔ ${String(h).padStart(2, '0')} h (Brazzaville) : connexion, session et tableau de bord OK`);
}
server.close();
console.log(`${passed} vérification(s) réussie(s)`);
process.exit(0);
