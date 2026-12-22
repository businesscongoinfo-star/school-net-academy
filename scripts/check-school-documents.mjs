#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  cardDateStatus, cardDatesFor, defaultCardDates,
} from '../server/cardValidity.js';
import {
  countryProfile, decisionFor, mentionFor, reportProfileAtScale, toScale,
} from '../server/reportProfiles.js';
import { groupResults, subjectStats } from '../server/grading.js';

const issued = defaultCardDates('2026-11-01');
assert.deepEqual(issued, { validFrom: '2026-11-01', validUntil: '2027-07-31' });
assert.equal(cardDateStatus(issued, '2026-11-01'), 'valid', 'la date de début est incluse');
assert.equal(cardDateStatus(issued, '2027-07-31'), 'valid', 'la date d’expiration est incluse');
assert.equal(cardDateStatus(issued, '2026-10-31'), 'not-yet-valid');
assert.equal(cardDateStatus(issued, '2027-08-01'), 'expired');

assert.deepEqual(cardDatesFor({
  cardValidFrom: '2026-09-01', cardValidUntil: '2027-06-30', issuedAt: '2026-08-30T14:00:00.000Z',
}, '2026-11-01'), { validFrom: '2026-09-01', validUntil: '2027-06-30' });
assert.equal(cardDatesFor({ issuedAt: '2026-08-30T14:00:00.000Z' }, '2026-11-01').validFrom, '2026-08-30');

const generic = countryProfile('US');
assert.equal(generic.code, 'US');
assert.equal(generic.ministry, '', 'un pays sans profil ne reçoit pas de ministère supposé');
assert.equal(generic.periodLabel, 'Période');
assert.equal(countryProfile('CG').code, 'CG', 'les profils prédéfinis restent sélectionnables');

const on100 = reportProfileAtScale(generic, 100);
assert.equal(on100.scale, 100);
assert.equal(on100.passing, 50);
assert.equal(on100.mentions[0].min, 90);
assert.equal(toScale(12, 100), 60);
assert.equal(toScale(12.345, 50), 30.86);
assert.equal(mentionFor(18, on100), 'Excellent');
assert.equal(decisionFor(10, { profile: on100 }), 'Admis(e) en classe supérieure');
const customThreshold = reportProfileAtScale(generic, 100, 60);
assert.equal(customThreshold.passing, 60);
assert.equal(decisionFor(12, { profile: customThreshold }), 'Admis(e) en classe supérieure');

const catalog = new Map([['mathématiques', {
  name: 'Mathématiques', level: null, coefficient: 1, credits: 3,
}]]);
const profiledStudents = groupResults([
  { studentId: 'passed', studentName: 'Élève admis', matricule: 'A-1', subject: 'Mathématiques', score: 12, coefficient: 1 },
  { studentId: 'below', studentName: 'Élève sous le seuil', matricule: 'A-2', subject: 'Mathématiques', score: 11.5, coefficient: 1 },
], catalog, { profile: customThreshold });
assert.equal(profiledStudents.get('passed').creditsValidated, 3);
assert.equal(profiledStudents.get('passed').mention, 'Assez bien');
assert.equal(profiledStudents.get('below').creditsValidated, 0);
assert.equal(subjectStats([...profiledStudents.values()], ['Mathématiques'], customThreshold)
  .get('Mathématiques').successRate, 50);

const [db, cardsRoute, verifyRoute, gradesRoute, grading, cardExport, settings, branding, resultPage, reportProfiles] = await Promise.all([
  readFile(new URL('../server/db.js', import.meta.url), 'utf8'),
  readFile(new URL('../server/routes/cards.js', import.meta.url), 'utf8'),
  readFile(new URL('../server/routes/verify.js', import.meta.url), 'utf8'),
  readFile(new URL('../server/routes/grades.js', import.meta.url), 'utf8'),
  readFile(new URL('../server/grading.js', import.meta.url), 'utf8'),
  readFile(new URL('../web/src/lib/card-export.ts', import.meta.url), 'utf8'),
  readFile(new URL('../web/src/pages/Settings.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../web/src/components/signature-pad.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../web/src/pages/Results.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../server/reportProfiles.js', import.meta.url), 'utf8'),
]);
assert.match(db, /ensureColumn\('students', 'card_valid_from', 'TEXT'\)/);
assert.match(db, /ensureColumn\('students', 'card_valid_until', 'TEXT'\)/);
assert.match(db, /ensureColumn\('report_settings', 'passing_score', 'REAL'\)/);
assert.match(cardsRoute, /card_valid_from AS cardValidFrom/);
assert.match(cardsRoute, /router\.patch\('\/:studentId\/validity'/);
assert.match(cardsRoute, /requireCurrentCardValidity\(currentCard, schoolId\)/);
assert.match(verifyRoute, /validFrom: dates\.validFrom/);
assert.match(cardExport, /card\.validFrom/);
assert.match(settings, /COUNTRIES\.map/);
assert.match(settings, /passingScore/);
assert.match(branding, /onPointerDown/);
assert.match(branding, /onPointerMove/);
assert.match(resultPage, /bulletin-signature-image/);
assert.match(resultPage, /usesGenericBase/);
assert.match(gradesRoute, /groupResults\(rows, catalog, \{ profile \}\)/);
assert.match(gradesRoute, /toScale\(i\.average, profile\.scale\) >= profile\.passing/);
assert.match(grading, /successRate: scores\.length \? Math\.round/);
assert.match(resultPage, /resultThresholdOn20/);
assert.match(resultPage, /resultAverageMention/);
assert.doesNotMatch(resultPage, /Moyenne ≥ 10\/20/);
assert.ok(reportProfiles.includes('base neutre'));
assert.ok(reportProfiles.includes('personnalisable, sans ministère'));
assert.match(reportProfiles, /usesGenericBase: !COUNTRY_PROFILES/);

console.log('✓ Validité persistée, contrôle des dates, modèles de bulletin adaptables et signature tactile validés.');
