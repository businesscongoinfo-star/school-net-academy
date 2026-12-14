import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifySasPayWebhook, sasPayDecimalToMinor, verifySasPayPayment } from '../server/saspay.js';

const now = 1_800_000_000_000;
const timestamp = String(now / 1000);
const secret = 'secret-local-de-test';
const body = Buffer.from('{ "event":"transaction.success", "amount":"15000.00" }');
const signature = crypto.createHmac('sha256', secret).update(timestamp + '.').update(body).digest('hex');
assert.equal(verifySasPayWebhook(body, signature, timestamp, secret, now), true);
assert.equal(verifySasPayWebhook(Buffer.from(body.toString().replace(' ', '')), signature, timestamp, secret, now), false);
assert.equal(verifySasPayWebhook(body, signature, timestamp, secret, now + 301_000), false);
assert.equal(verifySasPayWebhook(body, signature, timestamp, '', now), false);
assert.equal(verifySasPayWebhook(body, 'zz'.repeat(32), timestamp, secret, now), false);
assert.equal(verifySasPayWebhook(body.toString(), signature, timestamp, secret, now), false);
assert.equal(sasPayDecimalToMinor('15000.00', 'XAF'), 15000);
assert.equal(sasPayDecimalToMinor('12.34', 'USD'), 1234);
assert.equal(sasPayDecimalToMinor('12.345', 'USD'), null);
assert.equal(sasPayDecimalToMinor('12.10', 'XAF'), null);
assert.equal(sasPayDecimalToMinor('999999999999999999999999', 'XAF'), null);
const expected = { id: 'test-transaction', amountMinor: 15000, currency: 'XAF' };
const payment = { id: expected.id, status: 'SUCCESS', currency: 'XAF', fee_charge_mode: 'DEDUCTED', charged: '15000.00', net_amount: '14700.00' };
assert.equal(verifySasPayPayment(payment, expected), true);
for (const patch of [{ status: 'PENDING' }, { currency: 'CDF' }, { id: 'autre' }, { fee_charge_mode: 'ADD_ON' }, { charged: '15001.00' }, { charged: undefined }, { net_amount: '16000.00' }]) {
  assert.equal(verifySasPayPayment({ ...payment, ...patch }, expected), false);
}
console.log('SasPay : contrôles de sécurité locaux réussis (aucune transaction réelle).');
