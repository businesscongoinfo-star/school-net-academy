#!/usr/bin/env node
/**
 * Vérifie les droits sur les tarifs : propriétaire, gestionnaire et finance peuvent
 * modifier le prix des offres standard et créer une offre ; le support et le
 * commercial ne le peuvent pas ; les offres créées restent modifiables par le seul
 * propriétaire. Base SQLite temporaire, aucun envoi.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-plan-pricing-'));
process.env.NODE_ENV = 'development';
process.env.SEED_DEMO = '0';
process.env.SESSION_MODE = 'stateless';
process.env.SESSION_SECRET = 'plan-pricing-test-secret-2026';
process.env.DB_FILE = path.join(tempDir, 'plan-pricing.db');
process.env.DATA_DIR = tempDir;
process.env.SUPABASE_URL = '';
process.env.SUPABASE_SERVICE_ROLE_KEY = '';
process.env.SUPABASE_SECRET_KEY = '';
process.env.SUPABASE_PUBLISHABLE_KEY = '';
process.env.NEXT_PUBLIC_SUPABASE_URL = '';
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = '';
process.env.MAIL_RELAY_URL = '';
process.env.MAIL_RELAY_SECRET = '';
process.env.MAIL_PROVIDER = 'none';
process.env.RESEND_API_KEY = '';
process.env.BREVO_API_KEY = '';
process.env.SMTP_HOST = '';
process.env.SMTP_PORT = '';
process.env.SMTP_USER = '';
process.env.SMTP_PASS = '';

let server = null;
let closeDatabase = () => {};
let failures = 0;
const pass = (label, detail = '') => console.log(`  ✔ ${label}${detail ? ` — ${detail}` : ''}`);
const assert = (condition, label, detail = '') => {
  if (condition) pass(label, detail);
  else {
    failures += 1;
    console.error(`  ✘ ${label}${detail ? ` — ${detail}` : ''}`);
  }
};

try {
  const { get, all, migrate, now, run, closeDatabase: close } = await import('../server/db.js');
  closeDatabase = close;
  const { default: platformRoutes } = await import('../server/routes/platform.js');
  const { getPlanCatalog } = await import('../server/platform.js');
  const { readContent, writeSection } = await import('../server/content.js');
  migrate();

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const platformRole = String(req.get('x-test-role') || 'owner');
    req.user = { id: 'platform-user', name: 'Équipe de test', platformRole, role: 'admin' };
    next();
  });
  app.use('/api/platform', platformRoutes);
  app.use((error, _req, res, _next) => {
    res.status(error.status ?? error.statusCode ?? 500).json({ error: error.message });
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}/api/platform`;
  const call = async (method, route, role, body) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-test-role': role },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data };
  };
  const priceOf = (id) => getPlanCatalog({ includeArchived: true }).find((plan) => plan.id === id)?.priceFcfa;

  const basePrices = { essentiel: priceOf('essentiel'), pro: priceOf('pro'), universite: priceOf('universite') };
  console.log('Droits sur les tarifs');

  // Contenu tarifs partiel (seule l’offre Essentiel est enregistrée) : le changement de prix doit rester valide.
  writeSection('pricing', {
    showPublicPrices: false, title: 'Tarifs', subtitle: 'Offres', note: 'Test',
    plans: [{ id: 'essentiel', name: 'Essentiel', tagline: 'Petite école', price: basePrices.essentiel, features: ['Test'] }],
  }, 'test');

  // Une souscription existante doit garder son montant quand le prix catalogue change.
  const createdAt = now();
  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, status, owner_id, created_at, updated_at)
    VALUES ('tenant_pricing', 'École tarifs', 'ecole', 'ecole', 'Congo', 'CG', 'XAF', 'actif', NULL, ?, ?)`, createdAt, createdAt);
  run(`INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, amount_fcfa, currency, method, status, period_start, period_end, created_at)
    VALUES ('sub_pricing', 'SUB-PRICE-001', 'tenant_pricing', 'pro', 45000, 45000, 'XAF', 'virement', 'paye', ?, ?, ?)`,
  createdAt, new Date(Date.now() + 30 * 86_400_000).toISOString(), createdAt);

  // 1. Qui peut modifier le prix d’une offre standard.
  const denied = await call('PATCH', '/plans/standard/pro/price', 'support', { priceFcfa: 50000, reason: 'Essai support' });
  assert(denied.status === 403, 'Le support ne peut pas modifier un prix', `statut ${denied.status}`);
  const deniedCloser = await call('PATCH', '/plans/standard/pro/price', 'closer', { priceFcfa: 50000, reason: 'Essai commercial' });
  assert(deniedCloser.status === 403, 'Le commercial ne peut pas modifier un prix', `statut ${deniedCloser.status}`);
  assert(priceOf('pro') === basePrices.pro, 'Un refus ne modifie pas le prix');

  const finance = await call('PATCH', '/plans/standard/pro/price', 'finance', { priceFcfa: 50000, reason: 'Hausse validée en comité' });
  assert(finance.status === 200, 'La finance modifie le prix Pro', `statut ${finance.status}`);
  assert(priceOf('pro') === 50000, 'Le nouveau prix Pro est pris en compte par le catalogue');
  assert(priceOf('essentiel') === basePrices.essentiel, 'Les autres offres ne changent pas');
  assert(readContent().content.pricing.plans.find((plan) => plan.id === 'pro')?.price === 50000,
    'Le prix est enregistré dans le contenu tarifs');
  const stored = readContent().content.pricing.plans;
  assert(stored.length === 3 && stored.every((plan) => plan.name && plan.tagline && Array.isArray(plan.features)),
    'Chaque offre enregistrée garde nom, accroche et avantages (schéma tarifs respecté)');

  const manager = await call('PATCH', '/plans/standard/essentiel/price', 'manager', { priceFcfa: 18000, reason: 'Ajustement gestionnaire' });
  assert(manager.status === 200, 'Le gestionnaire modifie le prix Essentiel', `statut ${manager.status}`);
  assert(priceOf('essentiel') === 18000, 'Le prix Essentiel est mis à jour');

  const owner = await call('PATCH', '/plans/standard/universite/price', 'owner', { priceFcfa: 2400000, reason: 'Tarif annuel revu' });
  assert(owner.status === 200, 'Le propriétaire modifie le prix Université', `statut ${owner.status}`);

  // 2. Validation du prix et du motif.
  const noReason = await call('PATCH', '/plans/standard/pro/price', 'finance', { priceFcfa: 50000 });
  assert(noReason.status === 400, 'Le motif est obligatoire', `statut ${noReason.status}`);
  const tooLow = await call('PATCH', '/plans/standard/pro/price', 'finance', { priceFcfa: 500, reason: 'Prix trop bas' });
  assert(tooLow.status === 400, 'Un prix sous 1 000 FCFA est refusé', `statut ${tooLow.status}`);
  const decimal = await call('PATCH', '/plans/standard/pro/price', 'finance', { priceFcfa: 45000.5, reason: 'Prix décimal' });
  assert(decimal.status === 400, 'Un prix décimal est refusé', `statut ${decimal.status}`);
  const unknown = await call('PATCH', '/plans/standard/inconnu/price', 'finance', { priceFcfa: 50000, reason: 'Offre inconnue' });
  assert(unknown.status === 404, 'Une offre standard inconnue renvoie 404', `statut ${unknown.status}`);
  assert(priceOf('pro') === 50000, 'Les refus ne modifient pas le prix');

  // 3. Une souscription existante garde son montant.
  const subscription = get("SELECT amount, amount_fcfa FROM subscriptions WHERE id = 'sub_pricing'");
  assert(subscription.amount === 45000 && subscription.amount_fcfa === 45000,
    'Une souscription existante garde son montant après changement de prix');

  // 4. Création d’offre : finance et gestionnaire oui, support non.
  const offer = { name: 'Campus Test', tagline: 'Essai', priceFcfa: 90000, period: 'mois', seats: 20, trialDays: 7, popular: false, canAddSchools: false, features: ['Test'], modules: [] };
  const createdByFinance = await call('POST', '/plans', 'finance', offer);
  assert(createdByFinance.status === 201, 'La finance crée une offre', `statut ${createdByFinance.status}`);
  const createdByManager = await call('POST', '/plans', 'manager', { ...offer, name: 'Campus Gestion' });
  assert(createdByManager.status === 201, 'Le gestionnaire crée une offre', `statut ${createdByManager.status}`);
  const createdBySupport = await call('POST', '/plans', 'support', { ...offer, name: 'Campus Support' });
  assert(createdBySupport.status === 403, 'Le support ne peut pas créer d’offre', `statut ${createdBySupport.status}`);

  // 5. Offres créées : modification et archivage réservés au propriétaire.
  const customId = createdByFinance.data.plan.id;
  const editByFinance = await call('PATCH', `/plans/${customId}`, 'finance', { ...offer, name: 'Campus Modifié', priceFcfa: 1 });
  assert(editByFinance.status === 403, 'La finance ne modifie pas une offre créée', `statut ${editByFinance.status}`);
  const archiveByManager = await call('POST', `/plans/${customId}/archive`, 'manager', {});
  assert(archiveByManager.status === 403, 'Le gestionnaire n’archive pas une offre créée', `statut ${archiveByManager.status}`);
  const editStandard = await call('PATCH', '/plans/pro', 'owner', { ...offer, name: 'Pro', priceFcfa: 1 });
  assert(editStandard.status === 400, 'Le PATCH générique refuse une offre standard', `statut ${editStandard.status}`);
  const editByOwner = await call('PATCH', `/plans/${customId}`, 'owner', { ...offer, name: 'Campus Propriétaire', priceFcfa: 95000 });
  assert(editByOwner.status === 200, 'Le propriétaire modifie une offre créée', `statut ${editByOwner.status}`);

  // 6. Journal d’audit des changements de prix.
  const audit = all("SELECT user_role, after_json FROM audit_log WHERE action = 'tarif.modifie' AND entity_id = 'pro'");
  assert(audit.length === 1 && audit[0].user_role === 'plateforme:finance' && String(audit[0].after_json).includes('motif'),
    'Le changement de prix Pro est tracé avec son motif');
  assert(all("SELECT 1 FROM audit_log WHERE action = 'tarif.modifie'").length === 3,
    'Chaque changement de prix standard est tracé');

  // 7. Nom, accroche et avantages d’une offre standard : propriétaire seul.
  const details = { name: 'Pro Campus', tagline: 'Campus & écoles', features: ['Notes en ligne', 'Présences automatiques'], reason: 'Nouveau nom commercial' };
  const detailsByFinance = await call('PATCH', '/plans/standard/pro', 'finance', details);
  assert(detailsByFinance.status === 403, 'La finance ne renomme pas une offre standard', `statut ${detailsByFinance.status}`);
  const detailsByManager = await call('PATCH', '/plans/standard/pro', 'manager', details);
  assert(detailsByManager.status === 403, 'Le gestionnaire ne renomme pas une offre standard', `statut ${detailsByManager.status}`);
  const detailsByOwner = await call('PATCH', '/plans/standard/pro', 'owner', details);
  assert(detailsByOwner.status === 200, 'Le propriétaire renomme l’offre Pro', `statut ${detailsByOwner.status}`);
  const renamed = getPlanCatalog({ includeArchived: true }).find((plan) => plan.id === 'pro');
  assert(renamed?.name === 'Pro Campus' && renamed?.tagline === 'Campus & écoles' && renamed?.features.length === 2,
    'Le nouveau nom, l’accroche et les avantages sont pris en compte par le catalogue');
  assert(renamed?.priceFcfa === 50000, 'Renommer l’offre ne change pas son prix');
  const noReasonDetails = await call('PATCH', '/plans/standard/pro', 'owner', { ...details, reason: '' });
  assert(noReasonDetails.status === 400, 'Le motif est obligatoire pour renommer', `statut ${noReasonDetails.status}`);
  const noFeatures = await call('PATCH', '/plans/standard/pro', 'owner', { ...details, features: [] });
  assert(noFeatures.status === 400, 'Au moins un avantage est requis', `statut ${noFeatures.status}`);
  const takenName = await call('PATCH', '/plans/standard/pro', 'owner', { ...details, name: 'Essentiel' });
  assert(takenName.status === 409, 'Un nom déjà utilisé par une autre offre est refusé', `statut ${takenName.status}`);
  const unknownDetails = await call('PATCH', '/plans/standard/inconnu', 'owner', details);
  assert(unknownDetails.status === 404, 'Une offre standard inconnue renvoie 404 (nom)', `statut ${unknownDetails.status}`);
  const detailsAudit = all("SELECT user_role FROM audit_log WHERE action = 'offre.standard.modifiee' AND entity_id = 'pro'");
  assert(detailsAudit.length === 1 && detailsAudit[0].user_role === 'plateforme:owner',
    'Le renommage est tracé dans le journal d’audit');
} catch (error) {
  failures += 1;
  console.error(error);
} finally {
  await new Promise((resolve) => (server ? server.close(resolve) : resolve()));
  closeDatabase();
  fs.rmSync(tempDir, { recursive: true, force: true });
}

if (failures) {
  console.error(`\n${failures} vérification(s) en échec.`);
  process.exit(1);
}
console.log('\nDroits sur les tarifs : toutes les vérifications passent.');
