/**
 * Annual progression helpers shared by the deliberation API and its tests.
 *
 * Period marks are stored on 20. Promotion uses the establishment's bulletin
 * scale and passing threshold. Unknown/custom levels are deliberately left for
 * the director to resolve rather than guessed by the automatic workflow.
 */
import { toScale } from './reportProfiles.js';

const stripMarks = (value) => String(value ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
const compact = (value) => stripMarks(value).toLowerCase().replace(/[^a-z0-9]/g, '');

const SCHOOL_LEVELS = [
  'Petite section', 'Moyenne section', 'Grande section',
  'CP1', 'CP2', 'CE1', 'CE2', 'CM1', 'CM2',
  '6ème', '5ème', '4ème', '3ème', '2nde', '1ère', 'Terminale',
];
const SCHOOL_LEVEL_ALIASES = new Map([
  ['petitesection', 'Petite section'], ['ps', 'Petite section'],
  ['moyennesection', 'Moyenne section'], ['ms', 'Moyenne section'],
  ['grandesection', 'Grande section'], ['gs', 'Grande section'],
  ['cp', 'CP1'], ['cp1', 'CP1'], ['cp2', 'CP2'],
  ['ce1', 'CE1'], ['ce2', 'CE2'], ['cm1', 'CM1'], ['cm2', 'CM2'],
  ['6e', '6ème'], ['6eme', '6ème'], ['sixieme', '6ème'],
  ['5e', '5ème'], ['5eme', '5ème'], ['cinquieme', '5ème'],
  ['4e', '4ème'], ['4eme', '4ème'], ['quatrieme', '4ème'],
  ['3e', '3ème'], ['3eme', '3ème'], ['troisieme', '3ème'],
  ['2nde', '2nde'], ['2de', '2nde'], ['2nd', '2nde'], ['seconde', '2nde'],
  ['1ere', '1ère'], ['premiere', '1ère'],
  ['terminale', 'Terminale'], ['term', 'Terminale'],
]);
const SCHOOL_LEVEL_NEXT = new Map(SCHOOL_LEVELS.map((level, index) => [level, SCHOOL_LEVELS[index + 1] ?? null]));
const SCHOOL_LEVEL_MATCHERS = [...SCHOOL_LEVEL_ALIASES.entries()]
  .sort(([left], [right]) => right.length - left.length);

function normalizedSchoolLevel(value) {
  const key = compact(value);
  for (const [alias, canonical] of SCHOOL_LEVEL_MATCHERS) {
    if (key === alias || key.startsWith(alias)) return canonical;
  }
  return null;
}

export function schoolLevelProgression(level) {
  const sourceLevel = normalizedSchoolLevel(level);
  if (!sourceLevel) return null;
  const targetLevel = SCHOOL_LEVEL_NEXT.get(sourceLevel) ?? null;
  return { sourceLevel, targetLevel, graduates: targetLevel === null };
}

const UNIVERSITY_ALIASES = new Map([
  ['l1', 'L1'], ['licence1', 'L1'], ['l2', 'L2'], ['licence2', 'L2'],
  ['l3', 'L3'], ['licence3', 'L3'], ['m1', 'M1'], ['master1', 'M1'],
  ['m2', 'M2'], ['master2', 'M2'], ['d1', 'D1'], ['doctorat1', 'D1'],
  ['d2', 'D2'], ['doctorat2', 'D2'], ['bts1', 'BTS1'], ['bts2', 'BTS2'],
]);
const UNIVERSITY_PATHS = new Map([
  ['licence', ['L1', 'L2', 'L3']],
  ['master', ['L3', 'M1', 'M2']],
  ['doctorat', ['M2', 'D1', 'D2']],
  ['bts', ['BTS1', 'BTS2']],
]);

export function universityLevelProgression(level, degree) {
  const sourceLevel = UNIVERSITY_ALIASES.get(compact(level));
  const path = UNIVERSITY_PATHS.get(compact(degree));
  if (!sourceLevel || !path) return null;
  const index = path.indexOf(sourceLevel);
  if (index < 0) return null;
  const targetLevel = path[index + 1] ?? null;
  return { sourceLevel, targetLevel, graduates: targetLevel === null };
}

/** Extracts the ordinal from labels such as « Trimestre 2 », « T3 » or « IV ». */
export function termPeriodIndex(term, expectedPeriods) {
  const value = stripMarks(term).toLowerCase();
  const numeric = value.match(/(?:^|\D)(\d{1,2})(?:\D|$)/);
  let ordinal = numeric ? Number(numeric[1]) : null;
  if (!ordinal) {
    const roman = value.match(/(?:^|[^a-z])(v?i{1,3}|iv|v|vi)(?=$|[^a-z])/i)?.[1]?.toUpperCase();
    ordinal = roman ? ({ I: 1, II: 2, III: 3, IV: 4, V: 5, VI: 6 })[roman] ?? null : null;
  }
  if (!ordinal) {
    const words = new Map([
      ['premier', 1], ['premiere', 1], ['first', 1],
      ['deuxieme', 2], ['second', 2], ['seconde', 2], ['secondly', 2], ['second', 2],
      ['troisieme', 3], ['third', 3], ['quatrieme', 4], ['fourth', 4],
      ['cinquieme', 5], ['fifth', 5], ['sixieme', 6], ['sixth', 6],
    ]);
    for (const [word, number] of words) {
      if (compact(value).includes(word)) { ordinal = number; break; }
    }
  }
  return Number.isInteger(ordinal) && ordinal >= 1 && ordinal <= expectedPeriods ? ordinal : null;
}

/** Returns the school year for an ISO date, or null for an invalid date. */
export function academicYearForDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  const start = date.getUTCMonth() >= 8 ? year : year - 1;
  return `${start}-${start + 1}`;
}

export function currentAcademicYear(date = new Date()) {
  const year = date.getUTCFullYear();
  const start = date.getUTCMonth() >= 8 ? year : year - 1;
  return `${start}-${start + 1}`;
}

/** Strict YYYY-YYYY validation; promotions are only run on closed school years. */
export function academicYearRange(value, date = new Date()) {
  const input = String(value ?? '').trim().replace(/[–—]/g, '-');
  const match = input.match(/^(\d{4})\s*-\s*(\d{4})$/);
  if (!match) return null;
  const startYear = Number(match[1]);
  const endYear = Number(match[2]);
  if (!Number.isInteger(startYear) || endYear !== startYear + 1
      || startYear < 1900 || startYear > date.getUTCFullYear() + 2) return null;
  return {
    year: `${startYear}-${endYear}`,
    startDate: `${startYear}-09-01`,
    endDate: `${endYear}-09-01`,
  };
}

export function promotionResult(average20, profile) {
  if (average20 === null || average20 === undefined || !Number.isFinite(Number(average20))) {
    return { decision: 'pending', averageOnScale: null };
  }
  const averageOnScale = toScale(Number(average20), profile?.scale ?? 20);
  const passing = Number(profile?.passing ?? 10);
  return {
    decision: averageOnScale !== null && averageOnScale >= passing ? 'promoted' : 'repeat',
    averageOnScale,
  };
}
