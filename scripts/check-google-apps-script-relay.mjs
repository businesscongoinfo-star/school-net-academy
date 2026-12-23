import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../apps-script/SchoolNetMailRelay.gs', import.meta.url), 'utf8');
const secret = 'test-only-relay-secret-with-more-than-32-characters';
const state = {
  properties: { SNA_RELAY_SECRET: secret },
  remaining: 10,
  sent: [],
  sendError: null,
};

const context = {
  PropertiesService: {
    getScriptProperties() {
      return { getProperty: (name) => state.properties[name] ?? null };
    },
  },
  MailApp: {
    getRemainingDailyQuota: () => state.remaining,
    sendEmail(to, subject, body, options) {
      if (state.sendError) throw state.sendError;
      state.sent.push({ to, subject, body, options });
      state.remaining -= 1;
    },
  },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput(text) {
      return {
        text,
        mimeType: null,
        setMimeType(value) { this.mimeType = value; return this; },
        getContent() { return this.text; },
      };
    },
  },
};
vm.runInNewContext(source, context, { filename: 'SchoolNetMailRelay.gs' });

function response(output) {
  assert.equal(output.mimeType, 'application/json');
  return JSON.parse(output.getContent());
}
function post(payload) {
  return response(context.doPost({ postData: { contents: JSON.stringify(payload) } }));
}
function validPayload(overrides = {}) {
  return {
    secret,
    to: 'teacher@example.test',
    subject: 'Information de l’établissement',
    text: 'Bonjour, ceci est un test local.',
    html: '<p>Bonjour, ceci est un test local.</p>',
    replyTo: 'direction@example.test',
    ...overrides,
  };
}

assert.equal(response(context.doGet()).ok, true, 'GET sonde le service sans déclencher un envoi');
assert.equal(state.sent.length, 0);

state.properties.SNA_RELAY_SECRET = '';
assert.match(post(validPayload()).error, /SNA_RELAY_SECRET/, 'refuse de fonctionner sans secret configuré');
state.properties.SNA_RELAY_SECRET = secret;
assert.equal(post(validPayload({ secret: 'wrong-secret' })).ok, false, 'refuse un secret erroné');
assert.equal(state.sent.length, 0, 'aucun message avant authentification réussie');

assert.equal(post(validPayload({ to: 'one@example.test,two@example.test' })).ok, false,
  'refuse les listes de destinataires et les envois groupés non contrôlés');
assert.equal(post(validPayload({ subject: 'Bonjour\nBcc: hidden@example.test' })).ok, false,
  'refuse les nouvelles lignes dans le sujet');
assert.equal(post(validPayload({ replyTo: 'pas-une-adresse' })).ok, false,
  'valide Reply-To avant envoi');
assert.equal(post(validPayload({ text: '', html: '' })).ok, false, 'exige un corps de message');
assert.equal(post(validPayload({ html: 'x'.repeat(180_001), text: '' })).ok, false,
  'borne la taille du corps avant d’appeler MailApp');
assert.equal(response(context.doPost({ postData: { contents: '{' } })).ok, false, 'refuse le JSON mal formé');
assert.equal(response(context.doPost({ postData: { contents: '' } })).ok, false, 'refuse une requête vide');
assert.equal(state.sent.length, 0, 'les requêtes invalides ne produisent aucun envoi');

state.remaining = 0;
const quotaBeforeSend = post(validPayload());
assert.equal(quotaBeforeSend.ok, false);
assert.match(quotaBeforeSend.error, /Service invoked too many times for one day: email/i,
  'retourne le code d’erreur de quota attendu par le serveur School Net');
assert.equal(state.sent.length, 0, 'ne tente pas un envoi quand le quota est épuisé');

state.remaining = 4;
const sent = post(validPayload());
assert.equal(sent.ok, true);
assert.equal(state.sent.length, 1);
assert.equal(state.sent[0].to, 'teacher@example.test');
assert.equal(state.sent[0].subject, 'Information de l’établissement');
assert.equal(state.sent[0].body, 'Bonjour, ceci est un test local.');
assert.equal(state.sent[0].options.htmlBody, '<p>Bonjour, ceci est un test local.</p>');
assert.equal(state.sent[0].options.replyTo, 'direction@example.test');
assert.equal(state.sent[0].options.name, 'School Net Academy');
assert.equal(sent.remaining, 3);

state.sendError = new Error('Service invoked too many times for one day: email.');
const providerQuotaError = post(validPayload());
assert.equal(providerQuotaError.ok, false);
assert.match(providerQuotaError.error, /Service invoked too many times for one day: email/i,
  'préserve le message de quota retourné par MailApp');
assert.equal(state.sent.length, 1, 'une exception du fournisseur ne simule pas un envoi réussi');

console.log('✓ Apps Script relais : secret requis, validation stricte, envoi unitaire, réponse de quota compatible; aucun appel réseau ni e-mail réel.');
