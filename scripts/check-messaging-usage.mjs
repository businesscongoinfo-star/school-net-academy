#!/usr/bin/env node
// Contrôle de la consommation des messages par établissement (super-admin).
// Vérifie l'agrégation jour/mois/année/total, la séparation des échecs, le
// contrôle d'accès, le masquage des destinataires et l'absence de fuite de
// contenu dans l'historique.
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';

const reservation = createServer();
await new Promise((resolve) => reservation.listen(0, '127.0.0.1', resolve));
const port = reservation.address().port;
await new Promise((resolve) => reservation.close(resolve));
const dir = await mkdtemp(join(tmpdir(), 'sna-messaging-usage-'));
const databaseFile = join(dir, 'test.db');

const child = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env, PORT: String(port), DB_FILE: databaseFile, SEED_DEMO: '1', NODE_ENV: 'development',
    EMAIL_CODE_TEST_BYPASS: '1', MODULES_ENFORCE: '0', ATTENDANCE_CRON_SECRET: 'test-cron-secret',
    SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', OPENAI_API_KEY: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

let passed = 0;
const ok = (label) => { passed += 1; };

try {
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Démarrage trop long')), 30000);
    child.stdout.on('data', (data) => {
      if (String(data).includes('School Net Academy —')) { clearTimeout(timer); resolve(); }
    });
    child.once('exit', (code) => { clearTimeout(timer); reject(new Error(`Serveur arrêté : ${code}`)); });
  });

  async function request(path, method = 'GET', body, cookie = '') {
    const response = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { 'content-type': 'application/json', cookie },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { /* non-JSON */ }
    return {
      status: response.status, text, data,
      cookie: response.headers.getSetCookie().map((value) => value.split(';')[0]).join('; '),
    };
  }
  async function login(email) {
    const result = await request('/api/auth/login', 'POST', { email, password: 'demo1234' });
    assert.equal(result.status, 200, `Connexion ${email} : ${result.text}`);
    assert(result.cookie, `Session absente pour ${email}.`);
    return result.cookie;
  }

  const owner = await login('superadmin@schoolnet.academy');
  const schoolAdmin = await login('direction@schoolnet.academy');

  // Contrôle d'accès : un administrateur d'établissement ne voit pas la plateforme.
  const denied = await request('/api/platform/messaging-usage', 'GET', undefined, schoolAdmin);
  assert.equal(denied.status, 403, `L'accès établissement devrait être refusé (reçu ${denied.status}).`);
  ok('accès refusé hors plateforme');
  const anon = await request('/api/platform/messaging-usage');
  assert.equal(anon.status, 401, `L'accès anonyme devrait être refusé (reçu ${anon.status}).`);
  ok('accès anonyme refusé');

  // Jeu de données contrôlé pour un établissement donné.
  const db = new DatabaseSync(databaseFile);
  db.exec('PRAGMA busy_timeout=5000');
  const tenant = db.prepare('SELECT id, name, plan FROM tenants ORDER BY created_at LIMIT 1').get();
  assert(tenant, 'Aucun établissement de démonstration.');
  db.prepare('DELETE FROM sms_outbox WHERE tenant_id = ?').run(tenant.id);
  db.prepare('DELETE FROM email_outbox WHERE tenant_id = ?').run(tenant.id);

  const nowIso = new Date().toISOString();
  const year = nowIso.slice(0, 4);
  const month = nowIso.slice(0, 7);
  // Une date de cette année mais ni ce jour ni ce mois (1er janvier), et une date d'une année passée.
  const janFirst = `${year}-01-01T08:00:00.000Z`;
  const longAgo = '2020-06-15T08:00:00.000Z';
  // Si l'exécution a lieu un 1er janvier, décaler pour garder le test déterministe.
  const thisYearNotToday = month === `${year}-01` ? `${year}-07-15T08:00:00.000Z` : janFirst;

  let n = 0;
  const insSms = db.prepare('INSERT INTO sms_outbox (id, tenant_id, to_number, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const smsPhone = '+243812345678';
  insSms.run(`u${n++}`, tenant.id, smsPhone, 'x', 'envoye', nowIso);
  insSms.run(`u${n++}`, tenant.id, smsPhone, 'x', 'envoye', nowIso);
  insSms.run(`u${n++}`, tenant.id, smsPhone, 'x', 'simule', nowIso);
  insSms.run(`u${n++}`, tenant.id, smsPhone, 'x', 'echec', nowIso);          // échec : exclu de la conso
  insSms.run(`u${n++}`, tenant.id, smsPhone, 'x', 'envoye', thisYearNotToday); // cette année, pas ce mois
  insSms.run(`u${n++}`, tenant.id, smsPhone, 'x', 'envoye', longAgo);         // année passée

  const insMail = db.prepare('INSERT INTO email_outbox (id, tenant_id, to_email, subject, status, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  const mailAddr = 'parent.test@example.com';
  insMail.run(`u${n++}`, tenant.id, mailAddr, 'Reçu de paiement', 'en_attente', nowIso);
  insMail.run(`u${n++}`, tenant.id, mailAddr, 'Reçu de paiement', 'echec', nowIso);
  db.close();

  const usage = await request('/api/platform/messaging-usage', 'GET', undefined, owner);
  assert.equal(usage.status, 200, usage.text);
  ok('propriétaire autorisé');
  assert(usage.data && Array.isArray(usage.data.establishments), 'Réponse mal formée.');
  assert(usage.data.period && usage.data.period.year === year, 'Période (année) incorrecte.');
  ok('structure et période');

  const entry = usage.data.establishments.find((e) => e.tenantId === tenant.id);
  assert(entry, `Établissement ${tenant.id} absent de la consommation.`);
  assert.equal(entry.name, tenant.name, 'Nom d’établissement incorrect.');
  ok('établissement présent et nommé');

  // Agrégation SMS attendue.
  assert.equal(entry.sms.day, 3, `SMS jour attendu 3, reçu ${entry.sms.day}.`);
  ok('SMS du jour (échec exclu)');
  assert.equal(entry.sms.month, 3, `SMS mois attendu 3, reçu ${entry.sms.month}.`);
  ok('SMS du mois');
  assert.equal(entry.sms.year, 4, `SMS année attendu 4, reçu ${entry.sms.year}.`);
  ok('SMS de l’année');
  assert.equal(entry.sms.total, 5, `SMS total attendu 5, reçu ${entry.sms.total}.`);
  ok('SMS total (toutes périodes, échec exclu)');
  assert.equal(entry.sms.failed, 1, `SMS échecs attendu 1, reçu ${entry.sms.failed}.`);
  ok('SMS échecs comptés à part');

  // Agrégation e-mail attendue.
  assert.equal(entry.email.day, 1, `E-mails jour attendu 1, reçu ${entry.email.day}.`);
  ok('e-mails du jour');
  assert.equal(entry.email.total, 1, `E-mails total attendu 1, reçu ${entry.email.total}.`);
  ok('e-mails total');
  assert.equal(entry.email.failed, 1, `E-mails échecs attendu 1, reçu ${entry.email.failed}.`);
  ok('e-mails échecs comptés à part');

  // Totaux globaux : au moins nos messages.
  assert(usage.data.totals.sms.total >= 5 && usage.data.totals.email.total >= 1, 'Totaux globaux incohérents.');
  ok('totaux globaux agrègent les établissements');

  // Historique : masquage et absence de fuite de contenu.
  const log = await request(`/api/platform/messaging-usage/${tenant.id}`, 'GET', undefined, owner);
  assert.equal(log.status, 200, log.text);
  assert(Array.isArray(log.data.items) && log.data.items.length > 0, 'Historique vide.');
  ok('historique accessible');

  const serialized = JSON.stringify(log.data);
  assert(!serialized.includes(smsPhone), 'Le numéro complet ne doit jamais être exposé.');
  ok('numéro de téléphone masqué');
  assert(!serialized.includes(mailAddr), 'L’adresse e-mail complète ne doit jamais être exposée.');
  ok('adresse e-mail masquée');
  for (const item of log.data.items) {
    assert(!('body' in item), 'Le contenu du SMS ne doit jamais être renvoyé.');
    assert(!('html' in item) && !('text_body' in item), 'Le contenu de l’e-mail ne doit jamais être renvoyé.');
    assert(typeof item.recipient === 'string' && item.recipient.includes('•'), 'Destinataire non masqué.');
  }
  ok('aucun contenu de message renvoyé');

  // Plage de dates : aujourd'hui seulement → conso du jour, échecs exclus.
  const today = nowIso.slice(0, 10);
  const ranged = await request(`/api/platform/messaging-usage?from=${today}&to=${today}`, 'GET', undefined, owner);
  assert.equal(ranged.status, 200, ranged.text);
  assert(ranged.data.range && ranged.data.range.from === today && ranged.data.range.to === today, 'Plage non renvoyée.');
  ok('plage de dates renvoyée');
  const rEntry = ranged.data.establishments.find((e) => e.tenantId === tenant.id);
  assert.equal(rEntry.sms.range, 3, `SMS sur la plage attendu 3, reçu ${rEntry.sms.range}.`);
  assert.equal(rEntry.email.range, 1, `E-mails sur la plage attendu 1, reçu ${rEntry.email.range}.`);
  ok('agrégation sur la plage de dates');

  // Plage passée (hors aujourd'hui) → 0.
  const past = await request('/api/platform/messaging-usage?from=2019-01-01&to=2019-12-31', 'GET', undefined, owner);
  const pastEntry = past.data.establishments.find((e) => e.tenantId === tenant.id);
  assert(!pastEntry || pastEntry.sms.range === 0, 'Une plage passée vide doit donner 0.');
  ok('plage passée vide');

  // Date mal formée : ignorée sans erreur (range null).
  const badRange = await request('/api/platform/messaging-usage?from=pas-une-date&to=xx', 'GET', undefined, owner);
  assert.equal(badRange.status, 200, badRange.text);
  assert.equal(badRange.data.range, null, 'Une date invalide doit être ignorée.');
  ok('date invalide ignorée');

  // Série mensuelle (12 mois) pour l'établissement.
  const currentMonth = nowIso.slice(0, 7);
  const monthly = await request(`/api/platform/messaging-usage-monthly?tenantId=${tenant.id}`, 'GET', undefined, owner);
  assert.equal(monthly.status, 200, monthly.text);
  assert(Array.isArray(monthly.data.months) && monthly.data.months.length === 12, 'La série doit couvrir 12 mois.');
  ok('série mensuelle sur 12 mois');
  const last = monthly.data.months[11];
  assert.equal(last.month, currentMonth, `Dernier mois attendu ${currentMonth}, reçu ${last.month}.`);
  assert(last.sms >= 3, `Le mois courant doit refléter les SMS envoyés (reçu ${last.sms}).`);
  ok('mois courant cohérent');

  // Série mensuelle globale et contrôle d'accès.
  const monthlyAll = await request('/api/platform/messaging-usage-monthly', 'GET', undefined, owner);
  assert.equal(monthlyAll.status, 200, monthlyAll.text);
  assert.equal(monthlyAll.data.months.length, 12, 'La série globale doit couvrir 12 mois.');
  ok('série mensuelle globale');
  const monthlyDenied = await request(`/api/platform/messaging-usage-monthly?tenantId=${tenant.id}`, 'GET', undefined, schoolAdmin);
  assert.equal(monthlyDenied.status, 403, 'La série mensuelle doit rester réservée à la plateforme.');
  ok('série mensuelle réservée à la plateforme');

  // L'historique d'un établissement inexistant est refusé proprement.
  const missing = await request('/api/platform/messaging-usage/tenant-inexistant', 'GET', undefined, owner);
  assert.equal(missing.status, 404, `Établissement inconnu : 404 attendu, reçu ${missing.status}.`);
  ok('établissement inconnu → 404');

  // --- Quotas mensuels (Lot 2) ---
  // Écriture réservée à la plateforme.
  const quotaDenied = await request(`/api/platform/messaging-usage/${tenant.id}/quota`, 'PUT', { quota: 100 }, schoolAdmin);
  assert.equal(quotaDenied.status, 403, 'La définition de quota doit rester réservée à la plateforme.');
  ok('écriture de quota refusée hors plateforme');

  // Valeur invalide rejetée.
  const quotaBad = await request(`/api/platform/messaging-usage/${tenant.id}/quota`, 'PUT', { quota: -5 }, owner);
  assert.equal(quotaBad.status, 400, 'Un quota négatif doit être rejeté.');
  ok('quota invalide rejeté');

  // Définir un quota, puis le relire dans la consommation.
  const setQuota = await request(`/api/platform/messaging-usage/${tenant.id}/quota`, 'PUT', { quota: 4 }, owner);
  assert.equal(setQuota.status, 200, setQuota.text);
  assert.equal(setQuota.data.quota, 4, 'Quota non enregistré.');
  ok('quota défini');
  const afterSet = await request('/api/platform/messaging-usage', 'GET', undefined, owner);
  const q = afterSet.data.establishments.find((e) => e.tenantId === tenant.id);
  assert.equal(q.quota, 4, `Quota attendu 4 dans la consommation, reçu ${q.quota}.`);
  ok('quota renvoyé par la consommation');

  // Alerte de dépassement via la tâche planifiée : usage du mois (3 SMS + 1 e-mail = 4) >= quota 4.
  async function cron(pathname) {
    const r = await fetch(`http://127.0.0.1:${port}${pathname}`, { headers: { authorization: 'Bearer test-cron-secret' } });
    return { status: r.status, data: await r.json().catch(() => null) };
  }
  // Protection : sans jeton, la tâche est refusée.
  const cronNoAuth = await fetch(`http://127.0.0.1:${port}/api/cron/message-quota`);
  assert.equal(cronNoAuth.status, 401, 'La tâche de quota doit exiger le secret cron.');
  ok('tâche de quota protégée par secret');

  const alerts = await cron('/api/cron/message-quota');
  assert.equal(alerts.status, 200, JSON.stringify(alerts.data));
  assert(alerts.data.alerted >= 1, `Au moins une alerte de dépassement attendue, reçu ${alerts.data.alerted}.`);
  ok('alerte de dépassement déclenchée');
  // Idempotence : un second passage ne ré-alerte pas le même mois.
  const again = await cron('/api/cron/message-quota');
  assert.equal(again.data.alerted, 0, `Aucune ré-alerte attendue le même mois, reçu ${again.data.alerted}.`);
  ok('alerte idempotente (une fois par mois)');

  // Les propriétaires ont bien reçu une notification in-app.
  const dbChk = new DatabaseSync(databaseFile);
  const notif = dbChk.prepare("SELECT COUNT(*) AS c FROM notifications WHERE kind = 'quota_messages' AND tenant_id = ?").get(tenant.id);
  dbChk.close();
  assert(Number(notif.c) >= 1, 'Aucune notification de quota créée pour les propriétaires.');
  ok('notification in-app créée pour les propriétaires');

  // Retrait du quota.
  const clearQuota = await request(`/api/platform/messaging-usage/${tenant.id}/quota`, 'PUT', { quota: null }, owner);
  assert.equal(clearQuota.status, 200, clearQuota.text);
  assert.equal(clearQuota.data.quota, null, 'Le quota aurait dû être retiré.');
  ok('quota retiré');

  // --- Facturation à l'usage des messages (Lot 3) ---
  // Lecture : structure et accès réservé.
  const billingDenied = await request('/api/platform/message-billing', 'GET', undefined, schoolAdmin);
  assert.equal(billingDenied.status, 403, 'La tarification ne doit pas être lisible hors plateforme.');
  ok('tarifs : lecture refusée hors plateforme');
  const billingRead = await request('/api/platform/message-billing', 'GET', undefined, owner);
  assert.equal(billingRead.status, 200, billingRead.text);
  assert(billingRead.data.billing && Array.isArray(billingRead.data.plans), 'Réponse de tarification mal formée.');
  ok('tarifs : structure (config + offres)');

  // Chaque établissement de la consommation porte un tarif résolu.
  const beforeBilling = await request('/api/platform/messaging-usage', 'GET', undefined, owner);
  const beforeEntry = beforeBilling.data.establishments.find((e) => e.tenantId === tenant.id);
  assert(beforeEntry && beforeEntry.rate && typeof beforeEntry.rate.sms === 'number', 'Tarif absent de la consommation.');
  assert.equal(beforeBilling.data.billing.enabled, false, 'La facturation devrait être désactivée au départ.');
  ok('tarif présent par établissement');

  // Écriture réservée (support n'y a pas accès, direction non plus).
  const billingWriteDenied = await request('/api/platform/message-billing', 'PUT', { enabled: true, sms: 10, email: 5 }, schoolAdmin);
  assert.equal(billingWriteDenied.status, 403, 'L’écriture des tarifs doit être réservée.');
  ok('tarifs : écriture refusée hors plateforme');

  // Tarif invalide rejeté.
  const billingBad = await request('/api/platform/message-billing', 'PUT', { enabled: true, sms: -3, email: 5 }, owner);
  assert.equal(billingBad.status, 400, 'Un tarif négatif doit être rejeté.');
  ok('tarif invalide rejeté');

  // Activer avec tarifs par défaut : SMS 25, e-mail 10.
  const billingSet = await request('/api/platform/message-billing', 'PUT', { enabled: true, currency: 'FCFA', sms: 25, email: 10 }, owner);
  assert.equal(billingSet.status, 200, billingSet.text);
  assert.equal(billingSet.data.billing.enabled, true, 'La facturation devrait être activée.');
  ok('tarifs par défaut enregistrés');

  const afterBilling = await request('/api/platform/messaging-usage', 'GET', undefined, owner);
  const afterEntry = afterBilling.data.establishments.find((e) => e.tenantId === tenant.id);
  assert.equal(afterBilling.data.billing.enabled, true, 'La consommation devrait refléter l’activation.');
  assert.equal(afterEntry.rate.sms, 25, `Tarif SMS attendu 25, reçu ${afterEntry.rate.sms}.`);
  assert.equal(afterEntry.rate.email, 10, `Tarif e-mail attendu 10, reçu ${afterEntry.rate.email}.`);
  // Coût estimé du mois (calcul côté client) : 3 SMS × 25 + 1 e-mail × 10 = 85.
  const estimated = afterEntry.sms.month * afterEntry.rate.sms + afterEntry.email.month * afterEntry.rate.email;
  assert.equal(estimated, 85, `Coût estimé du mois attendu 85, calculé ${estimated}.`);
  ok('tarif résolu et coût calculable');

  // Tarif par offre : prime sur le tarif par défaut.
  if (tenant.plan) {
    const perPlanSet = await request('/api/platform/message-billing', 'PUT', {
      enabled: true, currency: 'FCFA', sms: 25, email: 10, perPlan: { [tenant.plan]: { sms: 50 } },
    }, owner);
    assert.equal(perPlanSet.status, 200, perPlanSet.text);
    const perPlanUsage = await request('/api/platform/messaging-usage', 'GET', undefined, owner);
    const perPlanEntry = perPlanUsage.data.establishments.find((e) => e.tenantId === tenant.id);
    assert.equal(perPlanEntry.rate.sms, 50, `Tarif SMS par offre attendu 50, reçu ${perPlanEntry.rate.sms}.`);
    assert.equal(perPlanEntry.rate.email, 10, `Tarif e-mail (défaut) attendu 10, reçu ${perPlanEntry.rate.email}.`);
    ok('tarif par offre prime sur le défaut');
  }

  console.log(`✓ Consommation des messages : agrégation jour/mois/année/total, échecs séparés, accès réservé à la plateforme, destinataires masqués et aucun contenu exposé vérifiés (${passed} contrôles).`);
} finally {
  child.kill('SIGTERM');
  await new Promise((resolve) => child.once('exit', resolve));
  await rm(dir, { recursive: true, force: true });
}
