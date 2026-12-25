#!/usr/bin/env node
/**
 * Vérifie l'ajout des sites ministériels (page d'accueil → flux officiel), les redirections
 * du même site, le refus d'un autre site, et l'édition planifiée qui reste publiable sans IA.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-news-sources-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_FILE: path.join(tempDir, 'news-sources.sqlite'),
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
try {
  const db = await import('../server/db.js');
  ({ closeDatabase } = db);
  db.migrate();
  const { setSetting } = await import('../server/settings.js');
  const {
    NEWS_SOURCES_KEY, NEWS_SETTINGS_KEY, officialFeedInput, resolveOfficialFeed, runScheduledEducationNews,
    templatedNewsCopy, validateOfficialFeedUrl,
  } = await import('../server/newsAutomation.js');
  const { get, now, run, uid } = db;

  // ---- Adresse saisie ----
  assert.equal(officialFeedInput(' http://education.gov.cg/ '), 'https://education.gov.cg/');
  assert.equal(officialFeedInput('https://education.gov.cg/rss.xml'), 'https://education.gov.cg/rss.xml');
  assert.equal(validateOfficialFeedUrl('http://education.gov.cg/'), null, 'Une adresse http reste refusée après normalisation.');

  // ---- Ajout d'un site ou d'un flux ----
  const meta = { countryCode: 'CG', countryName: 'République du Congo', region: 'central', ministryName: 'Ministère de l’Éducation' };
  const rss = (host) => `<?xml version="1.0"?><rss><channel>
    <item><title>Rentrée scolaire officielle</title><link>https://${host}/actualites/rentree</link>
      <description><![CDATA[Calendrier de la rentrée publié.]]></description><pubDate>Thu, 01 Oct 2026 05:15:00 GMT</pubDate></item>
    </channel></rss>`;
  const html = (href) => `<!doctype html><html><head>
    <link rel="alternate" type="application/rss+xml" title="Actualités" href="${href}">
    </head><body>Ministère</body></html>`;
  const at = new Date('2026-10-01T06:01:00.000Z');
  const reply = (status, body = '', headers = {}) => new Response(body, { status, headers });

  await (async () => {
    const direct = await resolveOfficialFeed('https://education.gov.cg/rss.xml', async () => reply(200, rss('education.gov.cg'), { 'content-type': 'application/rss+xml' }), at, meta);
    assert.equal(direct.discovered, false);
    assert.equal(direct.feedUrl, 'https://education.gov.cg/rss.xml');
    assert.equal(direct.count, 1);
  })();

  await (async () => {
    const site = await resolveOfficialFeed('https://education.gov.cg/', async (url) => {
      if (url === 'https://education.gov.cg/') return reply(200, html('/actualites/flux.xml'), { 'content-type': 'text/html' });
      if (url === 'https://education.gov.cg/actualites/flux.xml') return reply(200, rss('education.gov.cg'));
      return reply(404);
    }, at, meta);
    assert.equal(site.discovered, true, 'Le flux déclaré dans la page est trouvé.');
    assert.equal(site.feedUrl, 'https://education.gov.cg/actualites/flux.xml');
    assert.equal(site.websiteUrl, 'https://education.gov.cg/');
  })();

  await (async () => {
    const common = await resolveOfficialFeed('https://education.gov.cg/', async (url) => {
      if (url === 'https://education.gov.cg/') return reply(200, '<html><body>Pas de lien de flux</body></html>');
      if (url === 'https://education.gov.cg/rss.xml') return reply(200, rss('education.gov.cg'));
      return reply(404);
    }, at, meta);
    assert.equal(common.feedUrl, 'https://education.gov.cg/rss.xml', 'Un chemin courant sert de secours.');
  })();

  await (async () => {
    await assert.rejects(() => resolveOfficialFeed('https://education.gov.cg/', async () => reply(200, '<html>vide</html>'), at, meta), /Aucun flux/);
  })();

  // ---- Redirections du même site ----
  await (async () => {
    const followed = await resolveOfficialFeed('https://www.education.gov.cg/', async (url) => {
      if (url === 'https://www.education.gov.cg/') return reply(301, '', { location: 'https://education.gov.cg/' });
      if (url === 'https://education.gov.cg/') return reply(200, html('/rss.xml'), { 'content-type': 'text/html' });
      if (url === 'https://education.gov.cg/rss.xml') return reply(200, rss('education.gov.cg'));
      return reply(404);
    }, at, meta);
    assert.equal(followed.feedUrl, 'https://education.gov.cg/rss.xml', 'Une redirection vers le même site est suivie.');
    assert.equal(followed.websiteUrl, 'https://education.gov.cg/');
  })();

  await (async () => {
    await assert.rejects(() => resolveOfficialFeed('https://education.gov.cg/rss.xml', async () => reply(302, '', { location: 'https://autre-site.example.org/rss.xml' }), at, meta), /autre site/);
    await assert.rejects(() => resolveOfficialFeed('https://education.gov.cg/rss.xml', async () => reply(301, '', { location: 'http://education.gov.cg/rss.xml' }), at, meta), /autre site|HTTPS/);
  })();

  // ---- Texte éditorial sans IA ----
  const story = (index, summary) => ({
    id: `s${index}`, sourceId: 'feed-cg', countryCode: 'CG', countryName: 'République du Congo', region: 'central',
    ministryName: 'Ministère de l’Éducation', title: `Annonce officielle ${index}`, sourceUrl: `https://education.gov.cg/actualites/${index}`,
    summary, publishedAt: '2026-10-01T05:00:00.000Z',
  });
  for (const stories of [[story(1, '')], Array.from({ length: 8 }, (_, index) => story(index, 'Résumé officiel. '.repeat(20)))]) {
    const copy = templatedNewsCopy(stories, 'morning');
    assert.ok(copy.subject.length >= 6 && copy.subject.length <= 110);
    assert.ok(copy.title.length >= 8 && copy.title.length <= 140);
    assert.ok(copy.excerpt.length >= 30 && copy.excerpt.length <= 280);
    assert.ok(copy.body.length >= 350 && copy.body.length <= 5000, `corps de ${copy.body.length} caractères`);
    assert.match(copy.body, /Annonce officielle 1/);
  }

  // ---- Édition planifiée : l'IA absente ne bloque plus la publication ----
  run(`INSERT INTO newsletter_subscribers (id, email, name, country_code, source, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`, uid('nwl'), 'abonne-actif@example.org', 'Abonné', 'CG', 'test-consent', 'actif', now());
  setSetting(NEWS_SETTINGS_KEY, { enabled: true });
  setSetting(NEWS_SOURCES_KEY, [{
    id: 'feed-cg', countryCode: 'CG', countryName: 'République du Congo', region: 'central',
    ministryName: 'Ministère de l’Éducation', feedUrl: 'https://education.gov.cg/rss.xml', active: true,
    officialConfirmedAt: '2026-09-30T00:00:00.000Z', addedBy: 'test',
  }]);
  const scheduledAt = new Date('2026-10-03T06:01:00.000Z');
  const result = await runScheduledEducationNews({
    at: scheduledAt,
    fetcher: async () => reply(200, `<?xml version="1.0"?><rss><channel>
      <item><title>Annonce du jour</title><link>https://education.gov.cg/actualites/jour</link>
      <description><![CDATA[Information officielle pour les écoles.]]></description>
      <pubDate>Sat, 03 Oct 2026 05:00:00 GMT</pubDate></item></channel></rss>`),
    generator: async () => { throw new Error('L’intégration IA n’est pas configurée.'); },
    mailer: async () => ({ status: 'envoye', id: 'test-mail' }),
  });
  assert.equal(result.status, 'published', `édition sans IA : ${result.status} ${result.error ?? ''}`);
  const campaign = get('SELECT subject, body FROM newsletter_campaigns ORDER BY created_at DESC LIMIT 1');
  assert.match(campaign.subject, /Actualités éducatives officielles du matin/);
  assert.match(campaign.body, /Annonce du jour/);

  closeDatabase?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
  console.log('✓ Ajout des sites ministériels, redirections du même site, édition sans IA : vérifiés.');
} catch (error) {
  console.error(error);
  closeDatabase?.();
  process.exitCode = 1;
}
