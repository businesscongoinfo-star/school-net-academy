/**
 * Contenu du site public (CMS léger).
 *
 * Les textes affichés sur la page d'accueil (héros, chiffres, tarifs, contact,
 * bandeau d'annonce) sont modifiables par la super administration sans
 * redéploiement. Les valeurs par défaut ci-dessous servent de socle : un champ
 * non modifié reste affiché tel quel.
 */
import { all, get, run, now } from './db.js';

// Ancienne adresse de démonstration signalée comme incorrecte. Elle reste
// visible dans le CMS privé afin que le propriétaire puisse la remplacer, mais
// n'est jamais réexposée aux visiteurs ni utilisée pour le support.
const UNVERIFIED_CONTACT_EMAILS = new Set(['businesscongo.inf@gmail.com']);
export function safeContactEmail(value) {
  const email = String(value ?? '').trim();
  if (!email || UNVERIFIED_CONTACT_EMAILS.has(email.toLowerCase())) return '';
  return /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(email) ? email : '';
}

/** Coordonnées de support à jour, lues depuis les champs réservés au owner. */
export function supportContact() {
  const { content } = readContent();
  const secretariat = content.secretariat ?? {};
  const contact = content.contact ?? {};
  return {
    email: safeContactEmail(secretariat.email) || safeContactEmail(contact.email)
      || safeContactEmail(process.env.MAIL_REPLY_TO) || '',
    phone: String(secretariat.phone ?? '').trim() || String(contact.phone ?? '').trim(),
    hours: String(secretariat.hours ?? '').trim() || String(contact.hours ?? '').trim(),
  };
}

export const DEFAULT_CONTENT = {
  hero: {
    badge: 'Nouveau',
    eyebrow: 'Écoles & universités · 206 pays',
    titleLine1: 'Votre école et votre université,',
    titleAccent: 'pilotées depuis un seul endroit.',
    lead: "Bienvenue sur School Net Academy : élèves, étudiants, facultés, filières LMD, emploi du temps, "
      + "bibliothèque, présences, paiements et résultats — pour le primaire, le secondaire et l'enseignement supérieur.",
    ctaPrimary: 'Créer mon compte — 7 jours offerts',
    ctaSecondary: 'Voir les tarifs',
    notes: ['Sans carte bancaire', 'Mobile Money accepté', 'Prêt en 3 minutes'],
  },
  stats: [
    { value: '7 jours', label: 'Essai gratuit, sans carte bancaire' },
    { value: '3 min', label: 'Pour ouvrir votre espace' },
    { value: '10', label: 'Copies de sauvegarde conservées' },
    { value: '100 %', label: 'Vos données exportables' },
  ],
  branding: { logoUrl: '', iconUrl: '' },
  social: { facebook: '', instagram: '', linkedin: '', youtube: '', tiktok: '', x: '', whatsapp: '', telegram: '' },
  video: {
    enabled: true,
    url: '/videos/school-net-academy-presentation.mp4',
    posterUrl: '/videos/school-net-academy-presentation-poster.jpg',
    subtitlesUrl: '/videos/school-net-academy-presentation-fr.vtt',
    // Lien externe facultatif (YouTube, TikTok…). Renseigné, un bouton
    // « Regarder la vidéo » bien visible sur l'accueil y redirige.
    watchUrl: '',
  },
  partners: [],
  illustrations: [
    { src: '/images/ecoliers-classe.jpg', alt: 'Écoliers en uniforme étudiant ensemble en classe' },
    { src: '/images/ecoliers-campus.jpg', alt: 'Écoliers en uniforme dans une cour d’école africaine' },
    { src: '/images/campus-community.webp', alt: 'Des étudiants échangent autour d’un ordinateur dans une bibliothèque' },
  ],
  pricing: {
    // Interrupteur de la super-administration : affiche ou masque les montants sur le site public.
    showPublicPrices: false,
    title: 'Un essai de 7 jours, puis une offre à votre mesure.',
    subtitle: "Choisissez l’offre adaptée à votre établissement. Les tarifs, le règlement et les moyens de paiement sont présentés dans votre espace après inscription. L’offre Université se souscrit sur demande.",
    note: 'Moyens de paiement et frais selon le pays et le prestataire.',
    plans: [
      {
        id: 'essentiel', name: 'Essentiel', tagline: 'Petite école', price: 15000, period: 'mois', popular: false,
        features: ['Élèves, classes, présences', 'Paiements & reçus', 'Cartes scolaires QR + NFC', '3 comptes utilisateurs'],
      },
      {
        id: 'pro', name: 'Pro', tagline: 'École & université', price: 45000, period: 'mois', popular: true,
        features: ['Tout Essentiel', 'Facultés, filières, UE & crédits', 'Emploi du temps & bibliothèque', 'SMS aux parents & notifications', '10 comptes utilisateurs'],
      },
      {
        id: 'universite', name: 'Université', tagline: 'Campus & LMD', price: 2000000, period: 'an', manualOnly: true, popular: false,
        features: ['Tout Pro', 'Multi-campus illimité', 'Pointage NFC multi-portails', 'Support prioritaire', 'Utilisateurs illimités'],
      },
    ],
  },
  contact: {
    title: 'Prêt à ouvrir votre espace ?',
    text: "Créez votre établissement en 3 minutes — 7 jours d'essai gratuit, sans carte bancaire. "
      + 'Trois profils de démonstration restent disponibles pour explorer immédiatement.',
    // Aucun e-mail non confirmé n'est publié par défaut. Le propriétaire de la
    // plateforme peut renseigner les coordonnées vérifiées dans le CMS.
    email: '',
    phone: '+242 06 580 82 65',
    hours: 'Le secrétariat répond du lundi au vendredi, de 7h30 à 16h00.',
    address: 'Brazzaville, République du Congo',
  },
  // Coordonnées opérationnelles affichées dans les espaces connectés. Elles
  // sont séparées du contact commercial du site public.
  secretariat: {
    phone: '+242 06 512 44 18',
    email: '',
    hours: 'lundi au vendredi, 7h30 – 16h00.',
  },
  legal: {
    updatedAt: '1 novembre 2026',
    contactEmail: '',
    contactTitle: 'Une question ?',
    contactText: 'Notre équipe est à votre écoute pour toute demande relative à ces informations.',
    terms: {
      intro: "School Net Academy est une plateforme de gestion scolaire et universitaire éditée à Brazzaville (République du Congo). En créant un compte, vous acceptez les présentes conditions.",
      sections: [
        { heading: '1. Compte et accès', body: "Chaque établissement dispose d'un espace propre. Le responsable du compte est chargé de créer les accès de son personnel et de ses enseignants, et de veiller à la confidentialité des mots de passe." },
        { heading: '2. Essai gratuit et abonnement', body: "Tout nouvel établissement bénéficie de 7 jours d'essai gratuit, sans engagement. À l'issue de l'essai, l'accès aux modules est suspendu jusqu'au règlement d'un abonnement (mobile money, carte bancaire, virement ou espèces). Les données restent conservées pendant la suspension." },
        { heading: '3. Utilisation acceptable', body: "Vous vous engagez à ne saisir que des données dont vous êtes responsable (élèves, familles, notes, paiements) et à respecter la réglementation applicable en matière de protection des données personnelles, notamment le consentement des tuteurs pour les mineurs." },
        { heading: '4. Disponibilité', body: "Nous visons une disponibilité continue. Des interruptions planifiées peuvent survenir pour maintenance ; elles sont annoncées dans l'application lorsque c'est possible." },
        { heading: '5. Résiliation', body: "Vous pouvez cesser d'utiliser le service à tout moment. Sur demande écrite, contactez-nous pour organiser l’export ou la suppression des données, sous réserve des obligations légales de conservation." },
        { heading: '6. Contact', body: 'Support : {contactEmail} — du lundi au samedi.' },
      ],
    },
    privacy: {
      intro: 'Cette politique explique quelles données sont traitées par School Net Academy, pourquoi et comment elles sont protégées.',
      sections: [
        { heading: '1. Données traitées', body: "Données de compte (nom, adresse e-mail, téléphone, rôle), données scolaires (élèves, classes, notes, présences, paiements) et données de contact des tuteurs. Les mots de passe sont stockés sous forme d'empreinte scrypt ; ils ne sont jamais lisibles par nos équipes." },
        { heading: '2. Finalités', body: "Fournir le service de gestion scolaire, éditer les reçus et bulletins, prévenir les tuteurs en cas d'inscription ou de paiement, assurer le support et — uniquement si vous y avez consenti — vous envoyer notre lettre d'information." },
        { heading: '3. Hébergement et sous-traitants', body: "L’application est hébergée sur Render. Selon la configuration du service, Supabase peut être utilisé pour la persistance des données ; des prestataires distincts peuvent intervenir pour les e-mails, SMS ou paiements. Leurs services et lieux de traitement dépendent de la configuration effective. Aucune donnée personnelle n’est vendue." },
        { heading: '4. Durée de conservation', body: 'Les données sont conservées pendant l’utilisation du service et selon les besoins de sauvegarde, de sécurité et les obligations légales applicables. Contactez-nous pour connaître les modalités d’export ou de suppression et les délais applicables à votre demande.' },
        { heading: '5. Vos droits', body: 'Vous pouvez demander l’accès, la rectification, l’export ou la suppression des données de votre établissement en écrivant à {contactEmail}. Chaque e-mail de newsletter contient un lien de désabonnement immédiat.' },
        { heading: '6. Sécurité', body: 'Les échanges avec l’application sont chiffrés en transit lorsque l’adresse HTTPS est utilisée. Les mots de passe sont hachés avec scrypt, les sessions sont signées (HMAC) et les accès aux modules sont contrôlés par rôle. Les sauvegardes et leur durée de conservation dépendent du fournisseur d’hébergement et de la configuration active.' },
        { heading: '7. Mesure d’audience agrégée', body: 'Pour ce compteur, School Net Academy enregistre uniquement des totaux d’ouvertures des pages publiques de présentation, de l’annuaire et de la page d’inscription, regroupés en UTC par jour, semaine et mois. Les pages de connexion ou de récupération de compte, d’invitation, d’activation, de vérification et de paiement, ainsi que les autres parcours et espaces connectés, sont exclus. Les visites effectuées depuis un compte de l’équipe plateforme connecté sont ignorées. Les statistiques ne conservent ni URL ou contenu consulté, ni identité de compte, ni cookie de suivi, ni adresse IP ; elles ne dédupliquent pas les ouvertures et n’estiment pas les visiteurs uniques.' },
      ],
    },
  },
  banner: {
    enabled: false,
    text: 'Rentrée 2026 : la carte scolaire NFC est incluse dans toutes les offres.',
    link: '/inscription',
    linkLabel: 'En profiter',
  },
};

const SECTIONS = Object.keys(DEFAULT_CONTENT);

/** Textes par défaut d'anciennes versions, encore enregistrés dans site_content. */
const LEGACY_PRICING_SUBTITLES = Object.freeze([
  "Les tarifs Essentiel et Pro sont affichés en FCFA et adaptés à votre pays. L’offre Université se souscrit sur demande.",
]);
const SOCIAL_KEYS = ['facebook', 'instagram', 'linkedin', 'youtube', 'tiktok', 'x', 'whatsapp', 'telegram'];

function contentUrlKey(value) {
  const source = String(value ?? '').trim();
  if (!source) return '';
  try {
    const url = new URL(source, 'https://school-net.invalid');
    url.hash = '';
    const path = url.pathname.length > 1 ? url.pathname.replace(/\/+$/, '') : url.pathname;
    return url.origin === 'https://school-net.invalid'
      ? `${path}${url.search}`
      : `${url.protocol}//${url.host}${path}${url.search}`;
  } catch { return source; }
}

function uniqueIllustrations(value) {
  if (!Array.isArray(value)) return value;
  const normalized = value.map((item) => item?.src === '/images/campus-community.jpg'
    ? { ...item, src: '/images/campus-community.webp' } : item);
  const seen = new Set();
  return normalized.filter((item) => {
    const key = contentUrlKey(item?.src);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function uniqueSocialLinks(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  const seen = new Set();
  const social = { ...value };
  for (const key of SOCIAL_KEYS) {
    const url = String(social[key] ?? '').trim();
    if (!url) continue;
    const normalized = contentUrlKey(url);
    if (seen.has(normalized)) social[key] = '';
    else seen.add(normalized);
  }
  return social;
}

function uniqueSectionValue(section, value) {
  if (section === 'illustrations') return uniqueIllustrations(value);
  if (section === 'social') return uniqueSocialLinks(value);
  return value;
}

/** Contenu effectif = valeurs par défaut écrasées par ce qui a été enregistré. */
export function readContent() {
  const rows = all(`SELECT key, value, updated_at AS updatedAt FROM site_content WHERE key IN (${SECTIONS.map(() => '?').join(',')})`, ...SECTIONS);
  const stored = {};
  let updatedAt = null;
  rows.forEach((row) => {
    if (!SECTIONS.includes(row.key)) return;
    try { stored[row.key] = JSON.parse(row.value); } catch { /* ligne ignorée */ }
    if (!updatedAt || row.updatedAt > updatedAt) updatedAt = row.updatedAt;
  });
  const content = { ...DEFAULT_CONTENT };
  SECTIONS.forEach((section) => {
    if (stored[section] !== undefined) content[section] = stored[section];
  });
  const legal = content.legal && typeof content.legal === 'object' ? content.legal : DEFAULT_CONTENT.legal;
  const privacy = legal.privacy && typeof legal.privacy === 'object' ? legal.privacy : DEFAULT_CONTENT.legal.privacy;
  const privacySections = Array.isArray(privacy.sections) && privacy.sections.length
    ? privacy.sections : DEFAULT_CONTENT.legal.privacy.sections;
  const audienceDisclosure = DEFAULT_CONTENT.legal.privacy.sections.find(
    (section) => section.heading === '7. Mesure d’audience agrégée',
  );
  const privacySectionsWithoutDisclosure = privacySections
    .filter((section) => section?.heading !== audienceDisclosure.heading);
  content.legal = {
    ...DEFAULT_CONTENT.legal,
    ...legal,
    privacy: {
      ...DEFAULT_CONTENT.legal.privacy,
      ...privacy,
      sections: [...privacySectionsWithoutDisclosure, { ...audienceDisclosure }],
    },
  };
  // Ancien sous-titre des tarifs (il ne citait que Essentiel et Pro) : remplacé à la lecture.
  if (content.pricing && typeof content.pricing === 'object'
    && LEGACY_PRICING_SUBTITLES.includes(String(content.pricing.subtitle ?? '').trim())) {
    content.pricing = { ...content.pricing, subtitle: DEFAULT_CONTENT.pricing.subtitle };
  }
  content.illustrations = uniqueIllustrations(content.illustrations);
  content.social = uniqueSocialLinks(content.social);
  return { content, updatedAt, sections: SECTIONS };
}

/** Enregistre une section (validée en amont par la route). */
export function writeSection(section, value, userId) {
  if (!SECTIONS.includes(section)) throw new Error(`Section inconnue : ${section}`);
  const ts = now();
  const cleanValue = uniqueSectionValue(section, value);
  const existing = get('SELECT key FROM site_content WHERE key = ?', section);
  if (existing) {
    run('UPDATE site_content SET value = ?, updated_at = ?, updated_by = ? WHERE key = ?',
      JSON.stringify(cleanValue), ts, userId ?? null, section);
  } else {
    run('INSERT INTO site_content (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)',
      section, JSON.stringify(cleanValue), ts, userId ?? null);
  }
  return { section, updatedAt: ts };
}

/** Réinitialise une section aux valeurs par défaut. */
export function resetSection(section) {
  run('DELETE FROM site_content WHERE key = ?', section);
  return { ...DEFAULT_CONTENT }[section];
}
