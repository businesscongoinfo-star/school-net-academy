#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cardTypeForStudent } from '../server/cardTypes.js';

const cases = [
  {
    label: 'université → Carte d’étudiant, même si le profil individuel est élève',
    input: { institutionType: 'universite', institutionKind: 'universite', studentType: 'eleve' },
    expected: 'etudiant',
    title: 'Carte d’étudiant',
    collection: 'Cartes d’étudiants',
    person: 'Étudiant(e)',
  },
  {
    label: 'école primaire/secondaire → Carte d’élève, même si le profil individuel est étudiant',
    input: { institutionType: 'lycee', institutionKind: 'ecole', studentType: 'etudiant' },
    expected: 'eleve',
    title: 'Carte d’élève',
    collection: 'Cartes d’élèves',
    person: 'Élève',
  },
  {
    label: 'institut → Carte des étudiants',
    input: { institutionType: 'institut', institutionKind: 'ecole', studentType: 'eleve' },
    expected: 'etudiants',
    title: 'Carte des étudiants',
    collection: 'Cartes des étudiants',
    person: 'Étudiant(e)',
  },
  {
    label: 'centre de formation → Carte d’apprenant',
    input: { institutionType: 'centre_formation', institutionKind: 'ecole', studentType: 'etudiant' },
    expected: 'apprenant',
    title: 'Carte d’apprenant',
    collection: 'Cartes d’apprenants',
    person: 'Apprenant(e)',
  },
  {
    label: 'groupe mixte : le type individuel élève est conservé',
    input: { institutionType: 'groupe_mixte', institutionKind: 'mixte', studentType: 'eleve' },
    expected: 'eleve',
    title: 'Carte d’élève',
    collection: 'Cartes d’élèves',
    person: 'Élève',
  },
  {
    label: 'groupe mixte : le type individuel étudiant est conservé',
    input: { institutionType: 'groupe_mixte', institutionKind: 'mixte', studentType: 'etudiant' },
    expected: 'etudiant',
    title: 'Carte d’étudiant',
    collection: 'Cartes d’étudiants',
    person: 'Étudiant(e)',
  },
  {
    label: 'compatibilité des anciens établissements université sans catégorie descriptive',
    input: { institutionKind: 'universite', studentType: 'eleve' },
    expected: 'etudiant',
    title: 'Carte d’étudiant',
    collection: 'Cartes d’étudiants',
    person: 'Étudiant(e)',
  },
];

const [clientSource, uiTranslations] = await Promise.all([
  readFile(new URL('../web/src/lib/card-vocabulary.ts', import.meta.url), 'utf8'),
  readFile(new URL('../web/src/lib/ui-translations.ts', import.meta.url), 'utf8'),
]);

for (const { label, input, expected, title, collection, person } of cases) {
  assert.equal(cardTypeForStudent(input), expected, label);
  assert.ok(clientSource.includes(`return '${title}'`), `interface : libellé « ${title} »`);
  assert.ok(clientSource.includes(`return '${collection}'`), `interface : collection « ${collection} »`);
  assert.ok(clientSource.includes(`return '${person}'`), `interface : profil « ${person} »`);
  assert.ok(uiTranslations.includes(`'${title}': [`), `traduction du libellé « ${title} »`);
  assert.ok(uiTranslations.includes(`'${collection}': [`), `traduction de la collection « ${collection} »`);
  console.log(`  ✔ ${label}`);
}

for (const title of [
  'Carte d’élève créée',
  'Carte d’étudiant créée',
  'Carte des étudiants créée',
  'Carte d’apprenant créée',
]) {
  assert.ok(uiTranslations.includes(`'${title}': [`), `traduction du dialogue « ${title} »`);
}
for (const copy of [
  'Carte nominative avec QR code, code-barres et badge NFC pour signer les présences.',
  "Aucun profil ne correspond à ces filtres. Les cartes sont créées automatiquement à l'inscription.",
]) {
  assert.ok(uiTranslations.includes(copy), `traduction du texte de la page des cartes « ${copy} »`);
}
console.log(`✓ Vocabulaire et traductions de carte validés (${cases.length} cas).`);
