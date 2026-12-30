/**
 * Contenu éditable du site public.
 *
 * Les valeurs par défaut reprennent exactement ce que la page affichait avant
 * l'arrivée du CMS : si l'API est indisponible, le site reste identique.
 */
import { useQuery } from '@tanstack/react-query';
import { get } from './api';

export type SiteContent = {
  branding: { logoUrl: string; iconUrl?: string };
  social: { facebook: string; instagram: string; linkedin: string; youtube: string; tiktok: string; x: string; whatsapp: string; telegram: string };
  video: { enabled: boolean; url: string; posterUrl: string; subtitlesUrl: string; watchUrl: string };
  hero: {
    badge: string; eyebrow: string; titleLine1: string; titleAccent: string; lead: string;
    ctaPrimary: string; ctaSecondary: string; notes: string[];
  };
  stats: { value: string; label: string }[];
  partners: { name: string; description: string; logoUrl: string; website: string }[];
  illustrations: { src: string; alt: string }[];
  pricing: {
    showPublicPrices?: boolean;
    title: string; subtitle: string; note: string;
    plans: { id?: string; name: string; tagline: string; price?: number; period?: string; manualOnly?: boolean; popular?: boolean; features: string[] }[];
  };
  contact: { title: string; text: string; email: string; phone: string; hours: string; address: string };
  secretariat: { phone: string; email: string; hours: string };
  legal: {
    updatedAt: string; contactEmail: string; contactTitle: string; contactText: string;
    terms: { intro: string; sections: { heading: string; body: string }[] };
    privacy: { intro: string; sections: { heading: string; body: string }[] };
  };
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
  branding: { logoUrl: '', iconUrl: '' },
  social: { facebook: '', instagram: '', linkedin: '', youtube: '', tiktok: '', x: '', whatsapp: '', telegram: '' },
  video: {
    enabled: true,
    url: '/videos/school-net-academy-presentation.mp4',
    posterUrl: '/videos/school-net-academy-presentation-poster.jpg',
    subtitlesUrl: '/videos/school-net-academy-presentation-fr.vtt',
    watchUrl: '',
  },
  partners: [],
  illustrations: [
    { src: '/images/campus-3d.webp', alt: 'Illustration 3D : campus connecté avec tableaux de bord de présences, résultats, carte scolaire et paiements' },
    { src: '/images/campus-3d-teacher.webp', alt: 'Illustration 3D : enseignant faisant l’appel sur tablette, avec présences, notes et emploi du temps' },
    { src: '/images/campus-3d-family.webp', alt: 'Illustration 3D : un parent et son enfant consultent bulletin, reçu de paiement et carte scolaire sur mobile' },
    { src: '/images/campus-3d-univ.webp', alt: 'Illustration 3D : remise de diplôme universitaire avec progression des crédits LMD et facultés' },
    { src: '/images/ecoliers-classe.jpg', alt: 'Écoliers en uniforme étudiant ensemble en classe' },
    { src: '/images/ecoliers-campus.jpg', alt: 'Écoliers en uniforme dans une cour d’école africaine' },
    { src: '/images/campus-community.webp', alt: 'Des étudiants échangent autour d’un ordinateur dans une bibliothèque' },
  ],
  pricing: {
    showPublicPrices: false,
    title: 'Un essai de 7 jours, puis une offre à votre mesure.',
    subtitle: "Choisissez l’offre adaptée à votre établissement. Les tarifs, le règlement et les moyens de paiement sont présentés dans votre espace après inscription.",
    note: 'Tarifs et règlement disponibles dans l’espace de votre établissement.',
    plans: [
      { id: 'essentiel', name: 'Essentiel', tagline: 'Petite école', price: 15000, period: 'mois', popular: false, features: ['Élèves, classes, présences', 'Paiements & reçus', 'Cartes scolaires QR + NFC', '3 comptes utilisateurs'] },
      { id: 'pro', name: 'Pro', tagline: 'École & université', price: 45000, period: 'mois', popular: true, features: ['Tout Essentiel', 'Facultés, filières, UE & crédits', 'Emploi du temps & bibliothèque', 'SMS aux parents & notifications', '10 comptes utilisateurs'] },
      { id: 'universite', name: 'Université', tagline: 'Campus & LMD', period: 'an', manualOnly: true, popular: false, features: ['Tout Pro', 'Multi-campus illimité', 'Pointage NFC multi-portails', 'Support prioritaire', 'Utilisateurs illimités'] },
    ],
  },
  contact: {
    title: 'Prêt à ouvrir votre espace ?',
    text: "Créez votre établissement en 3 minutes — 7 jours d'essai gratuit, sans carte bancaire. "
      + 'Vos données réelles sont isolées, sauvegardées et exportables à tout moment.',
    email: '',
    phone: '+242 06 580 82 65',
    hours: 'Le secrétariat répond du lundi au vendredi, de 7h30 à 16h00.',
    address: 'Brazzaville, République du Congo',
  },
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

type ApiResponse = { content?: Partial<SiteContent>; updatedAt?: string | null };

/** Contenu public avec repli immédiat sur les valeurs par défaut. */
export function useSiteContent() {
  return useQuery({
    queryKey: ['site-content'],
    queryFn: () => get<ApiResponse>('/content'),
    staleTime: 30 * 1000,
  });
}

/** Fusion défensive : toute section manquante reprend les valeurs par défaut. */
function contentUrlKey(value: unknown): string {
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

function uniqueIllustrations(items: SiteContent['illustrations']): SiteContent['illustrations'] {
  const normalized = items.map((item) => item?.src === '/images/campus-community.jpg'
    ? { ...item, src: '/images/campus-community.webp' } : item);
  const seen = new Set<string>();
  return normalized.filter((item) => {
    const key = contentUrlKey(item?.src);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function uniqueSocialLinks(value: SiteContent['social']): SiteContent['social'] {
  const seen = new Set<string>();
  const social = { ...value };
  for (const key of Object.keys(social) as (keyof SiteContent['social'])[]) {
    const url = social[key].trim();
    if (!url) continue;
    const normalized = contentUrlKey(url);
    if (seen.has(normalized)) social[key] = '';
    else seen.add(normalized);
  }
  return social;
}

export function contactHref(contact: Pick<SiteContent['contact'], 'email' | 'phone'>, subject?: string): string | null {
  const email = String(contact.email ?? '').trim();
  if (email) return `mailto:${email}${subject ? `?subject=${encodeURIComponent(subject)}` : ''}`;
  const phone = String(contact.phone ?? '').trim().replace(/[^0-9+]/g, '');
  return phone ? `tel:${phone}` : null;
}

export function mergeContent(data?: ApiResponse | null): SiteContent {
  const remote = data?.content ?? {};
  return {
    branding: { ...DEFAULT_CONTENT.branding, ...(remote.branding ?? {}) },
    social: uniqueSocialLinks({ ...DEFAULT_CONTENT.social, ...(remote.social ?? {}) }),
    video: { ...DEFAULT_CONTENT.video, ...(remote.video ?? {}) },
    hero: { ...DEFAULT_CONTENT.hero, ...(remote.hero ?? {}) },
    stats: remote.stats?.length ? remote.stats : DEFAULT_CONTENT.stats,
    partners: Array.isArray(remote.partners) ? remote.partners : DEFAULT_CONTENT.partners,
    illustrations: uniqueIllustrations(Array.isArray(remote.illustrations) ? remote.illustrations : DEFAULT_CONTENT.illustrations),
    pricing: {
      ...DEFAULT_CONTENT.pricing,
      ...(remote.pricing ?? {}),
      plans: remote.pricing?.plans?.length ? remote.pricing.plans : DEFAULT_CONTENT.pricing.plans,
    },
    contact: { ...DEFAULT_CONTENT.contact, ...(remote.contact ?? {}) },
    secretariat: { ...DEFAULT_CONTENT.secretariat, ...(remote.secretariat ?? {}) },
    legal: {
      ...DEFAULT_CONTENT.legal,
      ...(remote.legal ?? {}),
      terms: {
        ...DEFAULT_CONTENT.legal.terms,
        ...(remote.legal?.terms ?? {}),
        sections: Array.isArray(remote.legal?.terms?.sections)
          ? remote.legal.terms.sections : DEFAULT_CONTENT.legal.terms.sections,
      },
      privacy: {
        ...DEFAULT_CONTENT.legal.privacy,
        ...(remote.legal?.privacy ?? {}),
        sections: Array.isArray(remote.legal?.privacy?.sections)
          ? remote.legal.privacy.sections : DEFAULT_CONTENT.legal.privacy.sections,
      },
    },
    banner: { ...DEFAULT_CONTENT.banner, ...(remote.banner ?? {}) },
  };
}
