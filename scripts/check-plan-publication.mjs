import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
delete process.env.VERCEL;
for (const key of [
  'MAIL_RELAY_URL', 'MAIL_RELAY_SECRET', 'MAIL_PROVIDER', 'RESEND_API_KEY', 'BREVO_API_KEY',
  'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMS_PROVIDER', 'SMS_API_URL', 'SMS_API_KEY', 'SMS_USERNAME',
  'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'ESMS_SMS_API_KEY', 'ESMS_API_KEY',
  'BREVO_SMS_API_KEY', 'SMS_DEVICE_TOKEN',
]) delete process.env[key];
process.env.SUPERADMIN_EMAIL = 'publication-owner@example.test';
process.env.SUPERADMIN_EMAIL_ALIASES = '';

const { app, ready } = await import('../server/app.js');
await ready;
const { run, get } = await import('../server/db.js');
const { createSession, sessionCookie } = await import('../server/auth.js');
const { publicationMap, priceDisplayMap } = await import('../server/planPublication.js');
const { readContent, writeSection } = await import('../server/content.js');

const stamp = new Date().toISOString();
function addPlatformUser(id, platformRole) {
  run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,platform_role,created_at,updated_at)
    VALUES(?,?,?,?,'admin',NULL,NULL,'actif',?,?,?)`, id, `${id}@example.test`, 'test-hash', id, platformRole, stamp, stamp);
}
addPlatformUser('pub-owner', 'owner');
addPlatformUser('pub-finance', 'finance');
run(`INSERT INTO subscription_plans (id, name, tagline, price_fcfa, period, seats, trial_days, popular, features, modules, status, created_by, created_at, updated_at)
  VALUES ('offre-publication', 'Offre publication test', '', 30000, 'mois', 10, 7, 0, '[]', '[]', 'actif', 'pub-owner', ?, ?)`, stamp, stamp);

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const cookieFor = (userId) => sessionCookie(createSession(userId).token).split(';')[0];

async function call(userId, method, path, body) {
  const headers = { ...(userId ? { cookie: cookieFor(userId) } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}
const publicIds = async () => (await call(null, 'GET', '/api/platform/catalog')).body.plans.map((plan) => plan.id);
const planAdmin = async (id) => (await call('pub-owner', 'GET', '/api/platform/plans')).body.items.find((plan) => plan.id === id);

try {
  // 1. Accès : propriétaire seul, pour une offre comme pour l’ensemble.
  assert.equal((await call(null, 'PUT', '/api/platform/plans/offre-publication/publication', { publication: 'desactivee' })).status, 401);
  assert.equal((await call('pub-finance', 'PUT', '/api/platform/plans/offre-publication/publication', { publication: 'desactivee' })).status, 403);
  assert.equal((await call('pub-finance', 'PUT', '/api/platform/plans/publication', { publication: 'desactivee' })).status, 403);
  assert.equal(publicationMap()['offre-publication'], undefined, 'un refus ne modifie rien');

  // 2. Valeurs refusées et offres inconnues.
  assert.equal((await call('pub-owner', 'PUT', '/api/platform/plans/offre-publication/publication', { publication: 'oui' })).status, 400);
  assert.equal((await call('pub-owner', 'PUT', '/api/platform/plans/offre-publication/publication', {})).status, 400);
  assert.equal((await call('pub-owner', 'PUT', '/api/platform/plans/offre-inconnue/publication', { publication: 'desactivee' })).status, 404);

  // 3. Une offre publiée automatiquement apparaît sur le site public.
  assert.ok((await publicIds()).includes('offre-publication'), 'offre par défaut visible');
  assert.ok((await publicIds()).includes('essentiel'), 'offre standard visible par défaut');
  assert.equal((await planAdmin('offre-publication')).publishedOnSite, true);

  // 4. Désactivation manuelle d’une offre : retirée du site public, vente inchangée.
  const off = await call('pub-owner', 'PUT', '/api/platform/plans/offre-publication/publication', { publication: 'desactivee' });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(off.body.plan.publication, 'desactivee'); assert.equal(off.body.plan.publishedOnSite, false);
  assert.ok(!(await publicIds()).includes('offre-publication'), 'offre masquée absente du catalogue public');
  assert.ok((await publicIds()).includes('essentiel'), 'les autres offres restent visibles');
  const stillSellable = await planAdmin('offre-publication');
  assert.equal(stillSellable.status, 'actif', 'l’offre reste vendable');
  assert.equal(stillSellable.publishedOnSite, false);
  const remade = await call('pub-owner', 'PUT', '/api/platform/plans/offre-publication/publication', { publication: 'auto' });
  assert.equal(remade.status, 200); assert.equal(remade.body.plan.publishedOnSite, true);
  assert.equal(publicationMap()['offre-publication'], undefined, 'retour à « automatique » retire l’entrée');
  assert.ok((await publicIds()).includes('offre-publication'));

  // 5. Bouton global : tout retirer du site public, puis tout remettre en ligne.
  const hideAll = await call('pub-owner', 'PUT', '/api/platform/plans/publication', { publication: 'desactivee' });
  assert.equal(hideAll.status, 200, JSON.stringify(hideAll.body)); assert.ok(hideAll.body.count >= 2);
  assert.equal((await publicIds()).length, 0, 'aucune offre publique après désactivation globale');
  const content = await call(null, 'GET', '/api/content');
  assert.equal(content.status, 200);
  assert.ok(!(content.body.content.pricing.plans ?? []).some((plan) => plan.id === 'essentiel' || plan.id === 'offre-publication'),
    'le contenu public n’expose plus les offres retirées');
  const listed = await call('pub-owner', 'GET', '/api/platform/plans');
  assert.ok(listed.body.items.every((plan) => plan.publishedOnSite === false), 'le tableau de bord indique le retrait');
  const showAll = await call('pub-owner', 'PUT', '/api/platform/plans/publication', { publication: 'auto' });
  assert.equal(showAll.status, 200);
  assert.ok((await publicIds()).includes('offre-publication') && (await publicIds()).includes('essentiel'), 'toutes les offres reviennent');
  assert.equal(Object.keys(publicationMap()).length, 0, 'retour global : plus aucune exception');

  // 6. Une offre standard peut aussi être retirée individuellement.
  assert.equal((await call('pub-owner', 'PUT', '/api/platform/plans/essentiel/publication', { publication: 'desactivee' })).status, 200);
  assert.ok(!(await publicIds()).includes('essentiel'));
  const standardContent = await call(null, 'GET', '/api/content');
  assert.ok(!(standardContent.body.content.pricing.plans ?? []).some((plan) => plan.id === 'essentiel'));
  assert.equal((await call('pub-owner', 'PUT', '/api/platform/plans/essentiel/publication', { publication: 'auto' })).status, 200);

  // 7. Prix par offre : publié seulement si l’offre le demande, ou si l’interrupteur global est activé.
  const priced = (list, id) => list.find((plan) => plan.id === id);
  let catalogue = await call(null, 'GET', '/api/platform/catalog');
  assert.equal(priced(catalogue.body.plans, 'essentiel').priceFcfa, undefined, 'prix masqué par défaut');
  assert.equal((await call('pub-finance', 'PUT', '/api/platform/plans/offre-publication/prix-public', { prix: 'affiche' })).status, 403);
  assert.equal((await call('pub-owner', 'PUT', '/api/platform/plans/offre-publication/prix-public', { prix: 'peut-etre' })).status, 400);
  assert.equal((await call('pub-owner', 'PUT', '/api/platform/plans/offre-inconnue/prix-public', { prix: 'affiche' })).status, 404);
  const shown = await call('pub-owner', 'PUT', '/api/platform/plans/offre-publication/prix-public', { prix: 'affiche' });
  assert.equal(shown.status, 200, JSON.stringify(shown.body));
  assert.equal(shown.body.plan.priceOnSite, true); assert.equal(shown.body.plan.priceDisplay, 'affiche');
  catalogue = await call(null, 'GET', '/api/platform/catalog');
  assert.equal(priced(catalogue.body.plans, 'offre-publication').priceFcfa, 30000, 'prix affiché pour l’offre choisie');
  assert.equal(priced(catalogue.body.plans, 'essentiel').priceFcfa, undefined, 'les autres prix restent masqués');

  // Interrupteur global activé : toutes les offres affichent leur prix, sauf celles masquées individuellement.
  const pricing = readContent().content.pricing;
  writeSection('pricing', { ...pricing, showPublicPrices: true }, 'pub-owner');
  catalogue = await call(null, 'GET', '/api/platform/catalog');
  assert.equal(priced(catalogue.body.plans, 'essentiel').priceFcfa > 0, true, 'interrupteur global : prix standard visible');
  const hiddenPrice = await call('pub-owner', 'PUT', '/api/platform/plans/offre-publication/prix-public', { prix: 'masque' });
  assert.equal(hiddenPrice.status, 200); assert.equal(hiddenPrice.body.plan.priceOnSite, false);
  catalogue = await call(null, 'GET', '/api/platform/catalog');
  assert.equal(priced(catalogue.body.plans, 'offre-publication').priceFcfa, undefined, 'réglage par offre prioritaire sur le global');
  const contentPrices = await call(null, 'GET', '/api/content');
  const essentielPublic = (contentPrices.body.content.pricing.plans ?? []).find((plan) => plan.id === 'essentiel');
  assert.ok(essentielPublic && Number(essentielPublic.price) > 0, 'contenu public : prix de l’offre standard');
  assert.equal(priceDisplayMap()['offre-publication'], 'masque');
  assert.equal((await call('pub-owner', 'PUT', '/api/platform/plans/offre-publication/prix-public', { prix: 'global' })).status, 200);
  assert.equal(priceDisplayMap()['offre-publication'], undefined, 'retour à « global » retire le réglage');
  catalogue = await call(null, 'GET', '/api/platform/catalog');
  assert.equal(priced(catalogue.body.plans, 'offre-publication').priceFcfa, 30000, 'suit de nouveau l’interrupteur global');
  writeSection('pricing', { ...pricing, showPublicPrices: false }, 'pub-owner');
  catalogue = await call(null, 'GET', '/api/platform/catalog');
  assert.equal(priced(catalogue.body.plans, 'essentiel').priceFcfa, undefined, 'interrupteur global éteint : prix masqués');
  assert.equal(priced(catalogue.body.plans, 'offre-publication').priceFcfa, undefined, 'offre suivant le global : masquée');
  assert.equal((await call('pub-owner', 'PUT', '/api/platform/plans/offre-publication/prix-public', { prix: 'affiche' })).status, 200);

  assert.deepEqual(priceDisplayMap(), { 'offre-publication': 'affiche' }, 'seul le réglage explicite subsiste');

  // 8. Traçabilité : chaque changement est journalisé.
  const audits = get("SELECT COUNT(*) AS c FROM audit_log WHERE action IN ('offre.publication_site', 'offres.publication_site')");
  assert.equal(audits.c, 6, 'chaque changement de publication est au journal');
  const priceAudits = get("SELECT COUNT(*) AS c FROM audit_log WHERE action = 'offre.prix_public'");
  assert.equal(priceAudits.c, 4, 'chaque changement de prix réussi est au journal');
} finally {
  await new Promise((resolve) => server.close(resolve));
}

console.log('✓ Offres publiques : publication et prix par offre réservés au propriétaire, catalogue et contenu publics filtrés, vente et historique inchangés.');
