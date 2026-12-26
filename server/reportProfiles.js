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
import crypto from 'node:crypto';
import { all, get, run, now } from './db.js';
import { AFRICAN_COUNTRIES, AFRICAN_COUNTRY_BY_CODE } from './africanCountries.js';
import { recordAudit } from './audit.js';
import { badRequest, conflict, notFound } from './helpers.js';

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

/** Libellés de colonnes du bulletin : une seule liste, celle du profil par défaut. */
export const HEADING_KEYS = Object.keys(DEFAULT_PROFILE.headings);

/** Blocs optionnels du bulletin ; par défaut tous affichés. */
const DEFAULT_BLOCKS = { photo: true, qr: true };
/** Images acceptées (PNG, JPEG, WebP) encodées en data URL. */
const IMAGE_DATA_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/;
export const REFERENCE_MAX_CHARS = 2_000_000;
export const EMBLEM_MAX_CHARS = 400_000;

export function assertImageDataUrl(value, maxChars, label) {
  if (typeof value !== 'string' || value.length > maxChars || !IMAGE_DATA_URL.test(value)) {
    throw badRequest(`${label} : image PNG, JPEG ou WebP, de taille raisonnable.`);
  }
  return value;
}

/** Modèle prédéfini d'un code pays, sans réglage de la super-administration. */
function presetFor(code) {
  return COUNTRY_PROFILES[code] ?? genericCountryProfile(code);
}

const parseJson = (raw, fallback) => {
  if (raw === null || raw === undefined) return fallback;
  try {
    return JSON.parse(raw) ?? fallback;
  } catch {
    return fallback;
  }
};

function countryOverrideRow(code) {
  return code ? get('SELECT * FROM country_report_profiles WHERE country_code = ?', String(code).toUpperCase()) ?? null : null;
}

/** Superpose le réglage de la super-administration au modèle prédéfini ; NULL garde le prédéfini. */
function applyCountryOverride(model, row) {
  // Un modèle prédéfini est validé d'office ; un pays sans prédéfini attend la validation.
  const next = {
    ...model,
    blocks: { ...DEFAULT_BLOCKS, ...(model.blocks ?? {}) },
    emblem: model.emblem ?? null,
    validated: Boolean(COUNTRY_PROFILES[model.code]),
  };
  if (!row) return next;
  if (row.ministry !== null) next.ministry = row.ministry;
  if (row.division !== null) next.division = row.division;
  if (row.period_label !== null) next.periodLabel = row.period_label;
  if (row.periods !== null) next.periods = Number(row.periods);
  if (row.scale !== null) next.scale = Number(row.scale);
  if (row.passing_score !== null) next.passing = Number(row.passing_score);
  const signatures = parseJson(row.signatures, null);
  if (Array.isArray(signatures) && signatures.length) next.signatures = signatures;
  const mentions = parseJson(row.mentions, null);
  if (Array.isArray(mentions) && mentions.length) next.mentions = mentions;
  const headings = parseJson(row.headings, null);
  if (headings && typeof headings === 'object') next.headings = { ...model.headings, ...headings };
  const blocks = parseJson(row.blocks, null);
  if (blocks && typeof blocks === 'object') next.blocks = { ...DEFAULT_BLOCKS, ...blocks };
  if (row.emblem) next.emblem = row.emblem;
  if (row.validated_at) next.validated = true;
  next.fromPlatform = true;
  return next;
}

/** Modèle pays effectif : prédéfini, puis réglage de la super-administration. */
export function effectiveCountryProfile(codeOrName) {
  const preset = countryProfile(codeOrName);
  return applyCountryOverride(preset, countryOverrideRow(preset.code));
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
  const model = effectiveCountryProfile(selectedCountry);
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
    from: stored ? 'établissement' : (model.fromPlatform ? 'plateforme' : (COUNTRY_PROFILES[model.code] ? 'pays' : 'base')),
    usesGenericBase: !COUNTRY_PROFILES[model.code] && !model.fromPlatform,
    validated: Boolean(model.validated),
    validation: model.validated ? 'valide' : 'en_attente',
    emblem: model.emblem ?? null,
    blocks: { ...DEFAULT_BLOCKS, ...(model.blocks ?? {}) },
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
  const model = effectiveCountryProfile(countryCode || tenant?.country);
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

/** Vue plate d'un modèle, telle qu'affichée par la super-administration. */
function profileView(model) {
  return {
    ministry: String(model.ministry ?? ''),
    division: String(model.division ?? ''),
    periodLabel: String(model.periodLabel ?? ''),
    periods: Number(model.periods) || 3,
    scale: Number(model.scale) || 20,
    passing: Number(model.passing) || 10,
    signatures: [...(model.signatures ?? [])],
    mentions: (model.mentions ?? MENTIONS_20).map((entry) => ({ min: Number(entry.min), label: String(entry.label) })),
    headings: { ...model.headings },
  };
}

/** Liste des 54 pays d'Afrique : modèle prédéfini, réglage plateforme et modèle effectif. */
export function countryReportProfilesList() {
  const rows = new Map(all('SELECT * FROM country_report_profiles').map((row) => [row.country_code, row]));
  return AFRICAN_COUNTRIES.map((country) => {
    const preset = presetFor(country.code);
    const row = rows.get(country.code) ?? null;
    const effective = applyCountryOverride(preset, row);
    return {
      code: country.code,
      name: country.name,
      region: country.region,
      hasPreset: Boolean(COUNTRY_PROFILES[country.code]),
      hasOverride: Boolean(row),
      updatedAt: row?.updated_at ?? null,
      validated: Boolean(effective.validated),
      hasReference: Boolean(row?.reference),
      referenceName: row?.reference_name ?? null,
      emblem: effective.emblem ?? null,
      blocks: { ...DEFAULT_BLOCKS, ...(effective.blocks ?? {}) },
      profile: profileView(effective),
      preset: profileView(preset),
    };
  });
}

/**
 * Enregistre le modèle d'un pays. Chaque valeur identique au prédéfini n'est pas stockée :
 * le pays suit ainsi les évolutions du modèle prédéfini tant qu'il ne l'a pas changé.
 */
export function saveCountryReportProfile(codeInput, payload = {}, { req = null, actorId = null } = {}) {
  const code = String(codeInput ?? '').toUpperCase();
  const country = AFRICAN_COUNTRY_BY_CODE.get(code);
  if (!country) throw badRequest('Pays inconnu ou hors Afrique.');
  const preset = presetFor(code);
  const row = countryOverrideRow(code);
  const before = applyCountryOverride(preset, row);
  const scale = payload.scale ?? Number(before.scale) ?? 20;
  if (!(scale > 0 && scale <= 1000)) throw badRequest('Échelle de notes invalide.');
  if (scale !== Number(before.scale) && (!payload.mentions || payload.passing === undefined)) {
    throw badRequest('Changer l’échelle exige le seuil de réussite et les mentions dans la nouvelle échelle.');
  }
  const passing = payload.passing ?? Number(before.passing);
  if (!(passing >= 0 && passing <= scale)) throw badRequest('Seuil de réussite hors de l’échelle.');
  const mentions = payload.mentions
    ? [...payload.mentions].sort((a, b) => b.min - a.min)
    : null;
  if (mentions) {
    if (mentions.some((entry) => entry.min > scale)) throw badRequest('Une mention dépasse l’échelle.');
    if (mentions[mentions.length - 1].min !== 0) throw badRequest('La dernière mention doit commencer à 0.');
  }
  const headings = payload.headings ? Object.fromEntries(
    Object.entries(payload.headings).filter(([key]) => HEADING_KEYS.includes(key)),
  ) : null;

  const requested = {
    ministry: payload.ministry === undefined ? String(before.ministry ?? '') : payload.ministry ?? '',
    division: payload.division === undefined ? String(before.division ?? '') : payload.division ?? '',
    periodLabel: payload.periodLabel === undefined ? before.periodLabel : payload.periodLabel ?? before.periodLabel,
    periods: payload.periods ?? before.periods,
    scale,
    passing,
    signatures: payload.signatures ?? before.signatures,
    mentions: mentions ?? before.mentions,
    headings: { ...before.headings, ...(headings ?? {}) },
  };
  const blocks = payload.blocks ? { ...before.blocks, ...payload.blocks } : before.blocks;
  const emblem = payload.emblem === undefined ? (row?.emblem ?? null) : payload.emblem;
  if (emblem !== null) assertImageDataUrl(emblem, EMBLEM_MAX_CHARS, 'Emblème');
  const validatedAt = payload.validated === undefined
    ? (row?.validated_at ?? null)
    : (payload.validated ? (row?.validated_at ?? now()) : null);
  // Ne stocke que les écarts avec le modèle prédéfini.
  const differs = (value, base) => JSON.stringify(value) !== JSON.stringify(base);
  const stored = {
    ministry: differs(requested.ministry, String(preset.ministry ?? '')) ? requested.ministry : null,
    division: differs(requested.division, String(preset.division ?? '')) ? requested.division : null,
    period_label: differs(requested.periodLabel, preset.periodLabel) ? requested.periodLabel : null,
    periods: differs(requested.periods, preset.periods) ? requested.periods : null,
    scale: differs(requested.scale, preset.scale) ? requested.scale : null,
    passing_score: differs(requested.passing, preset.passing) ? requested.passing : null,
    signatures: differs(requested.signatures, preset.signatures) ? JSON.stringify(requested.signatures) : null,
    mentions: differs(requested.mentions, preset.mentions) ? JSON.stringify(requested.mentions) : null,
    headings: differs(requested.headings, preset.headings) ? JSON.stringify(requested.headings) : null,
    blocks: differs(blocks, DEFAULT_BLOCKS) ? JSON.stringify(blocks) : null,
    emblem,
    validated_at: validatedAt,
  };
  // Le modèle officiel reçu (`reference`) n'est jamais effacé par ce réglage.
  const allDefault = Object.values(stored).every((value) => value === null) && !row?.reference;
  if (allDefault) {
    run('DELETE FROM country_report_profiles WHERE country_code = ?', code);
  } else {
    run(
      `INSERT INTO country_report_profiles (country_code, ministry, division, period_label, periods, scale, passing_score,
         signatures, headings, mentions, blocks, emblem, validated_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(country_code) DO UPDATE SET
         ministry = excluded.ministry, division = excluded.division, period_label = excluded.period_label,
         periods = excluded.periods, scale = excluded.scale, passing_score = excluded.passing_score,
         signatures = excluded.signatures, headings = excluded.headings, mentions = excluded.mentions,
         blocks = excluded.blocks, emblem = excluded.emblem, validated_at = excluded.validated_at,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      code, stored.ministry, stored.division, stored.period_label, stored.periods, stored.scale, stored.passing_score,
      stored.signatures, stored.headings, stored.mentions, stored.blocks, stored.emblem, stored.validated_at,
      actorId ?? req?.user?.id ?? null, now(),
    );
  }
  const after = applyCountryOverride(preset, countryOverrideRow(code));
  recordAudit({
    req, action: 'bulletin_pays.modifie', entity: 'country_report_profile', entityId: code,
    before: profileView(before), after: profileView(after),
  });
  return { code, name: country.name, hasOverride: !allDefault, profile: profileView(after), preset: profileView(preset) };
}

/** Retire le réglage d'un pays : le modèle prédéfini reprend effet. */
export function resetCountryReportProfile(codeInput, { req = null } = {}) {
  const code = String(codeInput ?? '').toUpperCase();
  if (!AFRICAN_COUNTRY_BY_CODE.has(code)) throw badRequest('Pays inconnu ou hors Afrique.');
  const before = applyCountryOverride(presetFor(code), countryOverrideRow(code));
  // Réinitialise les réglages seulement : modèle officiel et validation sont conservés.
  run(`UPDATE country_report_profiles SET ministry = NULL, division = NULL, period_label = NULL, periods = NULL,
         scale = NULL, passing_score = NULL, signatures = NULL, headings = NULL, mentions = NULL, blocks = NULL,
         emblem = NULL, updated_at = ? WHERE country_code = ?`, now(), code);
  run('DELETE FROM country_report_profiles WHERE country_code = ? AND reference IS NULL AND validated_at IS NULL', code);
  recordAudit({
    req, action: 'bulletin_pays.reinitialise', entity: 'country_report_profile', entityId: code,
    before: profileView(before), after: profileView(presetFor(code)),
  });
  return { code, hasOverride: false, profile: profileView(presetFor(code)) };
}

/* ----------------------- Modèle officiel reçu des établissements ----------------------- */

/** Image du modèle officiel du pays : réservée à la super-administration. */
export function countryReference(codeInput) {
  const code = String(codeInput ?? '').toUpperCase();
  const row = countryOverrideRow(code);
  if (!row?.reference) throw notFound('Aucun modèle officiel reçu pour ce pays.');
  return { code, referenceName: row.reference_name ?? null, reference: row.reference };
}

function requestView(row, { withReference = false } = {}) {
  return {
    id: row.id,
    schoolId: row.school_id,
    schoolName: row.school_name ?? null,
    countryCode: row.country_code,
    referenceName: row.reference_name ?? null,
    note: row.note ?? null,
    status: row.status,
    requestedAt: row.requested_at,
    reviewedAt: row.reviewed_at ?? null,
    reviewNote: row.review_note ?? null,
    ...(withReference ? { reference: row.reference } : {}),
  };
}

/** Un établissement envoie la photo ou le scan de son bulletin officiel ; une seule demande en attente à la fois. */
export function createReportModelRequest(schoolId, { reference, referenceName = null, note = null } = {}, { req = null, userId = null } = {}) {
  const school = get('SELECT id, country_code, country FROM tenants WHERE id = ?', schoolId);
  const profile = reportProfileFor(schoolId, { countryCode: school?.country_code, country: school?.country });
  const code = String(profile.code || '').toUpperCase();
  if (!AFRICAN_COUNTRY_BY_CODE.has(code)) {
    throw badRequest('Choisissez d’abord le pays du bulletin dans Paramètres → Bulletin.');
  }
  assertImageDataUrl(reference, REFERENCE_MAX_CHARS, 'Modèle officiel');
  const pending = get("SELECT id FROM report_model_requests WHERE school_id = ? AND status = 'pending'", schoolId);
  if (pending) throw conflict('Une demande est déjà en attente de validation par la super-administration.');
  const id = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  run(
    `INSERT INTO report_model_requests (id, school_id, country_code, reference, reference_name, note, status, requested_by, requested_at)
     VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
    id, schoolId, code, reference, referenceName || null, note || null, userId, now(),
  );
  recordAudit({
    req, action: 'bulletin_pays.demande_creee', entity: 'report_model_request', entityId: id,
    schoolId, after: { countryCode: code },
  });
  return reportModelRequestById(id, { withReference: false });
}

/** Liste des demandes ; le modèle image n'est joint que par `reportModelRequestById`. */
export function listReportModelRequests({ schoolId = null, status = null } = {}) {
  const where = [];
  const args = [];
  if (schoolId) { where.push('r.school_id = ?'); args.push(schoolId); }
  if (status) { where.push('r.status = ?'); args.push(status); }
  const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
  return all(
    `SELECT r.*, t.name AS school_name FROM report_model_requests r
     LEFT JOIN tenants t ON t.id = r.school_id ${clause}
     ORDER BY CASE r.status WHEN 'pending' THEN 0 ELSE 1 END, r.requested_at DESC LIMIT 200`,
    ...args,
  ).map((row) => requestView(row));
}

export function reportModelRequestById(id, { withReference = true } = {}) {
  const row = get(
    'SELECT r.*, t.name AS school_name FROM report_model_requests r LEFT JOIN tenants t ON t.id = r.school_id WHERE r.id = ?',
    id,
  );
  if (!row) throw notFound('Demande introuvable.');
  return requestView(row, { withReference });
}

/** Valider : le modèle officiel devient celui du pays et le pays passe « validé ». Refuser : motif obligatoire. */
export function reviewReportModelRequest(id, { decision, note = null } = {}, { req = null, actorId = null } = {}) {
  if (decision !== 'approve' && decision !== 'reject') throw badRequest('Décision inconnue.');
  const row = get('SELECT * FROM report_model_requests WHERE id = ?', id);
  if (!row) throw notFound('Demande introuvable.');
  if (row.status !== 'pending') throw conflict('Cette demande a déjà été traitée.');
  const actor = actorId ?? req?.user?.id ?? null;
  const at = now();
  const status = decision === 'approve' ? 'approved' : 'rejected';
  if (decision === 'approve') {
    run(
      `INSERT INTO country_report_profiles (country_code, reference, reference_name, validated_at, updated_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(country_code) DO UPDATE SET
         reference = excluded.reference, reference_name = excluded.reference_name,
         validated_at = COALESCE(country_report_profiles.validated_at, excluded.validated_at),
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      row.country_code, row.reference, row.reference_name, at, actor, at,
    );
  }
  run(
    'UPDATE report_model_requests SET status = ?, reviewed_by = ?, reviewed_at = ?, review_note = ? WHERE id = ?',
    status, actor, at, note || null, id,
  );
  recordAudit({
    req, action: decision === 'approve' ? 'bulletin_pays.modele_valide' : 'bulletin_pays.demande_refusee',
    entity: 'report_model_request', entityId: id, schoolId: row.school_id,
    after: { countryCode: row.country_code, status },
  });
  return reportModelRequestById(id, { withReference: false });
}
