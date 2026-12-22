/**
 * Modèles de bulletin par pays.
 *
 * Profils de départ pour les bulletins. Ils ne certifient pas une conformité
 * officielle : chaque établissement doit vérifier les usages et les textes
 * applicables auprès de son autorité, puis ajuster son modèle dans
 * *Paramètres → Bulletin*. Les pays sans profil dédié reçoivent une base neutre
 * et personnalisable, sans ministère ni convention nationale supposés.
 *
 * Les valeurs stockées en base (`report_settings`) sont prioritaires sur les
 * valeurs préconfigurées.
 */
import { get, run, now } from './db.js';

/** Mentions génériques de départ sur une échelle de 20, entièrement ajustables. */
const MENTIONS_20 = [
  { min: 18, label: 'Excellent' },
  { min: 16, label: 'Très bien' },
  { min: 14, label: 'Bien' },
  { min: 12, label: 'Assez bien' },
  { min: 10, label: 'Passable' },
  { min: 0, label: 'Insuffisant' },
];

const base = {
  scale: 20,
  passing: 10,
  periodLabel: 'Trimestre',
  periods: 3,
  headings: {
    student: 'Élève',
    class: 'Classe',
    section: 'Section',
    subject: 'Matières',
    matricule: 'Matricule',
    coefficient: 'Coef.',
    credits: 'Crédits',
    rank: 'Rang',
    classAverage: 'Moy. classe',
    appreciation: 'Appréciation',
  },
  signatures: ["Le Chef d'établissement", 'Le Titulaire de classe', 'Le Parent / Tuteur'],
  mentions: MENTIONS_20,
  documentTitle: 'BULLETIN DE NOTES',
  decisionLabel: 'Décision',
};

const country = (code, name, ministry, overrides = {}) => ({
  ...base,
  code,
  country: name,
  ministry,
  ...overrides,
  headings: { ...base.headings, ...(overrides.headings ?? {}) },
});

export const COUNTRY_PROFILES = {
  CG: country(
    'CG', 'République du Congo',
    "Ministère de l'Enseignement Préscolaire, Primaire, Secondaire et de l'Alphabétisation",
    {
      division: "Direction Départementale de l'Enseignement",
      headings: { class: 'Classe', section: 'Série / Option' },
      signatures: ["Le Chef d'établissement", 'Le Professeur titulaire', 'Le Parent / Tuteur'],
    },
  ),
  CD: country(
    'CD', 'République Démocratique du Congo',
    "Ministère de l'Enseignement Primaire, Secondaire et Technique (EPST)",
    {
      division: 'Division Provinciale de l’EPST',
      periodLabel: 'Période',
      periods: 4,
      headings: { subject: 'Branches', class: 'Classe', section: 'Section', coefficient: 'Max.' },
      signatures: ["Le Chef d'établissement", 'Le Titulaire', 'Le Parent'],
    },
  ),
  CM: country(
    'CM', 'République du Cameroun',
    "Ministère des Enseignements Secondaires (MINESEC)",
    {
      periodLabel: 'Séquence',
      periods: 6,
      headings: { subject: 'Matières', section: 'Série' },
      signatures: ['Le Proviseur / Directeur', 'Le Censeur', 'Le Parent'],
    },
  ),
  GA: country('GA', 'République Gabonaise', "Ministère de l'Éducation Nationale", {
    periodLabel: 'Trimestre',
    signatures: ['Le Proviseur / Directeur', 'Le Professeur principal', 'Le Parent'],
  }),
  CF: country('CF', 'République Centrafricaine', "Ministère de l'Éducation Nationale", {}),
  TD: country('TD', 'République du Tchad', "Ministère de l'Éducation Nationale et de la Promotion Civique", {
    periodLabel: 'Trimestre',
  }),
  SN: country('SN', 'République du Sénégal', "Ministère de l'Éducation Nationale", {
    periodLabel: 'Semestre',
    periods: 2,
    signatures: ['Le Proviseur', 'Le Professeur principal', 'Le Parent'],
  }),
  CI: country("CI", "République de Côte d'Ivoire", "Ministère de l'Éducation Nationale et de l'Alphabétisation", {
    periodLabel: 'Trimestre',
  }),
  BJ: country('BJ', 'République du Bénin', "Ministère des Enseignements Secondaire, Technique et de la Formation Professionnelle", {
    periodLabel: 'Trimestre',
  }),
  TG: country('TG', 'République Togolaise', "Ministère des Enseignements Primaire, Secondaire, Technique et de l'Artisanat", {
    periodLabel: 'Trimestre',
  }),
  ML: country('ML', 'République du Mali', "Ministère de l'Éducation Nationale", { periodLabel: 'Trimestre' }),
  BF: country('BF', 'Burkina Faso', "Ministère de l'Éducation Nationale, de l'Alphabétisation et de la Promotion des Langues Nationales", {
    periodLabel: 'Trimestre',
  }),
  NE: country('NE', 'République du Niger', "Ministère de l'Éducation Nationale", { periodLabel: 'Trimestre' }),
  RW: country('RW', 'République du Rwanda', "Ministry of Education", {
    periodLabel: 'Term', periods: 3, scale: 100, passing: 50,
    mentions: [{ min: 80, label: 'Excellent' }, { min: 70, label: 'Very good' }, { min: 60, label: 'Good' },
      { min: 50, label: 'Pass' }, { min: 0, label: 'Fail' }],
    signatures: ['Head Teacher', 'Class Teacher', 'Parent / Guardian'],
  }),
  BI: country('BI', 'République du Burundi', "Ministère de l'Éducation Nationale et de la Recherche Scientifique", {
    periodLabel: 'Trimestre',
  }),
  FR: country('FR', 'France', "Ministère de l'Éducation Nationale", {
    periodLabel: 'Trimestre',
    headings: { subject: 'Disciplines' },
  }),
  BE: country('BE', 'Belgique', 'Fédération Wallonie-Bruxelles — Enseignement', {
    periodLabel: 'Période', periods: 4,
    headings: { subject: 'Cours' },
  }),
  CA: country('CA', 'Canada', "Ministère de l'Éducation", {
    periodLabel: 'Étape', periods: 3, scale: 100, passing: 60,
    mentions: [{ min: 90, label: 'Excellent' }, { min: 80, label: 'Très bien' }, { min: 70, label: 'Bien' },
      { min: 60, label: 'Passable' }, { min: 0, label: 'Échec' }],
  }),
};

export const DEFAULT_PROFILE = country(
  'ZZ', 'Établissement', '',
  { periodLabel: 'Période', periods: 3 },
);

function countryLabel(code, fallback = '') {
  try {
    const label = new Intl.DisplayNames(['fr'], { type: 'region' }).of(code);
    if (label && label !== code) return label;
  } catch { /* le code ISO reste un libellé acceptable */ }
  return fallback || code;
}

function genericCountryProfile(codeOrName) {
  const value = String(codeOrName ?? '').trim();
  const code = /^[A-Za-z]{2}$/.test(value) ? value.toUpperCase() : DEFAULT_PROFILE.code;
  const name = code !== DEFAULT_PROFILE.code ? countryLabel(code, value) : value || DEFAULT_PROFILE.country;
  return {
    ...DEFAULT_PROFILE,
    code,
    country: name,
    ministry: '',
    division: '',
    headings: { ...DEFAULT_PROFILE.headings },
    signatures: [...DEFAULT_PROFILE.signatures],
    mentions: [...MENTIONS_20],
  };
}

/** Retrouve un modèle par code ISO (« CG ») ou par nom (« Congo-Brazzaville »). */
export function countryProfile(codeOrName) {
  const value = String(codeOrName ?? '').trim();
  if (!value) return DEFAULT_PROFILE;
  const code = value.toUpperCase();
  if (COUNTRY_PROFILES[code]) return COUNTRY_PROFILES[code];
  const normalized = value.toLowerCase();
  const found = Object.values(COUNTRY_PROFILES).find(
    (profile) => profile.country.toLowerCase() === normalized
      || normalized.includes(profile.country.toLowerCase().slice(0, 12)),
  );
  return found ?? genericCountryProfile(value);
}

/** Ajuste les seuils et mentions d’un modèle à l’échelle choisie. */
export function reportProfileAtScale(model, requestedScale, passingScore) {
  const modelScale = Number(model?.scale) > 0 ? Number(model.scale) : 20;
  const scale = Number(requestedScale) > 0 ? Number(requestedScale) : modelScale;
  const mentions = (model?.mentions ?? MENTIONS_20).map((entry) => ({
    ...entry,
    min: Math.round((Number(entry.min) * scale / modelScale) * 100) / 100,
  }));
  const configuredPassing = Number(model?.passing);
  const defaultBasePassing = Number.isFinite(configuredPassing) ? configuredPassing : modelScale / 2;
  const defaultPassing = Math.round((defaultBasePassing * scale / modelScale) * 100) / 100;
  const suppliedPassing = passingScore === null || passingScore === undefined ? Number.NaN : Number(passingScore);
  return {
    ...model,
    scale,
    passing: Number.isFinite(suppliedPassing) ? suppliedPassing : defaultPassing,
    mentions,
  };
}

/** Modèle effectif d'un établissement : pays + réglages enregistrés. */
export function reportProfileFor(schoolId, { countryCode, country } = {}) {
  let tenantCode = countryCode;
  let tenantCountry = country;
  if (schoolId && (!tenantCode || !tenantCountry)) {
    const tenant = get('SELECT country_code AS code, country FROM tenants WHERE id = ?', schoolId);
    tenantCode = tenantCode || tenant?.code;
    tenantCountry = tenantCountry || tenant?.country;
  }
  const stored = (schoolId && get('SELECT * FROM report_settings WHERE school_id = ?', schoolId)) || null;
  const selectedCountry = stored?.country_code || tenantCode || tenantCountry;
  const model = countryProfile(selectedCountry);
  const scale = Number(stored?.scale) > 0 ? Number(stored.scale) : Number(model.scale) || 20;
  const scaled = reportProfileAtScale(model, scale, stored?.passing_score);

  return {
    ...scaled,
    code: model.code,
    country: model.country === DEFAULT_PROFILE.country ? (tenantCountry || model.country) : model.country,
    ministry: stored?.ministry === null || stored?.ministry === undefined
      ? String(model.ministry || '') : String(stored.ministry),
    division: stored?.division === null || stored?.division === undefined
      ? String(model.division || '') : String(stored.division),
    periodLabel: String(stored?.period_label || model.periodLabel),
    howManyPeriods: Number(stored?.periods || model.periods),
    from: stored ? 'établissement' : (COUNTRY_PROFILES[model.code] ? 'pays' : 'base'),
    usesGenericBase: !COUNTRY_PROFILES[model.code],
    editable: Boolean(schoolId),
  };
}

/** Convertit une note stockée sur 20 vers n'importe quelle échelle positive. */
export function toScale(value20, scale) {
  if (value20 === null || value20 === undefined || Number.isNaN(Number(value20))) return null;
  const targetScale = Number(scale);
  if (!Number.isFinite(targetScale) || targetScale <= 0) return null;
  return Math.round((Number(value20) * targetScale / 20) * 100) / 100;
}

/** Mention selon l'échelle et les seuils du modèle. */
export function mentionFor(average20, profile) {
  if (average20 === null || average20 === undefined) return 'Non évalué';
  const value = toScale(average20, profile?.scale ?? 20);
  const table = profile?.mentions ?? MENTIONS_20;
  return table.find((entry) => value >= entry.min)?.label ?? table[table.length - 1].label;
}

/** Décision de passage selon le seuil de réussite du modèle. */
export function decisionFor(average20, { university = false, profile } = {}) {
  if (average20 === null || average20 === undefined) return 'En attente d’évaluation';
  const passing = profile?.passing ?? 10;
  const value = toScale(average20, profile?.scale ?? 20);
  const near = passing * 0.85;
  if (value >= passing) return university ? 'Semestre validé' : 'Admis(e) en classe supérieure';
  if (value >= near) return university ? 'Rattrapage' : 'Admis(e) sous réserve';
  return university ? 'Semestre non validé' : 'Redoublement conseillé';
}

/** Réglages enregistrés (Paramètres → Bulletin). */
export function reportSettingsOf(schoolId) {
  return get('SELECT * FROM report_settings WHERE school_id = ?', schoolId) ?? null;
}

export function saveReportSettings(schoolId, payload = {}) {
  const current = reportSettingsOf(schoolId);
  const tenant = get('SELECT country_code AS countryCode, country FROM tenants WHERE id = ?', schoolId);
  const countryCode = String(payload.countryCode ?? current?.country_code ?? tenant?.countryCode ?? '').toUpperCase().slice(0, 2) || null;
  const model = countryProfile(countryCode || tenant?.country);
  const scale = Number(payload.scale ?? current?.scale ?? model.scale);
  const defaultPassing = reportProfileAtScale(model, scale).passing;
  const storedPassing = current?.passing_score === null || current?.passing_score === undefined
    ? Number.NaN : Number(current.passing_score);
  const requestedPassing = payload.passingScore === undefined ? storedPassing : Number(payload.passingScore);
  const next = {
    country_code: countryCode,
    scale,
    passing_score: Number.isFinite(requestedPassing) ? requestedPassing : defaultPassing,
    period_label: payload.periodLabel === null ? null
      : String(payload.periodLabel ?? current?.period_label ?? '').slice(0, 24) || null,
    periods: Number(payload.periods ?? current?.periods ?? 3),
    ministry: payload.ministry === null ? ''
      : payload.ministry !== undefined ? String(payload.ministry).slice(0, 220) : (current?.ministry ?? null),
    division: payload.division === null ? ''
      : payload.division !== undefined ? String(payload.division).slice(0, 160) : (current?.division ?? null),
    updated_at: now(),
  };
  run(
    `INSERT INTO report_settings (school_id, country_code, scale, passing_score, period_label, periods, ministry, division, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(school_id) DO UPDATE SET
       country_code = excluded.country_code, scale = excluded.scale, passing_score = excluded.passing_score,
       period_label = excluded.period_label, periods = excluded.periods, ministry = excluded.ministry,
       division = excluded.division, updated_at = excluded.updated_at`,
    schoolId, next.country_code, next.scale, next.passing_score, next.period_label, next.periods,
    next.ministry, next.division, next.updated_at,
  );
  return reportSettingsOf(schoolId);
}
