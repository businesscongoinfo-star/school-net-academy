/**
 * Contenu du site public (CMS léger).
 *
 * Les textes affichés sur la page d'accueil (héros, chiffres, tarifs, contact,
 * bandeau d'annonce) sont modifiables par la super administration sans
 * redéploiement. Les valeurs par défaut ci-dessous servent de socle : un champ
 * non modifié reste affiché tel quel.
 */
import { all, get, run, now } from './db.js';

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
  branding: { logoUrl: '' },
  social: { facebook: '', instagram: '', linkedin: '', youtube: '', tiktok: '', x: '' },
  partners: [],
  illustrations: [
    { src: '/images/ecoliers-classe.jpg', alt: 'Écoliers en uniforme étudiant ensemble en classe' },
    { src: '/images/ecoliers-campus.jpg', alt: 'Écoliers en uniforme dans une cour d’école africaine' },
    { src: '/images/campus-community.webp', alt: 'Des étudiants échangent autour d’un ordinateur dans une bibliothèque' },
  ],
  pricing: {
    title: 'Un essai de 7 jours, puis une offre à votre mesure.',
    subtitle: "Prix affichés en FCFA et convertis automatiquement dans la devise de votre pays à l'inscription.",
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
        id: 'universite', name: 'Université', tagline: 'Campus & LMD', price: 120000, period: 'an', popular: false,
        features: ['Tout Pro', 'Multi-campus illimité', 'Pointage NFC multi-portails', 'Support prioritaire', 'Utilisateurs illimités'],
      },
    ],
  },
  contact: {
    title: 'Prêt à ouvrir votre espace ?',
    text: "Créez votre établissement en 3 minutes — 7 jours d'essai gratuit, sans carte bancaire. "
      + 'Trois profils de démonstration restent disponibles pour explorer immédiatement.',
    email: 'businesscongo.inf@gmail.com',
    phone: '+242 06 580 82 65',
    hours: 'Le secrétariat répond du lundi au vendredi, de 7h30 à 16h00.',
    address: 'Brazzaville, République du Congo',
  },
  // Coordonnées opérationnelles affichées dans les espaces connectés. Elles
  // sont séparées du contact commercial du site public.
  secretariat: {
    phone: '+242 06 512 44 18',
    email: 'businesscongo.inf@gmail.com',
    hours: 'lundi au vendredi, 7h30 – 16h00.',
  },
  banner: {
    enabled: false,
    text: 'Rentrée 2026 : la carte scolaire NFC est incluse dans toutes les offres.',
    link: '/inscription',
    linkLabel: 'En profiter',
  },
};

const SECTIONS = Object.keys(DEFAULT_CONTENT);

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
  return { content, updatedAt, sections: SECTIONS };
}

/** Enregistre une section (validée en amont par la route). */
export function writeSection(section, value, userId) {
  if (!SECTIONS.includes(section)) throw new Error(`Section inconnue : ${section}`);
  const ts = now();
  const existing = get('SELECT key FROM site_content WHERE key = ?', section);
  if (existing) {
    run('UPDATE site_content SET value = ?, updated_at = ?, updated_by = ? WHERE key = ?',
      JSON.stringify(value), ts, userId ?? null, section);
  } else {
    run('INSERT INTO site_content (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)',
      section, JSON.stringify(value), ts, userId ?? null);
  }
  return { section, updatedAt: ts };
}

/** Réinitialise une section aux valeurs par défaut. */
export function resetSection(section) {
  run('DELETE FROM site_content WHERE key = ?', section);
  return { ...DEFAULT_CONTENT }[section];
}
