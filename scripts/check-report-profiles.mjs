#!/usr/bin/env node
/**
 * Vérifie les modèles de bulletin par pays africain, réglés par la super-administration :
 * - priorité : réglage de l'établissement, puis modèle du pays (plateforme), puis modèle prédéfini ;
 * - valeurs identiques au prédéfini non stockées, réinitialisation rétablit le prédéfini ;
 * - échelle, seuil, mentions et pays validés (hors Afrique refusé) ;
 * - les notes et mentions calculées suivent le modèle ;
 * - seule la super-administration écrit (HTTP, rôle support refusé) ; journal d'audit tracé.
 * Base temporaire, aucun envoi d'e-mail ni de SMS.
 */
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import http from 'node:http';

const dir = await mkdtemp(join(tmpdir(), 'sna-report-profiles-'));
process.env.NODE_ENV = 'development';
process.env.SEED_DEMO = '0';
process.env.SESSION_MODE = 'stateless';
process.env.SESSION_SECRET = 'report-profiles-check-secret-2026';
process.env.DB_FILE = join(dir, 'report-profiles.db');
process.env.DATA_DIR = dir;
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.SUPABASE_SECRET_KEY = '';
process.env.MAIL_PROVIDER = 'none';

const db = await import('../server/db.js');
const { get, run, now, all } = db;
const reportProfiles = await import('../server/reportProfiles.js');
const { mentionFor } = reportProfiles;
const express = (await import('express')).default;

let server;
let failures = 0;
const pass = (label) => console.log(`  ✔ ${label}`);
const check = (condition, label) => {
  if (condition) pass(label);
  else { failures += 1; console.error(`  ✖ ${label}`); }
};
const expectStatus = async (fn, status) => {
  try { await fn(); return false; } catch (error) { return error.status === status; }
};

try {
  db.migrate();
  const ts = now();
  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan, created_at, updated_at)
       VALUES ('tnt_rp_cg', 'Lycée Rp', 'ecole', 'ecole', 'Congo', 'CG', 'FCFA', 'rp@ecole.test', '+242000000', 'actif', 'essentiel', ?, ?)`, ts, ts);
  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan, created_at, updated_at)
       VALUES ('tnt_rp_sn', 'Lycée Sénégal', 'ecole', 'ecole', 'Sénégal', 'SN', 'FCFA', 'rp2@ecole.test', '+221000000', 'actif', 'essentiel', ?, ?)`, ts, ts);

  const schoolCG = { countryCode: 'CG', country: 'Congo' };
  const preset = reportProfiles.countryProfile('CG');
  const actorAudit = () => all("SELECT action FROM audit_log WHERE action LIKE 'bulletin_pays.%'").map((row) => row.action);

  console.log('Modèle prédéfini et liste des pays');
  const list = reportProfiles.countryReportProfilesList();
  check(list.length === 54, 'les 54 pays d’Afrique sont listés');
  check(list.find((item) => item.code === 'CG')?.hasPreset === true && list.find((item) => item.code === 'CG')?.hasOverride === false, 'le Congo a un modèle prédéfini, sans réglage plateforme');
  const before = reportProfiles.reportProfileFor('tnt_rp_cg', schoolCG);
  check(before.from === 'pays' && before.ministry === preset.ministry, 'sans réglage, l’établissement reçoit le modèle du pays');

  console.log('Réglage plateforme par pays');
  const saved = reportProfiles.saveCountryReportProfile('cg', {
    ministry: 'Ministère Test Congo', periods: 4, periodLabel: 'Période',
  }, { actorId: 'usr_test' });
  check(saved.hasOverride === true && saved.code === 'CG', 'le réglage est enregistré pour le Congo (code en minuscules accepté)');
  const afterSave = reportProfiles.reportProfileFor('tnt_rp_cg', schoolCG);
  check(afterSave.from === 'plateforme' && afterSave.ministry === 'Ministère Test Congo', 'l’établissement reçoit le réglage de la plateforme');
  check(afterSave.howManyPeriods === 4 && afterSave.periodLabel === 'Période', 'nombre de périodes et libellé suivent le réglage');
  check(afterSave.usesGenericBase === false, 'un pays réglé n’est pas signalé comme base générique');

  console.log('Priorité : réglage de l’établissement');
  reportProfiles.saveReportSettings('tnt_rp_cg', { periods: 2 });
  const schoolWins = reportProfiles.reportProfileFor('tnt_rp_cg', schoolCG);
  check(schoolWins.from === 'établissement' && schoolWins.howManyPeriods === 2, 'le réglage de l’établissement l’emporte sur celui du pays');
  check(schoolWins.ministry === 'Ministère Test Congo', 'les champs non réglés par l’établissement gardent le réglage du pays');
  run('DELETE FROM report_settings WHERE school_id = ?', 'tnt_rp_cg');

  console.log('Mentions, seuil et échelle');
  reportProfiles.saveCountryReportProfile('CG', {
    scale: 100, passing: 50,
    mentions: [{ min: 80, label: 'Excellent' }, { min: 60, label: 'Bien' }, { min: 0, label: 'Insuffisant' }],
  }, {});
  const scaled = reportProfiles.reportProfileFor('tnt_rp_cg', schoolCG);
  check(scaled.scale === 100 && scaled.passing === 50, 'l’échelle et le seuil du pays sont appliqués');
  check(mentionFor(16, scaled) === 'Excellent', 'une note de 16/20 (80/100) reçoit la mention du pays');
  check(reportProfiles.decisionFor(6, { profile: scaled }) === 'Redoublement conseillé', 'la décision utilise le seuil du pays (6/20 = 30/100 < 42,5)');
  check(await expectStatus(() => reportProfiles.saveCountryReportProfile('CG', { scale: 50, passing: 25 }, {}), 400), 'changer l’échelle sans nouvelles mentions est refusé');
  check(await expectStatus(() => reportProfiles.saveCountryReportProfile('CG', {
    mentions: [{ min: 10, label: 'Admis' }],
  }, {}), 400), 'une dernière mention qui ne commence pas à 0 est refusée');
  check(await expectStatus(() => reportProfiles.saveCountryReportProfile('CG', { passing: 150 }, {}), 400), 'un seuil hors échelle est refusé');
  check(await expectStatus(() => reportProfiles.saveCountryReportProfile('FR', { ministry: 'X' }, {}), 400), 'un pays hors Afrique est refusé');

  console.log('Valeurs identiques au prédéfini, réinitialisation');
  reportProfiles.saveCountryReportProfile('SN', { ministry: preset.ministry === '' ? '' : 'Ministère SN' }, {});
  const snRow = get("SELECT ministry FROM country_report_profiles WHERE country_code = 'SN'");
  check(snRow?.ministry === 'Ministère SN', 'une valeur différente du prédéfini est stockée');
  const snSame = reportProfiles.saveCountryReportProfile('SN', { ministry: reportProfiles.countryProfile('SN').ministry }, {});
  check(snSame.hasOverride === false && !get("SELECT 1 AS x FROM country_report_profiles WHERE country_code = 'SN'"), 'un réglage identique au prédéfini n’est pas conservé');
  reportProfiles.resetCountryReportProfile('CG', {});
  const reset = reportProfiles.reportProfileFor('tnt_rp_cg', schoolCG);
  check(reset.from === 'pays' && reset.ministry === preset.ministry && reset.scale === 20, 'la réinitialisation rétablit le modèle prédéfini');
  check(actorAudit().includes('bulletin_pays.modifie') && actorAudit().includes('bulletin_pays.reinitialise'), 'modifications et réinitialisation sont au journal d’audit');

  console.log('Accès HTTP : seule la super-administration écrit');
  const router = (await import('../server/routes/platform.js')).default;
  const { toUser } = await import('../server/auth.js');
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const role = req.get('x-test-role');
    req.user = role ? toUser({ id: `usr_${role}`, email: `${role}@sna.test`, name: role, role: 'staff', platform_role: role, status: 'actif' }) : null;
    next();
  });
  app.use('/api/platform', router);
  app.use((err, _req, res, _next) => res.status(err.status ?? 500).json({ error: err.message }));
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/platform/report-profiles`;
  const call = (role, path = '', init = {}) => fetch(`${base}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...(role ? { 'x-test-role': role } : {}) },
  });

  let res = await call('support');
  check(res.status === 200, 'le support lit la liste des modèles');
  res = await call('support', '/CG', { method: 'PUT', body: JSON.stringify({ ministry: 'Refusé' }) });
  check(res.status === 403, 'le support ne modifie pas un modèle');
  res = await call('manager', '/CG', { method: 'PUT', body: JSON.stringify({ ministry: 'Ministère HTTP', periods: 3 }) });
  check(res.status === 200 && (await res.json()).profile.ministry === 'Ministère HTTP', 'le gestionnaire modifie le modèle d’un pays');
  res = await call('manager', '/CG', { method: 'PUT', body: JSON.stringify({ periods: 99 }) });
  check(res.status === 400, 'une valeur hors limite est refusée (400)');
  res = await call(null);
  check(res.status === 403 || res.status === 401, 'sans session, rien n’est lu');
  res = await call('manager', '/CG', { method: 'DELETE' });
  check(res.status === 200 && (await res.json()).hasOverride === false, 'le gestionnaire réinitialise le modèle');
} catch (error) {
  failures += 1;
  console.error(error);
} finally {
  if (server) await new Promise((resolve) => server.close(resolve));
  db.closeDatabase();
  await rm(dir, { recursive: true, force: true });
}

if (failures) {
  console.error(`\n${failures} contrôle(s) en échec.`);
  process.exit(1);
}
console.log('\n✓ Modèles de bulletin par pays vérifiés : priorités, validation, audit et droits.');
