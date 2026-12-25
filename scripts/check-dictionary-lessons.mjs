#!/usr/bin/env node
/**
 * Vérifie le dictionnaire et les cours guidés du tuteur :
 * - dictionnaire fermé par défaut, ouvert par la super-administration pour un établissement ;
 * - mot validé, résultat mis en cache, réponse sans contenu exploitable refusée ;
 * - cours guidé : création, étape suivie (introduction → développement), reprise après
 *   fin de session, texte affiché sans la ligne d'étape ; une conversation libre reste inchangée.
 * L'API OpenAI est simulée : aucun appel réseau réel.
 */
import assert from 'node:assert/strict';

process.env.NODE_ENV = 'test';
process.env.DB_FILE = ':memory:';
process.env.SEED_DEMO = '0';
delete process.env.VERCEL;
for (const key of ['MAIL_RELAY_URL', 'MAIL_RELAY_SECRET', 'MAIL_PROVIDER', 'RESEND_API_KEY', 'BREVO_API_KEY', 'SMS_PROVIDER', 'SMS_API_KEY']) delete process.env[key];
process.env.SUPERADMIN_EMAIL = 'lessons-owner@example.test';
process.env.SUPERADMIN_EMAIL_ALIASES = '';
delete process.env.OPENAI_API_KEY;

const { app, ready } = await import('../server/app.js');
await ready;
const { run, get, all } = await import('../server/db.js');
const { createSession, sessionCookie } = await import('../server/auth.js');
const { setTenantFeatureOverride } = await import('../server/tenant-features.js');
const { splitLessonStage } = await import('../server/routes/tutor.js');
const { normalizeDictionaryEntry } = await import('../server/routes/dictionary.js');

let failures = 0;
const step = (label, fn) => Promise.resolve().then(fn).then(
  () => console.log(`  ✔ ${label}`),
  (error) => { failures += 1; console.error(`  ✖ ${label}\n    ${error.message.split('\n')[0]}`); },
);

const stamp = new Date().toISOString();
const future = new Date(Date.now() + 365 * 24 * 3600 * 1000).toISOString();
run(`INSERT INTO tenants (id, name, kind, institution_type, country, country_code, currency, email, phone, status, plan, created_at, updated_at)
  VALUES ('tnt_les', 'Lycée Cours Test', 'ecole', 'ecole', 'Congo', 'CG', 'FCFA', 'les@ecole.test', '+242000000', 'actif', 'pro', ?, ?)`, stamp, stamp);
run('UPDATE tenants SET paid_until = ? WHERE id = ?', future, 'tnt_les');
run(`INSERT INTO users(id,email,password_hash,name,role,tenant_id,home_tenant_id,status,platform_role,created_at,updated_at)
  VALUES('les-parent','parent@example.test','test-hash','Parent Test','parent','tnt_les','tnt_les','actif',NULL,?,?)`, stamp, stamp);

// Simulation de l'API OpenAI : réponses scénarisées par URL, les autres appels passent.
const realFetch = globalThis.fetch;
const openaiCalls = [];
let nextReply = () => ({ content: '{}' });
globalThis.fetch = async (url, options = {}) => {
  if (!String(url).startsWith('https://api.openai.com/')) return realFetch(url, options);
  const body = JSON.parse(options.body);
  openaiCalls.push(body);
  const { content, status = 200 } = nextReply(body);
  if (status !== 200) return new Response('{}', { status });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
};

const server = app.listen(0, '127.0.0.1');
await new Promise((resolve) => server.once('listening', resolve));
const baseUrl = `http://127.0.0.1:${server.address().port}`;
const cookieFor = (userId) => sessionCookie(createSession(userId).token).split(';')[0];

async function call(userId, method, path, body) {
  const headers = { ...(userId ? { cookie: cookieFor(userId) } : {}) };
  if (body !== undefined) headers['content-type'] = 'application/json';
  const response = await realFetch(`${baseUrl}${path}`, {
    method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

const MAISON = {
  word: 'maison', partOfSpeech: 'nom féminin', pronunciation: 'mɛ.zɔ̃',
  meanings: [{ definition: 'Bâtiment où l’on habite.', example: 'Ma maison est grande.' }],
  translation: 'house', synonyms: ['logis', 'foyer'],
};

console.log('Dictionnaire');
await step('fermé par défaut : refus avec le code fonction_desactivée', async () => {
  const r = await call('les-parent', 'GET', '/api/dictionary/lookup?word=maison');
  assert.equal(r.status, 403, JSON.stringify(r.body));
  assert.equal(r.body.code, 'fonction_desactivee');
});
await step('statut : fermé par défaut, sans erreur', async () => {
  const r = await call('les-parent', 'GET', '/api/dictionary/status');
  assert.equal(r.status, 200);
  assert.equal(r.body.enabled, false);
});
await step('la super-administration ouvre la fonction pour l’établissement', async () => {
  setTenantFeatureOverride('tnt_les', 'dictionnaire', true, 'lessons-owner');
  assert.equal((await call('les-parent', 'GET', '/api/dictionary/status')).body.enabled, true);
});
await step('sans clé OpenAI : 503 propre, rien d’inventé', async () => {
  const r = await call('les-parent', 'GET', '/api/dictionary/lookup?word=maison');
  assert.equal(r.status, 503);
});
process.env.OPENAI_API_KEY = 'test-openai-key';
await step('mot valide : entrée normalisée renvoyée', async () => {
  nextReply = () => ({ content: JSON.stringify(MAISON) });
  const r = await call('les-parent', 'GET', '/api/dictionary/lookup?word=Maison&from=fr&to=en');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.cached, false);
  assert.equal(r.body.entry.translation, '', 'aucune traduction produite par l’IA : le vocabulaire de la plateforme la fournit');
  assert.equal(r.body.entry.meanings.length, 1);
});
await step('deuxième recherche : servie depuis le cache, sans appel OpenAI', async () => {
  const before = openaiCalls.length;
  const r = await call('les-parent', 'GET', '/api/dictionary/lookup?word=maison&from=fr&to=en');
  assert.equal(r.status, 200);
  assert.equal(r.body.cached, true);
  assert.equal(openaiCalls.length, before);
  assert.ok(get("SELECT lookup_key FROM dictionary_entries WHERE lookup_key = 'fr|en|maison'"));
});
await step('saisie non valide (chiffres, plusieurs mots) : 400', async () => {
  assert.equal((await call('les-parent', 'GET', '/api/dictionary/lookup?word=12')).status, 400);
  assert.equal((await call('les-parent', 'GET', '/api/dictionary/lookup?word=deux%20mots')).status, 400);
});
await step('réponse sans définition exploitable : 404, pas de cache', async () => {
  nextReply = () => ({ content: JSON.stringify({ word: 'zzqx', meanings: [] }) });
  const r = await call('les-parent', 'GET', '/api/dictionary/lookup?word=zzqx');
  assert.equal(r.status, 404);
  assert.ok(!get("SELECT lookup_key FROM dictionary_entries WHERE lookup_key = 'fr|fr|zzqx'"));
});
await step('la super-administration referme la fonction : refus à nouveau', async () => {
  setTenantFeatureOverride('tnt_les', 'dictionnaire', false, 'lessons-owner');
  assert.equal((await call('les-parent', 'GET', '/api/dictionary/lookup?word=maison')).status, 403);
  setTenantFeatureOverride('tnt_les', 'dictionnaire', true, 'lessons-owner');
});

console.log('Cours guidés du tuteur');
let lessonId = null;
await step('un cours sans matière est refusé', async () => {
  const r = await call('les-parent', 'POST', '/api/learning/tutor/conversations', { mode: 'lesson' });
  assert.equal(r.status, 400);
});
await step('création d’un cours : mode lesson, étape introduction', async () => {
  const r = await call('les-parent', 'POST', '/api/learning/tutor/conversations', { mode: 'lesson', subject: 'Français', topic: 'Le passé composé' });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(r.body.conversation.mode, 'lesson');
  assert.equal(r.body.conversation.stage, 'introduction');
  assert.equal(r.body.conversation.subject, 'Français');
  lessonId = r.body.conversation.id;
});
await step('premier message : l’étape passe à développement, la ligne d’étape est retirée', async () => {
  nextReply = () => ({ content: 'Bienvenue ! Le passé composé sert à raconter une action terminée. Connais-tu le verbe « manger » au passé ?\n[[ETAPE: developpement]]' });
  const r = await call('les-parent', 'POST', '/api/learning/tutor/question', {
    question: 'Commençons le cours', language: 'fr', consent: true, conversationId: lessonId,
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(!r.body.reply.includes('[[ETAPE'), 'la ligne d’étape ne doit pas être affichée');
  assert.equal(r.body.conversation.stage, 'developpement');
  const sent = openaiCalls.at(-1);
  assert.ok(sent.messages[0].content.includes('Cours en cours'), 'le prompt de cours est utilisé');
  assert.ok(sent.max_tokens >= 900, 'la réponse de cours a assez de place');
});
await step('reprise après fin de session : même étape et historique', async () => {
  assert.equal((await call('les-parent', 'POST', `/api/learning/tutor/conversations/${lessonId}/end`, {})).status, 200);
  const resumed = await call('les-parent', 'POST', `/api/learning/tutor/conversations/${lessonId}/resume`, {});
  assert.equal(resumed.status, 200, JSON.stringify(resumed.body));
  const thread = await call('les-parent', 'GET', `/api/learning/tutor/conversations/${lessonId}`);
  assert.equal(thread.body.conversation.stage, 'developpement');
  assert.equal(thread.body.messages.length, 2);
  const list = await call('les-parent', 'GET', '/api/learning/tutor/conversations');
  const item = list.body.items.find((entry) => entry.id === lessonId);
  assert.equal(item.mode, 'lesson');
  assert.equal(item.stage, 'developpement');
});
await step('réponse sans ligne d’étape : l’étape reste inchangée', async () => {
  nextReply = () => ({ content: 'Très bien, « manger » devient « mangé ».' });
  const r = await call('les-parent', 'POST', '/api/learning/tutor/question', {
    question: 'mangé ?', language: 'fr', consent: true, conversationId: lessonId,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.conversation.stage, 'developpement');
});
await step('conclusion puis terminée', async () => {
  nextReply = () => ({ content: 'Synthèse : le passé composé relie un auxiliaire et un participe.\n[[ETAPE: conclusion]]' });
  let r = await call('les-parent', 'POST', '/api/learning/tutor/question', { question: 'Résume', language: 'fr', consent: true, conversationId: lessonId });
  assert.equal(r.body.conversation.stage, 'conclusion');
  nextReply = () => ({ content: 'Bravo, cours terminé !\n[[ETAPE: terminee]]' });
  r = await call('les-parent', 'POST', '/api/learning/tutor/question', { question: 'Merci', language: 'fr', consent: true, conversationId: lessonId });
  assert.equal(r.body.conversation.stage, 'terminee');
});
await step('une conversation libre reste sans étape et sans prompt de cours', async () => {
  const created = await call('les-parent', 'POST', '/api/learning/tutor/conversations', {});
  assert.equal(created.status, 201);
  assert.equal(created.body.conversation.mode, 'chat');
  assert.equal(created.body.conversation.stage, null);
  nextReply = () => ({ content: 'Voici une explication.' });
  const r = await call('les-parent', 'POST', '/api/learning/tutor/question', {
    question: 'Qu’est-ce qu’un verbe ?', language: 'fr', consent: true, conversationId: created.body.conversation.id,
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.conversation.stage, null);
  assert.ok(!openaiCalls.at(-1).messages[0].content.includes('Cours en cours'));
});

console.log('Fonctions pures');
await step('splitLessonStage : marqueur retiré, étape lue, insensible à la casse', () => {
  assert.deepEqual(splitLessonStage('Texte [[etape: CONCLUSION]]', 'developpement'), { text: 'Texte', stage: 'conclusion' });
});
await step('splitLessonStage : sans marqueur, étape précédente conservée', () => {
  assert.deepEqual(splitLessonStage('Sans marqueur', 'developpement'), { text: 'Sans marqueur', stage: 'developpement' });
  assert.equal(splitLessonStage('Sans marqueur', 'inconnue').stage, 'introduction');
});
await step('normalizeDictionaryEntry : champs bornés, rejet sans définition', () => {
  const entry = normalizeDictionaryEntry({ meanings: [{ definition: 'x'.repeat(500) }, { definition: '' }], synonyms: ['a', 3] }, 'mot');
  assert.equal(entry.word, 'mot');
  assert.equal(entry.meanings.length, 1);
  assert.equal(entry.meanings[0].definition.length, 300);
  assert.deepEqual(entry.synonyms, ['a']);
  assert.equal(normalizeDictionaryEntry({ meanings: [] }, 'mot'), null);
  assert.equal(normalizeDictionaryEntry(null, 'mot'), null);
});

server.close();
globalThis.fetch = realFetch;
void all;
if (failures) {
  console.error(`\n${failures} vérification(s) en échec.`);
  process.exit(1);
}
console.log('\n✓ Dictionnaire et cours guidés du tuteur vérifiés.');
