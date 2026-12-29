import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// Passerelles de paiement : registre, règles par pays, moyens autorisés et routage.
// Base temporaire : aucune donnée réelle, aucun appel réseau.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sna-payment-gateways-'));
process.env.NODE_ENV = 'test';
process.env.DB_FILE = path.join(dir, 'school.sqlite');
process.env.SEED_DEMO = '0';
process.env.SESSION_SECRET = 'payment-gateways-check-secret';
delete process.env.MONERAILS_API_KEY;
delete process.env.MONERAILS_WEBHOOK_SECRET;
delete process.env.SUPABASE_URL;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
delete process.env.RENDER;
delete process.env.VERCEL;

const { ready } = await import('../server/app.js');
const { closeDatabase } = await import('../server/db.js');
const { getSetting, setSetting } = await import('../server/settings.js');
const pn = await import('../server/paymentNetwork.js');
await ready;

const failures = [];
const check = (name, fn) => {
  try { fn(); console.log(`ok  ${name}`); }
  catch (error) { failures.push(name); console.log(`FAIL ${name}\n     ${error.message.split('\n')[0]}`); }
};
const expectStatus = (fn, status) => {
  try { fn(); } catch (error) { assert.equal(error.status, status, error.message); return; }
  assert.fail(`attendu une erreur ${status}`);
};

const CG = { country_code: 'CG' };
const GA = { country_code: 'GA' };

check('Monerails est intégrée et seule passerelle par défaut', () => {
  const list = pn.gateways();
  assert.equal(list.length, 1);
  assert.equal(list[0].id, 'monerails');
  assert.equal(list[0].builtin, true);
  assert.equal(list[0].enabled, true);
});

check('sans clés Monerails, le paiement est refusé avec le message historique', () => {
  const target = pn.collectionTarget(CG);
  assert.equal(target.ok, false);
  assert.match(target.reason, /Intégrations → Paiements/);
});

setSetting('payments', { apiKey: 'mr_test_key_1234', webhookSecret: 'whsec_check_secret' });

check('avec clés, Monerails est retenue pour le Congo', () => {
  const target = pn.collectionTarget(CG);
  assert.equal(target.ok, true, target.reason);
  assert.equal(target.gateway, 'monerails');
  assert.equal(target.provider.adapter, 'monerails');
});

check('moyen mobile money accepté par défaut', () => {
  const target = pn.collectionTarget(CG, { method: 'mobile_money' });
  assert.equal(target.ok, true, target.reason);
  assert.equal(target.method, 'mobile_money');
});

check('une passerelle ajoutée sans adaptateur branché ne reçoit jamais de paiement', () => {
  const gateway = pn.createGateway({ label: 'Passerelle test', adapter: 'a_brancher', priority: 0, countries: ['CG'], apiKey: 'cle-test-9999', webhookSecret: 'secret-test' });
  assert.equal(gateway.implemented, false);
  assert.equal(gateway.ready, false);
  // Priorité 0 : elle serait choisie d'abord si elle était éligible.
  const target = pn.collectionTarget(CG);
  assert.equal(target.gateway, 'monerails');
  pn.deleteGateway(gateway.id);
});

check('sans Monerails, un pays sans passerelle branchée est refusé avec un motif clair', () => {
  pn.updateGateway('monerails', { enabled: false });
  const target = pn.collectionTarget(CG);
  assert.equal(target.ok, false);
  assert.match(target.reason, /Aucune passerelle en ligne/);
  pn.updateGateway('monerails', { enabled: true });
});

check('un pays fermé refuse tout paiement en ligne', () => {
  pn.setCountryRule('CG', { enabled: false });
  const target = pn.collectionTarget(CG);
  assert.equal(target.ok, false);
  assert.match(target.reason, /fermé pour/);
  pn.setCountryRule('CG', { enabled: true });
  assert.equal(pn.collectionTarget(CG).ok, true);
});

check('mobile money seulement : la carte est refusée pour ce pays', () => {
  pn.setCountryRule('CG', { methods: { card: false } });
  assert.deepEqual(pn.countryMethods('CG'), { mobile_money: true, card: false });
  assert.equal(pn.collectionTarget(CG, { method: 'card' }).ok, false);
  assert.equal(pn.collectionTarget(CG, { method: 'mobile_money' }).ok, true);
  // Sans moyen précis : Monerails reste disponible (le moyen mobile money est autorisé).
  assert.equal(pn.collectionTarget(CG).ok, true);
});

check('au moins un moyen doit rester autorisé', () => {
  expectStatus(() => pn.setCountryRule('CG', { methods: { mobile_money: false, card: false } }), 400);
  assert.equal(pn.countryMethods('CG').mobile_money, true);
});

check('carte seulement : le mobile money est refusé pour ce pays', () => {
  pn.setCountryRule('CG', { methods: { mobile_money: false, card: true } });
  assert.equal(pn.collectionTarget(CG, { method: 'mobile_money' }).ok, false);
  assert.equal(pn.collectionTarget(CG, { method: 'card' }).ok, true);
  pn.setCountryRule('CG', { methods: { mobile_money: true, card: true } });
});

check('une modification partielle ne réinitialise pas les autres réglages du pays', () => {
  pn.setCountryRule('GA', { methods: { card: false }, note: 'test' });
  pn.setCountryRule('GA', { enabled: false });
  const row = pn.countriesTable().find((item) => item.code === 'GA');
  assert.equal(row.enabled, false);
  assert.equal(row.methods.card, false);
  assert.equal(row.note, 'test');
  pn.setCountryRule('GA', { enabled: true, methods: { card: true, mobile_money: true }, note: null });
});

check('passerelle préférée d’un pays : valeur inconnue refusée, valeur connue acceptée', () => {
  expectStatus(() => pn.setCountryRule('CG', { gatewayId: 'gw_inconnue' }), 400);
  const row = pn.setCountryRule('CG', { gatewayId: 'monerails' });
  assert.equal(row.gatewayId, 'monerails');
  pn.setCountryRule('CG', { gatewayId: null });
  assert.equal(pn.countriesTable().find((item) => item.code === 'CG').gatewayId, null);
});

check('OPT Gateway est branchée ; PawaPay et Maishapay restent proposées sans être actives', () => {
  for (const id of ['pawapay', 'maishapay']) {
    const adapter = pn.ADAPTERS.find((item) => item.id === id);
    assert.ok(adapter, `adaptateur ${id} absent`);
    assert.equal(adapter.implemented, false, `${id} ne doit pas être branchée avant son code`);
  }
  assert.equal(pn.ADAPTERS.find((item) => item.id === 'optgateway')?.implemented, true, 'OPT Gateway doit être branchée');
  assert.equal(pn.gateways().length, 1, 'aucune passerelle ne doit être créée automatiquement');
});

check('une passerelle ajoutée doit nommer au moins un pays (jamais « tous les pays » par défaut)', () => {
  expectStatus(() => pn.createGateway({ label: 'Sans pays', adapter: 'pawapay' }), 400);
  const gateway = pn.createGateway({ label: 'PawaPay test', adapter: 'pawapay', countries: ['CG'] });
  expectStatus(() => pn.updateGateway(gateway.id, { countries: '' }), 400);
  assert.deepEqual(pn.gateways().find((item) => item.id === gateway.id).countries, ['CG']);
  pn.deleteGateway(gateway.id);
});

check('création : nom obligatoire, pays et adaptateur contrôlés, pas de second Monerails', () => {
  expectStatus(() => pn.createGateway({ label: '', adapter: 'a_brancher' }), 400);
  expectStatus(() => pn.createGateway({ label: 'X', adapter: 'monerails' }), 400);
  expectStatus(() => pn.createGateway({ label: 'X', adapter: 'inconnu' }), 400);
  expectStatus(() => pn.createGateway({ label: 'X', adapter: 'a_brancher', countries: 'CG, ZZ' }), 400);
  expectStatus(() => pn.createGateway({ label: 'X', adapter: 'a_brancher', methods: { mobile_money: false, card: false } }), 400);
});

check('secrets : jamais renvoyés, seulement une empreinte ; un secret masqué ne réécrit rien', () => {
  const gateway = pn.createGateway({
    label: 'Passerelle secrets', adapter: 'a_brancher', countries: ['CG'], apiKey: 'secret-abcd', webhookSecret: 'whsec-xyz',
  });
  assert.equal(gateway.keyHint, '••••abcd');
  assert.equal(gateway.hasWebhookSecret, true);
  assert.equal('apiKey' in gateway, false);
  assert.equal('webhookSecret' in gateway, false);
  pn.updateGateway(gateway.id, { apiKey: '••••abcd', label: 'Renommée' });
  const stored = getSetting('paymentNetwork', {}).gateways.find((item) => item.id === gateway.id);
  assert.equal(stored.apiKey, 'secret-abcd');
  assert.equal(stored.label, 'Renommée');
  pn.deleteGateway(gateway.id);
});

check('modification partielle : les moyens et pays non envoyés sont conservés', () => {
  const gateway = pn.createGateway({ label: 'Partielle', adapter: 'a_brancher', countries: ['GA'], methods: { card: false } });
  const updated = pn.updateGateway(gateway.id, { priority: 3 });
  assert.equal(updated.priority, 3);
  assert.deepEqual(updated.countries, ['GA']);
  assert.deepEqual(updated.methods, { mobile_money: true, card: false });
  pn.deleteGateway(gateway.id);
});

check('suppression : Monerails protégée ; références d’un pays effacées', () => {
  expectStatus(() => pn.deleteGateway('monerails'), 400);
  const gateway = pn.createGateway({ label: 'À supprimer', adapter: 'a_brancher', countries: ['GA'] });
  pn.setCountryRule('GA', { gatewayId: gateway.id });
  assert.equal(pn.countriesTable().find((item) => item.code === 'GA').gatewayId, gateway.id);
  pn.deleteGateway(gateway.id);
  assert.equal(pn.countriesTable().find((item) => item.code === 'GA').gatewayId, null);
  expectStatus(() => pn.deleteGateway(gateway.id), 404);
});

check('pays inconnu refusé pour une règle', () => {
  expectStatus(() => pn.setCountryRule('ZZ', { enabled: true }), 400);
});

check('l’ancien réglage « providers » est nettoyé sans perdre les pays', () => {
  setSetting('paymentNetwork', { countries: { CG: { enabled: true } }, providers: [{ id: 'sasp' }], withdrawal: { minMinor: 7000, feePercent: 2 } });
  assert.equal(pn.countryOnline('CG'), true);
  assert.equal(pn.withdrawalPolicy().minMinor, 7000);
  const stored = getSetting('paymentNetwork', {});
  assert.deepEqual(stored.providers, []);
  assert.equal(stored.withdrawal.feePercent, undefined);
});

closeDatabase();
fs.rmSync(dir, { recursive: true, force: true });

if (failures.length) {
  console.log(`\n${failures.length} échec(s) : ${failures.join(', ')}`);
  process.exit(1);
}
console.log('\nPasserelles de paiement : toutes les vérifications sont passées.');
