#!/usr/bin/env node
/** Vérifie le calendrier, le registre des pays, les formats de flux, la déduplication et l'envoi automatique. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-news-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_FILE: path.join(tempDir, 'news.sqlite'),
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
  db.migrate();
  const { setSetting } = await import('../server/settings.js');
  const { sendMail, newsletterEmail } = await import('../server/mailer.js');
  const {
    AFRICAN_COUNTRIES, AFRICAN_COUNTRY_BY_CODE,
  } = await import('../server/africanCountries.js');
  const {
    NEWS_SOURCES_KEY, NEWS_SETTINGS_KEY, parseOfficialFeed, previewOfficialFeed, publicEducationNews,
    runNewsletterTestEdition, runScheduledEducationNews, scheduledNewsSlot, validateOfficialFeedUrl,
  } = await import('../server/newsAutomation.js');
  const { all, get, now, run, uid } = db;

  assert.equal(AFRICAN_COUNTRIES.length, 54, 'Le registre comporte les 54 pays africains ciblés.');
  assert.equal(new Set(AFRICAN_COUNTRIES.map((country) => country.code)).size, 54, 'Les codes pays sont uniques.');
  assert.equal(AFRICAN_COUNTRY_BY_CODE.get('CG').name, 'République du Congo');
  assert.equal(AFRICAN_COUNTRY_BY_CODE.get('CG').region, 'central');
  assert.equal(AFRICAN_COUNTRY_BY_CODE.get('NG').region, 'west');

  assert.equal(validateOfficialFeedUrl('https://education.gov.cg/rss.xml'), 'https://education.gov.cg/rss.xml');
  for (const url of [
    'http://education.gov.cg/rss.xml',
    'https://127.0.0.1/feed',
    'https://2130706433/feed',
    'https://localhost/feed',
    'https://ministry.internal/feed',
    'https://ministry.example/feed',
    'https://user:password@education.gov.cg/feed',
    'https://education.gov.cg:8443/feed',
  ]) assert.equal(validateOfficialFeedUrl(url), null, `URL refusée : ${url}`);

  const source = {
    id: 'test-feed', countryCode: 'CG', countryName: 'République du Congo', region: 'central',
    ministryName: 'Ministère de l’Éducation', feedUrl: 'https://education.gov.cg/rss.xml',
  };
  const fetchedAt = new Date('2026-10-01T06:01:00.000Z');
  const rss = `<?xml version="1.0"?><rss><channel>
    <item><title><![CDATA[Éducation & formation au Congo]]></title><link>/actualites/42</link>
      <description><![CDATA[<p>Une <strong>annonce</strong> vérifiée.</p>]]></description><pubDate>Thu, 01 Oct 2026 05:15:00 GMT</pubDate></item>
    <item><title>Source tierce à exclure</title><link>https://news.example.org/story</link>
      <pubDate>Thu, 01 Oct 2026 05:20:00 GMT</pubDate></item>
    <item><title>Annonce future à exclure</title><link>/actualites/future</link>
      <pubDate>Thu, 01 Oct 2026 08:00:00 GMT</pubDate></item>
  </channel></rss>`;
  const parsedRss = parseOfficialFeed(rss, source, fetchedAt);
  assert.equal(parsedRss.length, 1);
  assert.equal(parsedRss[0].title, 'Éducation & formation au Congo');
  assert.equal(parsedRss[0].sourceUrl, 'https://education.gov.cg/actualites/42');
  assert.equal(parsedRss[0].summary, 'Une annonce vérifiée.');

  const atom = `<feed xmlns="http://www.w3.org/2005/Atom"><entry><title>Réunion pédagogique</title>
    <link href="https://education.gov.cg/actualites/atom" rel="alternate"/>
    <summary>Compte rendu officiel.</summary><updated>2026-10-01T05:30:00Z</updated></entry></feed>`;
  assert.equal(parseOfficialFeed(atom, source, fetchedAt)[0].sourceUrl, 'https://education.gov.cg/actualites/atom');
  const jsonFeed = JSON.stringify({ items: [{
    title: 'Calendrier scolaire publié', url: 'https://education.gov.cg/actualites/json',
    date_published: '2026-10-01T05:35:00Z', summary: 'Le calendrier officiel est disponible.',
  }] });
  assert.equal(parseOfficialFeed(jsonFeed, source, fetchedAt)[0].title, 'Calendrier scolaire publié');
  assert.equal(parseOfficialFeed('{"items": []}', source, fetchedAt).length, 0);
  const emptyPreview = await previewOfficialFeed(source, async () => new Response('<rss><channel></channel></rss>', { status: 200 }));
  assert.equal(emptyPreview.count, 0, 'Un flux officiel vide est valide; il ne sera simplement pas publié.');
  await assert.rejects(() => previewOfficialFeed(source, async () => new Response('<html>not a feed</html>', { status: 200 })), /non reconnue/);

  assert.deepEqual(scheduledNewsSlot(new Date('2026-10-01T06:00:00.000Z')), {
    date: '2026-10-01', slotName: 'morning', timeZone: 'Africa/Brazzaville',
  });
  // Rattrapage : un démarrage tardif du planificateur reste dans le créneau.
  assert.equal(scheduledNewsSlot(new Date('2026-10-01T06:09:59.000Z')).slotName, 'morning');
  assert.equal(scheduledNewsSlot(new Date('2026-10-01T06:10:00.000Z')).slotName, 'morning');
  assert.equal(scheduledNewsSlot(new Date('2026-10-01T09:00:00.000Z')).slotName, 'morning');
  assert.equal(scheduledNewsSlot(new Date('2026-10-01T11:30:00.000Z')), null, 'après 11 h 59 (heure de Brazzaville), pas de créneau du matin');
  assert.equal(scheduledNewsSlot(new Date('2026-10-01T17:00:00.000Z')).slotName, 'evening');
  assert.equal(scheduledNewsSlot(new Date('2026-10-01T19:45:00.000Z')).slotName, 'evening');
  assert.equal(scheduledNewsSlot(new Date('2026-10-01T16:59:00.000Z')), null);
  assert.equal(scheduledNewsSlot(new Date('2026-10-01T21:30:00.000Z')), null, 'après 21 h 59 (heure de Brazzaville), pas de créneau du soir');

  const campaignDate = '2026-10-01T06:01:00.000Z';
  const makeItem = (host, dateKey, index, published = '2026-10-01T05:00:00Z') => `
    <item><title>Annonce ministérielle ${dateKey}-${index}</title>
    <link>https://${host}/actualites/${dateKey}-${index}</link>
    <description><![CDATA[Informations officielles pour les écoles.]]></description>
    <pubDate>${published}</pubDate></item>`;
  const centralFeed = 'https://education.cg.gov/rss.xml';
  const northFeed = 'https://education.gov.eg/rss.xml';
  const centralHost = 'education.cg.gov';
  const northHost = 'education.gov.eg';
  const buildRss = (items) => `<?xml version="1.0"?><rss><channel>${items}</channel></rss>`;
  const sourceFor = (id, code, ministryName, feedUrl) => ({
    id, countryCode: code, countryName: AFRICAN_COUNTRY_BY_CODE.get(code).name,
    region: AFRICAN_COUNTRY_BY_CODE.get(code).region, ministryName, feedUrl,
    active: true, officialConfirmedAt: '2026-09-30T00:00:00.000Z', addedBy: 'test',
  });
  const sources = [
    sourceFor('feed-cg', 'CG', 'Ministère congolais de l’Éducation', centralFeed),
    sourceFor('feed-eg', 'EG', 'Ministère égyptien de l’Éducation', northFeed),
  ];
  setSetting(NEWS_SETTINGS_KEY, { enabled: true });
  setSetting(NEWS_SOURCES_KEY, sources);
  const timestamp = now();
  run(`INSERT INTO newsletter_subscribers (id, email, name, country_code, source, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET status=excluded.status`,
  uid('nwl'), 'opted-in@example.org', 'Abonné actif', 'CG', 'test-consent', 'actif', timestamp);
  run(`INSERT INTO newsletter_subscribers (id, email, name, country_code, source, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(email) DO UPDATE SET status=excluded.status`,
  uid('nwl'), 'unsubscribed@example.org', 'Désinscrit', 'CG', 'test-consent', 'desinscrit', timestamp);

  const centralItems = [0, 1].map((index) => makeItem(centralHost, 'central', index)).join('');
  const northItems = Array.from({ length: 8 }, (_, index) => makeItem(northHost, 'north', index)).join('');
  const deliveries = [];
  const generatedStories = [];
  const result = await runScheduledEducationNews({
    at: new Date(campaignDate),
    fetcher: async (url) => new Response(buildRss(url === centralFeed ? centralItems : northItems), {
      status: 200, headers: { 'content-type': 'application/rss+xml' },
    }),
    generator: async (stories) => {
      generatedStories.push(...stories);
      return {
        subject: 'Actualités éducatives du jour',
        title: 'Les ministères publient de nouvelles informations',
        excerpt: 'Un résumé des informations officielles récentes pour les équipes éducatives.',
        body: `Résumé factuel des annonces ministérielles publiées dans plusieurs pays africains. ${'Contenu vérifié. '.repeat(30)}`,
      };
    },
    mailer: async (message) => { deliveries.push(message); return { status: 'envoye', id: `test-mail-${deliveries.length}` }; },
  });
  assert.equal(result.status, 'published');
  assert.equal(result.recipients, 1, 'Seul l’abonné actif et ayant consenti est inclus.');
  assert.equal(result.delivered, 1);
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].to, 'opted-in@example.org');
  assert.match(deliveries[0].html, /desabonnement/);
  assert.equal(generatedStories.length, 8, 'L’édition conserve une limite d’articles.');
  assert.ok(generatedStories.slice(0, 2).every((item) => item.region === 'central'), 'L’Afrique centrale est prioritaire sans exclure le nord.');
  assert.ok(generatedStories.some((item) => item.region === 'north'), 'Les régions hors centrale/ouest ne sont pas exclues.');
  assert.equal(get('SELECT COUNT(*) AS count FROM newsletter_campaigns')?.count, 1);
  assert.equal(get('SELECT COUNT(*) AS count FROM platform_news_deliveries WHERE status=\'envoye\'')?.count, 1);
  assert.equal(publicEducationNews(8).length, 1);
  assert.equal(publicEducationNews(8)[0].sourceLinks[0].region, 'central');

  const duplicate = await runScheduledEducationNews({ at: new Date('2026-10-01T06:04:00.000Z') });
  assert.equal(duplicate.status, 'already_processed');
  assert.equal(deliveries.length, 1, 'Une même édition ne renvoie pas deux campagnes.');
  run('UPDATE platform_news_items SET used_at=? WHERE used_at IS NULL', '2026-10-01T06:05:00.000Z');

  const staleItems = [0, 1].map((index) => makeItem(centralHost, 'old', index, '2026-09-28T05:00:00Z')).join('');
  const noNews = await runScheduledEducationNews({
    at: new Date('2026-10-01T17:01:00.000Z'),
    fetcher: async (url) => new Response(buildRss(url === centralFeed ? staleItems : staleItems), { status: 200 }),
    generator: async () => { throw new Error('Ne doit pas générer un bulletin sans actualité récente.'); },
    mailer: async () => { throw new Error('Aucun e-mail ne doit partir sans nouvelle vérifiée.'); },
  });
  assert.equal(noNews.status, 'skipped_no_news');
  assert.equal(deliveries.length, 1);

  setSetting(NEWS_SOURCES_KEY, []);
  const noSources = await runScheduledEducationNews({ at: new Date('2026-10-02T06:00:00.000Z') });
  assert.equal(noSources.status, 'skipped_no_sources');

  setSetting(NEWS_SOURCES_KEY, sources);
  run(`INSERT INTO newsletter_subscribers (id, email, name, country_code, source, status, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`,
  uid('nwl'), 'second-active@example.org', 'Deuxième abonné actif', 'NG', 'test-consent', 'actif', now());
  const failedFetch = await runScheduledEducationNews({
    at: new Date('2026-10-02T17:00:00.000Z'), fetcher: async () => { throw new Error('temporary network failure'); },
  });
  assert.equal(failedFetch.status, 'failed_fetch');
  const retry = await runScheduledEducationNews({
    at: new Date('2026-10-02T17:02:00.000Z'),
    fetcher: async (url) => new Response(buildRss(makeItem(url === centralFeed ? centralHost : northHost, 'retry', 1, '2026-10-02T16:00:00Z')), { status: 200 }),
    generator: async () => ({
      subject: 'Actualités éducatives du soir',
      title: 'Une nouvelle édition des actualités éducatives',
      excerpt: 'Une synthèse des informations officielles vérifiées pour les équipes éducatives.',
      body: `Synthèse factuelle des nouvelles annonces ministérielles. ${'Sources officielles. '.repeat(24)}`,
    }),
    mailer: async (message) => {
      deliveries.push(message);
      return message.to === 'second-active@example.org'
        ? { status: 'echec', error: 'provider unavailable' }
        : { status: 'envoye', id: `test-mail-${deliveries.length}` };
    },
  });
  assert.equal(retry.status, 'published_partial', 'Un échec technique avant envoi peut être repris dans la fenêtre du créneau; les échecs destinataires sont consignés.');
  assert.equal(retry.recipients, 2);
  assert.equal(retry.delivered, 1);
  assert.equal(retry.failed, 1);
  assert.equal(deliveries.length, 3);

  const queued = await runScheduledEducationNews({
    at: new Date('2026-10-03T06:01:00.000Z'),
    fetcher: async (url) => new Response(buildRss(makeItem(url === centralFeed ? centralHost : northHost, 'queued', 1, '2026-10-03T05:00:00Z')), { status: 200 }),
    generator: async () => ({
      subject: 'Actualités éducatives du matin',
      title: 'Les nouvelles informations officielles de la journée',
      excerpt: 'Les dernières informations vérifiées destinées aux équipes éducatives.',
      body: `Un point factuel sur les annonces officielles les plus récentes. ${'Information ministérielle. '.repeat(22)}`,
    }),
    mailer: async () => ({ status: 'en_attente', error: 'Aucun fournisseur e-mail configuré.' }),
  });
  assert.equal(queued.status, 'published', 'Une panne e-mail ne bloque pas la publication publique; le message reste en attente.');
  assert.equal(queued.queued, 2);
  assert.equal(publicEducationNews(8).length, 3);

  const firstQueued = await sendMail({
    to: 'idempotent@example.org', subject: 'Test idempotent', html: '<p>Test</p>',
    kind: 'newsletter', idempotencyKey: 'education-news:test-slot:idempotent@example.org',
  });
  const secondQueued = await sendMail({
    to: 'idempotent@example.org', subject: 'Test idempotent', html: '<p>Test</p>',
    kind: 'newsletter', idempotencyKey: 'education-news:test-slot:idempotent@example.org',
  });
  assert.equal(firstQueued.status, 'en_attente');
  assert.equal(secondQueued.id, firstQueued.id);
  assert.equal(secondQueued.deduplicated, true);
  assert.equal(get('SELECT COUNT(*) AS count FROM email_outbox WHERE idempotency_key LIKE ?', 'education-news:test-slot:%')?.count, 1);

  // Envoi de test : une seule adresse, aucune trace éditoriale ni abonné touché.
  const countOf = (sql) => get(sql)?.count;
  const before = {
    campaigns: countOf('SELECT COUNT(*) AS count FROM newsletter_campaigns'),
    publications: countOf('SELECT COUNT(*) AS count FROM platform_news_publications'),
    used: countOf('SELECT COUNT(*) AS count FROM platform_news_items WHERE used_at IS NOT NULL'),
    public: publicEducationNews(8).length,
  };
  const testFetcher = async (url) => new Response(buildRss(url === centralFeed ? centralItems : northItems), {
    status: 200, headers: { 'content-type': 'application/rss+xml' },
  });
  const testGenerator = async (stories, slotName) => {
    assert.ok(['morning', 'evening'].includes(slotName));
    return {
      subject: 'Actualités éducatives du jour',
      title: 'Les ministères publient de nouvelles informations',
      excerpt: 'Un résumé des informations officielles récentes pour les équipes éducatives.',
      body: `Résumé factuel des annonces ministérielles publiées dans plusieurs pays africains. ${'Contenu vérifié. '.repeat(30)}`,
    };
  };
  const testMails = [];
  const testSent = await runNewsletterTestEdition({
    email: '  Direction.Test@Example.org ', at: new Date(campaignDate), fetcher: testFetcher, generator: testGenerator,
    mailer: async (message) => { testMails.push(message); return { status: 'envoye', id: 'test-send-1' }; },
  });
  assert.equal(testSent.status, 'test_envoye');
  assert.equal(testSent.recipient, 'direction.test@example.org');
  assert.equal(testSent.stories, 8, 'L’envoi de test reprend la même limite d’articles que l’édition.');
  assert.equal(testMails.length, 1, 'Un seul message est envoyé.');
  assert.equal(testMails[0].to, 'direction.test@example.org');
  assert.match(testMails[0].subject, /^\[Test\] /);
  assert.match(testMails[0].html, /desabonnement\?email=direction\.test%40example\.org/);
  assert.equal(countOf('SELECT COUNT(*) AS count FROM newsletter_campaigns'), before.campaigns, 'Aucune campagne créée.');
  assert.equal(countOf('SELECT COUNT(*) AS count FROM platform_news_publications'), before.publications, 'Aucune publication créée.');
  assert.equal(countOf('SELECT COUNT(*) AS count FROM platform_news_items WHERE used_at IS NOT NULL'), before.used, 'Aucune actualité marquée comme utilisée.');
  assert.equal(publicEducationNews(8).length, before.public, 'La page publique n’est pas modifiée.');

  const failedCopy = await runNewsletterTestEdition({
    email: 'failed-copy@example.org', at: new Date(campaignDate), fetcher: testFetcher,
    generator: async () => { throw new Error('L’intégration IA n’est pas configurée.'); },
    mailer: async (message) => { testMails.push(message); return { status: 'envoye' }; },
  });
  assert.equal(failedCopy.status, 'failed');
  assert.match(failedCopy.error, /IA/);
  assert.equal(testMails.length, 1, 'Sans rédaction, aucun e-mail de test n’part.');

  const queuedTest = await runNewsletterTestEdition({
    email: 'queued@example.org', at: new Date(campaignDate), fetcher: testFetcher, generator: testGenerator,
    mailer: async () => ({ status: 'en_attente', id: 'queued-1' }),
  });
  assert.equal(queuedTest.status, 'test_en_attente');
  const failedTest = await runNewsletterTestEdition({
    email: 'failed@example.org', at: new Date(campaignDate), fetcher: testFetcher, generator: testGenerator,
    mailer: async () => ({ status: 'echec', error: 'Relais e-mail indisponible.' }),
  });
  assert.equal(failedTest.status, 'test_echec');
  assert.equal(failedTest.error, 'Relais e-mail indisponible.');
  const invalidTest = await runNewsletterTestEdition({ email: 'pas-une-adresse', at: new Date(campaignDate) });
  assert.equal(invalidTest.status, 'invalid_recipient');

  const linkMail = newsletterEmail({
    subject: 'Test', body: 'Source officielle https://education.gov.cg/actualites/1',
    unsubscribeUrl: 'https://www.schoolnetacademy.com/desabonnement?email=test%40example.org',
  });
  assert.match(linkMail.html, /href="https:\/\/education\.gov\.cg\/actualites\/1"/);
  assert.doesNotMatch(linkMail.html, /<script>/i);

  console.log('✓ Newsletter automatisée : 54 pays, sources RSS/Atom/JSON, fuseau Brazzaville, priorité régionale, consentement, idempotence, reprise et absence d’envoi sans actualité.');
} finally {
  closeDatabase?.();
  fs.rmSync(tempDir, { recursive: true, force: true });
}
