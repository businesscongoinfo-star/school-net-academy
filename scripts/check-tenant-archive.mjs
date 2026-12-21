#!/usr/bin/env node
/**
 * Vérifie l'export complet, l'isolement, l'intégrité et la suppression archivée
 * d'un établissement sur une base SQLite temporaire.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import express from 'express';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-tenant-archive-'));
process.env.NODE_ENV = 'development';
process.env.SEED_DEMO = '0';
process.env.STUDENT_PORTAL_PILOT = '1';
process.env.SESSION_MODE = 'stateless';
process.env.SESSION_SECRET = 'tenant-archive-test-secret-2026';
process.env.DB_FILE = path.join(tempDir, 'tenant-archive.db');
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
  const { db, get, migrate, now, run, closeDatabase: close } = await import('../server/db.js');
  closeDatabase = close;
  const { collectTenantData, decodeTenantArchive, encodeTenantArchive, fingerprintTenantData } = await import('../server/tenantData.js');
  const { createSession, requireAuth } = await import('../server/auth.js');
  const { ensureParentAccess } = await import('../server/parentAccess.js');
  const { issueStudentInvitation, inspectStudentInvitation } = await import('../server/studentInvitation.js');
  const { default: platformRoutes } = await import('../server/routes/platform.js');
  const { businessMovementMiddleware } = await import('../server/business-alerts.js');
  const { default: dataRoutes } = await import('../server/routes/data.js');
  const { default: studentPortalRoutes } = await import('../server/routes/student-portal.js');
  migrate();

  const createdAt = now();
  const targetId = 'tenant_archive_target';
  const otherId = 'tenant_archive_other';
  const sharedUserId = 'user_archive_shared';
  const deletedUserId = 'user_archive_deleted';
  const otherUserId = 'user_archive_other';

  const insertTenant = (id, name, ownerId) => run(`
    INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, status, owner_id, created_at, updated_at)
    VALUES (?, ?, 'ecole', 'ecole', 'Congo', 'CG', 'XAF', 'actif', ?, ?, ?)
  `, id, name, ownerId, createdAt, createdAt);
  const insertUser = (id, email, name, tenantId, homeTenantId, role = 'admin') => run(`
    INSERT INTO users (id, email, password_hash, name, role, created_at, updated_at,
      tenant_id, home_tenant_id, mfa_secret, mfa_recovery)
    VALUES (?, ?, 'test-password-hash', ?, ?, ?, ?, ?, ?, 'mfa-secret-must-not-export', 'recovery-secret-must-not-export')
  `, id, email, name, role, createdAt, createdAt, tenantId, homeTenantId);

  insertTenant(targetId, 'École cible', sharedUserId);
  insertTenant(otherId, 'École voisine', otherUserId);
  // Ouvre le parcours d’invitation étudiant pour vérifier qu’un lien ancien
  // ne peut pas créer de compte après la suppression.
  run("UPDATE tenants SET institution_type = 'groupe_mixte' WHERE id = ?", targetId);
  const subscriptionStart = new Date(Date.now() - 5 * 86_400_000).toISOString();
  const subscriptionEnd = new Date(Date.now() + 25 * 86_400_000).toISOString();
  run('UPDATE tenants SET plan = ?, seats = 10, paid_until = ? WHERE id = ?', 'pro', subscriptionEnd, targetId);
  run(`INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, currency, method, status, period_start, period_end, created_at)
    VALUES ('subscription_target', 'SUB-TARGET-001', ?, 'pro', 45000, 'XAF', 'mobile_money', 'paye', ?, ?, ?)`,
  targetId, subscriptionStart, subscriptionEnd, createdAt);
  insertUser(sharedUserId, 'shared@example.test', 'Compte partagé', targetId, otherId);
  run("UPDATE users SET platform_role = 'owner' WHERE id = ?", sharedUserId);
  insertUser(deletedUserId, 'deleted@example.test', 'Compte école cible', targetId, targetId);
  insertUser(otherUserId, 'other@example.test', 'Compte école voisine', otherId, otherId);
  const deletedUserSession = createSession(deletedUserId).token;
  const sharedUserSession = createSession(sharedUserId).token;

  run(`INSERT INTO teachers (id, first_name, last_name, email, subject, created_at, updated_at, school_id, user_id)
    VALUES ('teacher_target', 'Aline', 'Ngoma', 'aline@example.test', 'Mathématiques', ?, ?, ?, ?)`,
  createdAt, createdAt, targetId, sharedUserId);
  run(`INSERT INTO teachers (id, first_name, last_name, email, subject, created_at, updated_at, school_id, user_id)
    VALUES ('teacher_other', 'Jean', 'Kita', 'jean@example.test', 'Sciences', ?, ?, ?, ?)`,
  createdAt, createdAt, otherId, otherUserId);
  run(`INSERT INTO classes (id, name, level, created_at, updated_at, school_id, teacher_id)
    VALUES ('class_target', '6e A', '6e', ?, ?, ?, 'teacher_target')`, createdAt, createdAt, targetId);
  run(`INSERT INTO classes (id, name, level, created_at, updated_at, school_id, teacher_id)
    VALUES ('class_other', '5e B', '5e', ?, ?, ?, 'teacher_other')`, createdAt, createdAt, otherId);
  run(`INSERT INTO students (id, matricule, first_name, last_name, created_at, updated_at, school_id, class_id)
    VALUES ('student_target', 'MAT-TARGET', 'Élève', 'Cible', ?, ?, ?, 'class_target')`, createdAt, createdAt, targetId);
  run(`INSERT INTO students (id, matricule, first_name, last_name, created_at, updated_at, school_id, class_id)
    VALUES ('student_other', 'MAT-OTHER', 'Élève', 'Voisin', ?, ?, ?, 'class_other')`, createdAt, createdAt, otherId);
  run(`UPDATE students SET student_type = 'etudiant', status = 'actif', student_email = ?, guardian_email = ? WHERE id = ?`,
    'student@example.test', 'guardian@example.test', 'student_target');
  const studentInvite = issueStudentInvitation(db, {
    studentId: 'student_target', schoolId: targetId, email: 'student@example.test',
  });
  assert(Boolean(inspectStudentInvitation(db, studentInvite.token)),
    'Le lien d’activation d’un étudiant est utilisable tant que l’établissement existe');
  run(`INSERT INTO grades (id, student_id, subject, term, score, max_score, coefficient, evaluated_at, created_at, updated_at, school_id)
    VALUES ('grade_target', 'student_target', 'Mathématiques', 'T1', 17, 20, 2, ?, ?, ?, ?)`,
  createdAt, createdAt, createdAt, targetId);
  run(`INSERT INTO grades (id, student_id, subject, term, score, max_score, coefficient, evaluated_at, created_at, updated_at, school_id)
    VALUES ('grade_other', 'student_other', 'Sciences', 'T1', 12, 20, 1, ?, ?, ?, ?)`,
  createdAt, createdAt, createdAt, otherId);
  run(`INSERT INTO support_tickets (id, reference, tenant_id, subject, requester_name, created_at, updated_at)
    VALUES ('ticket_target', 'REF-TARGET', ?, 'Demande de l’école', 'Direction', ?, ?)`, targetId, createdAt, createdAt);
  run(`INSERT INTO support_messages (id, ticket_id, author_name, author_kind, body, created_at)
    VALUES ('message_target', 'ticket_target', 'Support', 'agent', 'Message historique à conserver', ?)`, createdAt);
  run(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`,
    `attendance_automation:${targetId}`, '{"enabled":true}', createdAt);
  run(`INSERT INTO notifications (id, user_id, tenant_id, kind, title, body, link, created_at)
    VALUES ('notification_target', ?, ?, 'admission', 'Dossier reçu', 'Une nouvelle candidature a été reçue.', ?, ?)`,
  sharedUserId, targetId, '/dossier/public-admission-token-secret', createdAt);
  run(`INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)`,
    `attendance_automation:${otherId}`, '{"enabled":false}', createdAt);
  run(`INSERT INTO admissions (id, reference, student_name, level, guardian_name, submitted_at, created_at, updated_at, school_id, public_token)
    VALUES ('admission_target', 'ADM-TARGET', 'Dossier Cible', '6e', 'Parent Cible', ?, ?, ?, ?, 'public-admission-token-secret')`,
  createdAt, createdAt, createdAt, targetId);
  run(`INSERT INTO learning_resources (id, school_id, title, file_name, mime, file_size, file_data, price_minor, currency, status, created_by, created_at, updated_at)
    VALUES ('resource_target', ?, 'Ressource test', 'cours.pdf', 'application/pdf', 10, 'PDFDATA', 100, 'XAF', 'publie', ?, ?, ?)`,
  targetId, sharedUserId, createdAt, createdAt);
  run(`INSERT INTO resource_purchases (id, reference, school_id, resource_id, buyer_user_id, buyer_role, operator,
      amount_minor, charged_minor, currency, status, created_at, updated_at)
    VALUES ('purchase_target', 'PUR-TARGET', ?, 'resource_target', ?, 'parent', 'test', 100, 100, 'XAF', 'paye', ?, ?)`,
  targetId, sharedUserId, createdAt, createdAt);
  run(`INSERT INTO resource_download_tokens (id, school_id, purchase_id, token_hash, expires_at, created_at)
    VALUES ('download_target', ?, 'purchase_target', 'resource-download-token-hash', '2099-01-01T00:00:00.000Z', ?)`,
  targetId, createdAt);
  run(`INSERT INTO email_outbox (id, to_email, subject, kind, status, created_at, html, text_body, tenant_id, student_id)
    VALUES ('email_target', 'parent@example.test', 'Suivi', 'accuse_inscription', 'envoye', ?, '<a>/dossier/secret</a>', 'https://school.test/dossier/secret', ?, 'student_target')`,
  createdAt, targetId);
  run(`INSERT INTO sms_outbox (id, tenant_id, to_number, body, sensitive, body_encrypted, status, created_at)
    VALUES ('sms_target', ?, '+242060000000', 'Contenu sensible masqué', 1, 'encrypted-sms-secret', 'envoye', ?)`, targetId, createdAt);
  run(`INSERT INTO payment_intents (id, reference, school_id, provider, amount_minor, currency, status, payload, created_at, updated_at)
    VALUES ('intent_target', 'INT-TARGET', ?, 'monerails', 100, 'XAF', 'en_attente', ?, ?, ?)`,
  targetId, JSON.stringify({
    kind: 'admission', principalMinor: 100, checkoutUrl: 'https://pay.test/active-secret-link',
    callback_url: 'https://callback.test/?token=callback-secret', access_token: 'provider-access-secret',
    metadata: { admissionId: 'admission_target', secret: 'nested-secret' },
  }), createdAt, createdAt);
  run(`INSERT INTO client_mutations (school_id, actor_id, mutation_id, operation, entity_id, response_json, status, created_at, updated_at)
    VALUES (?, 'public', 'mutation_test_123', 'public.admission.create', 'admission_target', '{"token":"public-admission-token-secret"}', 'complete', ?, ?)`,
  targetId, createdAt, createdAt);
  run(`INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
    'session-target-secret', deletedUserId, createdAt, '2099-01-01T00:00:00.000Z');
  run(`INSERT INTO sessions (token, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
    'session-shared-survives', sharedUserId, createdAt, '2099-01-01T00:00:00.000Z');
  run(`INSERT INTO google_identities (subject, user_id, created_at) VALUES (?, ?, ?)`,
    'oauth-subject-secret', deletedUserId, createdAt);
  run(`INSERT INTO subscriptions (id, reference, tenant_id, plan, amount, currency, method, status, period_start, period_end, created_at)
    VALUES ('subscription_history_target', 'SUB-TARGET-HISTORY', ?, 'pro', 1000, 'XAF', 'especes', 'paye', ?, ?, ?)`,
  targetId, createdAt, createdAt, createdAt);
  run(`INSERT INTO payments (id, reference, student_id, amount, currency, type, method, status, created_at, updated_at, school_id)
    VALUES ('payment_target', 'PAY-TARGET', 'student_target', 1000, 'XAF', 'scolarite', 'especes', 'paye', ?, ?, ?)`,
  createdAt, createdAt, targetId);
  run(`INSERT INTO platform_financial_archives (kind, record_id, archived_at, archived_by, reason)
    VALUES ('school_payment', 'payment_target', ?, 'platform-owner', 'Test de conservation')`, createdAt);

  const snapshot = collectTenantData(targetId);
  assert(snapshot.tables.students?.length === 1 && snapshot.tables.students[0].id === 'student_target',
    'L’export reste strictement limité à l’établissement demandé');
  assert(snapshot.tables.grades?.length === 1 && snapshot.tables.support_messages?.[0]?.body === 'Message historique à conserver',
    'Les notes et les messages liés sont inclus');
  assert(snapshot.tables.users?.some((user) => user.id === sharedUserId)
    && snapshot.tables.users?.some((user) => user.id === deletedUserId)
    && !snapshot.tables.users?.some((user) => user.id === otherUserId)
    && snapshot.tables.users.every((user) => (user.tenant_id === undefined || user.tenant_id === targetId)
      && (user.home_tenant_id === undefined || user.home_tenant_id === targetId)),
  'Les comptes associés sont inclus sans exposer ceux d’une autre école');
  assert(snapshot.tables.users?.every((user) => !('password_hash' in user) && !('mfa_secret' in user)
    && !('mfa_recovery' in user) && !('platform_role' in user)),
  'Les mots de passe, secrets MFA et rôles de plateforme sont masqués');
  assert(!snapshot.tables.sessions && !snapshot.tables.google_identities && !snapshot.tables.client_mutations
    && snapshot.manifest.excludedTables.includes('sessions')
    && snapshot.manifest.excludedTables.includes('google_identities')
    && snapshot.manifest.excludedTables.includes('client_mutations'),
  'Les sessions, identifiants OAuth et réponses de reprise sensibles sont exclus');
  assert(snapshot.tables.admissions?.some((row) => row.id === 'admission_target')
    && snapshot.tables.admissions.every((row) => !('public_token' in row))
    && snapshot.tables.student_invitations?.some((row) => row.student_id === 'student_target')
    && snapshot.tables.student_invitations.every((row) => !('token_hash' in row))
    && snapshot.tables.resource_download_tokens?.some((row) => row.id === 'download_target')
    && snapshot.tables.resource_download_tokens.every((row) => !('token_hash' in row)),
  'Les jetons de suivi et les empreintes des liens d’accès ne sont pas exportés');
  assert(snapshot.tables.email_outbox?.some((row) => row.id === 'email_target')
    && snapshot.tables.email_outbox.every((row) => !('html' in row) && !('text_body' in row))
    && snapshot.tables.sms_outbox?.some((row) => row.id === 'sms_target')
    && snapshot.tables.sms_outbox.every((row) => !('body' in row) && !('body_encrypted' in row)),
  'Les journaux de livraison sont conservés sans le corps des e-mails et SMS');
  assert(snapshot.tables.notifications?.find((row) => row.id === 'notification_target')?.link === null,
    'Les liens de notification qui contiennent un jeton de suivi sont neutralisés');
  const intentPayload = JSON.parse(snapshot.tables.payment_intents?.find((row) => row.id === 'intent_target')?.payload ?? '{}');
  assert(intentPayload.kind === 'admission' && intentPayload.principalMinor === 100
    && intentPayload.metadata.admissionId === 'admission_target'
    && !JSON.stringify(intentPayload).match(/checkoutUrl|callback_url|active-secret|callback-secret|access_token|provider-access-secret|nested-secret/i),
  'Les métadonnées financières utiles restent disponibles sans URL ni jetons d’accès');
  assert(snapshot.tables.platform_financial_archives?.some((row) => row.record_id === 'payment_target'),
    'Les archives financières liées sont présentes dans l’export');

  const encoded = encodeTenantArchive(snapshot);
  const decoded = decodeTenantArchive(encoded.payloadGzip, encoded.checksum);
  assert(decoded.tenant.id === targetId && decoded.tables.students[0].id === 'student_target',
    'L’archive gzip se décompresse et son checksum est valide');
  let corruptRejected = false;
  try { decodeTenantArchive(encoded.payloadGzip, '0'.repeat(64)); } catch { corruptRejected = true; }
  assert(corruptRejected, 'Un checksum incorrect invalide l’archive');

  const before = fingerprintTenantData(targetId);
  run("UPDATE students SET notes = 'Contenu corrigé sans ajout de ligne' WHERE id = 'student_target'");
  const after = fingerprintTenantData(targetId);
  assert(before.counts.students === after.counts.students && before.hashes.students !== after.hashes.students,
    'La preuve de sauvegarde détecte un changement de contenu sans variation du compteur');

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (req.path.startsWith('/api/export') || req.path.startsWith('/api/platform/billing')) {
      req.user = { id: 'school-admin', name: 'Direction de test', role: 'admin', tenantId: targetId, tenant_id: targetId };
    } else {
      const platformRole = String(req.get('x-test-role') || 'owner');
      req.user = { id: 'platform-owner', name: 'Propriétaire de test', platformRole, role: 'admin' };
    }
    next();
  });
  app.use(businessMovementMiddleware);
  app.use('/api/platform', platformRoutes);
  app.use('/api/export', dataRoutes);
  app.use('/api/student-portal', studentPortalRoutes);
  app.get('/api/auth-probe', requireAuth, (req, res) => res.json({ userId: req.user.id, tenantId: req.user.tenantId }));
  app.use((error, _req, res, _next) => {
    if (res.headersSent) return;
    res.status(error.status || 500).json({ error: error.message || 'Erreur de test.' });
  });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const base = `http://127.0.0.1:${server.address().port}/api/platform`;
  const request = async (route, { method = 'GET', role = 'owner', body } = {}) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', 'x-test-role': role },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, headers: response.headers, data };
  };
  const apiBase = base.replace('/api/platform', '');
  const authRequest = async (token) => {
    const response = await fetch(`${apiBase}/api/auth-probe`, {
      headers: { Cookie: `sna_session=${token}` },
    });
    return { status: response.status, data: await response.json() };
  };

  const activeSession = await authRequest(deletedUserSession);
  assert(activeSession.status === 200 && activeSession.data?.tenantId === targetId,
    'Une session valide peut accéder à son établissement avant la suppression');

  const billing = await request('/billing');
  const checkoutBlocked = await request('/billing/checkout', { method: 'POST', body: { plan: 'pro' } });
  const manualPaymentBlocked = await request('/billing/pay', { method: 'POST', body: { plan: 'pro', method: 'virement' } });
  assert(billing.status === 200 && billing.data.currentSubscription?.planId === 'pro'
    && billing.data.currentSubscription?.periodStart === subscriptionStart
    && billing.data.currentSubscription?.periodEnd === subscriptionEnd
    && billing.data.teamUsage?.used === 1 && billing.data.teamUsage?.limit === 10
    && billing.data.plans.length === 0
    && billing.data.invoices.every((invoice) => !('amount' in invoice) && !('amountFcfa' in invoice)),
  'Un abonnement actif affiche la période et les comptes utilisés, sans tarifs ni montants payés');
  assert(checkoutBlocked.status === 409 && manualPaymentBlocked.status === 409
    && !get('SELECT id FROM payment_intents WHERE school_id = ? AND reference <> ?', targetId, 'INT-TARGET')
    && !get("SELECT id FROM support_tickets WHERE tenant_id = ? AND category = 'facturation'", targetId),
  'Les nouveaux achats sont bloqués tant que l’abonnement du client reste actif');

  const denied = await request('/tenant-archives', { role: 'manager' });
  const deniedPrepare = await request(`/tenants/${targetId}/archive`, {
    method: 'POST', role: 'manager', body: {},
  });
  assert(denied.status === 403 && deniedPrepare.status === 403
    && !get('SELECT id FROM tenant_archives WHERE tenant_id = ?', targetId),
  'La consultation et la préparation des archives sont réservées au propriétaire de la plateforme');
  const emptyList = await request('/tenant-archives');
  assert(emptyList.status === 200 && emptyList.data.total === 0, 'Le propriétaire peut consulter l’historique avant suppression');
  const wrongName = await request(`/tenants/${targetId}`, {
    method: 'DELETE', body: { archiveId: 'not-prepared', confirmation: 'mauvais nom' },
  });
  assert(wrongName.status === 400 && get('SELECT id FROM tenants WHERE id = ?', targetId)
    && get('SELECT id FROM students WHERE id = ?', 'student_target'),
  'Une confirmation incorrecte ne modifie ni l’école ni ses données');
  const unpreparedDelete = await request(`/tenants/${targetId}`, {
    method: 'DELETE', body: { archiveId: 'not-prepared', confirmation: 'École cible' },
  });
  assert(unpreparedDelete.status === 409 && get('SELECT id FROM tenants WHERE id = ?', targetId),
    'La suppression est bloquée tant qu’aucune archive consultable n’est préparée');

  const preparation = await request(`/tenants/${targetId}/archive`, {
    method: 'POST', body: { reason: 'Test isolé' },
  });
  assert(preparation.status === 201 && preparation.data?.archive?.status === 'prepared',
    'L’archive peut être préparée et publiée sans supprimer l’école');
  const preparedDownload = await request(`/tenant-archives/${encodeURIComponent(preparation.data?.archive?.id ?? '')}/export`);
  assert(preparedDownload.status === 200 && preparedDownload.data?.archive?.status === 'prepared'
    && preparedDownload.data?.tables?.students?.some((student) => student.id === 'student_target'),
  'Le contenu complet est téléchargeable et consultable avant suppression');
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert(!get("SELECT id FROM email_outbox WHERE tenant_id = ? AND kind = 'mouvement-etablissement'", targetId),
    'La préparation d’archive ne crée pas d’e-mail qui rendrait immédiatement l’archive obsolète');
  const deniedDelete = await request(`/tenants/${targetId}`, {
    method: 'DELETE', role: 'manager',
    body: { archiveId: preparation.data.archive.id, confirmation: 'École cible' },
  });
  assert(deniedDelete.status === 403 && get('SELECT id FROM tenants WHERE id = ?', targetId),
    'Seul le propriétaire de la plateforme peut supprimer un établissement');
  run("UPDATE students SET notes = 'Modification après préparation' WHERE id = 'student_target'");
  const staleDelete = await request(`/tenants/${targetId}`, {
    method: 'DELETE', body: { archiveId: preparation.data.archive.id, confirmation: 'École cible' },
  });
  assert(staleDelete.status === 409 && get('SELECT id FROM tenants WHERE id = ?', targetId),
    'La suppression est refusée si le contenu change après l’archivage');

  const refreshedPreparation = await request(`/tenants/${targetId}/archive`, {
    method: 'POST', body: { reason: 'Test isolé' },
  });
  const reviewedArchive = await request(`/tenant-archives/${encodeURIComponent(refreshedPreparation.data?.archive?.id ?? '')}/export`);
  assert(refreshedPreparation.status === 201 && reviewedArchive.status === 200
    && reviewedArchive.data?.tables?.students?.some((student) => student.notes === 'Modification après préparation'),
  'Une nouvelle archive reflète le contenu le plus récent et peut être vérifiée');
  const backupResponse = await fetch(`${base.replace('/api/platform', '')}/api/export/backup.json`);
  const backup = await backupResponse.json();
  assert(backupResponse.status === 200 && backup.tables?.students?.rows?.some((student) => student.id === 'student_target')
    && backup.tables?.support_messages?.rows?.some((message) => message.id === 'message_target')
    && backup.tables?.students?.rows?.every((student) => student.school_id === targetId),
  'La sauvegarde complète de l’école inclut les contenus liés sans données d’une autre école');

  const deleted = await request(`/tenants/${targetId}`, {
    method: 'DELETE', body: {
      archiveId: refreshedPreparation.data.archive.id,
      confirmation: 'École cible', reason: 'Test isolé',
    },
  });
  assert(deleted.status === 200 && deleted.data?.archive?.status === 'deleted',
    'La suppression confirmée finalise l’archive déjà consultée');
  assert(!get('SELECT id FROM tenants WHERE id = ?', targetId)
    && !get('SELECT id FROM students WHERE id = ?', 'student_target')
    && !get('SELECT id FROM support_messages WHERE id = ?', 'message_target'),
  'La fiche, les données scolaires et les lignes dépendantes sont retirées de l’espace actif');
  const shared = get('SELECT tenant_id, home_tenant_id FROM users WHERE id = ?', sharedUserId);
  assert(shared?.tenant_id === otherId && shared?.home_tenant_id === otherId
    && !get('SELECT id FROM users WHERE id = ?', deletedUserId)
    && Boolean(get('SELECT id FROM users WHERE id = ?', otherUserId)),
  'Le compte partagé reste actif et les comptes propres à l’école sont supprimés');
  assert(get('SELECT token FROM sessions WHERE token = ?', 'session-shared-survives')
    && !get('SELECT token FROM sessions WHERE token = ?', 'session-target-secret')
    && !get('SELECT subject FROM google_identities WHERE subject = ?', 'oauth-subject-secret'),
  'Les sessions partagées restent actives et les identifiants du compte supprimé sont effacés');
  const revokedSchoolAccess = await authRequest(deletedUserSession);
  const retainedSharedAccess = await authRequest(sharedUserSession);
  assert(revokedSchoolAccess.status === 401
    && retainedSharedAccess.status === 200 && retainedSharedAccess.data?.tenantId === otherId,
  'L’ancienne session de l’école est refusée, tandis que le compte partagé reste limité à l’école voisine');
  const orphanUserId = 'user_orphan_deleted_tenant';
  insertUser(orphanUserId, 'orphan@example.test', 'Compte orphelin', targetId, targetId, 'teacher');
  const orphanAccess = await authRequest(createSession(orphanUserId).token);
  assert(orphanAccess.status === 403 && orphanAccess.data?.code === 'ETABLISSEMENT_INDISPONIBLE',
    'Un compte historique resté rattaché à un établissement absent ne peut pas s’authentifier');
  run('DELETE FROM users WHERE id = ?', orphanUserId);
  const remainingTenants = await request('/tenants');
  const deletedTenantDetails = await request(`/tenants/${targetId}`);
  assert(remainingTenants.status === 200 && !remainingTenants.data?.items?.some((tenant) => tenant.id === targetId)
    && deletedTenantDetails.status === 404,
  'L’établissement supprimé disparaît de la liste et de son endpoint de détail');
  const expiredInviteInfo = await fetch(`${apiBase}/api/student-portal/invitation-info`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: studentInvite.token }),
  });
  const expiredInvite = await expiredInviteInfo.json();
  const activation = await fetch(`${apiBase}/api/student-portal/activation`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token: studentInvite.token, password: 'NewStudentPassword2026!' }),
  });
  assert(expiredInviteInfo.status === 200 && expiredInvite?.invitation === null
    && activation.status === 400
    && !get('SELECT id FROM users WHERE lower(email) = ?', 'student@example.test'),
  'Un lien étudiant créé avant suppression ne permet plus l’activation ni la création d’un compte');
  assert(ensureParentAccess('student_target') === null
    && !get('SELECT id FROM users WHERE lower(email) = ?', 'guardian@example.test'),
  'Aucun compte parent ne peut être créé depuis une fiche supprimée');
  assert(!get('SELECT student_id FROM student_invitations WHERE student_id = ?', 'student_target'),
    'Les invitations liées à l’établissement sont révoquées avec les données scolaires');
  assert(!get('SELECT key FROM app_settings WHERE key = ?', `attendance_automation:${targetId}`)
    && Boolean(get('SELECT key FROM app_settings WHERE key = ?', `attendance_automation:${otherId}`)),
  'Les réglages de l’école sont supprimés sans toucher à ceux de l’école voisine');
  assert(Boolean(get("SELECT record_id FROM platform_financial_archives WHERE kind = 'school_payment' AND record_id = 'payment_target'")),
    'L’archive financière de plateforme est conservée après suppression');
  assert(db.prepare('PRAGMA foreign_key_check').all().length === 0,
    'La suppression laisse la base sans référence étrangère orpheline');

  const history = await request('/tenant-archives');
  const archived = history.data?.items?.[0];
  assert(history.status === 200 && history.data.total === 1 && archived?.status === 'deleted'
    && archived?.tenantName === 'École cible',
  'L’archive supprimée reste visible dans l’historique propriétaire');
  const download = await request(`/tenant-archives/${encodeURIComponent(archived?.id ?? '')}/export`);
  assert(download.status === 200 && /attachment/.test(download.headers.get('content-disposition') || '')
    && download.data?.archive?.status === 'deleted'
    && download.data?.tables?.students?.some((student) => student.id === 'student_target')
    && download.data?.tables?.support_messages?.some((message) => message.id === 'message_target')
    && download.data?.tables?.users?.every((user) => !('password_hash' in user) && !('mfa_secret' in user)),
  'Le téléchargement restitue les données supprimées, les dépendances et les secrets masqués');

  if (failures) process.exitCode = 1;
  else console.log('\n✓ Export, comparaison de contenu, archivage, contrôle d’accès et suppression vérifiés.');
} catch (error) {
  console.error(`\n✗ Vérification des archives : ${error instanceof Error ? error.stack || error.message : error}`);
  process.exitCode = 1;
} finally {
  if (server?.listening) await new Promise((resolve) => server.close(resolve));
  try { closeDatabase(); } catch { /* base non ouverte */ }
  fs.rmSync(tempDir, { recursive: true, force: true });
}
