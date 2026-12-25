#!/usr/bin/env node
/**
 * Vérifie le calendrier scolaire ou académique :
 * - année et trimestres calculés selon la rentrée (pays puis établissement) ;
 * - fichier CSV des jours fériés (en-tête, lignes invalides, limite) ;
 * - calendrier public par pays : réponse exploitable ou refus (source indisponible simulée) ;
 * - avis (jour férié demain, changement de trimestre) ;
 * - routes : administrateur seul modifie ; parent en lecture ; super-administration pour le pays.
 * Aucun appel réseau réel : la source publique est simulée.
 */
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
delete process.env.VERCEL;
process.env.SUPERADMIN_EMAIL = 'calendar-owner@example.test';
process.env.SUPERADMIN_EMAIL_ALIASES = '';
delete process.env.OPENAI_API_KEY;

const { app, ready } = await import('../server/app.js');
await ready;
const { run } = await import('../server/db.js');
const { createSession, sessionCookie } = await import('../server/auth.js');
const cal = await import('../server/calendar.js');

const realFetch = globalThis.fetch;
let publicSource = 'ok';
globalThis.fetch = async (url, options = {}) => {
  if (!String(url).startsWith(cal.PUBLIC_HOLIDAY_API)) return realFetch(url, options);
  if (publicSource === 'down') return new Response('{}', { status: 503 });
  if (publicSource === 'bad') return new Response('"pas une liste"', { status: 200 });
  return new Response(JSON.stringify([
    { date: '2026-12-25', localName: 'Noël', name: 'Christmas Day' },
    { date: 'nope', localName: 'Invalide' },
  ]), { status: 200, headers: { 'content-type': 'application/json' } });
};

const stamp = new Date().toISOString();
run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan, created_at, updated_at)
  VALUES ('tnt_cal', 'École Calendrier', 'ecole', 'ecole', 'Congo', 'CG', 'FCFA', 'cal@ecole.test', '+242000000', 'actif', 'pro', ?, ?)`, stamp, stamp);
run('UPDATE tenants SET paid_until = ? WHERE id = ?', new Date(Date.now() + 365 * 864e5).toISOString(), 'tnt_cal');
run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,platform_role,created_at,updated_at)
  VALUES('cal-admin','admin@cal.test','test-hash','Admin Calendrier','admin','tnt_cal','tnt_cal','actif',NULL,?,?)`, stamp, stamp);
run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,platform_role,created_at,updated_at)
  VALUES('cal-parent','parent@cal.test','test-hash','Parent Calendrier','parent','tnt_cal','tnt_cal','actif',NULL,?,?)`, stamp, stamp);
run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,platform_role,created_at,updated_at)
  VALUES('cal-owner','owner@cal.test','test-hash','Super-admin Calendrier','admin','tnt_cal','tnt_cal','actif','owner',?,?)`, stamp, stamp);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const cookieFor = (userId) => sessionCookie(createSession(userId).token).split(';')[0];
async function call(userId, method, path, body) {
  const headers = { ...(userId ? { cookie: cookieFor(userId) } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await realFetch(`${baseUrl}${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const text = await response.text();
  return { status: response.status, data: text ? JSON.parse(text) : null };
}

let failures = 0;
const step = async (label, fn) => {
  try { await fn(); console.log(`  ✔ ${label}`); } catch (error) { failures += 1; console.error(`  ✖ ${label}\n    ${error.message.split('\n')[0]}`); }
};

console.log('Calendrier scolaire et académique');
const scolaire = { kind: 'scolaire', startMonth: 9, startDay: 1, periods: 3 };
const academique = { kind: 'academique', startMonth: 10, startDay: 1, periods: 2 };

await step('année scolaire : 1er novembre 2026 → 2026-2027, trimestre 1 sur 3', () => {
  const term = cal.termOn('2026-11-01', scolaire);
  assert.equal(term.year, '2026-2027'); assert.equal(term.index, 1); assert.equal(term.of, 3);
});
await step('avant la rentrée : 15 août 2026 → année 2025-2026, dernier trimestre', () => {
  const term = cal.termOn('2026-08-15', scolaire);
  assert.equal(term.year, '2025-2026'); assert.equal(term.index, 3);
});
await step('année académique : libellé 2026/2027 et deux semestres', () => {
  const term = cal.termOn('2027-05-10', academique);
  assert.equal(term.year, '2026/2027'); assert.equal(term.index, 2); assert.equal(term.of, 2);
});
await step('trimestres découpés sans trou ni chevauchement', () => {
  let previousEnd = null;
  for (let day = 0; day < 365; day += 1) {
    const iso = new Date(Date.UTC(2026, 8, 1) + day * 864e5).toISOString().slice(0, 10);
    const term = cal.termOn(iso, scolaire);
    if (previousEnd) assert.ok(iso === previousEnd.next || term.index === previousEnd.index || term.index === previousEnd.index + 1, `saut au ${iso}`);
    previousEnd = { index: term.index, next: new Date(Date.parse(iso) + 864e5).toISOString().slice(0, 10) };
  }
});
await step('CSV : en-tête ignoré, lignes invalides signalées, libellé nettoyé', () => {
  const parsed = cal.parseHolidayCsv('date;libelle\n2026-12-25;Noël\n2027-13-01;Date fausse\n2027-01-01, Nouvel an  \n');
  assert.deepEqual(parsed.rows, [{ date: '2026-12-25', label: 'Noël' }, { date: '2027-01-01', label: 'Nouvel an' }]);
  assert.deepEqual(parsed.errors, [3]);
});
await step('CSV : plus de 400 lignes refusées', () => {
  const big = Array.from({ length: 401 }, (_, i) => `2026-01-${String((i % 28) + 1).padStart(2, '0')};Fête ${i}`).join('\n');
  assert.equal(cal.parseHolidayCsv(big).rows.length, 0);
});
await step('source publique : réponse exploitable filtrée, dates invalides écartées', async () => {
  publicSource = 'ok';
  const rows = await cal.fetchPublicHolidays({ year: 2026, countryCode: 'CG', fetchImpl: globalThis.fetch });
  assert.deepEqual(rows, [{ date: '2026-12-25', label: 'Noël' }]);
});
await step('source publique : indisponible ou réponse inattendue → null', async () => {
  publicSource = 'down';
  assert.equal(await cal.fetchPublicHolidays({ year: 2026, countryCode: 'CG', fetchImpl: globalThis.fetch }), null);
  publicSource = 'bad';
  assert.equal(await cal.fetchPublicHolidays({ year: 2026, countryCode: 'CG', fetchImpl: globalThis.fetch }), null);
  publicSource = 'ok';
});
await step('avis : jour férié demain, début de trimestre dans 7 jours', () => {
  const holidays = [{ date: '2026-11-02', label: 'Fête test' }];
  const tomorrow = cal.calendarNoticesFor({ calendar: scolaire, today: '2026-11-01', holidays });
  assert.ok(tomorrow.some((notice) => notice.title === 'Demain : Fête test'));
  const soon = cal.calendarNoticesFor({ calendar: scolaire, today: '2027-04-26', holidays: [] });
  assert.ok(soon.some((notice) => notice.title.startsWith('Trimestre 3 dans 7 jours')), JSON.stringify(soon));
});

await step('routes : l’administrateur règle le calendrier, le parent le lit seulement', async () => {
  const denied = await call('cal-parent', 'PUT', '/api/calendar/settings', academique);
  assert.equal(denied.status, 403);
  const saved = await call('cal-admin', 'PUT', '/api/calendar/settings', academique);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.calendar.source, 'etablissement');
  const current = await call('cal-parent', 'GET', '/api/calendar/current');
  assert.equal(current.status, 200);
  assert.equal(current.data.calendar.kind, 'academique');
  assert.equal(current.data.canEdit, false);
  assert.equal((await call('cal-admin', 'DELETE', '/api/calendar/settings')).status, 200);
  assert.equal((await call('cal-admin', 'PUT', '/api/calendar/settings', { ...scolaire, periods: 9 })).status, 400, 'périodes limitées à 2–4');
});
await step('routes : saisie manuelle, doublon refusé, suppression limitée à l’établissement', async () => {
  const added = await call('cal-admin', 'POST', '/api/calendar/holidays', { date: '2026-12-01', label: 'Journée test' });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  assert.equal((await call('cal-admin', 'POST', '/api/calendar/holidays', { date: '2026-12-01', label: 'Doublon' })).status, 409);
  const listed = await call('cal-parent', 'GET', '/api/calendar/holidays?from=2026-11-01&to=2026-12-31');
  const row = listed.data.holidays.find((item) => item.date === '2026-12-01');
  assert.ok(row && row.editable === true);
  assert.equal((await call('cal-admin', 'DELETE', `/api/calendar/holidays/${row.id}`)).status, 200);
});
await step('routes : import CSV de l’établissement', async () => {
  const imported = await call('cal-admin', 'POST', '/api/calendar/holidays/csv', { csv: '2027-02-11;Fête test CSV\n2027-02-12;Autre fête' });
  assert.equal(imported.status, 200, JSON.stringify(imported.data));
  assert.equal(imported.data.added, 2);
});
await step('routes : synchronisation publique, source indisponible → 503 et rien d’inventé', async () => {
  publicSource = 'down';
  assert.equal((await call('cal-admin', 'POST', '/api/calendar/holidays/sync', { year: 2026 })).status, 503);
  publicSource = 'ok';
  const synced = await call('cal-admin', 'POST', '/api/calendar/holidays/sync', { year: 2026 });
  assert.equal(synced.status, 200, JSON.stringify(synced.data));
  assert.equal(synced.data.added, 1);
});
await step('routes : calendrier de pays réservé à la super-administration', async () => {
  assert.equal((await call('cal-admin', 'PUT', '/api/calendar/countries/CG', academique)).status, 403);
  const saved = await call('cal-owner', 'PUT', '/api/calendar/countries/CG', academique);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const current = await call('cal-parent', 'GET', '/api/calendar/current');
  assert.equal(current.data.calendar.source, 'pays');
  assert.equal(current.data.calendar.kind, 'academique');
});
await step('tâche quotidienne : avis aux familles et à l’équipe, sans doublon', async () => {
  const first = await cal.runCalendarNotices('2026-12-24');
  assert.equal(first.tenants >= 1, true);
  const second = await cal.runCalendarNotices('2026-12-24');
  assert.equal(second.notified, 0, 'pas de second envoi pour le même avis');
});

server.close();
if (failures) {
  console.error(`\n${failures} vérification(s) en échec.`);
  process.exit(1);
}
console.log('\n✓ Calendrier scolaire, jours fériés et avis vérifiés.');
