#!/usr/bin/env node
// Vérifie les offres d'abonnement créées par la super-administration : catalogue,
// modules inclus, archivage (historique conservé, vente refusée), identifiants.
// Base temporaire et isolée ; aucun paiement ni envoi réel.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const dir = await mkdtemp(join(tmpdir(), 'sna-plans-'));
process.env.DB_FILE = join(dir, 'plans.db');
process.env.DATA_DIR = dir;
process.env.MODULES_ENFORCE = '1';
const { migrate, run, get, closeDatabase } = await import('../server/db.js');
const platform = await import('../server/platform.js');
const plans = await import('../server/plans.js');
const modules = await import('../server/modules.js');
const { activateSubscription } = await import('../server/subscriptions.js');

try {
  migrate();
  const timestamp = new Date().toISOString();

  // 1. Les offres standard restent intactes et sans identifiant personnalisé.
  const standardIds = platform.getPlanCatalog().map((plan) => plan.id);
  assert.deepEqual(standardIds, ['essentiel', 'pro', 'universite'], 'les offres standard ont changé');

  // 2. Une offre créée à la main apparaît dans le catalogue, avec ses prix et ses modules.
  const id = plans.uniquePlanId('Campus Plus');
  assert.ok(id.length <= 20, 'l’identifiant dépasse 20 caractères');
  assert.ok(id.startsWith('plan-'), 'préfixe d’identifiant attendu');
  run(`INSERT INTO subscription_plans
    (id, name, tagline, price_fcfa, period, seats, trial_days, popular, features, modules, status, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'actif', ?, ?, ?)`,
  id, 'Campus Plus', 'Test', 32000, 'mois', 25, 10, 1,
  JSON.stringify(['Élèves', 'Paiements']), JSON.stringify(['presences', 'paiements']), 'owner', timestamp, timestamp);
  const active = platform.getPlanCatalog();
  const created = active.find((plan) => plan.id === id);
  assert.ok(created, 'l’offre créée est absente du catalogue');
  assert.equal(created.priceFcfa, 32000);
  assert.equal(created.seats, 25);
  assert.equal(created.custom, true);
  assert.equal(created.manualOnly, false);
  assert.deepEqual(created.features, ['Élèves', 'Paiements']);

  // 3. Les modules inclus viennent de l'offre, pas de la liste standard.
  assert.equal(modules.planIncludes(id, 'presences'), true, 'module inclus par l’offre personnalisée refusé');
  assert.equal(modules.planIncludes(id, 'paiements'), true);
  assert.equal(modules.planIncludes(id, 'emploi_du_temps'), false, 'module non inclus accepté');
  assert.equal(modules.planIncludes('essentiel', 'presences'), true, 'offre standard altérée');

  // 4. Archivage : retirée de la vente, mais résolue pour les établissements déjà abonnés.
  run("UPDATE subscription_plans SET status = 'archive' WHERE id = ?", id);
  assert.equal(platform.getPlanCatalog().some((plan) => plan.id === id), false, 'offre archivée encore proposée');
  assert.equal(platform.sellablePlanById(id), null, 'offre archivée encore vendable');
  assert.equal(platform.planById(id)?.id, id, 'un établissement abonné perd son offre');
  assert.equal(platform.getPlanCatalog({ includeArchived: true }).find((plan) => plan.id === id)?.status, 'archive');
  assert.equal(modules.planIncludes(id, 'presences'), true, 'les modules d’un établissement abonné ont disparu');

  // 5. Restauration : de nouveau vendable.
  run("UPDATE subscription_plans SET status = 'actif' WHERE id = ?", id);
  assert.equal(platform.sellablePlanById(id)?.id, id);

  // 6. Identifiants : jamais une offre standard, jamais deux fois le même.
  assert.notEqual(plans.uniquePlanId('Essentiel'), 'essentiel');
  const second = plans.uniquePlanId('Campus Plus');
  assert.notEqual(second, id, 'deux offres ont le même identifiant');
  assert.ok(second.length <= 20);
  assert.equal(plans.planSlug('Université de l’Ouest — Premium 2026 Édition').length <= 20, true);

  // 7. Les contrôles de la base refusent un prix négatif et une période inconnue.
  assert.throws(() => run(`INSERT INTO subscription_plans
    (id, name, price_fcfa, period, seats, trial_days, features, modules, status, created_at, updated_at)
    VALUES ('plan-bad', 'Mauvais', -1, 'mois', 3, 7, '[]', '[]', 'actif', ?, ?)`, timestamp, timestamp), /CHECK/);
  assert.throws(() => run(`INSERT INTO subscription_plans
    (id, name, price_fcfa, period, seats, trial_days, features, modules, status, created_at, updated_at)
    VALUES ('plan-bad2', 'Mauvais', 1000, 'semaine', 3, 7, '[]', '[]', 'actif', ?, ?)`, timestamp, timestamp), /CHECK/);
  assert.equal(get('SELECT COUNT(*) AS count FROM subscription_plans WHERE id LIKE ?', 'plan-bad%')?.count, 0);

  // 8. Durée : une offre annuelle (standard ou créée) engage 12 mois ; une offre mensuelle reste à la demande.
  const annual = platform.sellablePlanById(id);
  run("UPDATE subscription_plans SET period = 'an' WHERE id = ?", id);
  const annualPlan = platform.sellablePlanById(id);
  run(`INSERT INTO tenants (id,name,kind,institution_type,country,country_code,currency,email,phone,status,plan,trial_ends_at,seats,owner_id,notes,created_at,updated_at)
    VALUES ('tnt_plan_test','Établissement test','ecole','ecole','Congo-Brazzaville','CG','XAF',NULL,NULL,'actif','essentiel',NULL,3,NULL,'test',?,?)`, timestamp, timestamp);
  const annualSub = activateSubscription({ tenant: { id: 'tnt_plan_test', currency: 'XAF', paid_until: null }, plan: annualPlan, method: 'especes', months: 1 });
  const span = (new Date(annualSub.period_end).getTime() - new Date(annualSub.period_start).getTime()) / 86_400_000;
  assert.ok(span > 360 && span < 370, `offre annuelle : ${span.toFixed(0)} jours au lieu de 12 mois`);
  assert.equal(annual.period, 'mois');
  assert.equal(platform.sellablePlanById('universite')?.period, 'an');

  // 9. Ajout d'établissements : réglage par offre (Pro et Université de série, offres créées désactivées par défaut).
  assert.equal(platform.planCanAddSchools('pro'), true, 'Pro doit permettre l’ajout d’établissements');
  assert.equal(platform.planCanAddSchools('universite'), true, 'Université doit permettre l’ajout d’établissements');
  assert.equal(platform.planCanAddSchools('essentiel'), false, 'Essentiel ne doit pas permettre l’ajout');
  assert.equal(platform.planCanAddSchools(id), false, 'une offre créée est désactivée par défaut');
  run('UPDATE subscription_plans SET can_add_schools = 1 WHERE id = ?', id);
  assert.equal(platform.planCanAddSchools(id), true, 'l’offre créée n’autorise pas l’ajout malgré son réglage');
  run('UPDATE subscription_plans SET can_add_schools = 0 WHERE id = ?', id);

  // 10. Services figés à la souscription : modifier une offre ne change que les nouveaux abonnements.
  const subscribed = get('SELECT * FROM tenants WHERE id = ?', 'tnt_plan_test');
  assert.deepEqual(JSON.parse(subscribed.plan_modules), ['presences', 'paiements'], 'les modules de l’offre ne sont pas figés');
  run('UPDATE subscription_plans SET modules = ? WHERE id = ?', JSON.stringify(['emploi_du_temps']), id);
  const frozen = modules.modulesForTenant(subscribed);
  const inPlanOf = (code) => frozen.find((module) => module.code === code)?.inPlan;
  assert.equal(inPlanOf('presences'), true, 'un abonné perd un module après modification de l’offre');
  assert.equal(inPlanOf('emploi_du_temps'), false, 'un abonné reçoit un module ajouté après sa souscription');
  // Un nouvel abonné reçoit la nouvelle liste.
  run(`INSERT INTO tenants (id,name,kind,institution_type,country,country_code,currency,email,phone,status,plan,trial_ends_at,seats,owner_id,notes,created_at,updated_at)
    VALUES ('tnt_plan_new','Nouvel établissement','ecole','ecole','Congo-Brazzaville','CG','XAF',NULL,NULL,'essai',?,NULL,3,NULL,'test',?,?)`, id, timestamp, timestamp);
  const fresh = get('SELECT * FROM tenants WHERE id = ?', 'tnt_plan_new');
  activateSubscription({ tenant: { id: 'tnt_plan_new', currency: 'XAF', paid_until: null }, plan: platform.sellablePlanById(id), method: 'especes', months: 1 });
  const activated = get('SELECT * FROM tenants WHERE id = ?', 'tnt_plan_new');
  assert.equal(modules.modulesForTenant(activated).find((module) => module.code === 'emploi_du_temps')?.inPlan, true, 'nouvel abonné : offre modifiée ignorée');
  assert.equal(fresh.plan_modules, null, 'un essai ne doit pas figer les modules');

  // Offre standard : pas de figeage, la liste reste celle du code.
  assert.equal(modules.planIncludes('pro', 'paiements'), true);

  console.log('✓ Offres d’abonnement : catalogue, modules inclus, archivage et identifiants vérifiés.');
} finally {
  closeDatabase();
  await rm(dir, { recursive: true, force: true });
}
