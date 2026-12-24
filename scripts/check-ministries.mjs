#!/usr/bin/env node
/**
 * Vérifie, sur une base SQLite temporaire, les espaces ministères :
 * - un espace par pays, pays inconnu et doublon refusés ;
 * - périmètre pays (tous les établissements validés du pays) et périmètre ministère
 *   (seulement les établissements liés), démonstrations et autres pays exclus ;
 * - création de ministères et de rôles par pays ou par ministère, sans sortir du périmètre ;
 * - invitation et modification de membres sans sortir du ministère ;
 * - contrôles d'établissement tracés, hors périmètre refusés ;
 * - suspension d'un membre ou d'un espace : plus de périmètre.
 * Aucun e-mail ni SMS n'est envoyé (fournisseurs désactivés).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-ministries-'));
process.env.NODE_ENV = 'development';
process.env.SEED_DEMO = '0';
process.env.SESSION_MODE = 'stateless';
process.env.SESSION_SECRET = 'ministries-check-secret-2026';
process.env.DB_FILE = path.join(tempDir, 'ministries.db');
process.env.DATA_DIR = tempDir;
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.SUPABASE_SECRET_KEY = '';
process.env.MAIL_PROVIDER = 'none';

let failures = 0;
const pass = (label) => console.log(`  ✔ ${label}`);
const assert = (condition, label) => {
  if (condition) pass(label);
  else { failures += 1; console.error(`  ✖ ${label}`); }
};
const expectStatus = async (fn, status) => {
  try { await fn(); return false; } catch (error) { return error.status === status; }
};

const db = await import('../server/db.js');
db.migrate();
const { get, all, run, now } = db;
const ministries = await import('../server/ministries.js');
const { createSandbox } = await import('../server/sandbox.js');
const { verifyPassword } = await import('../server/auth.js');

const addSchool = (id, name, countryCode, country, extra = {}) => {
  const ts = now();
  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan,
         sandbox_expires_at, created_at, updated_at)
       VALUES (?, ?, 'ecole', 'ecole', ?, ?, 'FCFA', ?, '+242000000', 'actif', 'essentiel', ?, ?, ?)`,
  id, name, country, countryCode, `${id}@ecole.test`, extra.sandbox ?? null, ts, ts);
};

console.log('Espaces ministères : pays, doublons et établissements du périmètre');
addSchool('tnt_cg_a', 'Lycée Alpha', 'CG', 'Congo');
addSchool('tnt_cg_b', 'Collège Bêta', 'CG', 'Congo');
addSchool('tnt_cd_a', 'École Gamma', 'CD', 'RD Congo');
const sandbox = createSandbox({
  schoolName: 'Démo CG', country: 'Congo', countryCode: 'CG', currency: 'FCFA',
  adminName: 'Démo', email: 'demo-ministere@sandbox.test', password: 'motdepasse-demo',
});

const space = ministries.createMinistry({ countryCode: 'CG', name: 'Ministère de l’Éducation', contactEmail: 'contact@min.test' });
assert(space.countryCode === 'CG' && space.status === 'actif', 'un espace ministère est créé pour le Congo');
assert(await expectStatus(() => ministries.createMinistry({ countryCode: 'CG', name: 'Doublon' }), 409), 'un second espace pour le même pays est refusé');
assert(await expectStatus(() => ministries.createMinistry({ countryCode: 'ZZ', name: 'Inconnu' }), 400), 'un pays inconnu est refusé');

const spaceScope = ministries.platformScope(space.id);
const mUnit = ministries.createUnit(spaceScope, { name: 'Direction de l’enseignement privé' }, {});
const mUnit2 = ministries.createUnit(spaceScope, { name: 'Préfecture de Brazzaville' }, {});
assert(await expectStatus(() => ministries.createUnit(spaceScope, { name: 'direction de l’enseignement privé' }, {}), 409), 'deux ministères ne peuvent pas porter le même nom');

ministries.linkSchool(spaceScope, mUnit.id, 'tnt_cg_a', {});
assert(await expectStatus(() => ministries.linkSchool(spaceScope, mUnit.id, 'tnt_cd_a', {}), 400), 'un établissement d’un autre pays ne peut pas être lié');
assert(await expectStatus(() => ministries.linkSchool(spaceScope, mUnit.id, sandbox.tenantId, {}), 404), 'une démonstration ne peut pas être liée');

const spaceSchools = ministries.schoolsInScope(ministries.platformScope(space.id)).map((s) => s.id).sort();
assert(JSON.stringify(spaceSchools) === JSON.stringify(['tnt_cg_a', 'tnt_cg_b']), 'l’espace pays voit tous les établissements validés du pays');
assert(!spaceSchools.includes('tnt_cd_a') && !spaceSchools.includes(sandbox.tenantId), 'autre pays et démonstrations sont exclus');

console.log('Comptes ministère : périmètre lu en base');
const memberRow = (id, name, email, unitId, roleId, status = 'actif') => {
  const ts = now();
  run(`INSERT INTO users (id, email, password_hash, name, role, title, avatar_color, created_at, updated_at, status,
         must_change_password, ministry_id, ministry_unit_id, ministry_role_id)
       VALUES (?, ?, '!invitation', ?, 'staff', 'Membre', '#0f766e', ?, ?, ?, 0, ?, ?, ?)`,
  id, email, name, ts, ts, status, space.id, unitId, roleId);
  return { id, ministryId: space.id, ministryUnitId: unitId, ministryRoleId: roleId };
};
const spaceUser = memberRow('usr_space', 'Chef de l’espace', 'espace@min.test', null, null);
const prefet = ministries.createRole(spaceScope, { label: 'Préfet', scopeText: 'Contrôle territorial', unitId: mUnit.id, permissions: ['controler', 'gerer_membres', 'gerer_roles'] }, {});
const unitUser = memberRow('usr_unit', 'Préfet Alpha', 'prefet@min.test', mUnit.id, prefet.id);

const spaceAuth = ministries.scopeOf(spaceUser);
const unitAuth = ministries.scopeOf(unitUser);
assert(spaceAuth?.isSpace === true, 'un membre sans ministère est au niveau pays');
assert(unitAuth?.isSpace === false && unitAuth.unitId === mUnit.id, 'un membre de ministère est lié à son unité');
assert(ministries.scopeOf({ id: 'usr_none' }) === null && ministries.scopeOf({ id: 'x', ministryId: null }) === null, 'un compte sans ministère n’a aucun périmètre');

const unitSchools = ministries.schoolsInScope(unitAuth).map((s) => s.id);
assert(JSON.stringify(unitSchools) === JSON.stringify(['tnt_cg_a']), 'un ministère ne voit que ses établissements liés');
assert(await expectStatus(() => ministries.schoolInScope(unitAuth, 'tnt_cg_b'), 404), 'un établissement non lié reste introuvable pour le ministère');

console.log('Création de ministères et de rôles, sans sortir du périmètre');
assert(await expectStatus(() => ministries.createUnit(unitAuth, { name: 'Sous-ministère' }, {}), 403), 'un ministère ne crée pas d’autres ministères');
assert(await expectStatus(() => ministries.linkSchool(unitAuth, mUnit.id, 'tnt_cg_b', {}), 403), 'un ministère ne lie pas d’établissements');
assert(await expectStatus(() => ministries.createRole(unitAuth, { label: 'Préfet', unitId: mUnit2.id }, {}), 403), 'un ministère ne crée pas de rôle pour un autre ministère');
const unitRole = ministries.createRole(unitAuth, { label: 'Contrôleur', scopeText: 'Contrôle de terrain', unitId: mUnit.id, permissions: ['controler'] }, {});
assert(unitRole.unitId === mUnit.id, 'un ministère crée ses rôles dans son unité');
assert(await expectStatus(() => ministries.createRole(unitAuth, { label: 'Super', unitId: mUnit.id, permissions: ['gerer_etablissements'] }, {}), 403), 'un ministère n’accorde pas une permission qu’il n’a pas');
const countryRole = ministries.createRole(spaceScope, { label: 'Promoteur', unitId: null }, {});
assert(countryRole.unitId === null, 'l’espace pays crée un rôle commun à tout le pays');
const unitRoles = ministries.rolesInScope(unitAuth).map((r) => r.label);
assert(['Préfet', 'Contrôleur', 'Promoteur'].every((label) => unitRoles.includes(label)), 'un ministère voit les rôles communs et les siens');
assert(await expectStatus(() => ministries.createRole(unitAuth, { label: 'Préfet', unitId: mUnit.id }, {}), 409), 'un rôle en double dans le même ministère est refusé');

console.log('Invitations et modifications de membres');
const invited = await ministries.inviteMember(unitAuth, { name: 'Agent Bêta', email: 'agent@min.test', phone: null, unitId: null, roleId: unitRole.id }, {});
assert(invited.member.unitId === mUnit.id && invited.member.roleId === unitRole.id, 'un ministère invite dans son unité, avec son rôle');
assert(await expectStatus(() => ministries.inviteMember(unitAuth, { name: 'Chef', email: 'chef@min.test', unitId: null, roleId: ministries.headRoleId(space.id) }, {}), 403), 'un ministère n’attribue pas le rôle Responsable du ministère');
assert(invited.accessLink?.url?.length > 10 || invited.accessLink?.token, 'l’invitation produit un lien sécurisé');
const invitedRow = get('SELECT * FROM users WHERE id = ?', invited.member.id);
assert(invitedRow.tenant_id === null && invitedRow.platform_role === null, 'un membre ministère n’a ni établissement ni rôle plateforme');
assert(!verifyPassword('motdepasse-quelconque', invitedRow.password_hash), 'aucun mot de passe n’est fixé à l’invitation');
assert(await expectStatus(() => ministries.inviteMember(unitAuth, { name: 'Intrus', email: 'intrus@min.test', unitId: mUnit2.id, roleId: null }, {}), 403), 'un ministère n’invite pas dans un autre ministère');
assert(await expectStatus(() => ministries.inviteMember(unitAuth, { name: 'Doublon', email: 'agent@min.test', unitId: null, roleId: null }, {}), 400), 'une adresse déjà utilisée est refusée');
const other = memberRow('usr_other', 'Autre Ministère', 'autre@min.test', mUnit2.id, null);
assert(await expectStatus(() => ministries.updateMember(unitAuth, other.id, { name: 'Changé' }, {}), 403), 'un ministère ne modifie pas un membre d’un autre ministère');
assert(await expectStatus(() => ministries.updateMember(unitAuth, invited.member.id, { unitId: mUnit2.id }, {}), 403), 'un ministère ne déplace pas un membre hors de son unité');
const renamed = ministries.updateMember(spaceScope, invited.member.id, { name: 'Agent Bêta Renommé', phone: '+242060000000' }, {});
assert(renamed.name === 'Agent Bêta Renommé' && renamed.phone === '+242060000000', 'l’espace pays modifie le nom et le téléphone d’un membre');
ministries.updateMember(spaceScope, invited.member.id, { unitId: mUnit2.id, roleId: null }, {});
assert(get('SELECT ministry_unit_id AS u FROM users WHERE id = ?', invited.member.id).u === mUnit2.id, 'l’espace pays déplace un membre entre ministères');

console.log('Contrôles tracés et documents');
const control = ministries.recordControl(unitAuth, 'tnt_cg_a', { status: 'conforme', note: 'Dossier complet' }, {});
assert(Boolean(control.id), 'un ministère enregistre un contrôle sur un établissement lié');
assert(await expectStatus(() => ministries.recordControl(unitAuth, 'tnt_cg_b', { status: 'conforme' }, {}), 404), 'un contrôle hors périmètre est refusé');
assert(await expectStatus(() => ministries.recordControl(spaceScope, 'tnt_cg_a', { status: 'inconnu' }, {}), 400), 'un statut de contrôle inconnu est refusé');
assert(ministries.controlsFor(unitAuth, 'tnt_cg_a')[0]?.status === 'conforme', 'le contrôle est consultable');
const docs = ministries.documentsFor(unitAuth, 'tnt_cg_a');
assert(typeof docs.studentCards.total === 'number' && typeof docs.teacherCards.issued === 'number', 'les documents officiels (cartes émises) sont comptés pour le contrôle');
assert(get("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'ministere.controle'")?.n >= 1, 'le contrôle est inscrit au journal d’audit');

console.log('Permissions et tableau de bord');
const reader = ministries.createRole(unitAuth, { label: 'Lecteur', unitId: mUnit.id }, {});
const readerUser = memberRow('usr_reader', 'Lecteur Gamma', 'lecteur@min.test', mUnit.id, reader.id);
const readerAuth = ministries.scopeOf(readerUser);
assert(readerAuth.permissions.join() === 'voir', 'un rôle sans permission ne donne que la lecture');
assert(await expectStatus(() => ministries.recordControl(readerAuth, 'tnt_cg_a', { status: 'conforme' }, {}), 403), 'un lecteur ne enregistre pas de contrôle');
assert(await expectStatus(() => ministries.createRole(readerAuth, { label: 'Autre', unitId: mUnit.id }, {}), 403), 'un lecteur ne crée pas de rôle');
const board = ministries.dashboard(spaceAuth);
assert(board.schools.map((s) => s.tenantId).sort().join() === 'tnt_cg_a,tnt_cg_b', 'le tableau de bord pays couvre tous les établissements validés du pays');
assert(ministries.dashboard(unitAuth).schools.map((s) => s.tenantId).join() === 'tnt_cg_a', 'le tableau de bord ministère ne couvre que ses établissements liés');
assert(board.schools.every((s) => Number.isInteger(s.students) && Number.isInteger(s.attendancePresent)), 'le tableau de bord fournit élèves et présences par établissement');
assert(board.totals.schools === board.schools.length, 'les totaux correspondent aux établissements affichés');
const headUser = memberRow('usr_head', 'Responsable Pays', 'responsable@min.test', null, ministries.headRoleId(space.id));
const headAuth = ministries.scopeOf(headUser);
assert(headAuth.permissions.length === ministries.MINISTRY_PERMISSIONS.length, 'le rôle Responsable du ministère porte toutes les permissions');
assert(ministries.scopeOf(spaceUser).permissions.join() === 'voir', 'un employé du pays sans rôle ne peut que consulter');
assert(ministries.dashboard(headAuth).schools.length === 2, 'le Responsable voit le tableau de bord de tout le pays');

console.log('Suspension : membre et espace');
ministries.updateMember(spaceScope, unitUser.id, { status: 'suspendu' }, {});
assert(ministries.scopeOf(unitUser) === null, 'un membre suspendu n’a plus de périmètre');
ministries.updateMinistry(space.id, { status: 'suspendu' }, {});
assert(ministries.scopeOf(spaceUser) === null, 'un espace suspendu ne donne plus accès à ses membres');
ministries.updateMinistry(space.id, { status: 'actif' }, {});
assert(ministries.scopeOf(spaceUser)?.isSpace === true, 'la réactivation de l’espace rétablit le périmètre');

const actions = all("SELECT DISTINCT action FROM audit_log WHERE action LIKE 'ministere.%'").map((r) => r.action);
assert(actions.includes('ministere.cree') && actions.includes('ministere.membre_invite') && actions.includes('ministere.role_cree'), 'les actions sont tracées');

if (failures) {
  console.error(`\n${failures} contrôle(s) en échec.`);
  process.exit(1);
}
console.log('\n✓ Espaces ministères vérifiés : périmètre pays et ministère, invitations, contrôles et suspensions.');
