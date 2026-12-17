/**
 * Contenu éditable du site public.
 *
 * Les valeurs par défaut reprennent exactement ce que la page affichait avant
 * l'arrivée du CMS : si l'API est indisponible, le site reste identique.
 */
import { useQuery } from '@tanstack/react-query';
import { get } from './api';

export type SiteContent = {
  branding: { logoUrl: string };
  social: { facebook: string; instagram: string; linkedin: string; youtube: string; tiktok: string; x: string };
  hero: {
    badge: string; eyebrow: string; titleLine1: string; titleAccent: string; lead: string;
    ctaPrimary: string; ctaSecondary: string; notes: string[];
  };
  stats: { value: string; label: string }[];
  partners: { name: string; description: string; logoUrl: string; website: string }[];
  illustrations: { src: string; alt: string }[];
  pricing: {
    title: string; subtitle: string; note: string;
    plans: { id?: string; name: string; tagline: string; price: number; period?: string; popular?: boolean; features: string[] }[];
  };
  contact: { title: string; text: string; email: string; phone: string; hours: string; address: string };
  secretariat: { phone: string; email: string; hours: string };
  banner: { enabled: boolean; text: string; link: string; linkLabel: string };
};

export const DEFAULT_CONTENT: SiteContent = {
  hero: {
    badge: 'Nouveau',
    eyebrow: 'Écoles, collèges & universités',
    titleLine1: 'Votre école et votre université,',
    titleAccent: 'pilotées depuis un seul endroit.',
    lead: "Bienvenue sur School Net Academy : élèves, étudiants, facultés, filières LMD, emploi du temps, "
      + "bibliothèque, présences, paiements et résultats — pour le primaire, le secondaire et l'enseignement supérieur.",
    ctaPrimary: 'Créer mon compte — 7 jours offerts',
    ctaSecondary: 'Voir les tarifs',
    notes: ['Sans carte bancaire', 'Mobile Money accepté', 'Prêt en 3 minutes'],
  },
  // Aucun chiffre d'usage inventé : uniquement des engagements vérifiables.
  stats: [
    { value: '7 jours', label: "Essai gratuit, sans carte bancaire" },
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
      { id: 'essentiel', name: 'Essentiel', tagline: 'Petite école', price: 15000, period: 'mois', popular: false, features: ['Élèves, classes, présences', 'Paiements & reçus', 'Cartes scolaires QR + NFC', '3 comptes utilisateurs'] },
      { id: 'pro', name: 'Pro', tagline: 'École & université', price: 45000, period: 'mois', popular: true, features: ['Tout Essentiel', 'Facultés, filières, UE & crédits', 'Emploi du temps & bibliothèque', 'SMS aux parents & notifications', '10 comptes utilisateurs'] },
      { id: 'universite', name: 'Université', tagline: 'Campus & LMD', price: 120000, period: 'an', popular: false, features: ['Tout Pro', 'Multi-campus illimité', 'Pointage NFC multi-portails', 'Support prioritaire', 'Utilisateurs illimités'] },
    ],
  },
  contact: {
    title: 'Prêt à ouvrir votre espace ?',
    text: "Créez votre établissement en 3 minutes — 7 jours d'essai gratuit, sans carte bancaire. "
      + 'Vos données réelles sont isolées, sauvegardées et exportables à tout moment.',
    email: 'businesscongo.inf@gmail.com',
    phone: '+242 06 580 82 65',
    hours: 'Le secrétariat répond du lundi au vendredi, de 7h30 à 16h00.',
    address: 'Brazzaville, République du Congo',
  },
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

type ApiResponse = { content?: Partial<SiteContent>; updatedAt?: string | null };

/** Contenu public avec repli immédiat sur les valeurs par défaut. */
export function useSiteContent() {
  return useQuery({
    queryKey: ['site-content'],
    queryFn: () => get<ApiResponse>('/content'),
    staleTime: 5 * 60 * 1000,
  });
}

/** Fusion défensive : toute section manquante reprend les valeurs par défaut. */
export function mergeContent(data?: ApiResponse | null): SiteContent {
  const remote = data?.content ?? {};
  return {
    branding: { ...DEFAULT_CONTENT.branding, ...(remote.branding ?? {}) },
    social: { ...DEFAULT_CONTENT.social, ...(remote.social ?? {}) },
    hero: { ...DEFAULT_CONTENT.hero, ...(remote.hero ?? {}) },
    stats: remote.stats?.length ? remote.stats : DEFAULT_CONTENT.stats,
    partners: Array.isArray(remote.partners) ? remote.partners : DEFAULT_CONTENT.partners,
    illustrations: Array.isArray(remote.illustrations) ? remote.illustrations : DEFAULT_CONTENT.illustrations,
    pricing: {
      ...DEFAULT_CONTENT.pricing,
      ...(remote.pricing ?? {}),
      plans: remote.pricing?.plans?.length ? remote.pricing.plans : DEFAULT_CONTENT.pricing.plans,
    },
    contact: { ...DEFAULT_CONTENT.contact, ...(remote.contact ?? {}) },
    secretariat: { ...DEFAULT_CONTENT.secretariat, ...(remote.secretariat ?? {}) },
    banner: { ...DEFAULT_CONTENT.banner, ...(remote.banner ?? {}) },
  };
}
