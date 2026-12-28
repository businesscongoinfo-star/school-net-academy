import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { get } from '../lib/api';
import {
  ArrowRight, BarChart3, BookOpen, CalendarCheck, ChevronLeft, ChevronRight, ClipboardList,
  GraduationCap, Megaphone, ShieldCheck, Users, Wallet, Award, ArrowUpRight, Check, CalendarDays,
  Bell, CreditCard, Globe2, MessageSquare, Nfc, QrCode, ScanLine, Sparkles, Building2,
  UserCog, Smartphone, Send, Star, Rocket, Wrench, Play, Pause, PlayCircle, Receipt, Landmark, School, Search, Menu, X, Download,
} from 'lucide-react';
import { Logo } from '../components/logo';
import { NewsletterForm } from '../components/newsletter-form';
import { TestimonialsSection } from '../components/testimonials';
import { AiChat } from '../components/ai-chat';
import { ScrollJump } from '../components/scroll-jump';
import { COUNTRIES, formatCurrency } from '../lib/countries';
import { contactHref, DEFAULT_CONTENT, mergeContent, useSiteContent } from '../lib/content';
import { PUBLIC_COPY, type PublicLanguage } from '../lib/public-languages';
import { translatePublicCms } from '../lib/public-cms-translations';
import { useLanguage, translate } from '../lib/language';
import { LanguageSelector } from '../components/language-selector';
import { StaticText } from '../components/static-text';

type PublicCatalogPlan = {
  id: string;
  name: string;
  tagline: string;
  popular: boolean;
  features: string[];
  priceFcfa?: number;
  period?: 'mois' | 'an';
  seats?: number;
  trialDays?: number;
};


const NAV = [
  { label: 'Écoles & universités', href: '/ecoles', translationIndex: 1 },
  // Hors traduction de la barre : libellé français repris tel quel.
  { label: 'Examens nationaux', href: '/examens', translationIndex: -1 },
  { label: 'Fonctionnalités', href: '#fonctionnalites', translationIndex: 2 },
  { label: 'Modules', href: '#modules', translationIndex: 3 },
  { label: 'Tarifs', href: '#tarifs', translationIndex: 6 },
  { label: 'Contact', href: '#contact', translationIndex: 8 },
];

type VideoCopy = {
  watch: string;
  eyebrow: string;
  title: string;
  lead: string;
  duration: string;
  audio: string;
  features: string[];
  note: string;
  createAccount: string;
  seeModules: string;
  fallback: string;
  openVideo: string;
};

type PublicEducationNews = {
  id: string; title: string; excerpt: string; body: string; publishedAt: string;
  sourceLinks: { country: string; ministry: string; region: string; title: string; url: string; publishedAt: string }[];
};

const VIDEO_COPY: Record<PublicLanguage, VideoCopy> = {
  fr: {
    watch: 'Voir la vidéo', eyebrow: 'Présentation vidéo',
    title: 'Une plateforme complète, expliquée en vidéo.',
    lead: 'Découvrez les avantages de School Net Academy pour la direction, les équipes pédagogiques, les élèves et les familles.',
    duration: 'Présentation complète · environ 7 minutes', audio: 'Voix et sous-titres en français',
    features: ['Admissions & dossiers', 'Élèves, classes & équipe', 'Présences & cartes scolaires', 'Résultats & cours en ligne', 'Familles & communication', 'Paiements & pilotage', 'Facultés, filières & LMD'],
    note: 'Les modules, paiements et notifications disponibles dépendent de l’offre, du rôle et de la configuration de l’établissement.',
    createAccount: 'Créer mon espace', seeModules: 'Découvrir les modules',
    fallback: 'Votre navigateur ne peut pas lire cette vidéo.', openVideo: 'Ouvrir ou télécharger la vidéo',
  },
  en: {
    watch: 'Watch the video', eyebrow: 'Video overview',
    title: 'A complete platform, explained in one video.',
    lead: 'Explore the benefits of School Net Academy for administrators, teaching teams, students and families.',
    duration: 'Full overview · about 7 minutes', audio: 'French audio and captions',
    features: ['Admissions & records', 'Students, classes & staff', 'Attendance & student cards', 'Results & online courses', 'Families & communication', 'Payments & reporting', 'Faculties, programmes & LMD'],
    note: 'Available modules, payments and notifications depend on the institution’s plan, role and configuration.',
    createAccount: 'Create your space', seeModules: 'Explore the modules',
    fallback: 'Your browser cannot play this video.', openVideo: 'Open or download the video',
  },
  sw: {
    watch: 'Tazama video', eyebrow: 'Utangulizi wa video',
    title: 'Jukwaa kamili, limeelezwa kwenye video moja.',
    lead: 'Gundua faida za School Net Academy kwa wasimamizi, walimu, wanafunzi na familia.',
    duration: 'Utangulizi kamili · takriban dakika 7', audio: 'Sauti na manukuu kwa Kifaransa',
    features: ['Udahili na faili', 'Wanafunzi, madarasa na timu', 'Mahudhurio na kadi', 'Matokeo na masomo mtandaoni', 'Familia na mawasiliano', 'Malipo na ripoti', 'Vitivo, programu na LMD'],
    note: 'Moduli, malipo na arifa zinazopatikana hutegemea kifurushi, jukumu na mipangilio ya taasisi.',
    createAccount: 'Fungua nafasi yako', seeModules: 'Gundua moduli',
    fallback: 'Kivinjari chako hakiwezi kucheza video hii.', openVideo: 'Fungua au pakua video',
  },
  ar: {
    watch: 'شاهد الفيديو', eyebrow: 'عرض بالفيديو',
    title: 'منصة متكاملة، شرحها في فيديو واحد.',
    lead: 'اكتشف مزايا School Net Academy للإدارة والفرق التعليمية والطلاب والعائلات.',
    duration: 'عرض كامل · نحو ٧ دقائق', audio: 'الصوت والترجمة بالفرنسية',
    features: ['القبول والملفات', 'الطلاب والفصول والفريق', 'الحضور والبطاقات المدرسية', 'النتائج والدروس عبر الإنترنت', 'العائلات والتواصل', 'المدفوعات والتقارير', 'الكليات والبرامج ونظام LMD'],
    note: 'تعتمد الوحدات والمدفوعات والإشعارات المتاحة على الباقة والدور وإعدادات المؤسسة.',
    createAccount: 'أنشئ مساحتك', seeModules: 'اكتشف الوحدات',
    fallback: 'يتعذر على متصفحك تشغيل هذا الفيديو.', openVideo: 'افتح الفيديو أو نزّله',
  },
  pt: {
    watch: 'Ver o vídeo', eyebrow: 'Apresentação em vídeo',
    title: 'Uma plataforma completa, explicada num vídeo.',
    lead: 'Descubra as vantagens da School Net Academy para a direção, as equipas pedagógicas, os alunos e as famílias.',
    duration: 'Apresentação completa · cerca de 7 minutos', audio: 'Áudio e legendas em francês',
    features: ['Admissões e processos', 'Alunos, turmas e equipa', 'Presenças e cartões escolares', 'Resultados e cursos online', 'Famílias e comunicação', 'Pagamentos e relatórios', 'Faculdades, cursos e LMD'],
    note: 'Os módulos, pagamentos e notificações disponíveis dependem do plano, do perfil e da configuração da instituição.',
    createAccount: 'Criar o meu espaço', seeModules: 'Descobrir os módulos',
    fallback: 'O seu navegador não consegue reproduzir este vídeo.', openVideo: 'Abrir ou descarregar o vídeo',
  },
};

// Couverture géographique annoncée par Monerails : elle ne vaut pas activation
// de l'encaissement pour chaque établissement ou chaque opérateur.
const PAYMENT_COUNTRIES: [string, string][] = [
  ['CG', 'Congo-Brazzaville'], ['CD', 'RD Congo'], ['CM', 'Cameroun'], ['GA', 'Gabon'], ['TD', 'Tchad'], ['CF', 'République centrafricaine'],
  ['CI', 'Côte d’Ivoire'], ['SN', 'Sénégal'], ['BJ', 'Bénin'], ['TG', 'Togo'], ['BF', 'Burkina Faso'], ['GH', 'Ghana'], ['NG', 'Nigeria'],
  ['GN', 'Guinée'], ['GW', 'Guinée-Bissau'], ['GM', 'Gambie'], ['ML', 'Mali'], ['NE', 'Niger'], ['KE', 'Kenya'], ['UG', 'Ouganda'], ['TZ', 'Tanzanie'], ['RW', 'Rwanda'],
];
const PAYMENT_NETWORKS = ['MTN MoMo', 'Airtel Money', 'Orange Money', 'Wave', 'M-Pesa'];

// Guide PDF et sous-titres de la vidéo, par langue. Les fichiers suivent le même nommage :
// guide-school-net-academy{-en,-sw,-ar,-pt}.pdf et school-net-academy-presentation-{lang}.vtt.
const GUIDE_FILES: Record<PublicLanguage, string> = {
  fr: 'guide-school-net-academy.pdf', en: 'guide-school-net-academy-en.pdf', sw: 'guide-school-net-academy-sw.pdf',
  ar: 'guide-school-net-academy-ar.pdf', pt: 'guide-school-net-academy-pt.pdf',
};
const GUIDE_LABELS: Record<PublicLanguage, string> = { fr: 'PDF · FR', en: 'PDF · EN', sw: 'PDF · SW', ar: 'PDF · AR', pt: 'PDF · PT' };
const SUBTITLE_LABELS: Record<PublicLanguage, string> = { fr: 'Français', en: 'English', sw: 'Kiswahili', ar: 'العربية', pt: 'Português' };
const DEFAULT_SUBTITLES_SUFFIX = '-fr.vtt';

const BENEFITS = [
  { icon: Users, title: 'Une fiche élève pour tout le parcours', text: 'La même fiche sert à l’inscription, aux présences, aux notes, aux paiements et aux cartes.' },
  { icon: Bell, title: 'Familles informées', text: 'Inscriptions, paiements et absences peuvent déclencher une notification dans l’application et, si activé, un SMS.' },
  { icon: Receipt, title: 'Finances lisibles', text: 'Frais par classe, échéanciers, paiements partiels, reçus numérotés et caisse journalière.' },
  { icon: School, title: 'Une seule plateforme école et université', text: 'Classes, facultés, filières et unités d’enseignement dans le même espace, avec des accès adaptés à chaque rôle.' },
  { icon: ShieldCheck, title: 'Données protégées', text: 'Sauvegardes régulières, journal d’audit horodaté et export de vos données à tout moment.' },
  { icon: Globe2, title: 'Pensée pour l’Afrique', text: 'Tarifs en FCFA, moyens de paiement mobiles selon votre pays et application installable sur mobile.' },
];

const FEATURES = [
  {
    icon: ClipboardList,
    title: 'Inscriptions sans papier',
    text: "Recevez les demandes, suivez chaque dossier et convertissez un candidat accepté en élève inscrit en un clic.",
  },
  {
    icon: Wallet,
    title: 'Scolarité et paiements',
    text: 'Encaissez par Mobile Money, espèces, chèque ou virement. Repérez les impayés et relancez les familles à temps.',
  },
  {
    icon: Award,
    title: 'Résultats et bulletins',
    text: 'Saisissez les notes par trimestre, calculez les moyennes pondérées et identifiez les élèves à accompagner.',
  },
  {
    icon: GraduationCap,
    title: 'Université & LMD',
    text: "Facultés, filières Licence/Master, unités d'enseignement, crédits, amphis et soutenances — dans le même espace que l'école.",
  },
  {
    icon: CalendarDays,
    title: 'Emploi du temps & présences',
    text: 'Planning hebdomadaire par classe ou amphithéâtre, puis pointage des présences, retards et absences en quelques clics.',
  },
  {
    icon: BookOpen,
    title: 'Cours en ligne',
    text: 'Publiez vos supports, exercices et quiz. Les élèves retrouvent leurs cours depuis leur espace personnel.',
  },
  {
    icon: Megaphone,
    title: 'Communication ciblée',
    text: "Annonces pour les parents, les enseignants ou les élèves — chaque message atteint le bon public.",
  },
  {
    icon: ShieldCheck,
    title: 'Rôles et confidentialité',
    text: "Direction, enseignants et parents disposent chacun d'un accès adapté. Un parent ne voit que ses enfants.",
  },
];

const MODULES = [
  { name: 'Élèves & dossiers', text: 'Identité, tuteur, classe, historique de paiement et moyennes réunis sur une fiche unique.' },
  { name: 'Classes & enseignants', text: 'Effectifs, salles, professeurs titulaires et matières, avec taux de remplissage en temps réel.' },
  { name: 'Paiements', text: 'Suivi des échéances, encaissements et statuts (payé, en attente, en retard, remboursé).' },
  { name: 'Paiements avancés', text: 'Plans de frais, échéanciers, paiements partiels, reçus numérotés, relances, caisse et Mobile Money.' },
  { name: 'Journal d’audit', text: 'Chaque action sensible est horodatée avec son auteur, son adresse IP et les valeurs avant/après.' },
  { name: 'Résultats', text: 'Notes par matière et par trimestre, moyennes pondérées et appréciations.' },
  { name: 'Cours en ligne', text: 'Catalogue de cours publiés ou en brouillon, nombre de leçons et d’apprenants.' },
  { name: 'Annonces', text: 'Messages publiés ou en brouillon, filtrés selon le profil connecté.' },
  { name: 'Facultés & filières', text: 'Doyens, bâtiments, diplômes (Licence, Master, Doctorat, BTS) et frais annuels.' },
  { name: "Unités d'enseignement", text: 'Maquette LMD : codes, semestres, crédits, volumes horaires et enseignants affectés.' },
  { name: 'Emploi du temps', text: 'Séances par jour, salle, enseignant et type (Cours, TD, TP, Examen, Soutenance).' },
  { name: 'Bibliothèque', text: 'Catalogue, exemplaires disponibles, prêts, retours et retards de restitution.' },
  { name: 'Présences', text: 'Pointage par classe ou filière, séance par séance, avec taux de présence du jour.' },
  { name: 'Cartes scolaires', text: 'Carte à QR code, code-barres et badge NFC émise automatiquement à l’inscription.' },
  { name: 'Rapports & analyses', text: 'Indicateurs de pilotage, performance par classe et score de risque de décrochage par élève.' },
  { name: 'Import & sauvegarde', text: 'Import CSV de vos élèves, export Excel et sauvegarde complète de vos données à tout moment.' },
];

/**
 * Tableau comparatif des offres publiées : places, essai, prix (si affiché) et chaque avantage.
 * Un avantage est coché quand l'offre le comprend ; les offres « manuelles » n'entrent pas au catalogue public.
 */
function PlanComparisonTable({ plans, showPrices, t }: {
  plans: PublicCatalogPlan[];
  showPrices: boolean;
  t: (text: string, values?: Readonly<Record<string, string | number>>) => string;
}) {
  if (plans.length < 2) return null;
  const features = Array.from(new Set(plans.flatMap((plan) => plan.features ?? [])));
  return (
    <div className="lp-compare-wrap">
      <table className="lp-compare">
        <caption className="sr-only">{t('Comparatif des offres')}</caption>
        <thead>
          <tr>
            <th scope="col">{t('Ce qui est inclus')}</th>
            {plans.map((plan, index) => (
              <th scope="col" key={plan.id ?? `${plan.name}-${index}`} className={plan.popular ? 'popular' : undefined}>
                {plan.name}
                {plan.popular && <span className="lp-compare-flag">{t('Le plus choisi')}</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">{t('Places')}</th>
            {plans.map((plan, index) => <td key={plan.id ?? index}>{typeof plan.seats === 'number' ? plan.seats : '—'}</td>)}
          </tr>
          <tr>
            <th scope="row">{t('Essai gratuit')}</th>
            {plans.map((plan, index) => <td key={plan.id ?? index}>{plan.trialDays ? `${plan.trialDays} ${t('jours')}` : '—'}</td>)}
          </tr>
          {showPrices && (
            <tr>
              <th scope="row">{t('Tarif')}</th>
              {plans.map((plan, index) => (
                <td key={plan.id ?? index}>
                  {typeof plan.priceFcfa === 'number'
                    ? `${formatCurrency(plan.priceFcfa, 'XAF')} ${plan.period === 'an' ? t('par an') : t('par mois')}`
                    : '—'}
                </td>
              ))}
            </tr>
          )}
          {features.map((feature) => (
            <tr key={feature}>
              <th scope="row">{t(feature)}</th>
              {plans.map((plan, index) => (
                <td key={plan.id ?? index}>
                  {(plan.features ?? []).includes(feature)
                    ? <Check size={15} aria-label={t('Inclus')} />
                    : <span aria-label={t('Non inclus')}>—</span>}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Landing() {
  const [menuOpen, setMenuOpen] = useState(false);
  const language = useLanguage();
  const t = (text: string, values?: Readonly<Record<string, string | number>>) => translate(language, text, values);
  const translation = language === 'fr' ? null : PUBLIC_COPY[language];
  const videoCopy = VIDEO_COPY[language];
  const direction = language === 'ar' ? 'rtl' : 'ltr';
  let regionNames: Intl.DisplayNames | null = null;
  try { regionNames = new Intl.DisplayNames([language], { type: 'region' }); } catch { /* anciennes versions de navigateur */ }
  // Les traductions s'appliquent seulement aux valeurs par défaut ou aux
  // textes publics vérifiés ; tout autre contenu du CMS reste inchangé.
  const defaultText = (value: string, original?: string) => value === original ? t(value) : translatePublicCms(value, language);
  const heroText = (value: string, original: string, translated: string) =>
    translation && value.trim() === original.trim() ? translated : translatePublicCms(value, language);
  const site = useSiteContent();
  const educationNews = useQuery({
    queryKey: ['public', 'education-news'],
    queryFn: () => get<{ items: PublicEducationNews[] }>('/platform/news/public'),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const content = mergeContent(site.data);
  // Sous-titres dans la langue affichée. Une URL personnalisée du CMS (sans suffixe -fr.vtt)
  // n'est affichée que pour le français, pour ne pas étiqueter du texte dans la mauvaise langue.
  const configuredSubtitles = content.video.subtitlesUrl;
  const subtitlesUrl = !configuredSubtitles ? null
    : configuredSubtitles.endsWith(DEFAULT_SUBTITLES_SUFFIX)
      ? configuredSubtitles.slice(0, -DEFAULT_SUBTITLES_SUFFIX.length) + `-${language}.vtt`
      : language === 'fr' ? configuredSubtitles : null;
  const universityContactHref = contactHref(content.contact, 'Ouverture de compte universitaire — School Net Academy');
  const publicContactHref = contactHref(content.contact);
  // Offres publiées : le catalogue public inclut les offres créées par la super-administration
  // et applique les textes et prix saisis dans Contenu > Tarifs. Repli sur le contenu si indisponible.
  const publicCatalog = useQuery({
    queryKey: ['public', 'plan-catalog'],
    queryFn: () => get<{ plans: PublicCatalogPlan[] }>('/platform/catalog'),
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const fallbackPlans: PublicCatalogPlan[] = content.pricing.plans
    .filter((plan) => ['essentiel', 'pro'].includes(plan.id ?? ''))
    .map((plan) => ({
      id: plan.id ?? '', name: plan.name, tagline: plan.tagline, popular: Boolean(plan.popular), features: plan.features,
    }));
  const publicPlans: PublicCatalogPlan[] = publicCatalog.data?.plans?.length ? publicCatalog.data.plans : fallbackPlans;
  const heroTitle = heroText(content.hero.titleLine1, DEFAULT_CONTENT.hero.titleLine1, translation?.title ?? content.hero.titleLine1);
  const heroAccent = heroText(content.hero.titleAccent, DEFAULT_CONTENT.hero.titleAccent, translation?.accent ?? content.hero.titleAccent);
  const heroLead = heroText(content.hero.lead, DEFAULT_CONTENT.hero.lead, translation?.lead ?? content.hero.lead);
  const titleTranslated = heroTitle !== content.hero.titleLine1 && heroAccent !== content.hero.titleAccent;
  const slides = content.illustrations;
  const [slideIndex, setSlideIndex] = useState(0);
  const [slidePaused, setSlidePaused] = useState(false);
  const [paymentsPaused, setPaymentsPaused] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const currentSlide = slides.length ? slides[slideIndex % slides.length] : undefined;
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener?.('change', update);
    return () => media.removeEventListener?.('change', update);
  }, []);
  useEffect(() => {
    if (slides.length < 2 || slidePaused || reducedMotion) return;
    const timer = window.setInterval(() => { if (!document.hidden) setSlideIndex((index) => (index + 1) % slides.length); }, 6000);
    return () => window.clearInterval(timer);
  }, [slides.length, slidePaused, reducedMotion]);
  useEffect(() => {
    const root = document.querySelector<HTMLElement>('.lp');
    const motionPreference = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!root || motionPreference.matches || !('IntersectionObserver' in window)) return;
    const targets = Array.from(root.querySelectorAll<HTMLElement>('[data-lp-reveal]'));
    if (!targets.length) return;
    root.classList.add('lp-motion-ready');
    const observer = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add('is-revealed');
        observer.unobserve(entry.target);
      });
    }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
    targets.forEach((target) => observer.observe(target));
    return () => {
      observer.disconnect();
      root.classList.remove('lp-motion-ready');
      targets.forEach((target) => target.classList.remove('is-revealed'));
    };
  }, [reducedMotion]);
  return (
    <div className="lp">
      <a className="lp-skip-link" href="#lp-main">{t('Passer au contenu principal')}</a>
      <header className="lp-nav">
        <Link to="/" className="row gap-10">
          <Logo />
        </Link>
        <nav className="lp-links" lang={language} dir={direction} aria-label={t('Navigation principale')}>
          {NAV.map((item) => (
            item.href.startsWith('/')
              ? <Link key={item.label} to={item.href}>{translation?.nav[item.translationIndex] ?? item.label}</Link>
              : <a key={item.label} href={item.href}>{translation?.nav[item.translationIndex] ?? item.label}</a>
          ))}
        </nav>
        <LanguageSelector className="lp-language" />
        <div className="actions" lang={language} dir={direction}>
          <Link to="/connexion" className="btn btn-ghost">{translation?.signin ?? 'Se connecter'}</Link>
          <Link to="/inscription" className="btn btn-primary">
            {translation?.trial ?? 'Essai gratuit'} <ArrowRight size={15} />
          </Link>
        </div>
        <button className="lp-menu-toggle" type="button" aria-label={menuOpen ? (translation?.menuClose ?? 'Fermer le menu') : (translation?.menuOpen ?? 'Ouvrir le menu')}
          aria-expanded={menuOpen} aria-controls="lp-mobile-menu" onClick={() => setMenuOpen(!menuOpen)}>
          {menuOpen ? <X size={22} /> : <Menu size={22} />}
        </button>
          {menuOpen && <nav id="lp-mobile-menu" className="lp-mobile-menu" lang={language} dir={direction} aria-label={t("Navigation mobile")} onKeyDown={(event) => { if (event.key === 'Escape') setMenuOpen(false); }}>
          {NAV.map((item) => item.href.startsWith('/')
            ? <Link key={item.label} to={item.href} onClick={() => setMenuOpen(false)}>{translation?.nav[item.translationIndex] ?? item.label}</Link>
            : <a key={item.label} href={item.href} onClick={() => setMenuOpen(false)}>{translation?.nav[item.translationIndex] ?? item.label}</a>)}
          <Link to="/connexion" onClick={() => setMenuOpen(false)}>{translation?.signin ?? 'Se connecter'}</Link>
          <Link to="/inscription" className="lp-mobile-cta" onClick={() => setMenuOpen(false)}>{translation?.primary ?? 'Créer mon compte'} <ArrowRight size={16} /></Link>
        </nav>}
      </header>

      <main id="lp-main" tabIndex={-1}>
      {translation && <div className="lp-language-notice" role="status" lang={language} dir={direction}>{translation.notice}</div>}

      {content.banner.enabled && content.banner.text && (
        <div className="lp-banner">
          <span>{defaultText(content.banner.text, DEFAULT_CONTENT.banner.text)}</span>
          {content.banner.link && (
            <Link to={content.banner.link} className="lp-banner-link">
              {content.banner.linkLabel ? defaultText(content.banner.linkLabel, DEFAULT_CONTENT.banner.linkLabel) : t('En savoir plus')} <ArrowRight size={13} />
            </Link>
          )}
        </div>
      )}

      <section className="lp-hero" id="accueil">
        <div className={`lp-hero-inner${currentSlide ? '' : ' lp-hero-inner-no-image'}`}>
          <div>
            <span className="lp-eyebrow" lang={language} dir={direction}>
              {content.hero.badge && <span className="pill">{heroText(content.hero.badge, DEFAULT_CONTENT.hero.badge, translation?.badge ?? content.hero.badge)}</span>}
              {translation && content.hero.eyebrow === `Écoles & universités · ${COUNTRIES.length} pays` ? translation.eyebrow : heroText(content.hero.eyebrow || `Écoles & universités · ${COUNTRIES.length} pays`, DEFAULT_CONTENT.hero.eyebrow, translation?.eyebrow ?? content.hero.eyebrow)}
            </span>
            <h1 lang={titleTranslated ? language : 'fr'} dir={titleTranslated ? direction : 'auto'}>
              {heroTitle}<br />
              <em>{heroAccent}</em>
            </h1>
            <p className="lead" lang={heroLead !== content.hero.lead ? language : 'fr'} dir={heroLead !== content.hero.lead ? direction : 'auto'}>{heroLead}</p>
            <div className="cta">
              <Link to="/inscription" className="btn btn-primary btn-lg">
                <span lang={translation && content.hero.ctaPrimary === DEFAULT_CONTENT.hero.ctaPrimary ? language : 'fr'} dir={direction}>{translation && content.hero.ctaPrimary === DEFAULT_CONTENT.hero.ctaPrimary ? translation.primary : content.hero.ctaPrimary}</span> <ArrowRight size={17} />
              </Link>
              <a href="#tarifs" className="btn btn-lg" lang={translation && content.hero.ctaSecondary === DEFAULT_CONTENT.hero.ctaSecondary ? language : 'fr'} dir={direction}>{translation && content.hero.ctaSecondary === DEFAULT_CONTENT.hero.ctaSecondary ? translation.secondary : content.hero.ctaSecondary}</a>
            </div>
            <div className="lp-hero-tools">
              {content.video.enabled && <a href="#video-presentation" className="lp-video-inline-link"><PlayCircle size={15} /> {videoCopy.watch}</a>}
              <a className="lp-guide-link" href={`/documents/${GUIDE_FILES[language]}`} download lang={language} dir={direction}><Download size={15} /> {t("Télécharger le guide de la plateforme")} <span>{GUIDE_LABELS[language]}</span></a>
            </div>
            <p className="lp-hero-link">
              {t("Vous cherchez une école pour votre enfant ?").replace(' ?', '\u00a0?')}{' '}
              <Link to="/ecoles">{t("Parcourir les établissements")} <ArrowRight size={13} /></Link>
            </p>
            <div className="lp-hero-note">
              {content.hero.notes.map((note, index) => (
                <span key={note} className="row gap-6"><Check size={13} /> {defaultText(note, DEFAULT_CONTENT.hero.notes[index])}</span>
              ))}
            </div>
          </div>

          {currentSlide && <div className={`lp-community-visual${slidePaused ? ' is-motion-paused' : ''}`}>
            <img className="lp-community-image" src={currentSlide.src} alt={defaultText(currentSlide.alt, DEFAULT_CONTENT.illustrations.find((image) => image.src === currentSlide.src)?.alt)} fetchPriority="high" decoding="async" onError={(event) => {
              const image = event.currentTarget;
              if (!image.src.endsWith('/images/campus-community.webp')) return;
              image.src = '/images/ecoliers-campus.jpg';
              image.alt = 'Écoliers en uniforme dans une cour d’école africaine';
            }} />
            {slides.length > 1 && <div className="lp-community-controls" role="group" aria-label={t("Images de la communauté éducative")}>
              <button type="button" aria-label={t("Image précédente")} title={t("Image précédente")} onClick={() => setSlideIndex((slideIndex - 1 + slides.length) % slides.length)}><ChevronLeft size={15} aria-hidden="true" /></button>
              <span aria-live="off">{slideIndex % slides.length + 1} / {slides.length}</span>
              <button type="button" aria-label={t("Image suivante")} title={t("Image suivante")} onClick={() => setSlideIndex((slideIndex + 1) % slides.length)}><ChevronRight size={15} aria-hidden="true" /></button>
              {!reducedMotion && <button type="button" onClick={() => setSlidePaused(!slidePaused)} aria-label={t(slidePaused ? 'Reprendre le défilement des images' : 'Mettre en pause le défilement des images')} title={t(slidePaused ? 'Reprendre le défilement des images' : 'Mettre en pause le défilement des images')}>{slidePaused ? <Play size={13} aria-hidden="true" /> : <Pause size={13} aria-hidden="true" />}</button>}
            </div>}
            <div className="lp-community-badge"><span><GraduationCap size={19} /></span><div><strong>{t("Ensemble pour l’éducation")}</strong><small>{t("Écoles, équipes & familles connectées")}</small></div></div>
          </div>}
        </div>
      </section>

      <section className="lp-stats" dir={direction}>
        {content.stats.map((stat, index) => (
          <div className="lp-stat" key={stat.label}>
            <div className="v">{defaultText(stat.value, DEFAULT_CONTENT.stats[index]?.value)}</div>
            <div className="l">{defaultText(stat.label, DEFAULT_CONTENT.stats[index]?.label)}</div>
          </div>
        ))}
      </section>

      <section className="lp-section" dir={direction} id="avantages" lang={language} data-lp-reveal>
        <div className="lp-section-inner">
          <div className="lp-section-head">
            <div className="lp-eyebrow-sm" lang={language} dir={direction}>{t("Avantages")}</div>
            <h2 lang={language} dir={direction}>{t("Pourquoi choisir School Net Academy")}</h2>
            <p lang={language} dir={direction}>{t("Six raisons de gagner du temps et de mieux suivre chaque élève.")}</p>
          </div>
          <div className="lp-features" dir={direction}>
            {BENEFITS.map((benefit) => (
              <div className="lp-feature" key={benefit.title}>
                <span className="ic"><benefit.icon size={19} /></span>
                <h3 lang={language} dir={direction}>{t(benefit.title)}</h3>
                <p lang={language} dir={direction}>{t(benefit.text)}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="lp-section" dir={direction} id="fonctionnalites" lang={language} data-lp-reveal>
        <div className="lp-section-inner">
          <div className="lp-section-head">
            <div className="lp-eyebrow-sm">{t("Fonctionnalités")}</div>
            <h2 lang={language} dir={direction}>{t("Tout ce dont l'école a besoin, sans tableur ni cahier.")}</h2>
            <p>
              {t("Une plateforme unique pour la direction, le secrétariat, les enseignants et les familles — avec les bons accès pour chacun.")}
            </p>
          </div>
          <div className="lp-features" dir={direction}>
            {FEATURES.map((feature) => (
              <div className="lp-feature" key={feature.title}>
                <span className="ic"><feature.icon size={19} /></span>
                <h3 lang={language} dir={direction}>{t(feature.title)}</h3>
                <p lang={language} dir={direction}>{t(feature.text)}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {content.video.enabled && <section className="lp-section lp-video-section" dir={direction} id="video-presentation" aria-labelledby="lp-video-title" lang={language} data-lp-reveal>
        <div className="lp-section-inner">
          <div className="lp-video-heading">
            <div>
              <div className="lp-eyebrow-sm"><PlayCircle size={15} /> {videoCopy.eyebrow}</div>
              <h2 id="lp-video-title">{videoCopy.title}</h2>
              <p>{videoCopy.lead}</p>
            </div>
            <div className="lp-video-duration"><PlayCircle size={17} /> {videoCopy.duration}</div>
          </div>

          <div className="lp-video-layout">
            <div className="lp-video-shell">
              <video
                className="lp-video-player"
                controls
                playsInline
                preload="none"
                poster={content.video.posterUrl || undefined}
                aria-label={`${videoCopy.title} — ${videoCopy.audio}`}
                aria-describedby="lp-video-note"
              >
                <source src={content.video.url} type={/\.webm(?:[?#]|$)/i.test(content.video.url) ? 'video/webm' : 'video/mp4'} />
                {subtitlesUrl && <track kind="captions" src={subtitlesUrl} srcLang={language} label={SUBTITLE_LABELS[language]} default />}
                {videoCopy.fallback} <a href={content.video.url} target="_blank" rel="noopener noreferrer">{videoCopy.openVideo}</a>
              </video>
            </div>

            <aside className="lp-video-aside">
              <span className="lp-video-audio"><span aria-hidden="true">{t('Sous-titres')}</span> {videoCopy.audio}</span>
              <ul className="lp-video-features">
                {videoCopy.features.map((feature) => <li key={feature}><Check size={16} aria-hidden="true" /> <span>{feature}</span></li>)}
              </ul>
              <p className="lp-video-note" id="lp-video-note">{videoCopy.note}</p>
              <div className="lp-video-actions">
                <Link to="/inscription" className="btn btn-primary">{videoCopy.createAccount} <ArrowRight size={16} /></Link>
                <a href="#modules" className="btn btn-secondary">{videoCopy.seeModules}</a>
              </div>
            </aside>
          </div>
        </div>
      </section>}

      <section className="lp-section" dir={direction} id="modules" style={{ background: '#fff', borderTop: '1px solid var(--line)', borderBottom: '1px solid var(--line)' }} lang={language} data-lp-reveal>
        <div className="lp-section-inner">
          <div className="lp-section-head">
            <div className="lp-eyebrow-sm" lang={language} dir={direction}>{t("Modules inclus")}</div>
            <h2 lang={language} dir={direction}>{t("Un espace de travail complet, accessible en un clic.")}</h2>
          </div>
          <div className="lp-modules" dir={direction}>
            {MODULES.slice(0, 4).map((module, index) => (
              <div className="lp-module" key={module.name}>
                <span className="n">{String(index + 1).padStart(2, '0')}</span>
                <div lang={language} dir={direction}><strong>{t(module.name)}</strong><p>{t(module.text)}</p></div>
              </div>
            ))}
          </div>
          <details className="lp-more-modules">
            <summary>{t("Découvrir tous les modules")} <span aria-hidden="true">+</span></summary>
            <div className="lp-modules" dir={direction}>
              {MODULES.slice(4).map((module, index) => (
                <div className="lp-module" key={module.name}>
                  <span className="n">{String(index + 5).padStart(2, '0')}</span>
                  <div lang={language} dir={direction}><strong>{t(module.name)}</strong><p>{t(module.text)}</p></div>
                </div>
              ))}
            </div>
          </details>
        </div>
      </section>

      <section className="lp-section" dir={direction} id="admissions" lang={language} data-lp-reveal>
        <div className="lp-section-inner lp-split">
          <div>
            <div className="lp-eyebrow-sm">{t("Admissions")}</div>
            <h2 style={{ fontSize: 32, letterSpacing: '-0.03em', marginTop: 10, lineHeight: 1.15 }}>
              {t("De la demande d'inscription au premier cours.")}</h2>
            <p style={{ color: 'var(--ink-500)', marginTop: 14, lineHeight: 1.65 }}>
              {t("Le dossier est créé, examiné puis accepté. La conversion en élève inscrit génère automatiquement le matricule, la fiche et les frais d'inscription à encaisser.")}</p>
            <ul style={{ listStyle: 'none', padding: 0, margin: '20px 0 0', display: 'flex', flexDirection: 'column', gap: 11 }}>
              {['Suivi des statuts en temps réel', 'Contrôle des places disponibles par classe', 'Historique complet des décisions'].map((item) => (
                <li key={item} className="row gap-10" style={{ fontSize: 13.5 }}>
                  <span style={{ width: 20, height: 20, borderRadius: '50%', background: 'var(--primary-soft)', color: 'var(--primary)', display: 'grid', placeItems: 'center', flex: 'none' }}>
                    <Check size={12} />
                  </span>
                  {t(item)}
                </li>
              ))}
            </ul>
            <Link to="/connexion" className="btn btn-primary mt-16">
              {t("Tester le parcours")}<ArrowRight size={15} />
            </Link>
          </div>
          <div className="card card-pad" style={{ background: '#fff', boxShadow: 'var(--shadow-md)' }}>
            {[
              { icon: ClipboardList, label: 'Nouvelle demande', meta: 'Il y a 2 jours', tone: 'warning' },
              { icon: Users, label: 'Dossier examiné', meta: 'Il y a 1 jour', tone: 'info' },
              { icon: CalendarCheck, label: 'Élève inscrit · 6ème A', meta: "Aujourd'hui", tone: 'success' },
            ].map((step, index) => (
              <div key={step.label} className="row gap-12" style={{ padding: '14px 0', borderBottom: index < 2 ? '1px solid var(--line)' : 'none' }}>
                <span className={`stat-icon ${step.tone === 'warning' ? 'amber' : step.tone === 'info' ? 'info' : ''}`} style={{ width: 34, height: 34, borderRadius: 10 }}>
                  <step.icon size={16} />
                </span>
                <div className="grow">
                  <div className="strong" style={{ fontSize: 13.5 }}>{t(step.label)}</div>
                  <div className="tiny muted">{t(step.meta)}</div>
                </div>
                <span className={`badge badge-${step.tone}`}>{t("Étape")} {index + 1}</span>
              </div>
            ))}
            <div className="mt-16" style={{ padding: 12, background: 'var(--primary-softer)', borderRadius: 10, fontSize: 12.5, color: 'var(--primary-700)' }}>
              {t("Astuce : la conversion crée aussi l'échéance des frais d'inscription.")}
            </div>
          </div>
        </div>
      </section>


      <section className="lp-section" dir={direction} id="paiements" style={{ background: '#fff', borderTop: '1px solid var(--line)', borderBottom: '1px solid var(--line)' }} lang={language} data-lp-reveal>
        <div className="lp-section-inner lp-split">
          <div>
            <div className="lp-eyebrow-sm">{t("Paiements avancés")}</div>
            <h2>{t("De la facture au reçu, sans jamais perdre un franc.")}</h2>
            <p>
              {t("Définissez une fois les frais de chaque classe, puis laissez la plateforme générer les échéanciers : inscription, tranches de scolarité, cantine ou transport. Chaque encaissement — même partiel — produit un reçu numéroté sans trou, et la caisse du jour s'équilibre au centime.")}
            </p>
            <ul style={{ listStyle: 'none', padding: 0, margin: '20px 0 0', display: 'flex', flexDirection: 'column', gap: 11 }}>
              {[
                'Plans de frais par classe ou par niveau, avec échéancier automatique',
                'Paiements partiels acceptés, refus si le montant dépasse le solde',
                'Reçus séquentiels REC-2026-000001 et factures FAC-2026-0001',
                'Remises et bourses réparties au prorata sur les échéances',
                'Relances automatiques à J-7, J et J+7 (SMS + notification)',
                'Caisse journalière : fond, comptage, écart et export CSV',
              ].map((item) => (
                <li key={item} className="row gap-10" style={{ fontSize: 13.5 }}>
                  <span style={{ width: 20, height: 20, borderRadius: '50%', background: 'var(--primary-soft)', color: 'var(--primary)', display: 'grid', placeItems: 'center', flex: 'none' }}>
                    <Check size={12} />
                  </span>
                  {t(item)}
                </li>
              ))}
            </ul>
          </div>
          <div style={{ display: 'grid', placeItems: 'center' }}>
            <div className="lp-pay-panel">
              <div className="lp-pay-head">
                <div>
                  <div className="lp-pay-ref">{t("Aperçu · Facture FAC-2026-0042 · Merveille Ondongo · 6ème A")}</div>
                  <div className="lp-pay-total">221 250 FCFA</div>
                </div>
                <span className="lp-pay-pill ok">{t("Bourse −25 %")}</span>
              </div>
              <div style={{ marginTop: 14 }}>
                {[
                  { label: 'Inscription', amount: '18 750', state: 'ok', text: 'Réglée' },
                  { label: 'Tranche 1 · septembre', amount: '67 500', state: 'ok', text: 'Réglée' },
                  { label: 'Tranche 2 · décembre', amount: '63 750', state: 'wait', text: 'Partielle' },
                  { label: 'Tranche 3 · mars', amount: '67 500', state: 'due', text: 'À venir' },
                ].map((row) => (
                  <div key={row.label} className="lp-pay-row">
                    <span className="label">{t(row.label)}</span>
                    <span className="amount">{row.amount}</span>
                    <span className={`lp-pay-pill ${row.state}`}>{t(row.text)}</span>
                  </div>
                ))}
              </div>
              <div className="lp-pay-foot">
                <span><Receipt size={13} style={{ verticalAlign: '-2px' }} /> {t("Reçu REC-2026-000128")}</span>
                <span><Landmark size={13} style={{ verticalAlign: '-2px' }} /> {t("Caisse équilibrée")}</span>
              </div>
              <div className="tiny muted" style={{ marginTop: 10 }}>
                {t("Aperçu d'un dossier de scolarité — vos propres données restent dans votre espace.")}</div>
            </div>
          </div>
        </div>
      </section>

      <section className="lp-section lp-showcase" dir={direction} id="nouveautes" lang={language} data-lp-reveal>
        <div className="lp-section-inner">
          <div className="lp-section-head">
            <div className="lp-eyebrow-sm">{t("Nouveautés de la rentrée")}</div>
            <h2>{t("La carte scolaire intelligente, les parents informés en temps réel.")}</h2>
            <p>
              {t("Chaque élève reçoit une carte d'identité scolaire avec QR code, code-barres et badge NFC. Un scan et la présence est signée ; une inscription ou un paiement et les parents reçoivent une notification dans l'application et un SMS.")}
            </p>
          </div>

          <div className="lp-showcase-grid">
            <div className="lp-card-visual">
              <div className="lp-school-card">
                <div className="lp-school-card-top">
                  <span className="brand-mark sm"><GraduationCap size={13} /></span>
                  <div>
                    <strong>{<StaticText source={"School Net Academy"} />}</strong>
                    <span>{t("Élève · 6ème A")}</span>
                  </div>
                  <span className="lp-card-chip" />
                </div>
                <div className="lp-school-card-name">Merveille Ondongo</div>
                <div className="lp-school-card-meta">{t("Matricule SNA-2026-042 · 2025–2026")}</div>
                <div className="lp-school-card-bottom">
                  <span className="lp-qr" aria-hidden>
                    {Array.from({ length: 36 }).map((_, index) => <i key={index} className={index % 3 === 0 || index % 7 === 0 ? 'on' : ''} />)}
                  </span>
                  <span className="lp-barcode" aria-hidden />
                  <span className="lp-nfc"><Nfc size={16} /></span>
                </div>
              </div>
              <div className="lp-scan-pulse" aria-hidden />
            </div>

            <div className="lp-showcase-list">
              {[
                { icon: QrCode, title: 'Carte créée automatiquement', text: 'Dès l\'inscription de l\'élève : QR code, code-barres et badge NFC, prêts à imprimer.' },
                { icon: ScanLine, title: 'Présence en un bouton', text: 'Le surveillant scanne ou approche le badge : la présence est signée sans papier.' },
                { icon: Bell, title: 'Notification aux parents', text: 'Inscription, paiement, absence — chaque événement crée une alerte dans l\'application.' },
                { icon: MessageSquare, title: 'SMS sur le numéro enregistré', text: 'Le tuteur reçoit un SMS même sans smartphone ni connexion internet.' },
              ].map((item) => (
                <div key={item.title} className="lp-showcase-item">
                  <span className="ic"><item.icon size={17} /></span>
                  <div>
                    <strong>{t(item.title)}</strong>
                    <p>{t(item.text)}</p>
                  </div>
                </div>
              ))}
              <Link to="/inscription" className="btn btn-primary">
                {t("Tester avec mon établissement")}<ArrowRight size={15} />
              </Link>
            </div>
          </div>

          <div className="lp-phone-demo">
            <div className="lp-phone">
              <div className="lp-phone-notch" />
              <div className="lp-phone-screen">
                <div className="lp-notif">
                  <span className="lp-notif-icon"><CreditCard size={13} /></span>
                  <div>
                    <strong>{t("Paiement reçu")}</strong>
                    <span>{t("Scolarité · 45 000 FCFA")}</span>
                  </div>
                </div>
                <div className="lp-notif">
                  <span className="lp-notif-icon sms"><MessageSquare size={13} /></span>
                  <div>
                    <strong>{t("SMS au +242 06 580 82 65")}</strong>
                    <span>{t("Votre enfant est bien inscrit en 6ème A.")}</span>
                  </div>
                </div>
                <div className="lp-notif">
                  <span className="lp-notif-icon nfc"><Nfc size={13} /></span>
                  <div>
                    <strong>{t("Présence signée")}</strong>
                    <span>{t("08:02 · Portail principal")}</span>
                  </div>
                </div>
              </div>
            </div>
            <div className="lp-phone-caption">
              <Sparkles size={15} />
              <div>
                <strong>{t("Les familles rassurées, l'école déchargée.")}</strong>
                <p>{t("Les équipes passent moins de temps au téléphone et plus de temps sur la pédagogie.")}</p>
              </div>
            </div>
          </div>
        </div>
      </section>

      <section className="lp-section lp-platform-section" dir={direction} lang={language} data-lp-reveal>
        <div className="lp-section-inner lp-split">
          <div>
            <div className="lp-eyebrow-sm">{t("Super administration")}</div>
            <h2 style={{ fontSize: 32, letterSpacing: '-0.03em', marginTop: 10, lineHeight: 1.15 }}>
              {t("Une équipe, plusieurs espaces, des droits précis.")}</h2>
            <p style={{ color: 'var(--ink-500)', marginTop: 14, lineHeight: 1.65 }}>
              {t("Le propriétaire de la plateforme crée ses agents — support, financier, gestionnaire, marketeur, closer — et chacun n'accède qu'à ce qui le concerne : établissements, facturation, campagnes ou journal SMS.")}</p>
            <ul style={{ listStyle: 'none', padding: 0, margin: '20px 0 0', display: 'flex', flexDirection: 'column', gap: 11 }}>
              {[
                'Rôles séparés et vérifiés côté serveur (RBAC)',
                'Création, suspension et conversion des établissements',
                'Campagnes newsletter avec audience ciblée',
                'Journal des SMS envoyés aux parents',
                'Journal d’audit horodaté : auteur, IP, valeurs avant/après',
                'Modules activables ou coupés école par école, supervision en direct',
              ].map((item) => (
                <li key={item} className="row gap-10" style={{ fontSize: 13.5 }}>
                  <span style={{ width: 20, height: 20, borderRadius: '50%', background: 'var(--primary-soft)', color: 'var(--primary)', display: 'grid', placeItems: 'center', flex: 'none' }}>
                    <Check size={12} />
                  </span>
                  {t(item)}
                </li>
              ))}
            </ul>
          </div>
          <div className="lp-roles">
            {[
              { icon: UserCog, role: 'Gestionnaire', scope: 'Établissements, équipe, abonnements' },
              { icon: ShieldCheck, role: 'Support', scope: 'Assistance, prolongation d\'essai, SMS' },
              { icon: Wallet, role: 'Financier', scope: 'Facturation, encaissements, revenus' },
              { icon: Megaphone, role: 'Marketeur', scope: 'Newsletter et base d\'abonnés' },
              { icon: Rocket, role: 'Chargé commercial', scope: 'Conversion des essais en abonnements' },
              { icon: Wrench, role: 'Chargé technique', scope: 'Services, tickets techniques, SMS' },
            ].map((item) => (
              <div key={item.role} className="lp-role">
                <span className="ic"><item.icon size={16} /></span>
                <div className="grow">
                  <strong>{t(item.role)}</strong>
                  <p>{t(item.scope)}</p>
                </div>
                <Check size={14} />
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Les familles trouvent ici l'école de leur enfant */}
      <section className="lp-section lp-familles" dir={direction} id="etablissements" lang={language} data-lp-reveal>
        <div className="lp-section-inner lp-split">
          <div>
            <div className="lp-eyebrow-sm">{t("Pour les familles")}</div>
            <h2 style={{ fontSize: 32, letterSpacing: '-0.03em', marginTop: 10, lineHeight: 1.15 }}>
              {t("Trouvez l’école ou l’université de votre enfant, sans vous déplacer.")}</h2>
            <p style={{ color: 'var(--ink-500)', marginTop: 14, lineHeight: 1.65 }}>
              {t("L’annuaire recense les établissements équipés de School Net Academy. Choisissez-en un, déposez la demande d’inscription en ligne : l’établissement l’examine et vous répond.")}</p>
            <ul style={{ listStyle: 'none', padding: 0, margin: '20px 0 0', display: 'flex', flexDirection: 'column', gap: 11 }}>
              {[
                'Recherche par nom, ville ou pays',
                'Fiche de l’établissement : niveaux, effectifs, contacts',
                'Demande d’inscription envoyée avec une référence',
                'Décision de l’école reçue par e-mail et SMS',
              ].map((item) => (
                <li key={item} className="row gap-10" style={{ fontSize: 13.5 }}>
                  <span style={{ width: 20, height: 20, borderRadius: '50%', background: 'var(--primary-soft)', color: 'var(--primary)', display: 'grid', placeItems: 'center', flex: 'none' }}>
                    <Check size={12} />
                  </span>
                  {t(item)}
                </li>
              ))}
            </ul>
            <div className="cta" style={{ marginTop: 22 }}>
              <Link to="/ecoles" className="btn btn-primary">{t("Voir les établissements")}<ArrowRight size={16} /></Link>
            </div>
          </div>

          <div className="lp-family-card">
            <div className="lp-family-head">
              <Search size={15} />
              <span>{t("Nom de l’établissement, ville, pays…")}</span>
            </div>
            {[
              { name: 'Groupe scolaire Les Palmiers', meta: 'École · Abidjan, Côte d’Ivoire', open: true },
              { name: 'Institut Supérieur de Brazzaville', meta: 'Université · Brazzaville, Congo', open: true },
              { name: 'Complexe scolaire La Grâce', meta: 'École · Kinshasa, RDC', open: false },
            ].map((school) => (
              <div key={school.name} className="lp-family-row">
                <span className="lp-family-ic"><School size={15} /></span>
                <div className="grow">
                  <strong>{school.name}</strong>
                  <span>{t(school.meta)}</span>
                </div>
                <span className={school.open ? 'pub-status open' : 'pub-status closed'}>
                  {t(school.open ? 'Ouvert' : 'Fermé')}
                </span>
              </div>
            ))}
            <p className="tiny muted" style={{ marginTop: 10 }}>
              {t("Exemple d’annuaire — les établissements réels sont dans la page publique.")}</p>
          </div>
        </div>
      </section>

      <section className="lp-coverage" dir={direction} aria-labelledby="lp-coverage-title" data-lp-reveal>
        <div className="lp-section-inner">
          <div className="lp-coverage-head">
            <div>
              <div className="lp-eyebrow-sm">{t('Paiements en ligne')}</div>
              <h2 id="lp-coverage-title">{t('Des solutions adaptées à votre pays')}</h2>
              <p>{t("Exemples de réseaux")} : {PAYMENT_NETWORKS.join(' · ')}.</p>
            </div>
            {!reducedMotion && <button className="lp-coverage-pause" type="button" aria-pressed={paymentsPaused} onClick={() => setPaymentsPaused(!paymentsPaused)}>
              {t(paymentsPaused ? 'Reprendre le défilement' : 'Mettre en pause')}
            </button>}
          </div>
          <div className="lp-coverage-viewport" tabIndex={0} aria-label={t("Pays annoncés par Monerails, liste défilante")}>
            <div className={`lp-coverage-track${paymentsPaused || reducedMotion ? '' : ' is-moving'}`}>
              {[0, 1].map((copy) => <div className="lp-coverage-group" key={copy} aria-hidden={copy === 1 ? true : undefined}>
                {PAYMENT_COUNTRIES.map(([code, country]) => <span className="lp-coverage-country" key={code}><Globe2 size={15} aria-hidden="true" /> {language === 'fr' ? country : regionNames?.of(code) ?? country}</span>)}
              </div>)}
            </div>
          </div>
          <p className="lp-coverage-note">{t('Pays annoncés par Monerails. Réseaux et paiement en ligne selon le pays, l’établissement et l’activation du prestataire ; couverture à confirmer avant utilisation.')}</p>
        </div>
      </section>

      <section className="lp-partners" dir={direction} id="partenaires" aria-labelledby="partners-title" data-lp-reveal>
        <div className="lp-section-inner">
          <div className="lp-partners-heading"><div><div className="lp-eyebrow-sm">{t('Construire ensemble')}</div>
            <h2 id="partners-title">{t('Nos partenaires & collaborateurs')}</h2></div>
            <p>{t('À leurs côtés, nous accompagnons la communauté éducative.')}</p></div>
          {content.partners.length > 0 ? <div className="lp-partners-viewport" tabIndex={0} aria-label={t("Liste des partenaires, défilement horizontal")}>
            <div className={`lp-partners-track${content.partners.length > 1 ? ' is-moving' : ''}`}>
              {[0, ...(content.partners.length > 1 ? [1] : [])].map((copy) => <div className="lp-partners-group" key={copy} aria-hidden={copy === 1 ? true : undefined}>
                {content.partners.map((partner, index) => {
                  const card = <><span className="lp-partner-logo">{partner.logoUrl ? <img src={partner.logoUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" /> : <span aria-hidden="true">{partner.name.slice(0, 1).toUpperCase()}</span>}</span>
                    <span><strong>{partner.name}</strong>{partner.description && <small dir="auto">{translatePublicCms(partner.description, language)}</small>}</span></>;
                  return partner.website
                    ? <a className="lp-partner" href={partner.website} key={index} target="_blank" rel="noopener noreferrer" tabIndex={copy ? -1 : undefined}>{card}<ArrowUpRight size={15} aria-hidden="true" /></a>
                    : <div className="lp-partner" key={index}>{card}</div>;
                })}
              </div>)}
            </div>
          </div> : <div className="lp-partners-empty"><span>{t('Vous souhaitez contribuer à l’éducation à nos côtés ?')}</span><a href="#contact">{t("Devenir partenaire")} <ArrowRight size={15} /></a></div>}
        </div>
      </section>

      <section className="lp-section" dir={direction} id="tarifs" style={{ background: '#fff', borderTop: '1px solid var(--line)', borderBottom: '1px solid var(--line)' }} data-lp-reveal>
        <div className="lp-section-inner">
          <div className="lp-section-head">
            <div className="lp-eyebrow-sm">{t("Tarifs")}</div>
            <h2>{defaultText(content.pricing.title, DEFAULT_CONTENT.pricing.title)}</h2>
            <p>{defaultText(content.pricing.subtitle, DEFAULT_CONTENT.pricing.subtitle)}</p>
          </div>
          <div className="lp-pricing" dir={direction}>
            {publicPlans.map((plan, index) => (
              <div key={plan.id ?? `${plan.name}-${index}`} className={`lp-price${plan.popular ? ' popular' : ''}`}>
                {plan.popular && <span className="lp-price-flag"><Star size={12} /> {t("Le plus choisi")}</span>}
                <strong className="lp-price-name">{defaultText(plan.name, DEFAULT_CONTENT.pricing.plans.find((item) => item.id === plan.id)?.name)}</strong>
                <span className="lp-price-tag">{defaultText(plan.tagline, DEFAULT_CONTENT.pricing.plans.find((item) => item.id === plan.id)?.tagline)}</span>
                {typeof plan.priceFcfa === 'number' && (
                  <span className="lp-price-amount">{formatCurrency(plan.priceFcfa, 'XAF')}<span>{plan.period === 'an' ? t("par an") : t("par mois")}</span></span>
                )}
                <ul>
                  {plan.features.map((feature, featureIndex) => <li key={feature}><Check size={13} /> {defaultText(feature, DEFAULT_CONTENT.pricing.plans.find((item) => item.id === plan.id)?.features[featureIndex])}</li>)}
                </ul>
                <Link
                  to={`/inscription?plan=${encodeURIComponent(plan.id ?? 'pro')}`}
                  className={plan.popular ? 'btn btn-primary btn-block' : 'btn btn-secondary btn-block'}
                >
                  {t("Créer mon espace")}
                </Link>
                <Link to="/inscription" className="lp-price-trial">{t("Essai gratuit de 7 jours, sans engagement")}</Link>
              </div>
            ))}
          </div>
          <PlanComparisonTable
            plans={publicPlans}
            showPrices={publicPlans.some((plan) => typeof plan.priceFcfa === 'number')}
            t={t}
          />
          <div className="lp-university-contact" dir={direction}>
            <GraduationCap size={22} aria-hidden="true" />
            <div className="grow">
              <strong>{translatePublicCms('Université ou institut ?', language)}</strong>
              <p>{translatePublicCms('Contactez le support pour ouvrir votre compte. Les comptes universitaires sont activés manuellement.', language)}</p>
            </div>
            {universityContactHref && <a
              href={universityContactHref}
              className="btn btn-secondary"
            >{translatePublicCms('Contacter le support', language)}</a>}
          </div>
          <p className="lp-pricing-note">
            <Globe2 size={14} /> {COUNTRIES.length} {t("Pays").toLocaleLowerCase(language)} · {t("Tarifs et règlement disponibles dans l’espace de votre établissement.")}
          </p>
        </div>
      </section>

      {(educationNews.data?.items.length ?? 0) > 0 && (
        <section className="lp-section lp-news-section" dir={direction} id="actualites" lang={language} data-lp-reveal>
          <div className="lp-section-inner">
            <div className="lp-news-heading">
              <span className="lp-eyebrow-sm">{t('Veille officielle')}</span>
              <h2>{t('Actualités de l’éducation en Afrique')}</h2>
              <p>{t('Les informations ci-dessous sont résumées à partir de flux officiels des ministères, avec leurs sources.')}</p>
            </div>
            <div className="lp-news-grid">
              {educationNews.data?.items.slice(0, 6).map((item) => {
                const regions = [...new Set(item.sourceLinks.map((source) => source.region))];
                const newsRegionLabel = (region: string) => t(region === 'central' ? 'Afrique centrale'
                  : region === 'west' ? 'Afrique de l’Ouest' : region === 'north' ? 'Afrique du Nord'
                    : region === 'south' ? 'Afrique australe' : region === 'east' ? 'Afrique de l’Est' : 'Actualités africaines');
                return (
                <article className="lp-news-card" key={item.id} lang="fr" dir="ltr">
                  <div className="lp-news-card-meta">
                    <span>{regions.length ? regions.map(newsRegionLabel).join(' · ') : t('Actualités africaines')}</span>
                    <time dateTime={item.publishedAt}>{new Date(item.publishedAt).toLocaleDateString(language)}</time>
                  </div>
                  <h3>{item.title}</h3>
                  <p className="lp-news-excerpt">{item.excerpt}</p>
                  <details className="lp-news-details">
                    <summary>{t('Lire le résumé et les sources ({count})', { count: item.sourceLinks.length })}</summary>
                    <p className="lp-news-body">{item.body}</p>
                    <ul>
                      {item.sourceLinks.map((source) => (
                        <li key={source.url}>
                          <a href={source.url} target="_blank" rel="noopener noreferrer">
                            {source.country} · {source.ministry}: {source.title}
                          </a>
                        </li>
                      ))}
                    </ul>
                  </details>
                </article>
                );
              })}
            </div>
            <div className="lp-news-cta">
              <p>{t('Recevez nos prochaines éditions par e-mail.')}</p>
              <a href="#newsletter" className="btn btn-primary">{t('S’abonner à la newsletter')} <ArrowRight size={15} /></a>
            </div>
          </div>
        </section>
      )}

      <TestimonialsSection direction={direction} lang={language} />

      <section className="lp-section lp-newsletter-section" dir={direction} id="newsletter" data-lp-reveal>
        <div className="lp-section-inner lp-newsletter-card">
          <div className="grow">
            <div className="lp-eyebrow-sm">{t("Newsletter")}</div>
            <h2 style={{ fontSize: 30, letterSpacing: '-0.03em', marginTop: 8 }}>
              {t("Les bonnes pratiques de gestion scolaire, une fois par mois.")}
            </h2>
            <p style={{ color: 'var(--ink-500)', marginTop: 10 }}>
              {t("Guides pratiques, nouveautés de la plateforme et retours d'expérience d'écoles et d'universités africaines. Sans spam, désinscription en un clic.")}
            </p>
          </div>
          <div className="lp-newsletter-side">
            <NewsletterForm source="accueil" />
          </div>
        </div>
      </section>

      <section className="lp-cta" dir={direction} id="contact" data-lp-reveal>
        <div style={{ position: 'relative', zIndex: 1 }}>
          <h2>{defaultText(content.contact.title, DEFAULT_CONTENT.contact.title)}</h2>
          <p>{defaultText(content.contact.text, DEFAULT_CONTENT.contact.text)}</p>
        </div>
        <div style={{ position: 'relative', zIndex: 1, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <Link to="/inscription" className="btn btn-lg" style={{ background: '#fff', borderColor: '#fff', color: 'var(--primary-700)' }}>
            {t("Créer mon compte")} <ArrowUpRight size={16} />
          </Link>
          <Link to="/ecoles" className="btn btn-lg" style={{ background: 'transparent', borderColor: 'rgba(255,255,255,0.35)', color: '#fff' }}>
            <PlayCircle size={16} /> {t("Voir les établissements")}
          </Link>
          {publicContactHref && <a href={publicContactHref} className="btn btn-lg" style={{ background: 'transparent', borderColor: 'rgba(255,255,255,0.35)', color: '#fff' }}>
            {t("Nous contacter")}
          </a>}
        </div>
      </section>
      </main>

      <footer className="lp-footer" dir={direction}>
        <div className="row gap-10">
          <span className="brand-mark" style={{ width: 30, height: 30, borderRadius: 9 }}><GraduationCap size={16} /></span>
          <span className="strong" style={{ fontSize: 13 }}>{<StaticText source={"School Net Academy"} />}</span>
          <span className="copy">· {t("Brazzaville, République du Congo")}</span>
        </div>
        <div className="links">
          {content.contact.email && <a href={`mailto:${content.contact.email}`}>{content.contact.email}</a>}
          {content.contact.phone && <a href={`tel:${content.contact.phone.replace(/[^0-9+]/g, '')}`}>{content.contact.phone}</a>}
          <Link to="/connexion">{t("Connexion")}</Link>
          <Link to="/inscription">{t("Créer un compte")}</Link>
          <Link to="/mot-de-passe-oublie">{t("Mot de passe oublié")}</Link>
          <Link to="/conditions">{t("Conditions")}</Link>
          <Link to="/confidentialite">{t("Confidentialité")}</Link>
        </div>
        {Object.values(content.social).some(Boolean) && <div className="lp-social"><strong>{t("Suivez-nous")}</strong><div className="lp-social-links">
          {([
            ['facebook', 'Facebook', Globe2], ['instagram', 'Instagram', Globe2], ['linkedin', 'LinkedIn', Globe2],
            ['youtube', 'YouTube', Globe2], ['tiktok', 'TikTok', Globe2], ['x', 'X', Globe2],
          ] as const).map(([key, label, Icon]) => content.social[key] && <a key={key} href={content.social[key]} target="_blank" rel="noopener noreferrer" aria-label={`${label} (${t("nouvelle fenêtre")})`}><Icon size={16} aria-hidden="true" /> {label}</a>)}
        </div></div>}
        <div className="lp-footer-newsletter">
          <strong>{t("Restons en contact")}</strong>
          <NewsletterForm source="pied de page" compact />
        </div>
        <div className="copy">© {new Date().getFullYear()} School Net Academy. {t("Tous droits réservés.")}</div>
      </footer>

      <ScrollJump />
      <AiChat />
    </div>
  );
}
