#!/usr/bin/env node
// Vérifie les contrôles superadmin par établissement (e-mail, SMS, assistance,
// paiements famille, abonnement SaaS) et le cycle de vie des liens d'accès.
// Aucun envoi réel : les fournisseurs e-mail et SMS sont simulés par la base.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = await mkdtemp(join(tmpdir(), 'sna-tenant-features-'));
process.env.DB_FILE = join(dir, 'features.db');
process.env.MODULES_ENFORCE = '0';
const { migrate, run, get, closeDatabase } = await import('../server/db.js');
const features = await import('../server/tenant-features.js');
const { issueAccessLink } = await import('../server/access-links.js');
const { sendMail } = await import('../server/mailer.js');
const { sendSms } = await import('../server/platform.js');
const { hashPassword } = await import('../server/auth.js');
const { modulesForTenant } = await import('../server/modules.js');
const { enabledModuleCodesForUser } = await import('../server/modules.js');

try {
  migrate();
  const now = new Date().toISOString();
  run(`INSERT INTO tenants(id,name,kind,country,country_code,currency,status,plan,created_at,updated_at,paid_until)
    VALUES(?,?,?,?,?,?,?,?,?,?,?)`, 'school-a', 'École A', 'ecole', 'Congo', 'CG', 'XAF', 'actif', 'pro', now, now,
  new Date(Date.now() + 30 * 86400000).toISOString());
  run(`INSERT INTO tenants(id,name,kind,country,country_code,currency,status,plan,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`, 'school-b', 'École B', 'ecole', 'Congo', 'CG', 'XAF', 'actif', 'pro', now, now);
  run(`INSERT INTO users(id,email,password_hash,name,role,created_at,updated_at,tenant_id)
    VALUES(?,?,?,?,?,?,?,?)`, 'admin-a', 'admin@a.test', hashPassword('x'.repeat(10)), 'Direction A', 'admin', now, now, 'school-a');
  run(`INSERT INTO users(id,email,password_hash,name,role,created_at,updated_at,tenant_id,platform_role)
    VALUES(?,?,?,?,?,?,?,?,?)`, 'owner', 'owner@sna.test', hashPassword('x'.repeat(10)), 'Owner', 'admin', now, now, null, 'owner');

  // 1. Par défaut, les contrôles restent actifs, sauf les fonctions déclarées fermées par défaut
  //    (dictionnaire : ouvert uniquement par la super-administration).
  for (const feature of features.TENANT_FEATURES) {
    const expected = feature.defaultEnabled !== false;
    assert.equal(features.tenantFeatureEnabled('school-a', feature.code), expected, `${feature.code} actif par défaut : ${expected}`);
  }
  assert.equal(features.tenantFeatureEnabled('school-a', 'dictionnaire'), false, 'dictionnaire fermé par défaut');

  // 2. Le superadmin coupe les SMS de l'école A, et seulement celle-là.
  features.setTenantFeatureOverride('school-a', 'sms', false, 'owner');
  assert.equal(features.tenantFeatureEnabled('school-a', 'sms'), false);
  assert.equal(features.tenantFeatureEnabled('school-b', 'sms'), true, 'le contrôle est propre à un établissement');
  const controlsA = features.tenantFeatureControlsForTenant({ id: 'school-a' });
  assert.equal(controlsA.find((item) => item.code === 'sms').source, 'plateforme');
  assert.equal(controlsA.find((item) => item.code === 'email').source, 'defaut');

  // 3. Paiements famille et abonnement SaaS sont deux interrupteurs distincts.
  features.setTenantFeatureOverride('school-a', 'abonnement_saas_en_ligne', false, 'owner');
  assert.equal(features.tenantFeatureEnabled('school-a', 'paiements_famille_en_ligne'), true,
    'couper l’abonnement SaaS ne coupe pas les frais scolaires des familles');
  assert.equal(features.tenantFeatureEnabled('school-a', 'abonnement_saas_en_ligne'), false);

  // 4. Les services utilisables par l'école reflètent les contrôles.
  const tenantA = get('SELECT * FROM tenants WHERE id = ?', 'school-a');
  const enabledA = features.enabledTenantFeatureCodes(tenantA);
  assert(!enabledA.includes('sms'), 'SMS coupés dans la liste des services');
  assert(enabledA.includes('assistant_pedagogique'));
  const adminUser = { tenantId: 'school-a', role: 'admin' };
  assert(!enabledModuleCodesForUser(adminUser).has('sms'));
  assert(enabledModuleCodesForUser(adminUser).has('assistant_pedagogique'));
  assert(modulesForTenant(tenantA).length > 0);

  // 5. Le middleware serveur refuse un parcours coupé et laisse passer les autres.
  const guard = features.requireTenantFeature('assistant_pedagogique');
  const reply = (req) => {
    let status = 200; let body = null; let nextCalled = false;
    const res = { status(code) { status = code; return this; }, json(payload) { body = payload; return this; } };
    guard(req, res, () => { nextCalled = true; });
    return { status, body, nextCalled };
  };
  assert.equal(reply({ user: { tenantId: 'school-a' } }).nextCalled, true);
  features.setTenantFeatureOverride('school-a', 'assistant_pedagogique', false, 'owner');
  const blocked = reply({ user: { tenantId: 'school-a' } });
  assert.equal(blocked.status, 403);
  assert.equal(blocked.body.code, 'fonction_desactivee');

  // 6. E-mail : l'interrupteur coupe les communications de l'école, mais les codes
  //    de connexion et la récupération restent envoyés.
  features.setTenantFeatureOverride('school-a', 'email', false, 'owner');
  const commercial = await sendMail({ to: 'famille@example.test', subject: 'Présences', html: '<p>x</p>', kind: 'presence', tenantId: 'school-a' });
  assert.equal(commercial.status, 'simule');
  assert.equal(commercial.provider, 'school-policy', 'aucun envoi réel quand le canal e-mail est coupé');
  const secure = await sendMail({ to: 'admin@a.test', subject: 'Code', html: '<p>x</p>', kind: 'code-securite', tenantId: 'school-a', sensitive: true });
  assert.notEqual(secure.provider, 'school-policy', 'les codes de sécurité ne sont pas bloqués par ce contrôle');

  // 7. SMS : coupé pour l'école A, la passerelle n'est jamais appelée.
  const sms = await sendSms({ tenantId: 'school-a', to: '+242061234567', body: 'Test', recipientType: 'parent', notificationKind: 'presence' });
  assert.equal(sms.provider, 'school-policy');
  assert.equal(sms.status, 'simule');

  // 8. Liens d'accès : 72 h, un seul lien actif, usage unique.
  run(`INSERT INTO users(id,email,password_hash,name,role,created_at,updated_at,tenant_id)
    VALUES(?,?,?,?,?,?,?,?)`, 'parent-a', 'parent@a.test', hashPassword('y'.repeat(12)), 'Parent A', 'parent', now, now, 'school-a');
  const first = issueAccessLink({ userId: 'parent-a', tenantId: 'school-a', kind: 'parent' });
  const second = issueAccessLink({ userId: 'parent-a', tenantId: 'school-a', kind: 'parent' });
  const firstToken = new URL(first.url).searchParams.get('token');
  const secondToken = new URL(second.url).searchParams.get('token');
  assert.notEqual(firstToken, secondToken);
  assert.match(firstToken, /^[a-f0-9]{64}$/, 'jeton aléatoire de 256 bits, jamais un mot de passe');
  assert.ok(Date.parse(second.expiresAt) - Date.now() > 71 * 3600e3 && Date.parse(second.expiresAt) - Date.now() <= 72 * 3600e3,
    'le lien expire après 72 heures');
  assert(get('SELECT used_at FROM access_links WHERE token = ?', firstToken)?.used_at, 'un nouveau lien révoque le précédent');
  assert.equal(get('SELECT used_at FROM access_links WHERE token = ?', secondToken)?.used_at ?? null, null);
  assert.equal(get('SELECT password_hash FROM users WHERE id = ?', 'parent-a')?.password_hash?.includes('y'.repeat(12)), false);

  console.log('✓ Contrôles par établissement : e-mail, SMS, assistance, paiements famille et abonnement séparés; serveur et services alignés.');
  console.log('✓ Liens d’accès : 72 h, un seul lien actif, jeton aléatoire, aucun mot de passe transmis (fournisseurs simulés, aucun envoi réel).');
} finally {
  closeDatabase?.();
  await rm(dir, { recursive: true, force: true });
}
