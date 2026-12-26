/**
 * Contrôle de l'analyse IA des bulletins : nettoyage des réponses, erreurs, aucun enregistrement.
 * Le réseau est simulé : aucun appel à l'API réelle.
 * Lancer avec : node scripts/check-bulletin-ai.mjs
 */
import assert from 'node:assert/strict';
import { analyzeBulletinImage, sanitizeBulletinSuggestion } from '../server/bulletinAi.js';

let failures = 0;
const check = async (label, fn) => {
  try { await fn(); console.log(`  ✔ ${label}`); }
  catch (error) { failures += 1; console.error(`  ✘ ${label}: ${error.message}`); }
};
const image = 'data:image/jpeg;base64,/9j/4AAQSkZJRg==';
const fakeFetch = (content, status = 200) => async () => ({
  ok: status === 200,
  status,
  json: async () => ({ choices: [{ message: { content } }] }),
});

console.log('Analyse IA des bulletins');
await check('a clean reply keeps valid values and sorts mentions', async () => {
  const out = await analyzeBulletinImage({
    dataUrl: image, countryName: 'Test', apiKey: 'k', model: 'm',
    fetcher: fakeFetch(JSON.stringify({
      ministry: 'Ministère de l’Éducation', scale: '20', passing: '10,5', periods: 3, periodLabel: 'Trimestre',
      signatures: ['Le Chef d’établissement', 'Le Parent'],
      mentions: [{ min: 10, label: 'Passable' }, { min: 14, label: 'Bien' }, { min: 0, label: 'Insuffisant' }],
      headings: { class: 'Classe', section: 'Série', hacked: 'x' },
      notes: 'Lecture nette.',
    })),
  });
  assert.equal(out.status, 'en attente de validation');
  assert.equal(out.suggestion.scale, 20);
  assert.equal(out.suggestion.passing, 10.5);
  assert.deepEqual(out.suggestion.mentions.map((m) => m.label), ['Bien', 'Passable', 'Insuffisant']);
  assert.deepEqual(out.suggestion.headings, { class: 'Classe', section: 'Série' });
  assert.equal(out.suggestion.notes, 'Lecture nette.');
});

await check('values outside the scale or the allowed fields are dropped', () => {
  const clean = sanitizeBulletinSuggestion({
    scale: 20, passing: 25, periods: 99, signatures: [], mentions: [{ min: 30, label: 'Trop haut' }, { min: 5 }],
    validated: true, emblem: 'data:...', ministry: '   ',
  });
  assert.equal(clean.passing, undefined);
  assert.equal(clean.periods, undefined);
  assert.equal(clean.signatures, undefined);
  assert.equal(clean.mentions, undefined);
  assert.equal(clean.validated, undefined);
  assert.equal(clean.emblem, undefined);
  assert.equal(clean.ministry, undefined);
  assert.equal(clean.notes, null);
});

await check('the AI never sets validation or a logo', () => {
  const clean = sanitizeBulletinSuggestion({ validated: true, emblem: 'x' });
  assert.equal('validated' in clean, false);
  assert.equal('emblem' in clean, false);
});

await check('a reply that is not JSON is refused with 502', async () => {
  await assert.rejects(analyzeBulletinImage({ dataUrl: image, countryName: 'T', apiKey: 'k', model: 'm', fetcher: fakeFetch('pas du json') }),
    (error) => error.status === 502);
});

await check('an API error is reported without the key', async () => {
  await assert.rejects(analyzeBulletinImage({ dataUrl: image, countryName: 'T', apiKey: 'secret-key', model: 'm', fetcher: fakeFetch('', 401) }),
    (error) => error.status === 502 && error.message.includes('clé API refusée') && !error.message.includes('secret-key'));
});

await check('a non-image input is refused before any call', async () => {
  let called = false;
  await assert.rejects(analyzeBulletinImage({ dataUrl: 'https://exemple.test/x.png', countryName: 'T', apiKey: 'k', model: 'm', fetcher: async () => { called = true; } }));
  assert.equal(called, false);
});

if (failures) { console.error(`\n${failures} échec(s).`); process.exit(1); }
console.log('\n✓ Analyse IA des bulletins : OK');
