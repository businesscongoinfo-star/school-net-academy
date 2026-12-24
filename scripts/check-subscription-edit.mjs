#!/usr/bin/env node
/**
 * Vérifie la modification d'un abonnement existant (super-administration) sur
 * une base SQLite temporaire : motif obligatoire, refus des abonnements archivés,
 * dates cohérentes, rôle propriétaire seul, suivi de l'offre et de la fin de
 * période par le dernier abonnement payé, et trace dans le journal d'audit.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-subscription-edit-'));
process.env.NODE_ENV = 'development';
process.env.SEED_DEMO = '0';
process.env.SESSION_MODE = 'stateless';
process.env.SESSION_SECRET = 'subscription-edit-test-secret-2026';
process.env.DB_FILE = path.join(tempDir, 'subscription-edit.db');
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
  migrate();

  const createdAt = now();
  const tenantId = 'tenant_sub_edit';
  const days = (n) => new Date(Date.now() + n * 86_400_000).toISOString();

  run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, status, owner_id, created_at, updated_at)
    VALUES (?, 'École essai abonnement', 'ecole', 'ecole', 'Congo', 'CG', 'XAF', 'actif', NULL, ?, ?)`, tenantId, createdAt, createdAt);
  run("UPDATE tenants SET plan = 'pro', seats = 10, paid_until = ? WHERE id = ?", days(60), tenantId);

  // Abonnement ancien payé, puis abonnement récent payé (il doit servir de référence) et un abonnement archivé.
  run(`INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, amount_fcfa, currency, method, status, period_start, period_end, created_at)
    VALUES ('sub_old', 'SUB-OLD-001', ?, 'essentiel', 15000, 15000, 'XAF', 'mobile_money', 'paye', ?, ?, ?)`,
  tenantId, days(-120), days(-30), days(-120));
  run(`INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, amount_fcfa, currency, method, status, period_start, period_end, created_at)
    VALUES ('sub_latest', 'SUB-LATEST-002', ?, 'pro', 45000, 45000, 'XAF', 'virement', 'paye', ?, ?, ?)`,
  tenantId, days(-30), days(60), days(-30));
  run(`INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, amount_fcfa, currency, method, status, period_start, period_end, created_at)
    VALUES ('sub_archived', 'SUB-ARCH-003', ?, 'essentiel', 15000, 15000, 'XAF', 'especes', 'paye', ?, ?, ?)`,
  tenantId, days(-200), days(-150), days(-200));
  run(`INSERT INTO platform_financial_archives (kind, record_id, archived_at, archived_by, reason)
    VALUES ('subscription', 'sub_archived', ?, 'platform-owner', 'Test d’archivage')`, createdAt);

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const platformRole = String(req.get('x-test-role') || 'owner');
    req.user = { id: 'platform-owner', name: 'Propriétaire de test', platformRole, role: 'admin' };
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
  const patch = async (subId, body, role = 'owner') => {
    const response = await fetch(`${base}/tenants/${tenantId}/subscriptions/${subId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'x-test-role': role },
      body: JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data };
  };

  console.log('Modification d’abonnement');

  // 1. Rôle non propriétaire : refusé.
  const forbidden = await patch('sub_latest', { reason: 'Correction de test', note: 'x' }, 'manager');
  assert(forbidden.status === 403, 'Un gestionnaire ne peut pas modifier un abonnement', `statut ${forbidden.status}`);

  // 2. Motif absent ou trop court : refusé.
  const noReason = await patch('sub_latest', { note: 'Sans motif' });
  assert(noReason.status === 400, 'Le motif est obligatoire', `statut ${noReason.status}`);
  const shortReason = await patch('sub_latest', { note: 'x', reason: 'abc' });
  assert(shortReason.status === 400, 'Le motif doit faire 5 caractères au moins', `statut ${shortReason.status}`);

  // 3. Dates incohérentes : refusé.
  const badDates = await patch('sub_latest', {
    periodStart: days(90), periodEnd: days(10), reason: 'Test de dates inversées',
  });
  assert(badDates.status === 400, 'La fin de période doit être après le début', `statut ${badDates.status}`);

  // 4. Abonnement archivé : refusé et inchangé.
  const archived = await patch('sub_archived', { amount: 1, reason: 'Tentative sur archive' });
  const archivedRow = get("SELECT amount FROM subscriptions WHERE id = 'sub_archived'");
  assert(archived.status === 409, 'Un abonnement archivé n’est pas modifiable', `statut ${archived.status}`);
  assert(archivedRow.amount === 15000, 'L’abonnement archivé reste inchangé');

  // 5. Abonnement d’un autre établissement ou inconnu : 404.
  const missing = await patch('sub_inconnu', { note: 'Test', reason: 'Abonnement inconnu' });
  assert(missing.status === 404, 'Abonnement inconnu : 404', `statut ${missing.status}`);

  // 6. Modification valide du dernier abonnement payé.
  const newEnd = days(90);
  const valid = await patch('sub_latest', {
    amount: 50000, amountFcfa: 50000, method: 'mobile_money', note: 'Montant corrigé après contrôle',
    periodEnd: newEnd, reason: 'Montant corrigé après contrôle',
  });
  assert(valid.status === 200, 'Modification valide acceptée', `statut ${valid.status}`);
  const latestRow = get("SELECT * FROM subscriptions WHERE id = 'sub_latest'");
  assert(latestRow.amount === 50000 && latestRow.amount_fcfa === 50000, 'Montants mis à jour');
  assert(latestRow.method === 'mobile_money', 'Moyen de règlement mis à jour');
  assert(latestRow.reference === 'SUB-LATEST-002', 'La référence du reçu est conservée');
  const tenantRow = get('SELECT plan, paid_until FROM tenants WHERE id = ?', tenantId);
  assert(tenantRow.plan === 'pro', 'L’offre de l’établissement suit le dernier abonnement payé');
  assert(new Date(tenantRow.paid_until).getTime() === new Date(newEnd).getTime(),
    'La fin de période de l’établissement suit le dernier abonnement payé');

  // 7. Changement d’offre sur le dernier abonnement : l’établissement suit.
  const planChange = await patch('sub_latest', { plan: 'essentiel', reason: 'Offre corrigée en essentiel' });
  assert(planChange.status === 200, 'Changement d’offre accepté', `statut ${planChange.status}`);
  const tenantAfterPlan = get('SELECT plan FROM tenants WHERE id = ?', tenantId);
  assert(tenantAfterPlan.plan === 'essentiel', 'L’établissement adopte la nouvelle offre');

  // 8. Trace d’audit écrite avec le motif.
  const audit = all("SELECT action, after_json FROM audit_log WHERE entity_id = 'sub_latest' AND action = 'abonnement.modifie'");
  assert(audit.length === 2, 'Chaque modification réussie est tracée dans le journal', `${audit.length} entrée(s)`);
  assert(audit.every((row) => String(row.after_json).includes('motif')), 'Le motif figure dans le journal d’audit');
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
console.log('\nModification d’abonnement : toutes les vérifications passent.');
