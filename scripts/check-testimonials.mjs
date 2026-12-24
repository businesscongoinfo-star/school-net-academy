#!/usr/bin/env node
/**
 * Témoignages : dépôt public, analyse automatique, validation par la
 * super-administration et affichage uniquement après approbation.
 * Base temporaire, aucune configuration e-mail, aucun envoi réel.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-testimonials-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_FILE: path.join(tempDir, 'testimonials.sqlite'),
  DATA_DIR: tempDir,
  SEED_DEMO: '0',
  SUPABASE_URL: '',
  SUPABASE_SERVICE_ROLE_KEY: '',
  SUPABASE_SECRET_KEY: '',
  SUPABASE_PUBLISHABLE_KEY: '',
  NEXT_PUBLIC_SUPABASE_URL: '',
  NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: '',
  MAIL_PROVIDER: 'none',
  MAIL_RELAY_URL: '',
  MAIL_RELAY_SECRET: '',
  RESEND_API_KEY: '',
  BREVO_API_KEY: '',
  SMTP_HOST: '',
  SMTP_USER: '',
  SMTP_PASS: '',
  OPENAI_API_KEY: '',
  APP_URL: 'https://www.schoolnetacademy.com',
});
for (const key of ['RENDER', 'VERCEL', 'SESSION_SECRET']) delete process.env[key];

let closeDatabase;
let server;
try {
  const express = (await import('express')).default;
  const db = await import('../server/db.js');
  ({ closeDatabase } = db);
  db.migrate();
  const { get, all, run, now, uid } = db;
  const { default: platformRoutes } = await import('../server/routes/platform.js');
  const { default: testimonialRoutes } = await import('../server/routes/testimonials.js');
  const { analyseTestimonial, TESTIMONIAL_LIMIT_PER_HOUR } = await import('../server/testimonials.js');

  // Application minimale : seules les routes testées, avec un faux utilisateur
  // dont le rôle plateforme est choisi par l'en-tête de test.
  const app = express();
  app.use(express.json({ limit: '32kb' }));
  app.use((req, _res, next) => {
    const role = req.get('x-test-platform-role');
    if (role) req.user = { id: 'usr-test-admin', name: 'Test', platformRole: role };
    next();
  });
  app.use('/api/testimonials', testimonialRoutes);
  app.use('/api/platform', platformRoutes);
  // Même format d’erreur que server/app.js : { error, details }.
  app.use((err, _req, res, _next) => {
    const status = err.status || 500;
    res.status(status).json({
      error: status >= 500 ? 'Une erreur interne est survenue. Réessayez.' : err.message,
      details: err.details?.map?.((d) => ({ path: d.path?.join('.'), message: d.message })),
    });
  });
  server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, { body, role } = {}) => {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: { 'content-type': 'application/json', ...(role ? { 'x-test-platform-role': role } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await response.json().catch(() => ({}));
    return { status: response.status, json };
  };

  const valid = {
    authorName: 'Claudine Mabiala',
    authorRole: 'Directrice',
    schoolName: 'Collège Saint-Joseph',
    countryCode: 'cg',
    message: 'Depuis que nous utilisons School Net Academy, les présences et les paiements sont suivis chaque jour, sans papier.',
    authorEmail: 'Direction@College-Test.org',
    consentPublication: true,
  };

  // 1. Analyse automatique : indicateurs informatifs, texte jamais modifié.
  assert.deepEqual(analyseTestimonial({ authorName: 'A', message: 'Bonjour, visitez https://exemple.org pour la suite de cet avis.' }), ['lien']);
  assert.ok(analyseTestimonial({ authorName: 'A', message: 'Contactez-moi au +242 06 123 4567 ou par e-mail : a@b.cg, merci beaucoup pour tout.' }).includes('téléphone'));
  assert.ok(analyseTestimonial({ authorName: 'A', message: 'TRÈS BON LOGICIEL POUR TOUTE LA DIRECTION DE NOTRE ÉTABLISSEMENT SCOLAIRE.' }).includes('majuscules'));
  assert.deepEqual(analyseTestimonial({ authorName: 'Jean', message: valid.message }), [], 'un témoignage normal ne reçoit aucun indicateur');

  // 2. Dépôt public : refus des données incomplètes, sans enregistrement.
  const bad = [
    { ...valid, consentPublication: false },
    { ...valid, message: 'Trop court.' },
    { ...valid, authorEmail: 'pas-un-mail' },
  ];
  for (const body of bad) {
    const response = await call('POST', '/api/testimonials', { body });
    assert.equal(response.status, 400, JSON.stringify(response.json));
  }
  assert.equal(get('SELECT COUNT(*) AS c FROM platform_testimonials')?.c, 0, 'un dépôt invalide n’est jamais enregistré');

  // 3. Dépôt valide : enregistré en attente, e-mail normalisé, indicateurs calculés.
  const linked = { ...valid, authorName: 'Paul Ondongo', message: `${valid.message} Voir https://exemple.cg/temoignage pour plus d’infos.` };
  const created = await call('POST', '/api/testimonials', { body: linked });
  assert.equal(created.status, 201, JSON.stringify(created.json));
  assert.equal(created.json.status, 'en_attente');
  const row = get("SELECT * FROM platform_testimonials WHERE author_name = 'Paul Ondongo'");
  assert.equal(row.status, 'en_attente');
  assert.equal(row.author_email, 'direction@college-test.org', 'l’e-mail est normalisé');
  assert.equal(row.country_code, 'CG');
  assert.ok(JSON.parse(row.flags).includes('lien'));
  assert.equal(row.consent_publication, 1);
  assert.ok(!String(row.ip_hash).includes('127.0.0.1'), 'l’adresse IP n’est pas stockée en clair');

  // 4. Un témoignage en attente n’apparaît jamais sur le site public.
  let publicList = await call('GET', '/api/testimonials/public');
  assert.equal(publicList.status, 200);
  assert.deepEqual(publicList.json.items, [], 'rien n’est public avant validation');

  // 5. Champ piège : réponse neutre, aucun enregistrement.
  const countBefore = get('SELECT COUNT(*) AS c FROM platform_testimonials')?.c;
  const trap = await call('POST', '/api/testimonials', { body: { ...valid, authorName: 'Robot', website: 'http://spam.example' } });
  assert.equal(trap.status, 201);
  assert.equal(get('SELECT COUNT(*) AS c FROM platform_testimonials')?.c, countBefore, 'le champ piège n’enregistre rien');

  // 6. Modération : réservée à l’équipe plateforme autorisée.
  const anonymous = await call('GET', '/api/platform/testimonials');
  assert.equal(anonymous.status, 401);
  const support = await call('GET', '/api/platform/testimonials', { role: 'support' });
  assert.equal(support.status, 403, 'le support n’a pas accès à la modération');
  const listed = await call('GET', '/api/platform/testimonials?status=en_attente', { role: 'marketing' });
  assert.equal(listed.status, 200);
  assert.equal(listed.json.items.length, 1);
  assert.equal(listed.json.items[0].authorEmail, 'direction@college-test.org', 'la super-administration voit l’e-mail de contact');
  assert.equal(listed.json.counts.en_attente, 1);
  assert.equal((await call('GET', '/api/platform/testimonials?status=inconnu', { role: 'manager' })).status, 400);

  const pendingId = row.id;
  const approveUrl = (id) => `/api/platform/testimonials/${id}/approve`;

  // 7. Refus : le témoignage disparaît de la file et ne sera jamais publié.
  const rejected = await call('POST', `/api/platform/testimonials/${pendingId}/reject`, { role: 'manager', body: { note: 'Contient des coordonnées personnelles.' } });
  assert.equal(rejected.status, 200, JSON.stringify(rejected.json));
  assert.equal(rejected.json.testimonial.status, 'rejete');
  assert.equal((await call('POST', approveUrl(pendingId), { role: 'manager', body: {} })).status, 409, 'un refus n’est pas approuvable directement');

  // 8. Nouveau témoignage (inséré directement pour ne pas consommer la limite anti-abus), approuvé par la super-administration.
  const pendingId2 = uid('tst');
  run(`INSERT INTO platform_testimonials (id, author_name, author_role, school_name, country_code, message,
      author_email, consent_publication, status, flags, submitted_at, ip_hash)
    VALUES (?, 'Estelle Makaya', 'Enseignante', 'Collège Saint-Joseph', 'CG', ?, 'estelle@example.org', 1, 'en_attente', '[]', ?, 'test')`,
  pendingId2, valid.message, now());
  const pending = { id: pendingId2 };
  const approved = await call('POST', approveUrl(pending.id), { role: 'marketing', body: { note: 'Relu, aucune donnée personnelle.' } });
  assert.equal(approved.status, 200, JSON.stringify(approved.json));
  assert.equal(approved.json.testimonial.status, 'approuve');
  assert.ok(approved.json.testimonial.publishedAt, 'une date de publication est enregistrée');
  assert.equal((await call('POST', approveUrl(pending.id), { role: 'marketing', body: {} })).status, 409, 'pas d’approbation en double');

  // 9. Site public : seul le témoignage approuvé apparaît, sans e-mail ni statut interne.
  publicList = await call('GET', '/api/testimonials/public');
  assert.equal(publicList.json.items.length, 1);
  const shown = publicList.json.items[0];
  assert.equal(shown.authorName, 'Estelle Makaya');
  assert.equal(shown.schoolName, 'Collège Saint-Joseph');
  assert.ok(!('authorEmail' in shown) && !('status' in shown) && !('flags' in shown) && !('reviewedBy' in shown));
  assert.ok(!JSON.stringify(publicList.json).includes('direction@college-test.org'), 'aucune adresse e-mail dans la réponse publique');

  // 10. Retrait : un témoignage publié peut être retiré, puis republié.
  assert.equal((await call('POST', `/api/platform/testimonials/${pending.id}/withdraw`, { role: 'manager', body: {} })).status, 200);
  assert.equal((await call('GET', '/api/testimonials/public')).json.items.length, 0, 'un témoignage retiré disparaît du site');
  assert.equal((await call('POST', `/api/platform/testimonials/${pending.id}/withdraw`, { role: 'manager', body: {} })).status, 409);
  assert.equal((await call('POST', approveUrl(pending.id), { role: 'manager', body: {} })).status, 200, 'republication possible après retrait');
  assert.equal((await call('GET', '/api/testimonials/public')).json.items.length, 1);

  // 11. Traçabilité : chaque décision est dans le journal d’audit.
  const audits = all("SELECT action FROM audit_log WHERE entity = 'platform_testimonial' ORDER BY created_at, rowid");
  assert.deepEqual(audits.map((a) => a.action), [
    'temoignage.rejete', 'temoignage.approuve', 'temoignage.retire', 'temoignage.approuve',
  ]);

  // 12. Limite anti-abus : après les 5 premiers appels (3 invalides, 1 valide, 1 piège), le suivant est refusé.
  assert.equal(TESTIMONIAL_LIMIT_PER_HOUR, 5);
  const limited = await call('POST', '/api/testimonials', { body: valid });
  assert.equal(limited.status, 400);
  assert.match(limited.json.error ?? '', /Trop de témoignages/);

  console.log('✓ Témoignages : dépôt public, analyse automatique, file de validation, publication après approbation, retrait, audit et limite anti-abus.');
} finally {
  await new Promise((resolve) => (server ? server.close(() => resolve()) : resolve()));
  closeDatabase?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
