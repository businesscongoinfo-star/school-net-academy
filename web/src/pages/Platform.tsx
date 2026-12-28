import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Activity, History, Landmark, Layers,
  Building2, CalendarClock, CreditCard, Crown, DollarSign, Headphones, Mail, Megaphone,
  MessageSquare, Pencil, Plus, RefreshCw, Send, ShieldCheck, Target, Trash2, TrendingUp,
  UserPlus, Users, Wallet, Wifi, XCircle, Copy, Check, MailCheck, AlertTriangle, LogIn,
  Sparkles, KeyRound, Save, ChevronDown, ArrowRight, Ban, Gauge, CircleDollarSign, Globe2, Eye, Monitor,
  Search, X, Menu, ChevronRight, ClipboardCheck, CalendarDays, Download, LogOut, Settings2, ExternalLink,
  Power, CalendarPlus, CircleSlash, Undo2, Info, Wrench,
} from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { preserveAuthForNextNavigation, useAuth } from '../lib/auth';
import { ApiError, del, get, patch, post, put, qs } from '../lib/api';
import {
  Badge, Button, Card, EmptyState, Field, IconButton, Input, Select, StatCard,
  TableSkeleton, Textarea,
} from '../components/ui';
import { ConfirmDialog, Drawer, Modal } from '../components/overlays';
import { StaffCardDialog } from '../components/staff-badge-card';
import { Logo } from '../components/logo';
import { NotificationsBell } from '../components/notifications-bell';
import { useToast } from '../components/toast';
import { ModulesTab } from './platform/ModulesTab';
import { HealthTab } from './platform/HealthTab';
import { PageViewsTab } from './platform/PageViewsTab';
import { PublicSitePreviewTab } from './platform/PublicSitePreviewTab';
import { SupportTab } from './platform/SupportTab';
import { AuditTab } from './platform/AuditTab';
import { MinistriesTab } from './platform/MinistriesTab';
import { ReportProfilesTab } from './platform/ReportProfilesTab';
import { NationalExamsPanel } from './platform/NationalExamsPanel';
import { ContentTab } from './platform/ContentTab';
import { PaymentsTab } from './platform/PaymentsTab';
import { FinancialArchives } from './platform/FinancialArchives';
import { PlansPanel } from './platform/PlansPanel';
import { AccessRequestsPanel } from './platform/AccessRequests';
import { useLanguage, translate } from '../lib/language';
import { PUBLIC_COPY } from '../lib/public-languages';
import { LanguageSelector } from '../components/language-selector';
import { COUNTRIES, formatCurrency } from '../lib/countries';
import { formatDate, formatDateTime, formatNumber, initials as initialsOf, relativeTime } from '../lib/format';
import { datedFilename, downloadCsv } from '../lib/csv';
import { prepareBrandingImage } from '../lib/image';
import type {
  NewsletterCampaign, NewsletterSubscriber, PlatformCustomRole, PlatformOverview, PlatformStaff, PlatformTenant,
  PlatformRole, Plan, SmsMessage, SubscriptionInvoice, TenantSummary,
} from '../lib/types';
import { INSTITUTION_TYPE_OPTIONS, institutionTypeLabel } from '../lib/institution-types';
import { StaticText } from '../components/static-text';
import RELAY_SCRIPT from '../../../apps-script/SchoolNetMailRelay.gs?raw';


type ReviewPreview = { id: string; authorName: string; schoolName: string | null; message: string; submittedAt: string; flags: string[] };

type TabId = 'overview' | 'tenants' | 'modules' | 'health' | 'views' | 'preview' | 'support' | 'audit'
  | 'staff' | 'subscriptions' | 'newsletter' | 'sms' | 'integrations' | 'content' | 'payments' | 'ministries' | 'bulletins' | 'examens';

const TABS: { id: TabId; label: string; icon: typeof Building2 }[] = [
  { id: 'overview', label: "Vue d'ensemble", icon: TrendingUp },
  { id: 'tenants', label: 'Établissements', icon: Building2 },
  { id: 'modules', label: 'Services par établissement', icon: Layers },
  { id: 'health', label: 'Santé technique', icon: Activity },
  { id: 'views', label: 'Vues du site', icon: Eye },
  { id: 'preview', label: 'Aperçu public', icon: Monitor },
  { id: 'support', label: 'Support', icon: Headphones },
  { id: 'audit', label: 'Journal d’audit', icon: History },
  { id: 'staff', label: 'Équipe plateforme', icon: Users },
  { id: 'ministries', label: 'Ministères par pays', icon: Landmark },
  { id: 'bulletins', label: 'Bulletins par pays', icon: Landmark },
  { id: 'examens', label: 'Examens nationaux', icon: Landmark },
  { id: 'subscriptions', label: 'Abonnements', icon: Wallet },
  { id: 'newsletter', label: 'Newsletter', icon: Megaphone },
  { id: 'sms', label: 'SMS & WhatsApp', icon: MessageSquare },
  { id: 'integrations', label: 'Intégrations', icon: Wifi },
  { id: 'content', label: 'Site public', icon: Globe2 },
  { id: 'payments', label: 'Paiements & pays', icon: Wallet },
];

const ROLE_CAPS: Record<PlatformRole, TabId[]> = {
  owner: ['overview', 'tenants', 'modules', 'health', 'views', 'preview', 'support', 'audit', 'staff', 'ministries', 'bulletins', 'examens', 'subscriptions', 'newsletter', 'sms', 'integrations', 'content', 'payments'],
  manager: ['overview', 'tenants', 'modules', 'health', 'support', 'audit', 'staff', 'ministries', 'bulletins', 'examens', 'subscriptions', 'newsletter', 'sms', 'integrations', 'content', 'payments'],
  support: ['overview', 'tenants', 'health', 'support', 'staff', 'ministries', 'bulletins', 'sms', 'integrations'],
  finance: ['overview', 'tenants', 'support', 'subscriptions', 'sms', 'payments'],
  marketing: ['overview', 'newsletter', 'content'],
  closer: ['overview', 'tenants'],
  technique: ['overview', 'tenants', 'modules', 'health', 'support', 'audit', 'sms', 'integrations'],
  conformite: ['overview', 'tenants', 'audit', 'examens'],
  relation_client: ['overview', 'tenants', 'support'],
  centre_correction: ['overview', 'examens'],
};

export const PLATFORM_ROLE_LABEL: Record<PlatformRole, string> = {
  owner: 'Propriétaire',
  manager: 'Gestionnaire',
  support: 'Support',
  finance: 'Financier',
  marketing: 'Marketeur',
  closer: 'Chargé commercial',
  technique: 'Chargé technique',
  conformite: 'Conformité',
  relation_client: 'Relation client',
  centre_correction: 'Centre de correction',
};

const ROLE_MISSION: Record<PlatformRole, string> = {
  owner: "Accès total : établissements, équipe, finances, campagnes et journal SMS.",
  manager: "Pilote l'ensemble de la plateforme, gère l'équipe et les abonnements.",
  support: "Accompagne les établissements, prolonge les essais, suit les SMS envoyés.",
  finance: "Suit la facturation, encaisse les abonnements, analyse les revenus.",
  marketing: "Conçoit et envoie les campagnes newsletter, anime la base d'abonnés.",
  closer: "Convertit les essais en abonnements payants et relance les comptes bloqués.",
  technique: "Surveille la santé des services, traite les tickets techniques et les SMS en échec.",
  conformite: "Contrôle les établissements et les examens nationaux, en lecture seule, et consulte le journal d'audit.",
  relation_client: "Suit les établissements, traite les demandes d'assistance et relance les écoles.",
  centre_correction: "Saisit les moyennes des candidats aux examens nationaux.",
};

const ROLE_ICON: Record<PlatformRole, typeof Crown> = {
  owner: Crown, manager: ShieldCheck, support: Headphones, finance: DollarSign,
  marketing: Megaphone, closer: Target, technique: Wrench,
  conformite: ShieldCheck, relation_client: Headphones, centre_correction: ClipboardCheck,
};

const TENANT_STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  essai: { label: 'Essai', tone: 'warning' },
  actif: { label: 'Actif', tone: 'success' },
  expire: { label: 'Expiré', tone: 'danger' },
  suspendu: { label: 'Suspendu', tone: 'danger' },
};

const METHODS = [
  { id: 'mobile_money', label: 'Mobile Money' },
  { id: 'carte', label: 'Carte bancaire' },
  { id: 'virement', label: 'Virement' },
  { id: 'especes', label: 'Espèces' },
];

type PlatformCatalogResponse = { plans: Plan[] };

type BulkReminderResponse = {
  id?: string;
  preview: boolean;
  totalTenants: number;
  eligibleTenants: number;
  withoutContact: number;
  recipients: { email: number; sms: number; both: number; emailOnly: number; smsOnly: number };
  byAccessStatus: Record<string, number>;
  delivery?: {
    email: Record<string, number>;
    sms: Record<string, number>;
  };
  details?: Array<{
    tenantId: string;
    tenantName: string;
    accessStatus: string;
    email: string | null;
    sms: string | null;
  }>;
  detailsTruncated?: boolean;
  createdAt?: string;
  message: string;
};

type SchoolAdditionRequest = {
  id: string; name: string; kind: string; institutionType: string;
  country: string; countryCode: string; currency: string; city: string | null;
  email: string | null; phone: string | null; sourcePlan: string; status: 'en_attente' | 'approuve' | 'refuse';
  requesterName: string; requesterEmail: string | null; sourceTenantId: string; sourceTenantName: string | null;
  reviewNote: string | null; reviewedByName: string | null; reviewedAt: string | null;
  createdAt: string; schoolId: string | null;
};

function planPriceLabel(plan: Plan, currency: string) {
  return formatCurrency(plan.localPrice ?? plan.priceFcfa ?? 0, plan.localCurrency ?? currency);
}

async function impersonationUrlForTenant(tenantId: string) {
  const start = await post<{
    url?: string; emailCodeRequired?: boolean; ticket?: string; emailHint?: string;
  }>(`/platform/tenants/${encodeURIComponent(tenantId)}/impersonate`);
  if (start.url) return start.url;
  if (!start.emailCodeRequired || !start.ticket || !start.emailHint) {
    throw new Error('La vérification de l’accès de support est incomplète.');
  }
  const code = window.prompt(`Un code de sécurité a été envoyé à ${start.emailHint}. Saisissez les 6 chiffres pour autoriser l’accès de support :`);
  if (!code) return null;
  const result = await post<{ url: string }>(
    `/platform/tenants/${encodeURIComponent(tenantId)}/impersonate/confirm`,
    { ticket: start.ticket, code: code.trim() },
  );
  return result.url;
}

const AUDIENCES = [
  { id: 'abonnes', label: 'Tous les abonnés actifs' },
  { id: 'essais', label: 'Établissements en essai' },
  { id: 'clients', label: 'Établissements payants' },
];

/* ------------------------------- Coquille --------------------------------- */

type NavGroupId = 'pilotage' | 'revenus' | 'relation' | 'systeme';

const NAV_GROUPS: { id: NavGroupId; label: string; hint: string }[] = [
  { id: 'pilotage', label: 'Pilotage', hint: 'Vue d’ensemble, établissements, modules' },
  { id: 'revenus', label: 'Revenus & croissance', hint: 'Abonnements, campagnes newsletter' },
  { id: 'relation', label: 'Relation écoles', hint: 'Support, communications SMS' },
  { id: 'systeme', label: 'Système & équipe', hint: 'Santé, audit, agents, intégrations, site' },
];

const TAB_META: Record<TabId, {
  label: string; title: string; subtitle: string; group: NavGroupId; icon: typeof Building2;
}> = {
  overview: {
    label: "Vue d'ensemble", title: 'Vue d’ensemble', group: 'pilotage', icon: TrendingUp,
    subtitle: 'Santé commerciale de la plateforme : conversion des essais, revenus et encaissements.',
  },
  tenants: {
    label: 'Établissements', title: 'Établissements', group: 'pilotage', icon: Building2,
    subtitle: 'Chaque école, université ou centre de formation client, avec son accès et son abonnement.',
  },
  modules: {
    label: 'Services par établissement', title: 'Services par établissement', group: 'pilotage', icon: Layers,
    subtitle: 'Activez ou coupez chaque service pour un établissement précis; la décision plateforme est prioritaire.',
  },
  subscriptions: {
    label: 'Abonnements', title: 'Abonnements & facturation', group: 'revenus', icon: Wallet,
    subtitle: 'Offres, échéances et encaissements des abonnements plateforme.',
  },
  newsletter: {
    label: 'Newsletter', title: 'Newsletter', group: 'revenus', icon: Megaphone,
    subtitle: 'Base d’abonnés et campagnes envoyées aux prospects et aux directions.',
  },
  support: {
    label: 'Support', title: 'Support', group: 'relation', icon: Headphones,
    subtitle: 'Demandes des établissements : priorités, réponses et suivi des résolutions.',
  },
  sms: {
    label: 'SMS & WhatsApp', title: 'SMS & WhatsApp', group: 'relation', icon: MessageSquare,
    subtitle: 'Canaux Twilio et autres passerelles, configuration globale et journal des envois.',
  },
  health: {
    label: 'Santé technique', title: 'Santé technique', group: 'systeme', icon: Activity,
    subtitle: 'Disponibilité, latence et budgets de performance de la plateforme.',
  },
  views: {
    label: 'Vues du site', title: 'Vues du site', group: 'systeme', icon: Eye,
    subtitle: 'Totaux agrégés des seules pages publiques de contenu.',
  },
  preview: {
    label: 'Aperçu public', title: 'Aperçu du site public', group: 'systeme', icon: Monitor,
    subtitle: 'Visualisez l’expérience réelle d’un visiteur public sans quitter la super administration.',
  },
  audit: {
    label: 'Journal d’audit', title: 'Journal d’audit', group: 'systeme', icon: History,
    subtitle: 'Qui a fait quoi : toutes les actions sensibles sont horodatées et traçables.',
  },
  staff: {
    label: 'Équipe plateforme', title: 'Équipe plateforme', group: 'systeme', icon: Users,
    subtitle: 'Agents, rôles et périmètres d’accès à la super administration.',
  },
  ministries: {
    label: 'Ministères par pays', title: 'Ministères par pays', group: 'systeme', icon: Landmark,
    subtitle: 'Espaces des ministères par pays : ministères, rôles, établissements liés et membres. La plateforme garde la main sur tout.',
  },
  bulletins: {
    label: 'Bulletins par pays', title: 'Bulletins par pays', group: 'systeme', icon: Landmark,
    subtitle: 'Modèle de bulletin de chaque pays africain : ministère, périodes, échelle, seuil, mentions et signatures. Un établissement garde son propre réglage.',
  },
  examens: {
    label: 'Examens nationaux', title: 'Examens nationaux', group: 'pilotage', icon: Landmark,
    subtitle: 'Sessions par pays, inscriptions des candidats par matricule, moyennes et publication des résultats.',
  },
  integrations: {
    label: 'Intégrations', title: 'Intégrations & clés', group: 'systeme', icon: Wifi,
    subtitle: 'Fournisseurs e-mail, SMS, IA et journal des envois transactionnels.',
  },
  content: {
    label: 'Site public', title: 'Site public', group: 'systeme', icon: Globe2,
    subtitle: 'Textes, chiffres, tarifs et bandeau affichés sur la page d’accueil publique.',
  },
  payments: {
    label: 'Paiements & pays', title: 'Paiements, pays et retraits', group: 'revenus', icon: Wallet,
    subtitle: 'Paiements en ligne via Monerails, pays autorisés et gestion des retraits.',
  },
};

export function Platform() {
  const language = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(language, text, values);
  const t = (value: string) => translate(language, value);
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const role = (user?.platformRole ?? 'support') as PlatformRole;
  const allowed = ROLE_CAPS[role] ?? ['overview'];
  const [query, setQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement | null>(null);

  const requested = searchParams.get('tab') as TabId | null;
  const activeTab: TabId = requested && allowed.includes(requested) ? requested : (allowed[0] ?? 'overview');

  const go = (next: TabId) => {
    if (!allowed.includes(next)) return;
    setSearchParams((previous) => {
      const params = new URLSearchParams(previous);
      params.set('tab', next);
      return params;
    }, { replace: true });
    setMenuOpen(false);
  };

  // Ouvre directement la modération des avis (onglet Newsletter, file « en attente »).
  const goTestimonials = () => {
    if (!allowed.includes('newsletter')) return;
    setSearchParams((previous) => {
      const params = new URLSearchParams(previous);
      params.set('tab', 'newsletter');
      params.set('focus', 'avis');
      return params;
    });
    setMenuOpen(false);
  };

  const overview = useQuery({
    queryKey: ['platform', 'overview'],
    queryFn: () => get<PlatformOverview>('/platform/overview'),
    enabled: role === 'owner' || role === 'manager',
  });

  // Indicateurs du menu : essais à convertir, tickets ouverts, état des services.
  const ticketsBadge = useQuery({
    queryKey: ['platform', 'tickets', 'badge'],
    queryFn: () => get<{ stats: { ouverts: number; enCours: number } }>('/platform/tickets'),
    enabled: allowed.includes('support'),
    staleTime: 60_000,
  });
  // Avis en attente de validation : même périmètre que l'onglet Newsletter (propriétaire, gestionnaire, marketing).
  const pendingTestimonials = useQuery({
    queryKey: ['platform', 'testimonials', 'pending'],
    queryFn: () => get<{ items: ReviewPreview[]; counts: Record<string, number> }>('/platform/testimonials?status=en_attente'),
    enabled: allowed.includes('newsletter'),
    staleTime: 60_000,
  });
  const pendingReviews = pendingTestimonials.data?.counts.en_attente ?? 0;
  const reviewCounts = pendingTestimonials.data?.counts ?? {};
  const publishedReviews = reviewCounts.approuve ?? 0;
  const unpublishedReviews = (reviewCounts.rejete ?? 0) + (reviewCounts.retire ?? 0);
  const pendingList = pendingTestimonials.data?.items.slice(0, 3) ?? [];

  const monitor = useQuery({
    queryKey: ['platform', 'monitor'],
    queryFn: () => get<{ probe: { status: 'ok' | 'attention' | 'ko'; checkedAt: string } }>('/platform/monitor'),
    enabled: allowed.includes('health'),
    staleTime: 60_000,
  });

  // Changer d'espace ramène en haut de page, comme dans une console d'administration.
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, [activeTab]);

  // « / » place le curseur dans la recherche du menu, « Échap » le vide.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if (event.key === '/' && !typing) {
        event.preventDefault();
        searchRef.current?.focus();
      }
      if (event.key === 'Escape') {
        setQuery('');
        setMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['platform'] });
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
  };

  const kpis = overview.data?.kpis;
  const badges: Partial<Record<TabId, { label: string; tone: 'success' | 'warning' | 'danger' }>> = {
    tenants: kpis?.essais ? { label: String(kpis.essais), tone: 'warning' } : undefined,
    subscriptions: kpis?.bloques ? { label: String(kpis.bloques), tone: 'danger' } : undefined,
    support: (ticketsBadge.data?.stats.ouverts ?? 0) > 0
      ? { label: String(ticketsBadge.data!.stats.ouverts), tone: 'warning' }
      : undefined,
    newsletter: pendingReviews > 0 ? { label: String(pendingReviews), tone: 'warning' } : undefined,
  };

  const probe = monitor.data?.probe;
  const probeTone = probe?.status === 'ok' ? 'success' : probe?.status === 'attention' ? 'warning' : 'danger';
  const probeLabel = __snaT(probe?.status === 'ok' ? 'Services opérationnels'
    : probe?.status === 'attention' ? 'Services à surveiller'
      : probe ? 'Incident en cours' : 'État inconnu');

  const meta = TAB_META[activeTab];
  const groupLabel = NAV_GROUPS.find((group) => group.id === meta.group)?.label ?? '';
  const normalized = query.trim().toLowerCase();
  const isSearching = normalized.length > 0;
  const visibleGroups = NAV_GROUPS
    .map((group) => ({
      ...group,
      items: TABS
        .filter((entry) => allowed.includes(entry.id) && TAB_META[entry.id].group === group.id)
        .filter((entry) => !normalized
          || t(entry.label).toLowerCase().includes(normalized)
          || entry.label.toLowerCase().includes(normalized)
          || TAB_META[entry.id].title.toLowerCase().includes(normalized)
          || TAB_META[entry.id].subtitle.toLowerCase().includes(normalized)
          || group.label.toLowerCase().includes(normalized)),
    }))
    .filter((group) => group.items.length > 0);

  const nav = (
    <>
      <label className="plat-search">
        <Search size={14} />
        <input
          ref={searchRef}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={t('Rechercher un espace…')}
          aria-label={__snaT("Rechercher un espace de la plateforme")}
        />
        {query ? (
          <button type="button" onClick={() => setQuery('')} aria-label={__snaT("Effacer la recherche")}><X size={13} /></button>
        ) : <kbd>/</kbd>}
      </label>

      <nav className="plat-nav" aria-label={__snaT("Sections de la plateforme")}>
        {visibleGroups.map((group) => (
          <div className="plat-nav-group" key={group.id}>
            <div className="plat-nav-label" title={t(group.hint)}>{t(group.label)}</div>
            {group.items.map((entry) => {
              const item = TAB_META[entry.id];
              const badge = badges[entry.id];
              return (
                <button
                  key={entry.id}
                  type="button"
                  className={`plat-nav-btn${activeTab === entry.id ? ' active' : ''}`}
                  aria-current={activeTab === entry.id ? 'page' : undefined}
                  onClick={() => go(entry.id)}
                  title={t(item.subtitle)}
                >
                  <entry.icon size={16} />
                  <span className="plat-nav-txt">{t(entry.label)}</span>
                  {badge && <span className={`plat-nav-badge ${badge.tone}`}>{badge.label}</span>}
                </button>
              );
            })}
          </div>
        ))}
        {!visibleGroups.length && (
          <p className="tiny muted" style={{ padding: '10px 4px' }}>{<StaticText source={"Aucun espace ne correspond à « "} />}{query} ».</p>
        )}
      </nav>

      <div className="plat-side-foot">
        <span className={`plat-dot ${probeTone}`} aria-hidden="true" />
        <div className="grow">
          <div className="small strong">{probeLabel}</div>
          <div className="tiny muted">
            {probe?.checkedAt
              ? `${__snaT('Vérifié')} ${relativeTime(probe.checkedAt)}`
              : __snaT('Supervision réservée aux rôles techniques')}
          </div>
        </div>
      </div>
    </>
  );

  const userBlock = (
    <div className="plat-user">
      <span className="plat-user-avatar">{initialsOf(user?.name)}</span>
      <div className="grow">
        <strong>{user?.name ?? 'Super administrateur'}</strong>
        <span>{t(PLATFORM_ROLE_LABEL[role])}</span>
      </div>
      {user?.tenant && (
        <Link className="plat-icon-btn" to="/app" title={__snaT("Revenir à l’espace école")} aria-label={__snaT("Espace école")}>
          <ExternalLink size={15} />
        </Link>
      )}
      <Link className="plat-icon-btn" to="/plateforme/parametres" title={__snaT("Mes paramètres")} aria-label={__snaT("Paramètres")}>
        <Settings2 size={15} />
      </Link>
      <button
        type="button"
        className="plat-icon-btn"
        title={__snaT("Se déconnecter")}
        aria-label={__snaT("Se déconnecter")}
        onClick={() => { void logout(); }}
      >
        <LogOut size={15} />
      </button>
    </div>
  );

  return (
    <div className="plat-page">
      <div className="plat-shell">
      <aside className="plat-side" aria-label={__snaT("Navigation de la super administration")}>
        <div className="plat-side-head">
          <span className="plat-side-logo"><Logo compact /></span>
          <div>
            <strong>{<StaticText source={"School Net Academy"} />}</strong>
            <span>{__snaT("Super administration")}</span>
          </div>
        </div>
        {nav}
        {userBlock}
      </aside>

      {menuOpen && (
        <div id="platform-mobile-menu" className="plat-drawer" role="dialog" aria-modal="true" aria-label={__snaT("Menu de la plateforme")}>
          <button type="button" className="plat-drawer-backdrop" aria-label={__snaT("Fermer le menu")} data-sna-i18n-aria-label={"Fermer le menu"} onClick={() => setMenuOpen(false)} />
          <div className="plat-drawer-panel">
            <div className="plat-side-head">
              <span className="plat-side-logo"><Crown size={18} /></span>
              <div className="grow">
                <strong>{__snaT("Super administration")}</strong>
                <span>{t(PLATFORM_ROLE_LABEL[role])}</span>
              </div>
              <button type="button" className="icon-btn" onClick={() => setMenuOpen(false)} aria-label={__snaT("Fermer")}>
                <X size={16} />
              </button>
            </div>
            {nav}
            {userBlock}
          </div>
        </div>
      )}

      <main className="plat-main" dir={language === 'ar' ? 'rtl' : 'ltr'}>
        <header className="plat-topbar">
          <button type="button" className="plat-mobile-btn" onClick={() => setMenuOpen(true)} aria-label={__snaT("Ouvrir le menu")} data-sna-i18n-aria-label={"Ouvrir le menu"} aria-expanded={menuOpen} aria-controls="platform-mobile-menu">
            <Menu size={16} />
          </button>
          <div className="plat-topbar-title">
            <div className="plat-eyebrow">{t(groupLabel)}</div>
            <h1 lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>{t(meta.title)}</h1>
            <p>{t(meta.subtitle)}</p>
          </div>
          <div className="plat-topbar-actions">
            <LanguageSelector />
            <NotificationsBell />
            <div className="plat-today">
              <CalendarDays size={14} />
              <span>{new Date().toLocaleDateString(language === 'fr' ? 'fr-FR' : language, { weekday: 'long', day: 'numeric', month: 'long' })}</span>
            </div>
            <Button variant="secondary" icon={RefreshCw} onClick={() => invalidate()} loading={overview.isFetching}>{<StaticText source={"Actualiser"} />}</Button>
          </div>
        </header>

        {language !== 'fr' && <div className="app-language-notice" role="status" lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>{PUBLIC_COPY[language].notice}</div>}
        <div className={`plat-hero role-${role}`} aria-label={__snaT("Vos accès plateforme")}>
          {(() => { const Icon = ROLE_ICON[role]; return <span className="plat-hero-icon"><Icon size={20} /></span>; })()}
          <div className="plat-hero-text">
            <div className="plat-hero-role">
              <strong>{t(PLATFORM_ROLE_LABEL[role])}</strong>
              <span className="plat-hero-dot" aria-hidden="true">•</span>
              <span>{allowed.length}{<StaticText source={" espaces accessibles sur "} />}{TABS.length}</span>
            </div>
            <p>{t(ROLE_MISSION[role])}</p>
          </div>
          <Badge tone={probeTone as 'success' | 'warning' | 'danger'} dot>{probeLabel}</Badge>
        </div>

        {isSearching && (
          <div className="plat-search-hint">
            <Search size={13} /> {visibleGroups.reduce((total, group) => total + group.items.length, 0)}{<StaticText source={" espace(s) correspondent à « "} />}{query} »
            <button type="button" className="link-btn" onClick={() => setQuery('')}>{<StaticText source={"Effacer"} />}</button>
          </div>
        )}

        {activeTab === 'overview' && allowed.includes('newsletter') && pendingReviews > 0 && (
          <div className="callout warning testimonial-shortcut" role="status">
            <MessageSquare size={18} aria-hidden="true" />
            <div className="grow">
              <strong>{__snaT('{count} avis à valider', { count: pendingReviews })}</strong>
              <p className="small">{__snaT('Un avis validé apparaît automatiquement sur le site public. Les autres restent privés.')}</p>
            </div>
            <Button size="sm" variant="primary" icon={ArrowRight} onClick={goTestimonials}>
              {<StaticText source={"Examiner les avis"} />}
            </Button>
          </div>
        )}
        {activeTab === 'overview' && allowed.includes('newsletter') && (
          <Card className="card-pad testimonials-overview">
            <div className="card-head">
              <h3>{__snaT('Avis publics')}</h3>
              <Button size="sm" variant="ghost" onClick={goTestimonials}>{__snaT('Tout examiner')}</Button>
            </div>
            <div className="grid grid-3">
              <StatCard label={__snaT('En attente')} value={formatNumber(pendingReviews)} />
              <StatCard label={__snaT('Publiés')} value={formatNumber(publishedReviews)} />
              <StatCard label={__snaT('Non publiés')} value={formatNumber(unpublishedReviews)} />
            </div>
            {pendingList.length === 0 ? (
              <p className="small muted">{__snaT('Aucun avis en attente.')}</p>
            ) : (
              <ul className="testimonials-latest">
                {pendingList.map((review) => (
                  <li key={review.id}>
                    <div><strong>{review.authorName}</strong>{review.schoolName ? ` · ${review.schoolName}` : ''} <span className="tiny muted">{formatDate(review.submittedAt)}</span></div>
                    <p className="small">{review.message.length > 160 ? `${review.message.slice(0, 160)}…` : review.message}</p>
                    {review.flags.length > 0 && <div className="tiny muted">{review.flags.join(' · ')}</div>}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        )}
        {activeTab === 'overview' && (role === 'owner' || role === 'manager') && (
          <OverviewTab
            data={overview.data}
            loading={overview.isLoading}
            canConvert={allowed.includes('subscriptions')}
            onChanged={invalidate}
            onNavigate={go}
            openTickets={allowed.includes('support') ? (ticketsBadge.data?.stats.ouverts ?? 0) : 0}
            reviewsPending={pendingReviews}
            onOpenReviews={allowed.includes('newsletter') ? goTestimonials : undefined}
          />
        )}
        {activeTab === 'overview' && !['owner', 'manager'].includes(role) && <RoleWorkspace role={role} onNavigate={go} />}
        {activeTab === 'tenants' && <TenantsTab role={role} canManage={['manager', 'finance', 'owner'].includes(role)} onChanged={invalidate} />}
        {activeTab === 'modules' && <ModulesTab canWrite={['manager', 'owner'].includes(role)} role={role} />}
        {activeTab === 'ministries' && <MinistriesTab canWrite={['manager', 'owner'].includes(role)} />}
        {activeTab === 'bulletins' && <ReportProfilesTab canWrite={['manager', 'owner'].includes(role)} />}
        {activeTab === 'examens' && <NationalExamsPanel canWrite={['manager', 'owner'].includes(role)} canGrade={['manager', 'owner', 'centre_correction'].includes(role)} canManagePartners={role === 'owner'} />}
        {activeTab === 'health' && <HealthTab />}
        {activeTab === 'views' && role === 'owner' && <PageViewsTab />}
        {activeTab === 'preview' && role === 'owner' && <PublicSitePreviewTab />}
        {activeTab === 'support' && <SupportTab canWrite={['manager', 'owner', 'support', 'finance'].includes(role)} />}
        {activeTab === 'audit' && <AuditTab />}
        {activeTab === 'staff' && <StaffTab canWrite={['manager', 'owner'].includes(role)} isOwner={role === 'owner'} onChanged={invalidate} />}
        {activeTab === 'subscriptions' && <SubscriptionsTab onChanged={invalidate} canArchive={role === 'owner'} canManagePlans={['owner', 'manager', 'finance'].includes(role)} canEditCustomPlans={role === 'owner'} canEdit={role === 'owner'} canRunAutomation={['owner', 'manager'].includes(role)} />}
        {activeTab === 'newsletter' && (
          <NewsletterTab
            notify={(message, kind) => (kind === 'error' ? toastError(message) : success(message))}
          />
        )}
        {activeTab === 'sms' && (
          <SmsTab
            canManage={['owner', 'manager'].includes(role)}
            canConfigureSms={['owner', 'manager', 'support'].includes(role)}
            canRetry={['owner', 'manager', 'support'].includes(role)}
            canToggleMessaging={role === 'owner'}
          />
        )}
        {activeTab === 'integrations' && <IntegrationsTab role={role} />}
        {activeTab === 'payments' && (
          <PaymentsTab canConfigure={['owner', 'manager'].includes(role)} canWrite={['owner', 'manager', 'finance'].includes(role)} />
        )}
        {activeTab === 'content' && <ContentTab canManageBrand={role === 'owner'} canManageContacts={role === 'owner'} canManageSecretariat={role === 'owner'} canManageLegal={role === 'owner'} canWrite={['owner', 'manager', 'marketing'].includes(role)} />}
        </main>
      </div>
    </div>
  );
}

/* ------------------------------ Vue d'ensemble ---------------------------- */

function OverviewTab({
  data, loading, canConvert, onChanged, onNavigate, openTickets = 0, reviewsPending = 0, onOpenReviews,
}: {
  reviewsPending?: number;
  onOpenReviews?: () => void;
  data?: PlatformOverview;
  loading: boolean;
  canConvert: boolean;
  onChanged: () => void;
  onNavigate: (tab: TabId) => void;
  openTickets?: number;
}) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const methodLabel = (id: string) => {
    const label = METHODS.find((method) => method.id === id)?.label;
    return label ? __snaT(label) : id;
  };
  const { success, error: toastError } = useToast();
  const [target, setTarget] = useState<TenantSummary | null>(null);

  const extend = useMutation({
    mutationFn: (tenant: TenantSummary) => patch(`/platform/tenants/${tenant.id}`, { trialDays: 7, status: 'essai' }),
    onSuccess: () => { success(__snaT('Essai prolongé de 7 jours.')); onChanged(); },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Action impossible.'))),
  });

  if (loading || !data) {
    return <div className="grid grid-4">{[0, 1, 2, 3].map((key) => <Card key={key} className="card-pad"><TableSkeleton rows={2} cols={2} /></Card>)}</div>;
  }

  const kpis = data.kpis;
  const base = kpis.actifs + kpis.essais;
  const conversion = base ? Math.round((kpis.actifs / base) * 100) : 0;
  const quickLinks: { id: TabId; label: string; icon: typeof Building2 }[] = [
    { id: 'tenants', label: 'Établissements', icon: Building2 },
    { id: 'modules', label: 'Services par établissement', icon: Layers },
    { id: 'subscriptions', label: 'Abonnements', icon: CreditCard },
    { id: 'payments', label: 'Paiements & pays', icon: Wallet },
    { id: 'support', label: 'Support', icon: Headphones },
    { id: 'audit', label: 'Journal d’audit', icon: History },
    { id: 'health', label: 'Santé technique', icon: Activity },
    { id: 'staff', label: 'Équipe plateforme', icon: Users },
    { id: 'newsletter', label: 'Newsletter', icon: Megaphone },
    { id: 'sms', label: 'SMS & WhatsApp', icon: MessageSquare },
    { id: 'integrations', label: 'Intégrations', icon: Wifi },
    { id: 'content', label: 'Site public', icon: Globe2 },
  ];

  return (
    <div className="stack gap-20">
      <div className="plat-section-head">
        <h2>{__snaT("Indicateurs clés")}</h2>
        <span>{__snaT("Tous établissements confondus")}</span>
      </div>

      <div className="grid grid-4">
        <StatCard label={__snaT("Établissements")} value={formatNumber(kpis.tenants)} icon={Building2} foot={`${kpis.actifs} actifs · ${kpis.essais} en essai`} />
        <StatCard label={__snaT("Revenu mensuel (MRR)")} value={formatCurrency(kpis.mrr, 'XAF')} icon={TrendingUp} tone="primary" foot="Abonnements actifs" />
        <StatCard label={__snaT("Encaissé (30 j)")} value={formatCurrency(kpis.revenue30d, 'XAF')} icon={Wallet} foot={`${formatCurrency(kpis.revenue, 'XAF')} au total`} />
        <StatCard label={__snaT("Abonnés newsletter")} value={formatNumber(kpis.subscribers)} icon={Mail} foot={`${kpis.staff} agents plateforme`} />
      </div>

      {(() => {
        const urgentTrials = data.trials.filter((tenant) => (tenant.access?.daysLeft ?? 9) <= 2);
        const alerts = [
          kpis.bloques > 0 && {
            key: 'bloques', tone: 'danger' as const, icon: Ban,
            title: `${kpis.bloques} établissement${kpis.bloques > 1 ? 's' : ''} bloqué${kpis.bloques > 1 ? 's' : ''}`,
            detail: "Essai terminé ou compte suspendu : l'accès est coupé jusqu'au paiement.",
            action: () => onNavigate('tenants'),
          },
          urgentTrials.length > 0 && {
            key: 'essais', tone: 'warning' as const, icon: CalendarClock,
            title: `${urgentTrials.length} essai${urgentTrials.length > 1 ? 's' : ''} à convertir sous 48 h`,
            detail: urgentTrials.slice(0, 3).map((tenant) => tenant.name).join(' · ')
              + (urgentTrials.length > 3 ? '…' : ''),
            action: () => onNavigate('tenants'),
          },
          openTickets > 0 && {
            key: 'tickets', tone: 'info' as const, icon: Headphones,
            title: `${openTickets} ticket${openTickets > 1 ? 's' : ''} de support ouvert${openTickets > 1 ? 's' : ''}`,
            detail: 'Des établissements attendent une réponse de l’équipe.',
            action: () => onNavigate('support'),
          },
        ].filter(Boolean) as {
          key: string; tone: 'danger' | 'warning' | 'info'; icon: typeof Ban;
          title: string; detail: string; action: () => void;
        }[];
        if (!alerts.length) return null;
        return (
          <Card className="plat-todo">
            <div className="card-head">
              <h3>{<StaticText source={"À traiter aujourd’hui"} />}</h3>
              <Badge tone="warning">{__snaT('Alertes : {count}', { count: alerts.length })}</Badge>
            </div>
            <div className="card-body stack gap-8">
              {alerts.map((alert) => (
                <button key={alert.key} type="button" className={`plat-todo-row ${alert.tone}`} onClick={alert.action}>
                  <span className="plat-todo-icon"><alert.icon size={15} /></span>
                  <span className="grow">
                    <strong>{alert.title}</strong>
                    <span className="tiny muted">{alert.detail}</span>
                  </span>
                  <ArrowRight size={14} />
                </button>
              ))}
            </div>
          </Card>
        );
      })()}

      <div className="plat-section-head">
        <h2>{__snaT("Raccourcis")}</h2>
        <span>{__snaT("Actions les plus fréquentes de votre périmètre")}</span>
      </div>

      <div className="plat-quick">
        {quickLinks.map((link) => (
          <button key={link.id} type="button" className="plat-quick-btn" onClick={() => onNavigate(link.id)}>
            <span className="plat-quick-icon"><link.icon size={15} /></span>
            <span>{__snaT(link.label)}</span>
            <ArrowRight size={13} className="plat-quick-arrow" />
          </button>
        ))}
        {onOpenReviews && (
          <button type="button" className="plat-quick-btn" onClick={onOpenReviews}>
            <span className="plat-quick-icon"><MessageSquare size={15} /></span>
            <span>{__snaT('Avis publics')}{reviewsPending > 0 ? ` (${reviewsPending})` : ''}</span>
            <ArrowRight size={13} className="plat-quick-arrow" />
          </button>
        )}
      </div>

      <div className="grid grid-3">
        <Card className="card-pad">
          <div className="plat-mini">
            <span className="plat-mini-icon"><Gauge size={16} /></span>
            <div>
              <div className="tiny muted">{__snaT("Taux de conversion essai → payant")}</div>
              <div className="plat-mini-value">{conversion}%</div>
            </div>
          </div>
          <div className="plat-bar" aria-hidden="true"><span style={{ width: `${conversion}%` }} /></div>
          <p className="tiny muted">{__snaT('{active} actifs sur {total} établissements suivis.', { active: kpis.actifs, total: base })}</p>
        </Card>
        <Card className="card-pad">
          <div className="plat-mini">
            <span className="plat-mini-icon"><CircleDollarSign size={16} /></span>
            <div>
              <div className="tiny muted">{__snaT("Panier moyen par établissement")}</div>
              <div className="plat-mini-value">{formatCurrency(kpis.actifs ? Math.round(kpis.mrr / kpis.actifs) : 0, 'XAF')}</div>
            </div>
          </div>
          <p className="tiny muted">{<StaticText source={"MRR "} />}{formatCurrency(kpis.mrr, 'XAF')} · {formatCurrency(kpis.revenue30d, 'XAF')}{<StaticText source={" encaissés sur 30 jours."} />}</p>
        </Card>
        <Card className="card-pad">
          <div className="plat-mini">
            <span className="plat-mini-icon"><CalendarClock size={16} /></span>
            <div>
              <div className="tiny muted">{__snaT("Essais à convertir")}</div>
              <div className="plat-mini-value">{kpis.essais}</div>
            </div>
          </div>
          <p className="tiny muted">{<StaticText source={"Prolongez de 7 jours ou convertissez en offre payante depuis la liste ci-dessous."} />}</p>
        </Card>
      </div>

      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card>
          <div className="card-head">
            <h3>{__snaT("Essais en cours")}</h3>
            <Badge tone="warning">{data.trials.length}</Badge>
          </div>
          <div className="card-body stack gap-10">
            {!data.trials.length && <EmptyState title={__snaT("Aucun essai en cours")} description={__snaT("Tous les établissements ont une offre active.")} icon={CalendarClock} />}
            {data.trials.map((tenant) => {
              const days = tenant.access?.daysLeft ?? 0;
              return (
                <div key={tenant.id} className="trial-row">
                  <div className="grow">
                    <strong>{tenant.name}</strong>
                    <div className="tiny muted">{__snaT(institutionTypeLabel(tenant.institutionType))} · {tenant.country} · {tenant.kind} · {tenant.currency}</div>
                    <div className="plat-bar trial" aria-hidden="true">
                      <span
                        className={days <= 2 ? 'danger' : days <= 4 ? 'warning' : ''}
                        style={{ width: `${Math.max(6, Math.min(100, Math.round((days / 7) * 100)))}%` }}
                      />
                    </div>
                  </div>
                  <Badge tone={days <= 2 ? 'danger' : 'warning'}>{days}{<StaticText source={" j restants"} />}</Badge>
                  <div className="row gap-6">
                    {canConvert && (
                      <Button size="sm" variant="soft" icon={CreditCard} onClick={() => setTarget(tenant)}>{<StaticText source={"Convertir"} />}</Button>
                    )}
                    <Button size="sm" variant="secondary" icon={CalendarClock} loading={extend.isPending} onClick={() => extend.mutate(tenant)}>{<StaticText source={"+7 j"} />}</Button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        <Card>
          <div className="card-head">
            <h3>{__snaT("Derniers encaissements")}</h3>
            <Badge tone="neutral">{data.invoices.length}</Badge>
          </div>
          <div className="card-body stack gap-10">
            {!data.invoices.length && <EmptyState title={__snaT("Pas encore d'encaissement")} description={__snaT("Les paiements d'abonnement apparaîtront ici.")} icon={CreditCard} />}
            {data.invoices.map((invoice) => (
              <div key={invoice.id} className="trial-row">
                <div className="grow">
                  <strong>{invoice.tenantName}</strong>
                  <div className="tiny muted">{invoice.reference} · {invoice.plan} · {relativeTime(invoice.createdAt)}</div>
                </div>
                <div className="right">
                  <strong>{formatCurrency(invoice.amount, invoice.currency)}</strong>
                  <div className="tiny muted">{methodLabel(invoice.method)}</div>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card>
        <div className="card-head">
          <h3>{__snaT("Équipe plateforme")}</h3>
          <Badge tone="neutral">{data.staff.length}{<StaticText source={" agents"} />}</Badge>
        </div>
        <div className="card-body staff-chips">
          {data.staff.map((member) => {
            const memberRole = member.platformRole;
            const Icon = ROLE_ICON[memberRole] ?? Users;
            return (
              <div key={member.id} className="staff-chip">
                <span className="staff-chip-icon"><Icon size={14} /></span>
                <div>
                  <strong>{member.name}</strong>
                  <div className="tiny muted">{__snaT(PLATFORM_ROLE_LABEL[memberRole] ?? memberRole)}</div>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      <ConvertModal tenant={target} onClose={() => setTarget(null)} onDone={() => { onChanged(); setTarget(null); }} />
    </div>
  );
}

/* -------------------- Fiche établissement (tiroir latéral) --------------- */

type TenantDetailPayload = {
  tenant: PlatformTenant & {
    paidUntil?: string | null; notes?: string | null; city?: string | null;
    publicListing?: boolean; admissionsOpen?: boolean;
  };
  owner: { id: string; name: string; email: string; phone?: string | null; title?: string | null; lastLoginAt?: string | null } | null;
  users: { id: string; name: string; email: string; role: string }[];
  counts: { students: number; classes: number; teachers: number; teamUsers: number };
  subscriptions: {
    id: string; reference: string; plan: string; amount: number; currency: string; method: string;
    status: string; periodStart: string; periodEnd: string; note?: string | null; createdAt: string;
  }[];
};

const PAY_METHOD_LABEL: Record<string, string> = {
  especes: 'Espèces', virement: 'Virement', mobile_money: 'Mobile Money', carte: 'Carte bancaire',
  offert: 'Offert', manuel: 'Saisie manuelle',
};

type EditableSubscription = {
  id: string; reference: string; plan: string; amount: number; amountFcfa?: number | null; currency: string;
  method: string; status: string; periodStart: string; periodEnd: string;
  payerPhone?: string | null; note?: string | null;
};

const SUBSCRIPTION_METHOD_IDS = ['mobile_money', 'carte', 'virement', 'especes', 'offert', 'manuel'];

/** Modification d'un abonnement existant (super-administration). Seuls les champs modifiés sont envoyés. */
function SubscriptionEditModal({ target, onClose }: {
  target: { tenantId: string; currency: string; subscription: EditableSubscription } | null;
  onClose: () => void;
}) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  return (
    <Modal
      open={Boolean(target)}
      onClose={onClose}
      title={__snaT('Modifier l’abonnement')}
      description={target ? `${target.subscription.reference} · ${target.currency}` : undefined}
    >
      {target && (
        <SubscriptionEditForm key={target.subscription.id} tenantId={target.tenantId} currency={target.currency} subscription={target.subscription} onClose={onClose} />
      )}
    </Modal>
  );
}

function SubscriptionEditForm({ tenantId, currency, subscription, onClose }: {
  tenantId: string; currency: string; subscription: EditableSubscription; onClose: () => void;
}) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const catalog = useQuery({
    queryKey: ['platform', 'catalog-admin', currency],
    queryFn: () => get<PlatformCatalogResponse>(`/platform/catalog/admin?currency=${encodeURIComponent(currency)}`),
    staleTime: 60_000,
  });
  const initial = {
    plan: subscription.plan,
    status: subscription.status,
    method: subscription.method,
    amount: String(subscription.amount ?? ''),
    amountFcfa: subscription.amountFcfa == null ? '' : String(subscription.amountFcfa),
    periodStart: subscription.periodStart.slice(0, 10),
    periodEnd: subscription.periodEnd.slice(0, 10),
    payerPhone: subscription.payerPhone ?? '',
    note: subscription.note ?? '',
  };
  const [form, setForm] = useState(initial);
  const [reason, setReason] = useState('');
  const planOptions = catalog.data?.plans ?? [];
  const planIds = planOptions.map((item) => item.id);
  const changed = (Object.keys(initial) as (keyof typeof initial)[]).filter((key) => form[key] !== initial[key]);

  const save = useMutation({
    mutationFn: () => {
      const body: Record<string, unknown> = { reason: reason.trim() };
      if (form.plan !== initial.plan) body.plan = form.plan;
      if (form.status !== initial.status) body.status = form.status;
      if (form.method !== initial.method) body.method = form.method;
      if (form.amount !== initial.amount) body.amount = Number(form.amount);
      if (form.amountFcfa !== initial.amountFcfa) body.amountFcfa = Number(form.amountFcfa);
      if (form.periodStart !== initial.periodStart) body.periodStart = form.periodStart;
      if (form.periodEnd !== initial.periodEnd) body.periodEnd = form.periodEnd;
      if (form.payerPhone !== initial.payerPhone) body.payerPhone = form.payerPhone.trim() || null;
      if (form.note !== initial.note) body.note = form.note.trim() || null;
      return patch(`/platform/tenants/${tenantId}/subscriptions/${subscription.id}`, body);
    },
    onSuccess: () => {
      success(__snaT('Abonnement {reference} mis à jour. Le motif est inscrit au journal d’audit.', { reference: subscription.reference }));
      void queryClient.invalidateQueries({ queryKey: ['platform'] });
      onClose();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Modification impossible.')),
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!changed.length) { toastError(__snaT('Aucune modification à enregistrer.')); return; }
    if (reason.trim().length < 5) { toastError(__snaT('Indiquez le motif de la modification (5 caractères minimum).')); return; }
    const amount = Number(form.amount);
    const amountFcfa = Number(form.amountFcfa);
    // Un champ vidé ne doit pas partir comme 0 : on refuse plutôt que de réécrire un montant à zéro.
    const clearedAmount = form.amount.trim() === '' || (initial.amountFcfa !== '' && form.amountFcfa.trim() === '');
    if (clearedAmount || !Number.isInteger(amount) || amount < 0 || (form.amountFcfa !== '' && (!Number.isInteger(amountFcfa) || amountFcfa < 0))) {
      toastError(__snaT('Les montants doivent être des nombres entiers positifs.'));
      return;
    }
    if (form.periodEnd <= form.periodStart) { toastError(__snaT('La fin de période doit être après le début.')); return; }
    save.mutate();
  };

  return (
    <form id="subscription-edit-form" className="stack gap-14" onSubmit={submit}>
      <Field label={__snaT('Offre')}>
        <Select value={form.plan} onChange={(event) => setForm({ ...form, plan: event.target.value })} disabled={catalog.isLoading}>
          {!planIds.includes(form.plan) && <option value={form.plan}>{form.plan}</option>}
          {planOptions.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </Select>
      </Field>
      <div className="grid grid-2">
        <Field label={__snaT('Statut')}>
          <Select value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}>
            <option value="paye">{__snaT('Payé')}</option>
            <option value="annule">{__snaT('Annulé (saisie erronée)')}</option>
          </Select>
        </Field>
        <Field label={__snaT('Moyen')}>
          <Select value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}>
            {SUBSCRIPTION_METHOD_IDS.map((id) => <option key={id} value={id}>{PAY_METHOD_LABEL[id] ? __snaT(PAY_METHOD_LABEL[id]) : id}</option>)}
          </Select>
        </Field>
      </div>
      <div className="grid grid-2">
        <Field label={`${__snaT('Montant')} (${currency})`}>
          <Input type="number" min={0} step={1} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} />
        </Field>
        <Field label={__snaT('Équivalent FCFA')}>
          <Input type="number" min={0} step={1} value={form.amountFcfa} onChange={(event) => setForm({ ...form, amountFcfa: event.target.value })} />
        </Field>
      </div>
      <div className="grid grid-2">
        <Field label={__snaT('Début de période')}>
          <Input type="date" value={form.periodStart} onChange={(event) => setForm({ ...form, periodStart: event.target.value })} />
        </Field>
        <Field label={__snaT('Fin de période')}>
          <Input type="date" value={form.periodEnd} onChange={(event) => setForm({ ...form, periodEnd: event.target.value })} />
        </Field>
      </div>
      <Field label={__snaT('Téléphone du payeur')}>
        <Input value={form.payerPhone} maxLength={40} onChange={(event) => setForm({ ...form, payerPhone: event.target.value })} />
      </Field>
      <Field label={__snaT('Note')}>
        <Textarea rows={2} maxLength={300} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} />
      </Field>
      <Field label={__snaT('Motif de la modification')} hint={__snaT('Obligatoire, inscrit au journal d’audit.')}>
        <Textarea rows={2} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
      </Field>
      <p className="tiny muted">{__snaT('Le reçu déjà émis n’est pas réécrit : la modification est tracée avec son motif. Les abonnements archivés ne sont pas modifiables.')}</p>
      <p className="tiny muted">{changed.length ? __snaT('{value1} champ(s) modifié(s).', { value1: changed.length }) : __snaT('Aucune modification.')}</p>
      <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
        <Button type="button" variant="ghost" onClick={onClose}>{__snaT('Annuler')}</Button>
        <Button type="submit" variant="primary" icon={Save} loading={save.isPending} disabled={!changed.length}>{__snaT('Enregistrer les modifications')}</Button>
      </div>
    </form>
  );
}

function TenantDrawer({
  tenantId, canManage, role, onClose, onChanged, onSubscribe, notify,
}: {
  tenantId: string | null;
  role: string;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => void;
  onSubscribe: (tenant: PlatformTenant) => void;
  notify: (message: string, kind: 'success' | 'error') => void;
}) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const queryClient = useQueryClient();
  const [manualOpen, setManualOpen] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [editingSubscription, setEditingSubscription] = useState<EditableSubscription | null>(null);
  const [temporary, setTemporary] = useState<{ email: string; url: string; expiresAt: string } | null>(null);
  const [confirm, setConfirm] = useState<'suspend' | 'reset' | null>(null);
  const [manual, setManual] = useState({ plan: 'pro', months: '1', method: 'especes', amount: '', note: '' });
  const [form, setForm] = useState({ name: '', email: '', phone: '', city: '', seats: '10' });

  const detail = useQuery({
    queryKey: ['platform', 'tenant', tenantId],
    queryFn: () => get<TenantDetailPayload>(`/platform/tenants/${tenantId}`),
    enabled: Boolean(tenantId),
  });

  const tenant = detail.data?.tenant;
  const access = tenant?.access;
  const meta = tenant ? (TENANT_STATUS[tenant.status] ?? { label: tenant.status, tone: 'neutral' as const }) : null;
  const pricing = useQuery({
    queryKey: ['platform', 'catalog-admin', tenant?.currency ?? 'XAF'],
    queryFn: () => get<PlatformCatalogResponse>(`/platform/catalog/admin?currency=${encodeURIComponent(tenant?.currency ?? 'XAF')}`),
    enabled: Boolean(tenant && ['owner', 'manager', 'finance', 'closer'].includes(role)),
    staleTime: 60_000,
  });
  const manualPlanInfo = pricing.data?.plans.find((item) => item.id === manual.plan);
  const isAnnualPlanId = (id: string) => pricing.data?.plans.find((item) => item.id === id)?.period === 'an';
  const manualIsAnnual = isAnnualPlanId(manual.plan);
  const manualTermMonths = manualIsAnnual ? 12 : Number(manual.months) || 1;

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['platform'] });
    void detail.refetch();
    onChanged();
  };

  const saveTenant = useMutation({
    mutationFn: (body: Record<string, unknown>) => patch(`/platform/tenants/${tenantId}`, body),
    onSuccess: (_result, body) => {
      const message = body.seats !== undefined
        ? __snaT('Limite de comptes d’équipe mise à jour.')
        : body.status === 'suspendu' ? __snaT('Accès coupé pour cet établissement.') : __snaT('Établissement mis à jour.');
      notify(message, 'success');
      if (body.seats !== undefined || body.name !== undefined) setEditOpen(false);
      refresh();
    },
    onError: (err) => notify((err instanceof ApiError ? err.message : __snaT('Modification impossible.')), 'error'),
  });

  const activate = useMutation({
    mutationFn: () => post<{ tenant: PlatformTenant }>(`/platform/tenants/${tenantId}/activate-manual`, {
      plan: manual.plan,
      months: manualTermMonths,
      method: manual.method,
      amount: manual.amount ? Number(manual.amount) : null,
      note: manual.note || null,
    }),
    onSuccess: () => {
      notify(__snaT('Abonnement activé. La direction a été prévenue.'), 'success');
      setManualOpen(false);
      refresh();
    },
    onError: (err) => notify((err instanceof ApiError ? err.message : __snaT('Activation impossible.')), 'error'),
  });

  const remind = useMutation({
    mutationFn: () => post<{ message?: string }>(`/platform/tenants/${tenantId}/remind`),
    onSuccess: (result) => notify(result?.message ?? __snaT('Relance envoyée.'), 'success'),
    onError: (err) => notify((err instanceof ApiError ? err.message : __snaT('Relance impossible.')), 'error'),
  });

  const resetAccess = useMutation({
    mutationFn: () => post<{ email: string; accessLink: { url: string; expiresAt: string }; mail?: string }>(`/platform/tenants/${tenantId}/owner/access`),
    onSuccess: (result) => {
      setTemporary({ email: result.email, url: result.accessLink.url, expiresAt: result.accessLink.expiresAt });
      refresh();
    },
    onError: (err) => notify((err instanceof ApiError ? err.message : __snaT('Réinitialisation impossible.')), 'error'),
  });

  const openEdit = () => {
    if (!tenant) return;
    setForm({
      name: tenant.name,
      email: tenant.email ?? '',
      phone: tenant.phone ?? '',
      city: tenant.city ?? '',
      seats: String(tenant.seats ?? 10),
    });
    setEditOpen(true);
  };

  return (
    <>
      <Drawer open={Boolean(tenantId)} onClose={onClose} label={__snaT("Fiche établissement")}>
        <div className="drawer-head">
          {tenant && <TenantLogo name={tenant.name} src={tenant.logoUrl} size={56} />}
          <div className="grow">
            <div className="tiny muted">{__snaT("Établissement")}</div>
            <h2>{tenant?.name ?? 'Chargement…'}</h2>
            <div className="row gap-8 wrap mt-4">
              {meta && <Badge tone={meta.tone} dot>{__snaT(meta.label)}</Badge>}
              {tenant?.plan && <Badge tone="neutral">{tenant.plan}</Badge>}
              <span className="tiny muted">{tenant?.country} · {tenant?.currency}</span>
            </div>
          </div>
          <IconButton icon={X} label={__snaT("Fermer")} onClick={onClose} />
        </div>

        {detail.isLoading || !tenant ? (
          <div className="drawer-body"><TableSkeleton rows={6} cols={2} /></div>
        ) : (
          <div className="drawer-body stack gap-16">
            <div className="grid grid-3">
              <div className="plat-fact"><span>{__snaT("Élèves")}</span><strong>{formatNumber(detail.data?.counts.students ?? 0)}</strong></div>
              <div className="plat-fact"><span>{__snaT("Classes")}</span><strong>{formatNumber(detail.data?.counts.classes ?? 0)}</strong></div>
              <div className="plat-fact"><span>{__snaT("Enseignants")}</span><strong>{formatNumber(detail.data?.counts.teachers ?? 0)}</strong></div>
            </div>

            <div className="plat-kv">
              <div><span>{__snaT("Type précis d’établissement")}</span><strong>{__snaT(institutionTypeLabel(tenant.institutionType))}</strong></div>
              <div><span>{<StaticText source={"Accès"} />}</span><strong>{__snaT(access?.blocked ? 'Coupé' : 'Ouvert')}</strong></div>
              <div>
                <span>{__snaT(tenant.status === 'essai' ? 'Essai' : 'Période payée')}</span>
                <strong>
                  {tenant.status === 'essai'
                    ? (tenant.trialEndsAt ? __snaT('Jusqu’au {date}', { date: formatDate(tenant.trialEndsAt) }) : '—')
                    : (tenant.paidUntil ? __snaT('Jusqu’au {date}', { date: formatDate(tenant.paidUntil) }) : __snaT('Sans échéance'))}
                </strong>
              </div>
              <div>
                <span>{__snaT('Comptes d’équipe actifs')}</span>
                <strong>{detail.data?.counts.teamUsers ?? 0} / {tenant.seats === 999 ? __snaT('illimité') : tenant.seats ?? '—'}</strong>
              </div>
              <div><span>{__snaT("Créé le")}</span><strong>{formatDate(tenant.createdAt)}</strong></div>
            </div>

            <div>
              <div className="plat-drawer-title">{__snaT("Actions")}</div>
              <div className="plat-actions-grid">
                <Button
                  variant="secondary"
                  icon={LogIn}
                  disabled={!['owner', 'manager', 'support'].includes(role)}
                  onClick={async () => {
                    try {
                      const url = await impersonationUrlForTenant(tenant.id);
                      if (url) {
                        preserveAuthForNextNavigation();
                        window.location.assign(url);
                      }
                    } catch (err) {
                      notify((err instanceof ApiError ? err.message : __snaT('Accès impossible.')), 'error');
                    }
                  }}
                >{<StaticText source={"Ouvrir l’espace"} />}</Button>
                <Button variant="secondary" icon={CreditCard} onClick={() => onSubscribe(tenant)} disabled={!['owner', 'manager', 'finance', 'closer'].includes(role)}>{<StaticText source={"Encaisser un abonnement"} />}</Button>
                <Button variant="primary" icon={CalendarPlus} onClick={() => setManualOpen(true)} disabled={!canManage}>{<StaticText source={"Abonnement manuel"} />}</Button>
                <Button variant="secondary" icon={Send} loading={remind.isPending} onClick={() => remind.mutate()} disabled={!['owner', 'manager', 'support', 'closer'].includes(role)}>{<StaticText source={"Relancer"} />}</Button>
                <Button variant="secondary" icon={KeyRound} onClick={() => setConfirm('reset')} disabled={!['owner', 'manager', 'support'].includes(role)}>{<StaticText source={"Réinitialiser l’accès"} />}</Button>
                {tenant.status === 'suspendu' ? (
                  <Button variant="soft" icon={Undo2} loading={saveTenant.isPending} onClick={() => saveTenant.mutate({ status: 'actif' })} disabled={!canManage}>{<StaticText source={"Réactiver l’accès"} />}</Button>
                ) : (
                  <Button variant="secondary" icon={CircleSlash} onClick={() => setConfirm('suspend')} disabled={!canManage}>{<StaticText source={"Couper l’accès"} />}</Button>
                )}
                <Button variant="ghost" icon={Pencil} onClick={openEdit} disabled={!canManage}>{<StaticText source={"Modifier les informations"} />}</Button>
              </div>
            </div>

            {temporary && (
              <div className="callout success">
                <KeyRound size={16} />
                <div className="grow">
                  <strong>{<StaticText source={"Lien d’accès créé — "} />}{temporary.email}</strong>
                  <p className="small">{<StaticText source={"Transmettez ce lien personnel à la direction : elle y choisit son mot de passe. Valable jusqu’au "} />}{new Date(temporary.expiresAt).toLocaleDateString('fr-FR')}, {<StaticText source={"à usage unique."} />}</p>
                  <code className="tiny" style={{ display: 'block', wordBreak: 'break-all' }}>{temporary.url}</code>
                </div>
                <Button size="sm" variant="secondary" icon={Copy} onClick={() => { void navigator.clipboard?.writeText(temporary.url); notify(__snaT('Lien copié.'), 'success'); }}>{<StaticText source={"Copier"} />}</Button>
              </div>
            )}

            <div>
              <div className="plat-drawer-title">{__snaT("Responsable")}</div>
              {detail.data?.owner ? (
                <div className="plat-kv">
                  <div><span>{__snaT("Nom")}</span><strong>{detail.data.owner.name}</strong></div>
                  <div><span>{<StaticText source={"E-mail"} />}</span><strong>{detail.data.owner.email}</strong></div>
                  <div><span>{__snaT("Téléphone")}</span><strong>{detail.data.owner.phone ?? tenant.phone ?? '—'}</strong></div>
                  <div><span>{<StaticText source={"Dernière connexion"} />}</span><strong>{detail.data.owner.lastLoginAt ? relativeTime(detail.data.owner.lastLoginAt) : __snaT('Jamais')}</strong></div>
                </div>
              ) : <p className="small muted">{<StaticText source={"Aucun compte de direction rattaché."} />}</p>}
            </div>

            <div>
              <div className="plat-drawer-title">{__snaT('Équipe : {count}', { count: detail.data?.users.length ?? 0 })}</div>
              <div className="plat-users">
                {(detail.data?.users ?? []).slice(0, 8).map((user) => (
                  <div key={user.id} className="plat-user-row">
                    <span className="plat-user-avatar">{initialsOf(user.name)}</span>
                    <div className="grow">
                      <strong>{user.name}</strong>
                      <span className="tiny muted">{user.email}</span>
                    </div>
                    <Badge tone="neutral">{user.role}</Badge>
                  </div>
                ))}
                {!detail.data?.users.length && <p className="small muted">{<StaticText source={"Aucun utilisateur."} />}</p>}
              </div>
            </div>

            <div>
              <div className="plat-drawer-title">{<StaticText source={"Historique d’abonnement"} />}</div>
              {!detail.data?.subscriptions.length ? (
                <p className="small muted">{<StaticText source={"Aucun abonnement enregistré — l’établissement est en essai ou n’a jamais payé."} />}</p>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th>{__snaT("Référence")}</th><th>{__snaT("Offre")}</th><th>{__snaT("Montant")}</th><th>{__snaT("Moyen")}</th><th>{__snaT("Période")}</th>{role === 'owner' && <th className="right">{__snaT("Action")}</th>}</tr></thead>
                    <tbody>
                      {detail.data.subscriptions.map((subscription) => (
                        <tr key={subscription.id}>
                          <td className="small strong nowrap">{subscription.reference}</td>
                          <td className="small">{subscription.plan}</td>
                          <td className="small nowrap">{formatCurrency(subscription.amount, subscription.currency)}</td>
                          <td className="small">{PAY_METHOD_LABEL[subscription.method] ? __snaT(PAY_METHOD_LABEL[subscription.method]) : subscription.method}</td>
                          <td className="small nowrap">{formatDate(subscription.periodStart)} → {formatDate(subscription.periodEnd)}</td>
                          {role === 'owner' && (
                            <td className="right"><Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditingSubscription(subscription)}>{__snaT('Modifier')}</Button></td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        )}
      </Drawer>
      <SubscriptionEditModal
        target={editingSubscription && tenantId ? { tenantId, currency: editingSubscription.currency, subscription: editingSubscription } : null}
        onClose={() => setEditingSubscription(null)}
      />

      <ConfirmDialog
        open={confirm === 'suspend'}
        onClose={() => setConfirm(null)}
        onConfirm={() => { saveTenant.mutate({ status: 'suspendu' }); setConfirm(null); }}
        loading={saveTenant.isPending}
        title={__snaT("Couper l’accès de cet établissement ?")}
        description={__snaT('Tous ses utilisateurs — direction, enseignants, parents — perdent immédiatement l’accès à l’espace. Les données sont conservées et l’accès peut être rendu à tout moment.')}
        confirmLabel={__snaT("Couper l’accès")}
      />

      <ConfirmDialog
        open={confirm === 'reset'}
        onClose={() => setConfirm(null)}
        onConfirm={() => { resetAccess.mutate(); setConfirm(null); }}
        loading={resetAccess.isPending}
        title={__snaT("Réinitialiser l’accès du responsable ?")}
        description={__snaT('Un mot de passe provisoire sera généré pour {email} et l’ancien cessera de fonctionner. Communiquez-le à la direction.', {
          email: detail.data?.owner?.email ?? 'le compte de direction',
        })}
        confirmLabel={__snaT('Générer un mot de passe')}
        danger={false}
      />

      <Modal
        open={manualOpen}
        onClose={() => setManualOpen(false)}
        title={__snaT("Abonnement manuel")}
        description={tenant ? __snaT('{name} · devise {currency}', { name: tenant.name, currency: tenant.currency }) : undefined}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setManualOpen(false)}>{__snaT("Annuler")}</Button>
            <Button variant="primary" icon={CalendarPlus} loading={activate.isPending} onClick={() => activate.mutate()}>{__snaT('Activer pour {count} mois', { count: manualTermMonths })}</Button>
          </>
        )}
      >
        <div className="stack gap-14">
          <div className="grid grid-2">
            <Field label={__snaT("Offre")}>
              <Select value={manual.plan} onChange={(event) => setManual((current) => ({
                ...current,
                plan: event.target.value,
                months: isAnnualPlanId(event.target.value) ? '12'
                  : isAnnualPlanId(current.plan) ? '1' : current.months,
              }))}>
                {(pricing.data?.plans ?? []).map((item) => (
                  <option key={item.id} value={item.id}>{item.name}</option>
                ))}
              </Select>
            </Field>
            <Field label={__snaT("Durée (mois)")} hint={manualIsAnnual
              ? __snaT('Offre annuelle : engagement fixe de {count} mois.', { count: manualTermMonths })
              : __snaT('S’ajoute à la période en cours si elle n’est pas terminée.')}>
              <Select value={manualIsAnnual ? '12' : manual.months}
                disabled={manualIsAnnual}
                onChange={(event) => setManual({ ...manual, months: event.target.value })}>
                {['1', '2', '3', '6', '12'].map((month) => <option key={month} value={month}>{month}{<StaticText source={" mois"} />}</option>)}
              </Select>
            </Field>
            <Field label={__snaT("Moyen")} hint={__snaT("« Offert » enregistre un montant nul (geste commercial).")}>
              <Select value={manual.method} onChange={(event) => setManual({ ...manual, method: event.target.value })}>
                <option value="especes">{<StaticText source={"Espèces"} />}</option>
                <option value="virement">{<StaticText source={"Virement"} />}</option>
                <option value="mobile_money">{<StaticText source={"Mobile Money"} />}</option>
                <option value="carte">{<StaticText source={"Carte bancaire"} />}</option>
                <option value="offert">{<StaticText source={"Offert"} />}</option>
              </Select>
            </Field>
            <Field
              label={__snaT("Montant encaissé")}
              hint={manual.method === 'offert'
                ? __snaT('Un abonnement offert sera enregistré à 0.')
                : __snaT('Laissez vide pour appliquer le tarif du catalogue{price}{loading}.', {
                  price: manualPlanInfo && tenant ? ` : ${planPriceLabel(manualPlanInfo, tenant.currency)}` : '',
                  loading: pricing.isLoading ? ` (${__snaT('chargement du tarif…')})` : '',
                })}
            >
              <Input
                inputMode="numeric"
                placeholder={__snaT("Automatique")}
                value={manual.amount}
                disabled={manual.method === 'offert'}
                onChange={(event) => setManual({ ...manual, amount: event.target.value.replace(/[^\d]/g, '') })}
              />
            </Field>
          </div>
          <Field label={__snaT("Note interne (facultatif)")}>
            <Input value={manual.note} onChange={(event) => setManual({ ...manual, note: event.target.value })} placeholder={__snaT("Ex. : paiement reçu au bureau, reçu n°123")} />
          </Field>
          <div className="callout">
            <CalendarPlus size={16} />
            <div>
              <strong>{<StaticText source={"L’accès s’ouvre immédiatement"} />}</strong>
              <p className="small">{<StaticText source={"La direction reçoit un e-mail et une notification avec la date de fin de période."} />}</p>
            </div>
          </div>
        </div>
      </Modal>

      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={__snaT("Informations de l’établissement")}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setEditOpen(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              icon={Save}
              loading={saveTenant.isPending}
              onClick={() => {
                saveTenant.mutate({
                  name: form.name,
                  email: form.email || null,
                  phone: form.phone || null,
                  city: form.city || null,
                  ...(role === 'owner' ? { seats: Number(form.seats) } : {}),
                });
              }}
            >{<StaticText source={"Enregistrer"} />}</Button>
          </>
        )}
      >
        <div className="stack gap-12">
          <Field label={__snaT("Nom de l’établissement")}>
            <Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </Field>
          <div className="grid grid-2">
            <Field label={__snaT("E-mail de contact")}>
              <Input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} />
            </Field>
            <Field label={__snaT("Téléphone")}>
              <Input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} />
            </Field>
            <Field label={__snaT("Ville")} hint={__snaT("Affichée dans l’annuaire public.")}>
              <Input value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} placeholder={__snaT("Ex. Brazzaville")} data-sna-i18n-placeholder={"Ex. Brazzaville"} />
            </Field>
            {role === 'owner' && (
              <Field
                label={__snaT('Comptes d’équipe autorisés')}
                hint={<StaticText
                  source="Actuellement {count} compte(s) actif(s). 999 = illimité; les comptes parents et élèves ne consomment pas ces sièges."
                  values={{ count: detail.data?.counts.teamUsers ?? 0 }}
                />}
              >
                <Input
                  type="number"
                  min={1}
                  max={999}
                  step={1}
                  value={form.seats}
                  onChange={(event) => setForm({ ...form, seats: event.target.value })}
                />
              </Field>
            )}
          </div>

          <div className="stack gap-10" style={{ marginTop: 14 }}>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={Boolean(tenant?.publicListing)}
                onChange={(event) => saveTenant.mutate({ publicListing: event.target.checked })}
              />
              <span><strong>{<StaticText source={"Visible dans l’annuaire public"} />}</strong>{<StaticText source={" — les familles peuvent trouver l’établissement."} />}</span>
            </label>
            <label className="checkbox">
              <input
                type="checkbox"
                checked={Boolean(tenant?.admissionsOpen)}
                onChange={(event) => saveTenant.mutate({ admissionsOpen: event.target.checked })}
              />
              <span><strong>{<StaticText source={"Demandes d’inscription en ligne ouvertes"} />}</strong>{<StaticText source={" — sinon le formulaire est fermé."} />}</span>
            </label>
          </div>
        </div>
      </Modal>
    </>
  );
}

/* ------------------------------ Établissements ---------------------------- */

function RoleWorkspace({ role, onNavigate }: { role: string; onNavigate: (tab: TabId) => void }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const workspace = useQuery({ queryKey: ['platform', 'workspace', role], queryFn: () => get<{ metrics: Record<string, number> }>('/platform/workspace') });
  const config: Record<string, { intro: string; metrics: [string, string][]; actions: [TabId, string][] }> = {
    support: { intro: 'Traitez les demandes, accompagnez les établissements et rétablissez leurs accès.', metrics: [['ouverts', 'Tickets ouverts'], ['enCours', 'Tickets en cours'], ['urgents', 'Tickets prioritaires'], ['acces', 'Demandes d’accès ouvertes']], actions: [['support', 'Traiter les tickets'], ['staff', 'Demandes d’accès'], ['tenants', 'Accompagner une école'], ['health', 'Vérifier les services']] },
    finance: { intro: 'Suivez les abonnements et les demandes de retrait ; les transferts restent manuels.', metrics: [['retraits', 'Retraits à traiter'], ['abonnements', 'Abonnements enregistrés'], ['tickets', 'Tickets de facturation ouverts']], actions: [['payments', 'Traiter les retraits'], ['subscriptions', 'Suivre les abonnements'], ['support', 'Tickets de facturation'], ['tenants', 'Consulter les établissements']] },
    marketing: { intro: 'Animez la communication et actualisez le site public.', metrics: [['abonnes', 'Abonnés actifs'], ['brouillons', 'Campagnes en brouillon'], ['campagnes', 'Campagnes envoyées']], actions: [['newsletter', 'Préparer une campagne'], ['content', 'Modifier le site public']] },
    closer: { intro: 'Accompagnez les prospects, créez les établissements et suivez leurs essais.', metrics: [['essais', 'Établissements en essai'], ['bloques', 'Accès bloqués'], ['actifs', 'Établissements actifs']], actions: [['tenants', 'Suivre les établissements']] },
    technique: { intro: 'Surveillez les services, traitez les tickets techniques et les SMS en échec.', metrics: [['ticketsTechniques', 'Tickets techniques ouverts'], ['smsEchecs', 'SMS en échec']], actions: [['health', 'Santé technique'], ['support', 'Tickets techniques'], ['sms', 'SMS & WhatsApp'], ['modules', 'Services par établissement']] },
  };
  const item = config[role];
  if (!item) return null;
  return <div className="stack gap-16">
    <div className="callout"><div><strong>{__snaT("Votre espace de travail")}</strong><p className="small">{__snaT(item.intro)}</p></div></div>
    {workspace.isError ? <div className="callout warning">{__snaT("Impossible de charger les indicateurs. Actualisez la page.")}</div> :
      <div className="grid grid-4">{item.metrics.map(([key, label]) => <StatCard key={key} label={__snaT(label)} value={workspace.isLoading ? '…' : formatNumber(workspace.data?.metrics[key] ?? 0)} icon={Activity} />)}</div>}
    <Card><div className="card-head"><h3>{__snaT("Actions de votre métier")}</h3></div><div className="card-body"><div className="plat-actions-grid">{item.actions.map(([tab, label]) => <Button key={label} variant="secondary" onClick={() => onNavigate(tab)}>{__snaT(label)}</Button>)}</div></div></Card>
  </div>;
}

function TenantLogo({ name, src, size = 42 }: { name: string; src?: string | null; size?: number }) {
  const [failed, setFailed] = useState(false);
  useEffect(() => setFailed(false), [src]);
  return (
    <span className="plat-tenant-logo" style={{ width: size, height: size }} aria-hidden="true">
      {src && !failed ? (
        <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(true)} />
      ) : <span>{initialsOf(name)}</span>}
    </span>
  );
}

function SchoolAdditionRequestsPanel({ onChanged }: { onChanged: () => void }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const [decisionTarget, setDecisionTarget] = useState<{ request: SchoolAdditionRequest; decision: 'approuve' | 'refuse' } | null>(null);
  const requests = useQuery({
    queryKey: ['platform', 'school-addition-requests'],
    queryFn: () => get<{ items: SchoolAdditionRequest[] }>('/platform/school-addition-requests'),
  });
  const decide = useMutation({
    mutationFn: (value: { id: string; decision: 'approuve' | 'refuse' }) =>
      patch<{ request: SchoolAdditionRequest; tenant: PlatformTenant | null }>(
        `/platform/school-addition-requests/${encodeURIComponent(value.id)}`,
        { decision: value.decision },
      ),
    onSuccess: (_result, variables) => {
      success(variables.decision === 'approuve'
        ? __snaT('Demande approuvée : le nouvel espace Pro a été créé.')
        : __snaT('Demande refusée. La direction sera informée dans l’application.'));
      setDecisionTarget(null);
      queryClient.invalidateQueries({ queryKey: ['platform', 'school-addition-requests'] });
      onChanged();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Impossible de traiter cette demande.')),
  });
  const items = requests.data?.items ?? [];
  const pendingCount = items.filter((item) => item.status === 'en_attente').length;

  return (
    <>
      <Card>
        <div className="card-head">
          <div>
            <h3>{__snaT('Demandes d’ajout d’établissement')}</h3>
            <p className="card-sub">{__snaT('Aucun espace ni SMS n’est créé tant qu’une demande n’est pas validée.')}</p>
          </div>
          <Badge tone={pendingCount ? 'warning' : 'neutral'}>{__snaT('En attente : {count}', { count: pendingCount })}</Badge>
        </div>
        <div className="card-body">
          {requests.isLoading ? <TableSkeleton rows={2} cols={4} /> : requests.isError ? (
            <div className="callout warning">{__snaT('Impossible de charger les demandes. Actualisez la page.')}</div>
          ) : !items.length ? (
            <p className="small muted">{__snaT('Aucune demande d’établissement.')}</p>
          ) : (
            <div className="stack gap-10">
              {items.map((item) => (
                <div key={item.id} className="row gap-12 wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-start', padding: '12px 0', borderTop: '1px solid var(--line)' }}>
                  <div className="grow" style={{ minWidth: 190 }}>
                    <div className="row gap-8 wrap" style={{ alignItems: 'center' }}>
                      <strong>{item.name}</strong>
                      <Badge tone={item.status === 'en_attente' ? 'warning' : item.status === 'approuve' ? 'success' : 'danger'}>
                        {__snaT(item.status === 'en_attente' ? 'En attente' : item.status === 'approuve' ? 'Approuvée' : 'Refusée')}
                      </Badge>
                    </div>
                    <div className="small muted mt-4">{item.requesterName} · {item.requesterEmail ?? '—'} · {item.sourceTenantName ?? item.sourceTenantId}</div>
                    <div className="tiny muted mt-4">{institutionTypeLabel(item.institutionType)} · {item.country} · {item.currency} · {item.sourcePlan} · {formatDate(item.createdAt)}</div>
                    <div className="tiny muted mt-4">{item.email ?? '—'}{item.phone ? ` · ${item.phone}` : ''}{item.city ? ` · ${item.city}` : ''}</div>
                    {item.reviewNote && <div className="tiny muted mt-4">{__snaT('Note de décision :')} {item.reviewNote}</div>}
                    {item.schoolId && <div className="tiny muted mt-4">{__snaT('Espace créé')} · {item.schoolId}</div>}
                  </div>
                  {item.status === 'en_attente' && (
                    <div className="row gap-8 wrap">
                      <Button size="sm" variant="primary" icon={Check} disabled={decide.isPending}
                        onClick={() => setDecisionTarget({ request: item, decision: 'approuve' })}>
                        {__snaT('Approuver et créer')}
                      </Button>
                      <Button size="sm" variant="danger" icon={XCircle} disabled={decide.isPending}
                        onClick={() => setDecisionTarget({ request: item, decision: 'refuse' })}>
                        {__snaT('Refuser')}
                      </Button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>
      <ConfirmDialog
        open={Boolean(decisionTarget)}
        onClose={() => setDecisionTarget(null)}
        onConfirm={() => decisionTarget && decide.mutate({ id: decisionTarget.request.id, decision: decisionTarget.decision })}
        loading={decide.isPending}
        title={decisionTarget?.decision === 'approuve' ? __snaT('Approuver la demande ?') : __snaT('Refuser la demande ?')}
        description={decisionTarget?.decision === 'approuve'
          ? __snaT('Un espace Pro vide sera créé pour {name}, rattaché à la direction, avec un essai de 7 jours. Aucun SMS ne sera envoyé.', { name: decisionTarget.request.name })
          : __snaT('La demande de {name} sera clôturée et la direction recevra une notification.', { name: decisionTarget?.request.name ?? '' })}
        confirmLabel={decisionTarget?.decision === 'approuve' ? __snaT('Approuver et créer') : __snaT('Refuser la demande')}
        danger={decisionTarget?.decision !== 'approuve'}
      />
    </>
  );
}

function TenantsTab({ role, canManage, onChanged }: { role: string; canManage: boolean; onChanged: () => void }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const tenantStatusLabel = (status: string) => {
    const label = TENANT_STATUS[status]?.label;
    return label ? __snaT(label) : status;
  };
  const { success, error: toastError } = useToast();
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [target, setTarget] = useState<TenantSummary | null>(null);
  const [creating, setCreating] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [deletingTenant, setDeletingTenant] = useState<PlatformTenant | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState('');
  const [deleteReason, setDeleteReason] = useState('');
  const [reviewedArchiveId, setReviewedArchiveId] = useState('');

  const archiveHistory = useQuery({
    queryKey: ['platform', 'tenant-archives'],
    queryFn: () => get<{ total: number; items: TenantArchiveSummary[] }>('/platform/tenant-archives'),
    enabled: role === 'owner',
  });

  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'tenants', search, status],
    queryFn: () => get<{ items: PlatformTenant[] }>(`/platform/tenants${qs({ search, status })}`),
  });

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => patch(`/platform/tenants/${id}`, body),
    onSuccess: (_result, variables) => {
      success((variables.body.status === 'suspendu' ? __snaT('Établissement suspendu.') : __snaT('Établissement mis à jour.')));
      onChanged();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Modification impossible.'))),
  });

  const prepareTenantArchive = useMutation({
    mutationFn: ({ tenant, reason }: { tenant: PlatformTenant; reason: string }) =>
      post<{ archive: { id: string; status: string } }>(`/platform/tenants/${tenant.id}/archive`, {
        reason: reason.trim() || undefined,
      }),
    onSuccess: (_result, variables) => {
      setReviewedArchiveId('');
      success(__snaT('Archive complète préparée. Téléchargez-la et vérifiez son contenu avant toute suppression.'), variables.tenant.name);
      onChanged();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Préparation de l’archive impossible. Aucune suppression n’a été effectuée.'))),
  });

  const removeTenant = useMutation({
    mutationFn: ({ tenant, archiveId, confirmation, reason }: {
      tenant: PlatformTenant; archiveId: string; confirmation: string; reason: string;
    }) => del<{ archive: { id: string } }>(`/platform/tenants/${tenant.id}`, {
      archiveId,
      confirmation,
      reason: reason.trim() || undefined,
    }),
    onSuccess: (_result, variables) => {
      success(__snaT('Établissement supprimé et archivé.'), variables.tenant.name);
      setDeletingTenant(null);
      setDeleteConfirmation('');
      setDeleteReason('');
      setReviewedArchiveId('');
      onChanged();
    },
    onError: (err) => {
      setReviewedArchiveId('');
      toastError((err instanceof ApiError ? err.message : __snaT('Suppression non confirmée. Vérifiez l’archive et l’état de l’établissement avant de réessayer.')));
      onChanged();
    },
  });

  const remind = useMutation({
    mutationFn: (tenant: PlatformTenant) => post<{ ok: boolean; message: string; sent: { email: string | null; sms: string | null } }>(
      `/platform/tenants/${tenant.id}/remind`, {},
    ),
    onSuccess: (result) => {
      if (result.ok) success(result.message);
      else toastError(result.message);
      onChanged();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Relance impossible.'))),
  });

  const [confirmBulkReminder, setConfirmBulkReminder] = useState(false);
  const [bulkReminderPreview, setBulkReminderPreview] = useState<BulkReminderResponse | null>(null);
  const [bulkReminderResult, setBulkReminderResult] = useState<BulkReminderResponse | null>(null);
  const previewBulkReminder = useMutation({
    mutationFn: () => post<BulkReminderResponse>('/platform/tenants/reminders/bulk', { dryRun: true }),
    onSuccess: (result) => {
      setBulkReminderPreview(result);
      if (!result.eligibleTenants) {
        success(__snaT('Aucun établissement avec un contact disponible.'));
        return;
      }
      setConfirmBulkReminder(true);
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Prévisualisation impossible.'))),
  });
  const sendBulkReminder = useMutation({
    mutationFn: () => post<BulkReminderResponse>('/platform/tenants/reminders/bulk', { dryRun: false }),
    onSuccess: (result) => {
      setBulkReminderResult(result);
      setConfirmBulkReminder(false);
      success(__snaT('Relance groupée traitée. Consultez les résultats ci-dessous.'));
      onChanged();
    },
    onError: (err) => toastError((err instanceof ApiError
      ? err.message
      : __snaT('Résultat inconnu. Vérifiez les journaux e-mail et SMS avant toute nouvelle tentative.'))),
  });

  const items = data?.items ?? [];
  const preparedArchive = deletingTenant
    ? archiveHistory.data?.items.find((archive) => archive.tenantId === deletingTenant.id && archive.status === 'prepared') ?? null
    : null;
  const reminderMail = bulkReminderResult?.delivery?.email;
  const reminderSms = bulkReminderResult?.delivery?.sms;
  const reminderStatusLabel = (status: string | null) => {
    if (!status) return '—';
    const labels: Record<string, string> = {
      envoye: 'Envoyé', en_attente: 'En attente', simule: 'Simulé',
      echec: 'Échec', bloque_abonnement: 'Bloqué par abonnement',
    };
    return labels[status] ? __snaT(labels[status]) : status;
  };
  const bulkReminderDescription = bulkReminderPreview
    ? __snaT(
      'Cette relance va envoyer {emails} e-mail(s) et {sms} SMS à {eligible} établissement(s). {withoutContact} établissement(s) sans contact seront ignorés. Les essais, les comptes expirés et les établissements sans abonnement payé restent inclus; le SMS de relance est financé par la plateforme.',
      {
        emails: bulkReminderPreview.recipients.email,
        sms: bulkReminderPreview.recipients.sms,
        eligible: bulkReminderPreview.eligibleTenants,
        withoutContact: bulkReminderPreview.withoutContact,
      },
    )
    : undefined;

  return (
    <div className="stack gap-16">
      {['owner', 'manager'].includes(role) && <SchoolAdditionRequestsPanel onChanged={onChanged} />}
      {role === 'owner' && (
        <Card className="card-pad">
          <div className="row gap-12 wrap" style={{ justifyContent: 'space-between' }}>
            <div>
              <h3>{__snaT('Relance groupée des établissements')}</h3>
              <p className="small muted">{__snaT('Prévisualisez puis contactez tous les établissements disposant d’un e-mail ou d’un téléphone. Les essais et abonnements non payés sont inclus; aucun message réel ne part avant votre confirmation.')}</p>
            </div>
            <Button
              variant="primary"
              icon={Send}
              loading={previewBulkReminder.isPending || sendBulkReminder.isPending}
              disabled={previewBulkReminder.isPending || sendBulkReminder.isPending}
              onClick={() => { setBulkReminderResult(null); previewBulkReminder.mutate(); }}
            >{__snaT('Préparer la relance groupée')}</Button>
          </div>
          {bulkReminderResult && (
            <div className="stack gap-12 mt-12">
              <div className="grid grid-4">
                <StatCard label={__snaT('Établissements avec contact')} value={`${bulkReminderResult.eligibleTenants}/${bulkReminderResult.totalTenants}`} icon={Building2} />
                <StatCard
                  label={__snaT('E-mails : envoyés / en attente / échec')}
                  value={`${reminderMail?.envoye ?? 0} / ${reminderMail?.en_attente ?? 0} / ${reminderMail?.echec ?? 0}`}
                  icon={Mail}
                />
                <StatCard
                  label={__snaT('SMS : envoyés / en attente / simulés / bloqués / échecs')}
                  value={`${reminderSms?.envoye ?? 0} / ${reminderSms?.en_attente ?? 0} / ${reminderSms?.simule ?? 0} / ${reminderSms?.bloque_abonnement ?? 0} / ${reminderSms?.echec ?? 0}`}
                  icon={MessageSquare}
                />
                <StatCard label={__snaT('Sans contact')} value={bulkReminderResult.withoutContact} icon={AlertTriangle} />
              </div>
              <details>
                <summary className="small strong">{__snaT('Résultats par établissement')}</summary>
                <div className="table-wrap mt-12">
                  <table className="table">
                    <thead><tr><th>{__snaT('Établissement')}</th><th>{__snaT('État d’accès')}</th><th>{__snaT('E-mail')}</th><th>{__snaT('SMS')}</th></tr></thead>
                    <tbody>
                      {(bulkReminderResult.details ?? []).map((item) => (
                        <tr key={item.tenantId}>
                          <td>{item.tenantName}</td>
                          <td>{__snaT(item.accessStatus)}</td>
                          <td>{reminderStatusLabel(item.email)}</td>
                          <td>{reminderStatusLabel(item.sms)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {bulkReminderResult.detailsTruncated && <p className="tiny muted">{__snaT('Affichage limité aux 200 premiers établissements; les journaux conservent tous les envois.')}</p>}
              </details>
            </div>
          )}
        </Card>
      )}
      <Card className="card-pad">
        <div className="row gap-10 wrap">
          <Input
            placeholder={__snaT("Rechercher un établissement, un pays, un e-mail…")}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            style={{ maxWidth: 340 }}
          />
          <Select value={status} onChange={(event) => setStatus(event.target.value)} style={{ maxWidth: 190 }}>
            <option value="">{<StaticText source={"Tous les statuts"} />}</option>
            <option value="essai">{<StaticText source={"Essai"} />}</option>
            <option value="actif">{<StaticText source={"Actif"} />}</option>
            <option value="expire">{<StaticText source={"Expiré"} />}</option>
            <option value="suspendu">{<StaticText source={"Suspendu"} />}</option>
          </Select>
          <div className="grow" />
          <Badge tone="neutral">{__snaT('Établissements : {count}', { count: items.length })}</Badge>
          <Button
            variant="secondary"
            icon={Download}
            disabled={!items.length}
            onClick={() => downloadCsv(
              datedFilename('etablissements-plateforme'),
              items,
              [
                { header: 'Nom', value: (tenant: PlatformTenant) => tenant.name },
                { header: 'Pays', value: (tenant: PlatformTenant) => tenant.country },
                { header: 'Devise', value: (tenant: PlatformTenant) => tenant.currency },
                { header: 'Statut', value: (tenant: PlatformTenant) => tenantStatusLabel(tenant.status) },
                { header: 'Offre', value: (tenant: PlatformTenant) => tenant.plan ?? '' },
                { header: __snaT('Comptes d’équipe actifs'), value: (tenant: PlatformTenant) => tenant.users ?? 0 },
                { header: 'Contact', value: (tenant: PlatformTenant) => tenant.owner?.email ?? tenant.email ?? '' },
                { header: 'Créé le', value: (tenant: PlatformTenant) => (tenant.createdAt ? String(tenant.createdAt).slice(0, 10) : '') },
              ],
            )}
          >{<StaticText source={"Exporter"} />}</Button>
          <Button variant="primary" icon={Plus} disabled={!['owner', 'manager', 'closer'].includes(role)} onClick={() => setCreating(true)}>{<StaticText source={"Nouvel établissement"} />}</Button>
        </div>
        <div className="row gap-6 wrap mt-12">
          {[
            { id: '', label: 'Tous' },
            { id: 'actif', label: 'Actifs' },
            { id: 'essai', label: 'En essai' },
            { id: 'expire', label: 'Expirés' },
            { id: 'suspendu', label: 'Suspendus' },
          ].map((filter) => (
            <button
              key={filter.id || 'all'}
              type="button"
              className={`chip-filter${status === filter.id ? ' active' : ''}`}
              onClick={() => setStatus(filter.id)}
            >
              {__snaT(filter.label)}
            </button>
          ))}
        </div>
      </Card>

      <Card>
        {isLoading ? (
          <div className="card-body"><TableSkeleton rows={5} cols={5} /></div>
        ) : !items.length ? (
          <div className="card-body"><EmptyState title={__snaT("Aucun établissement")} description={__snaT("Ajustez la recherche ou invitez un nouvel établissement à s'inscrire.")} icon={Building2} /></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT("Établissement")}</th>
                  <th>{__snaT("Pays")}</th>
                  <th>{__snaT("Statut")}</th>
                  <th>{__snaT("Offre")}</th>
                  <th>{__snaT('Comptes d’équipe')}</th>
                  <th>{__snaT("Créé le")}</th>
                  <th className="right">{__snaT("Actions")}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((tenant) => {
                  const meta = TENANT_STATUS[tenant.status] ?? { label: tenant.status, tone: 'neutral' as const };
                  return (
                    <tr key={tenant.id}>
                      <td>
                        <div className="plat-tenant-cell">
                          <TenantLogo name={tenant.name} src={tenant.logoUrl} />
                          <div className="plat-tenant-name">
                            <button type="button" className="cell-link" onClick={() => setDetailId(tenant.id)}>
                              {tenant.name}
                            </button>
                            <div className="tiny muted">{tenant.owner?.email ?? tenant.email}</div>
                          </div>
                        </div>
                      </td>
                      <td>
                        <div>{tenant.country}</div>
                        <div className="tiny muted">{tenant.currency}</div>
                      </td>
                      <td>
                        <Badge tone={meta.tone} dot>{tenantStatusLabel(tenant.status)}</Badge>
                        {tenant.access?.status === 'essai' && (
                          <div className="tiny muted">{tenant.access.daysLeft}{<StaticText source={" j restants"} />}</div>
                        )}
                      </td>
                      <td>{tenant.plan ?? '—'}</td>
                      <td>
                        <strong>{tenant.users ?? 0}</strong>
                        <div className="tiny muted">
                          <StaticText source="sur {limit}" values={{ limit: tenant.seats === 999 ? __snaT('illimité') : tenant.seats ?? '—' }} />
                        </div>
                      </td>
                      <td>{formatDate(tenant.createdAt)}</td>
                      <td>
                        <div className="row gap-6" style={{ justifyContent: 'flex-end' }}>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={LogIn}
                            onClick={async () => {
                              try {
                                const url = await impersonationUrlForTenant(tenant.id);
                                if (url) {
                                  preserveAuthForNextNavigation();
                                  window.location.assign(url);
                                }
                              } catch (err) {
                                toastError((err instanceof ApiError ? err.message : __snaT('Accès impossible.')));
                              }
                            }}
                          >{<StaticText source={"Ouvrir"} />}</Button>
                          <Button size="sm" variant="ghost" icon={Send} loading={remind.isPending && remind.variables?.id === tenant.id} onClick={() => remind.mutate(tenant)}>{<StaticText source={"Relancer"} />}</Button>
                          <Button size="sm" variant="soft" icon={Settings2} onClick={() => setDetailId(tenant.id)}>{<StaticText source={"Gérer"} />}</Button>
                          {role === 'owner' && (
                            <>
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={History}
                                loading={prepareTenantArchive.isPending && prepareTenantArchive.variables?.tenant.id === tenant.id}
                                disabled={prepareTenantArchive.isPending}
                                onClick={() => prepareTenantArchive.mutate({ tenant, reason: '' })}
                              >{__snaT('Préparer archive')}</Button>
                              <Button
                                size="sm"
                                variant="danger"
                                icon={Trash2}
                                onClick={() => {
                                  setDeletingTenant(tenant);
                                  setDeleteConfirmation('');
                                  setDeleteReason('');
                                  setReviewedArchiveId('');
                                }}
                              >{__snaT('Supprimer')}</Button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {['owner', 'manager', 'support'].includes(role) && <SandboxesPanel role={role} />}
      {role === 'owner' && <TenantArchivesPanel />}

      <ConvertModal tenant={target} onClose={() => setTarget(null)} onDone={() => { onChanged(); setTarget(null); }} />
      <CreateTenantModal
        open={creating}
        onClose={() => setCreating(false)}
        onDone={() => { onChanged(); }}
        notify={(message, kind) => (kind === 'error' ? toastError(message) : success(message))}
      />
      <TenantDrawer
        tenantId={detailId}
        role={role}
        canManage={canManage}
        onClose={() => setDetailId(null)}
        onChanged={() => { onChanged(); }}
        onSubscribe={(tenant) => setTarget(tenant)}
        notify={(message, kind) => (kind === 'error' ? toastError(message) : success(message))}
      />
      {role === 'owner' && (
        <ConfirmDialog
          open={confirmBulkReminder}
          onClose={() => setConfirmBulkReminder(false)}
          onConfirm={() => sendBulkReminder.mutate()}
          loading={sendBulkReminder.isPending}
          title={__snaT('Confirmer la relance groupée ?')}
          description={bulkReminderDescription}
          confirmLabel={__snaT('Envoyer les relances')}
          danger={false}
        />
      )}

      {role === 'owner' && deletingTenant && (
        <Modal
          open
          onClose={() => {
            if (removeTenant.isPending || prepareTenantArchive.isPending) return;
            setDeletingTenant(null);
            setDeleteConfirmation('');
            setDeleteReason('');
            setReviewedArchiveId('');
          }}
          title={__snaT('Supprimer un établissement')}
          description={__snaT('Consultez et vérifiez l’archive complète avant de confirmer cette suppression.')}
          footer={(
            <>
              <Button
                variant="ghost"
                disabled={removeTenant.isPending || prepareTenantArchive.isPending}
                onClick={() => {
                  setDeletingTenant(null);
                  setDeleteConfirmation('');
                  setDeleteReason('');
                  setReviewedArchiveId('');
                }}
              >{__snaT('Annuler')}</Button>
              <Button
                variant="danger"
                icon={Trash2}
                loading={removeTenant.isPending}
                disabled={!preparedArchive || reviewedArchiveId !== preparedArchive.id
                  || deleteConfirmation.trim() !== deletingTenant.name.trim()
                  || prepareTenantArchive.isPending || archiveHistory.isLoading}
                onClick={() => {
                  if (!preparedArchive) return;
                  removeTenant.mutate({
                    tenant: deletingTenant,
                    archiveId: preparedArchive.id,
                    confirmation: deleteConfirmation,
                    reason: deleteReason,
                  });
                }}
              >{__snaT('Supprimer définitivement')}</Button>
            </>
          )}
        >
          <div className="stack gap-14 tenant-delete-confirmation">
            <div className="callout" style={{ borderColor: 'var(--danger)' }}>
              <AlertTriangle size={17} />
              <div>
                <strong>{deletingTenant.name}</strong>
                <p className="small">
                  {__snaT('Les fiches scolaires et les données opérationnelles seront retirées. Les comptes partagés avec une autre école resteront actifs.')}
                </p>
              </div>
            </div>
            {archiveHistory.isLoading ? (
              <div className="callout"><History size={16} /><span className="small">{__snaT('Vérification de l’archive préparée…')}</span></div>
            ) : archiveHistory.isError ? (
              <div className="callout warning"><AlertTriangle size={16} /><span className="small">{__snaT('Impossible de vérifier l’historique des archives. Actualisez avant de continuer.')}</span></div>
            ) : preparedArchive ? (
              <div className="callout success tenant-delete-archive-review">
                <ShieldCheck size={17} />
                <div className="stack gap-8 grow">
                  <div>
                    <strong>{__snaT('Archive complète prête à examiner')}</strong>
                    <p className="tiny muted">
                      {__snaT('Préparée le')} {formatDateTime(preparedArchive.archivedAt)} · {' '}
                      {formatNumber(Object.values(preparedArchive.rowCounts ?? {}).reduce((sum, count) => sum + Number(count || 0), 0))} {__snaT('lignes archivées')}
                    </p>
                  </div>
                  <div className="row gap-8 wrap">
                    <Button variant="secondary" size="sm" icon={Download} onClick={() => downloadTenantArchive(preparedArchive.id)}>
                      {__snaT('Télécharger et vérifier le JSON')}
                    </Button>
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={RefreshCw}
                      loading={prepareTenantArchive.isPending}
                      disabled={prepareTenantArchive.isPending}
                      onClick={() => prepareTenantArchive.mutate({ tenant: deletingTenant, reason: deleteReason })}
                    >{__snaT('Actualiser l’archive')}</Button>
                  </div>
                  <label className="checkbox small">
                    <input
                      type="checkbox"
                      checked={reviewedArchiveId === preparedArchive.id}
                      onChange={(event) => setReviewedArchiveId(event.target.checked ? preparedArchive.id : '')}
                    />
                    <span>{__snaT('J’ai téléchargé et vérifié cette archive avant suppression.')}</span>
                  </label>
                </div>
              </div>
            ) : (
              <div className="callout warning tenant-delete-archive-review">
                <History size={17} />
                <div className="stack gap-8 grow">
                  <div>
                    <strong>{__snaT('Aucune archive préparée')}</strong>
                    <p className="small">{__snaT('Préparez d’abord une archive complète. Elle restera consultable dans l’historique et devra être vérifiée avant toute suppression.')}</p>
                  </div>
                  <Button
                    variant="secondary"
                    icon={History}
                    loading={prepareTenantArchive.isPending}
                    disabled={prepareTenantArchive.isPending}
                    onClick={() => prepareTenantArchive.mutate({ tenant: deletingTenant, reason: deleteReason })}
                  >{__snaT('Préparer l’archive complète')}</Button>
                </div>
              </div>
            )}
            <div className="callout">
              <ShieldCheck size={16} />
              <div className="small">
                {__snaT('Les mots de passe, secrets MFA, sessions, jetons d’accès, liens de paiement actifs, codes de vérification, identifiants OAuth et corps des e-mails/SMS sortants sont exclus de l’archive.')}
              </div>
            </div>
            <Field label={__snaT('Saisissez exactement le nom de l’établissement')} htmlFor="tenant-delete-confirmation">
              <Input
                id="tenant-delete-confirmation"
                autoComplete="off"
                autoCapitalize="none"
                spellCheck={false}
                value={deleteConfirmation}
                onChange={(event) => setDeleteConfirmation(event.target.value)}
                placeholder={deletingTenant.name}
              />
            </Field>
            <Field label={__snaT('Motif (facultatif)')} htmlFor="tenant-delete-reason">
              <Textarea
                id="tenant-delete-reason"
                rows={3}
                maxLength={500}
                value={deleteReason}
                onChange={(event) => setDeleteReason(event.target.value)}
                placeholder={__snaT('Ex. fermeture définitive ou établissement de test')}
              />
            </Field>
          </div>
        </Modal>
      )}

    </div>
  );
}

type SandboxSummary = {
  id: string; name: string; ownerEmail: string | null; createdAt: string;
  expiresAt: string | null; validatedAt: string | null;
  status: 'active' | 'expiree' | 'validee'; students: number; admins: number;
};

type TenantArchiveSummary = {
  id: string;
  tenantId: string;
  tenantName: string;
  archivedAt: string;
  deletedAt: string | null;
  deletedByName: string | null;
  status: 'prepared' | 'deleted' | string;
  rowCounts: Record<string, number>;
};

function downloadTenantArchive(archiveId: string) {
  const link = document.createElement('a');
  link.href = `/api/platform/tenant-archives/${encodeURIComponent(archiveId)}/export`;
  link.target = '_blank';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
}

/** Archives privées : aucune donnée d'élève n'est chargée tant qu'on ne télécharge pas. */
function TenantArchivesPanel() {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string) => translate(__snaLanguage, text);
  const queryClient = useQueryClient();
  const [restoring, setRestoring] = useState<TenantArchiveSummary | null>(null);
  const archives = useQuery({
    queryKey: ['platform', 'tenant-archives'],
    queryFn: () => get<{ total: number; items: TenantArchiveSummary[] }>('/platform/tenant-archives'),
  });
  const items = archives.data?.items ?? [];

  return (
    <Card className="tenant-archives-card">
      <div className="card-head">
        <div>
          <h3>{__snaT('Archives et historique des établissements')}</h3>
          <p className="card-sub">{__snaT('Vérifiez une archive préparée avant suppression; les archives des établissements supprimés restent téléchargeables ici.')}</p>
        </div>
        <Badge tone="neutral">{archives.data?.total ?? 0}</Badge>
      </div>
      {archives.isLoading ? (
        <div className="card-body"><TableSkeleton rows={3} cols={4} /></div>
      ) : archives.isError ? (
        <div className="card-body"><div className="callout warning">{__snaT('Impossible de charger les archives. Actualisez la page.')}</div></div>
      ) : !items.length ? (
        <div className="card-body"><EmptyState title={__snaT('Aucune archive')} description={__snaT('Les archives préparées et les établissements supprimés apparaîtront ici.')} icon={History} /></div>
      ) : (
        <div className="tenant-archive-list">
          {items.map((archive) => {
            const rows = Object.values(archive.rowCounts ?? {}).reduce((sum, count) => sum + Number(count || 0), 0);
            const summary = Object.entries(archive.rowCounts ?? {})
              .filter(([, count]) => Number(count) > 0)
              .slice(0, 5)
              .map(([table, count]) => `${table.replace(/_/g, ' ')} : ${count}`)
              .join(' · ');
            return (
              <article className="tenant-archive-row" key={archive.id}>
                <div className="tenant-archive-main">
                  <div className="row gap-8 wrap">
                    <strong>{archive.tenantName}</strong>
                    <Badge tone={archive.status === 'deleted' ? 'success' : 'warning'} dot>
                      {archive.status === 'deleted' ? __snaT('Supprimé') : __snaT('Archive préparée — suppression à vérifier')}
                    </Badge>
                  </div>
                  <div className="tiny muted mt-4">
                    {archive.deletedAt
                      ? `${__snaT('Supprimé le')} ${formatDateTime(archive.deletedAt)}`
                      : `${__snaT('Archive créée le')} ${formatDateTime(archive.archivedAt)}`}
                    {archive.deletedByName ? ` · ${__snaT('par')} ${archive.deletedByName}` : ''}
                    {` · ${rows} ${__snaT('lignes archivées')}`}
                  </div>
                  {summary && <div className="tiny muted tenant-archive-counts">{summary}</div>}
                </div>
                <div className="row gap-8 wrap">
                  <Button
                    variant="secondary"
                    icon={Download}
                    onClick={() => downloadTenantArchive(archive.id)}
                  >{__snaT('Télécharger JSON')}</Button>
                  {archive.status === 'deleted' && (
                    <Button variant="soft" icon={Undo2} onClick={() => setRestoring(archive)}>
                      {__snaT('Réintégrer')}
                    </Button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {restoring && (
        <RestoreTenantDialog
          archive={restoring}
          onClose={() => setRestoring(null)}
          onRestored={() => {
            setRestoring(null);
            void queryClient.invalidateQueries({ queryKey: ['platform', 'tenant-archives'] });
            void queryClient.invalidateQueries({ queryKey: ['platform', 'tenants'] });
          }}
        />
      )}
    </Card>
  );
}

/** Démonstrations créées par les établissements : suivi, validation et expiration. */
function SandboxesPanel({ role }: { role: string }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const queryClient = useQueryClient();
  const canValidate = role === 'owner' || role === 'manager';
  const sandboxes = useQuery({
    queryKey: ['platform', 'sandboxes'],
    queryFn: () => get<{ items: SandboxSummary[] }>('/platform/sandboxes'),
  });
  const validate = useMutation({
    mutationFn: (id: string) => post(`/platform/sandboxes/${encodeURIComponent(id)}/validate`, {}),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['platform', 'sandboxes'] });
    },
  });
  const items = sandboxes.data?.items ?? [];
  const statusLabel: Record<SandboxSummary['status'], string> = {
    active: __snaT('Démonstration active'),
    expiree: __snaT('Démonstration expirée'),
    validee: __snaT('Validée'),
  };
  return (
    <Card className="sandboxes-card">
      <div className="card-head">
        <div>
          <h3>{__snaT('Démonstrations des établissements')}</h3>
          <p className="card-sub">{__snaT('Espaces isolés créés depuis la page Démonstration. Ils expirent après 14 jours et n’envoient ni e-mail réel ni demande de paiement.')}</p>
        </div>
        <Badge tone="neutral">{items.length}</Badge>
      </div>
      {sandboxes.isLoading ? (
        <div className="card-body"><TableSkeleton rows={2} cols={4} /></div>
      ) : sandboxes.isError ? (
        <div className="card-body"><div className="callout warning">{__snaT('Impossible de charger les démonstrations. Actualisez la page.')}</div></div>
      ) : !items.length ? (
        <div className="card-body"><EmptyState title={__snaT('Aucune démonstration')} description={__snaT('Les démonstrations créées par les établissements apparaîtront ici.')} icon={Info} /></div>
      ) : (
        <div className="tenant-archive-list">
          {items.map((sandbox) => (
            <article className="tenant-archive-row" key={sandbox.id}>
              <div className="tenant-archive-main">
                <div className="row gap-8 wrap">
                  <strong>{sandbox.name}</strong>
                  <Badge tone={sandbox.status === 'expiree' ? 'danger' : sandbox.status === 'validee' ? 'success' : 'warning'} dot>
                    {statusLabel[sandbox.status]}
                  </Badge>
                </div>
                <div className="tiny muted mt-4">
                  {sandbox.ownerEmail} · {__snaT('Créée le {date}', { date: formatDateTime(sandbox.createdAt) })}
                  {sandbox.expiresAt ? ` · ${__snaT('Expire le {date}', { date: formatDateTime(sandbox.expiresAt) })}` : ''}
                  {` · ${__snaT('{count} élève(s)', { count: sandbox.students })}`}
                </div>
              </div>
              {canValidate && sandbox.status !== 'validee' && (
                <Button variant="soft" icon={ShieldCheck} loading={validate.isPending} onClick={() => validate.mutate(sandbox.id)}>
                  {__snaT('Valider')}
                </Button>
              )}
            </article>
          ))}
        </div>
      )}
    </Card>
  );
}

/** Réintégration d'un établissement supprimé : nom exact et motif, aucune donnée modifiée en cas d'échec. */
function RestoreTenantDialog({
  archive, onClose, onRestored,
}: { archive: TenantArchiveSummary; onClose: () => void; onRestored: () => void }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const [confirmation, setConfirmation] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { success } = useToast();
  const restore = useMutation({
    mutationFn: () => post<{ ok: boolean; rowsRestored: number; accountsNote: string }>(
      `/platform/tenant-archives/${encodeURIComponent(archive.id)}/restore`,
      { confirmation, reason },
    ),
    onSuccess: (result) => {
      setError(null);
      onRestored();
      success(__snaT('Établissement réintégré : {rows} lignes restaurées.', { rows: result.rowsRestored }));
    },
    onError: (err) => setError(err instanceof Error ? err.message : __snaT('Réintégration impossible.')),
  });
  const ready = confirmation.trim() === archive.tenantName.trim() && reason.trim().length >= 5;
  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="restore-tenant-title">
      <div className="modal">
        <h3 id="restore-tenant-title">{__snaT('Réintégrer')} {archive.tenantName}</h3>
        <p className="tiny muted">
          {__snaT('Les données sont restaurées depuis l’archive. Les mots de passe ne sont pas dans l’archive : la direction devra recevoir un lien d’accès sécurisé.')}
        </p>
        <Field label={__snaT('Tapez le nom exact de l’établissement')} htmlFor="restore-confirm">
          <Input id="restore-confirm" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} />
        </Field>
        <Field label={__snaT('Motif (5 caractères minimum)')} htmlFor="restore-reason">
          <Input id="restore-reason" value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {error && <div className="callout warning">{error}</div>}
        <div className="row gap-8 end">
          <Button variant="ghost" onClick={onClose}>{__snaT('Annuler')}</Button>
          <Button variant="primary" icon={Undo2} disabled={!ready} loading={restore.isPending} onClick={() => restore.mutate()}>
            {__snaT('Réintégrer')}
          </Button>
        </div>
      </div>
    </div>
  );
}

/* --------------------------- Nouvel établissement ------------------------- */

function CreateTenantModal({
  open, onClose, onDone, notify,
}: { open: boolean; onClose: () => void; onDone: () => void; notify: (message: string, kind?: 'success' | 'error') => void }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const [form, setForm] = useState({
    name: '', kind: 'ecole' as 'ecole' | 'universite' | 'mixte', institutionType: 'ecole',
    country: 'Congo-Brazzaville', countryCode: 'CG', currency: 'XAF', ownerName: '', email: '', phone: '', plan: 'pro',
  });
  const [result, setResult] = useState<{ accessLink: { url: string; expiresAt: string }; email: string; emailStatus: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const create = useMutation({
    mutationFn: () => post<{ accessLink: { url: string; expiresAt: string }; owner: { email: string }; emailStatus: string }>('/platform/tenants', {
      ...form, phone: form.phone || null,
    }),
    onSuccess: (data) => {
      setResult({ accessLink: data.accessLink, email: data.owner.email, emailStatus: data.emailStatus });
      notify(__snaT('Établissement créé — transmettez le lien d’accès à la direction.'));
      onDone();
    },
    onError: (err) => notify((err instanceof ApiError ? err.message : __snaT('Création impossible.')), 'error'),
  });

  const currentCountry = COUNTRIES.find((entry) => entry.code === form.countryCode)
    ?? COUNTRIES.find((entry) => entry.name === form.country);

  const close = () => {
    setResult(null);
    setCopied(false);
    setForm({ ...form, name: '', ownerName: '', email: '', phone: '' });
    onClose();
  };

  return (
    <Modal open={open} onClose={close} title={__snaT(result ? 'Espace créé' : 'Créer un établissement')} wide>
      {result ? (
        <div className="stack gap-16">
          <div className="callout success">
            <Check size={17} />
            <div>
              <strong>{<StaticText source={"Le compte est prêt."} />}</strong>
              <p className="small">
                {result.emailStatus === 'envoye'
                  ? __snaT('Le lien d’accès a été envoyé à {email}.', { email: result.email })
                  : __snaT("L'e-mail n'a pas pu partir : transmettez ce lien personnel au responsable.")}
              </p>
            </div>
          </div>
          <Card className="card-pad" style={{ background: 'var(--surface-2)' }}>
            <div className="stack gap-8">
              <div className="row gap-8" style={{ justifyContent: 'space-between' }}>
                <div>
                  <div className="tiny muted">{<StaticText source={"Identifiant"} />}</div>
                  <div className="strong">{result.email}</div>
                </div>
              </div>
              <div className="stack gap-6">
                <div className="tiny muted">{<StaticText source={"Lien d’accès personnel (usage unique, 72 h)"} />}</div>
                <div className="row gap-8" style={{ alignItems: 'center' }}>
                  <code className="tiny" style={{ wordBreak: 'break-all', flex: 1 }}>{result.accessLink.url}</code>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={copied ? Check : Copy}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(result.accessLink.url);
                        setCopied(true);
                      } catch { notify(__snaT('Copie impossible : sélectionnez le texte.'), 'error'); }
                    }}
                  >
                    {__snaT(copied ? 'Copié' : 'Copier')}
                  </Button>
                </div>
              </div>
            </div>
          </Card>
          <p className="tiny muted"><StaticText source="La direction choisit elle-même son mot de passe depuis ce lien. Aucun mot de passe n’est transmis." /></p>
          <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={close}>{__snaT("Fermer")}</Button>
          </div>
        </div>
      ) : (
        <form className="stack gap-14" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
          <Field label={__snaT("Nom de l'établissement")}>
            <Input required value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder={__snaT("Complexe scolaire Les Étoiles")} />
          </Field>
          <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <Field label={__snaT("Périmètre pédagogique")}>
              <Select value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value as typeof form.kind })}>
                <option value="ecole">{<StaticText source={"École"} />}</option>
                <option value="universite">{<StaticText source={"Université"} />}</option>
                <option value="mixte">{<StaticText source={"École + université"} />}</option>
              </Select>
            </Field>
            <Field label={__snaT("Pays")}>
              <Select
                value={form.countryCode}
                onChange={(event) => {
                  const country = COUNTRIES.find((entry) => entry.code === event.target.value);
                  setForm({
                    ...form,
                    countryCode: event.target.value,
                    country: country?.name ?? form.country,
                    currency: country?.currency ?? form.currency,
                  });
                }}
              >
                {COUNTRIES.map((country) => (
                  <option key={country.code} value={country.code}>{country.name} — {country.currency}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Field
            label={__snaT("Type précis d’établissement")}
            hint={__snaT("Catégorie descriptive affichée dans l’annuaire public.")}
          >
            <Select value={form.institutionType} onChange={(event) => setForm({ ...form, institutionType: event.target.value })}>
              {INSTITUTION_TYPE_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>{__snaT(option.label)}</option>
              ))}
            </Select>
          </Field>
          <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <Field label={__snaT("Responsable")}>
              <Input required value={form.ownerName} onChange={(event) => setForm({ ...form, ownerName: event.target.value })} placeholder={__snaT("Nom & prénom")} />
            </Field>
            <Field label={__snaT("Adresse e-mail")}>
              <Input required type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="direction@ecole.cg" />
            </Field>
          </div>
          <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <Field label={__snaT("Téléphone")} hint={__snaT("Facultatif")}>
              <Input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+242 06 000 00 00" />
            </Field>
            <Field label={__snaT("Offre")} hint={__snaT('Devise : {currency}', { currency: currentCountry?.currency ?? form.currency })}>
              <Select value={form.plan} onChange={(event) => setForm({ ...form, plan: event.target.value })}>
                <option value="essentiel">{<StaticText source={"Essentiel"} />}</option>
                <option value="pro">{<StaticText source={"Pro"} />}</option>
                <option value="universite">{<StaticText source={"Université"} />}</option>
              </Select>
            </Field>
          </div>
          <p className="tiny muted">{<StaticText source={"Un mot de passe provisoire est généré automatiquement et envoyé au responsable."} />}</p>
          <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
            <Button type="button" variant="secondary" onClick={close}>{__snaT("Annuler")}</Button>
            <Button type="submit" variant="primary" icon={Plus} loading={create.isPending}>{<StaticText source={"Créer l'espace"} />}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function ConvertModal({ tenant, onClose, onDone }: { tenant: TenantSummary | null; onClose: () => void; onDone: () => void }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const [plan, setPlan] = useState('pro');
  const [method, setMethod] = useState('mobile_money');
  const [phone, setPhone] = useState('');
  const catalog = useQuery({
    queryKey: ['platform', 'catalog-admin', tenant?.currency ?? 'XAF'],
    queryFn: () => get<PlatformCatalogResponse>(`/platform/catalog/admin?currency=${encodeURIComponent(tenant?.currency ?? 'XAF')}`),
    enabled: Boolean(tenant),
    staleTime: 60_000,
  });
  const selectedPlan = catalog.data?.plans.find((item) => item.id === plan);

  const activate = useMutation({
    mutationFn: () => {
      if (!tenant || !selectedPlan) throw new Error('Chargez le catalogue avant d’activer une offre.');
      if (selectedPlan.manualOnly) {
        return post(`/platform/tenants/${tenant.id}/activate-manual`, {
          plan, months: selectedPlan.period === 'an' ? 12 : 1,
          method, phone: phone || null, amount: null,
          note: 'Activation manuelle depuis la fiche établissement.',
        });
      }
      return post(`/platform/tenants/${tenant.id}/subscribe`, { plan, method, phone: phone || null });
    },
    onSuccess: () => {
      success((selectedPlan?.manualOnly
        ? __snaT("Abonnement {value1} enregistré et activé manuellement pour {value2}.", { value1: selectedPlan.name ?? plan, value2: tenant?.name ?? '' })
        : __snaT("Abonnement {value1} activé pour {value2}.", { value1: selectedPlan?.name ?? plan, value2: tenant?.name ?? '' })));
      onDone();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Activation impossible.'))),
  });

  return (
    <Modal
      open={Boolean(tenant)}
      onClose={onClose}
      title={__snaT("Activer un abonnement")}
      description={tenant ? __snaT('{name} · devise {currency}', { name: tenant.name, currency: tenant.currency }) : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{__snaT("Annuler")}</Button>
          <Button
            variant="primary"
            icon={ShieldCheck}
            loading={activate.isPending}
            disabled={!selectedPlan || catalog.isLoading}
            onClick={() => activate.mutate()}
          >
            {__snaT(selectedPlan?.manualOnly ? 'Enregistrer et activer manuellement' : 'Activer l’offre')}
          </Button>
        </>
      }
    >
      <div className="stack gap-14">
        <Field label={__snaT("Offre")}>
          <Select value={plan} onChange={(event) => setPlan(event.target.value)} disabled={catalog.isLoading}>
            {(catalog.data?.plans ?? []).map((item) => (
              <option key={item.id} value={item.id}>
                {item.name} — {planPriceLabel(item, tenant?.currency ?? 'XAF')} / {__snaT(item.period === 'an' ? 'an' : 'mois')}
                {item.manualOnly ? ` · ${__snaT('activation manuelle')}` : ''}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={__snaT("Moyen de paiement")}>
          <Select value={method} onChange={(event) => setMethod(event.target.value)}>
            {METHODS.map((item) => <option key={item.id} value={item.id}>{__snaT(item.label)}</option>)}
          </Select>
        </Field>
        {method === 'mobile_money' && (
          <Field label={__snaT("Numéro Mobile Money")} hint={__snaT("Facultatif si le client a déjà communiqué son numéro.")}>
            <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+242 06 000 00 00" />
          </Field>
        )}
        <p className="tiny muted">
          {selectedPlan?.manualOnly
            ? __snaT('Tarif catalogue interne : {price}. L’équipe enregistre puis active l’offre annuelle manuellement.', {
              price: planPriceLabel(selectedPlan, tenant?.currency ?? 'XAF'),
            })
            : __snaT('Le montant du catalogue sera enregistré dans la devise de l’établissement (équivalent FCFA conservé pour les statistiques).')}
        </p>
      </div>
    </Modal>
  );
}

/* --------------------------------- Équipe -------------------------------- */

/* Rôles personnalisés (propriétaire seul). Le rôle de base fixe les droits ; le nom et la description sont ceux de la fonction. */
function CustomRolesPanel({ roles, onChanged }: { roles: PlatformCustomRole[]; onChanged: () => void }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const [draft, setDraft] = useState<{ label: string; scope: string; baseRole: PlatformRole }>({ label: '', scope: '', baseRole: 'support' });
  const baseRoles = (Object.keys(PLATFORM_ROLE_LABEL) as PlatformRole[]).filter((role) => role !== 'owner');

  const create = useMutation({
    mutationFn: () => post('/platform/staff-roles', { label: draft.label.trim(), scope: draft.scope.trim(), baseRole: draft.baseRole }),
    onSuccess: () => {
      success(__snaT('Rôle créé.'), __snaT('Il peut être attribué dès maintenant aux agents.'));
      setDraft({ label: '', scope: '', baseRole: 'support' });
      onChanged();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Création impossible.'))),
  });

  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: { label?: string; scope?: string; baseRole?: PlatformRole; status?: 'actif' | 'archive' } }) =>
      patch(`/platform/staff-roles/${id}`, body),
    onSuccess: () => { success(__snaT('Rôle mis à jour.')); onChanged(); },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Modification impossible.'))),
  });

  return (
    <Card>
      <div className="card-head">
        <h3>{<StaticText source={"Rôles personnalisés"} />}</h3>
        <Badge tone="neutral">{roles.length}</Badge>
      </div>
      <div className="card-body stack gap-10">
        <p className="small muted">{__snaT("Créez une fonction (par exemple « Chargé de formation »). Ses droits sont ceux du rôle de base choisi. Un rôle archivé ne peut plus être attribué ; les agents qui le portent gardent leur accès jusqu'à leur changement de rôle.")}</p>
        <div className="grid grid-3">
          <Field label={__snaT("Nom du rôle")}>
            <Input value={draft.label} maxLength={60} placeholder={__snaT("Ex. Chargé de formation")}
              onChange={(event) => setDraft((current) => ({ ...current, label: event.target.value }))} />
          </Field>
          <Field label={__snaT("Rôle de base (droits)")}>
            <Select value={draft.baseRole} onChange={(event) => setDraft((current) => ({ ...current, baseRole: event.target.value as PlatformRole }))}>
              {baseRoles.map((role) => (
                <option key={role} value={role}>{__snaT(PLATFORM_ROLE_LABEL[role])}</option>
              ))}
            </Select>
          </Field>
          <Field label={__snaT("Description")}>
            <Input value={draft.scope} maxLength={200} placeholder={__snaT("Ce que fait cette fonction")}
              onChange={(event) => setDraft((current) => ({ ...current, scope: event.target.value }))} />
          </Field>
        </div>
        <div className="row gap-8">
          <Button size="sm" variant="primary" icon={Plus} loading={create.isPending}
            disabled={draft.label.trim().length < 2} onClick={() => create.mutate()}>{<StaticText source={"Créer le rôle"} />}</Button>
        </div>
        {roles.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{<StaticText source={"Rôle"} />}</th>
                  <th>{__snaT("Droits (rôle de base)")}</th>
                  <th>{__snaT("Statut")}</th>
                  <th className="right">{__snaT("Actions")}</th>
                </tr>
              </thead>
              <tbody>
                {roles.map((role) => (
                  <tr key={role.id}>
                    <td>
                      <div className="strong">{role.label}</div>
                      <div className="tiny muted">{role.scope}</div>
                    </td>
                    <td>
                      <Select value={role.baseRole} disabled={role.status === 'archive'} style={{ maxWidth: 190 }}
                        onChange={(event) => update.mutate({ id: role.id, body: { baseRole: event.target.value as PlatformRole } })}>
                        {baseRoles.map((item) => (
                          <option key={item} value={item}>{__snaT(PLATFORM_ROLE_LABEL[item])}</option>
                        ))}
                      </Select>
                    </td>
                    <td>
                      <Badge tone={role.status === 'archive' ? 'neutral' : 'success'} dot>
                        {__snaT(role.status === 'archive' ? 'Archivé' : 'Actif')}
                      </Badge>
                    </td>
                    <td>
                      <div className="row gap-6" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" variant="ghost" icon={role.status === 'archive' ? Power : Ban}
                          onClick={() => update.mutate({ id: role.id, body: { status: role.status === 'archive' ? 'actif' : 'archive' } })}>
                          {__snaT(role.status === 'archive' ? 'Réactiver' : 'Archiver')}
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </Card>
  );
}

/* Modification des informations d'un agent : nom, e-mail et téléphone. Le rôle se change dans la liste. */
function StaffEditDialog({ member, saving, onClose, onSave }: {
  member: PlatformStaff | null; saving: boolean; onClose: () => void;
  onSave: (body: { name: string; email: string; phone: string | null }) => void;
}) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const [name, setName] = useState(member?.name ?? '');
  const [email, setEmail] = useState(member?.email ?? '');
  const [phone, setPhone] = useState(member?.phone ?? '');
  useEffect(() => {
    setName(member?.name ?? '');
    setEmail(member?.email ?? '');
    setPhone(member?.phone ?? '');
  }, [member?.id]);
  const valid = name.trim().length >= 2 && /\S+@\S+\.\S+/.test(email.trim());
  return (
    <Modal
      open={Boolean(member)}
      onClose={onClose}
      title={__snaT('Modifier les informations')}
      description={__snaT('Nom, adresse e-mail et téléphone de cet agent. Son rôle se modifie dans la liste.')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>{__snaT('Annuler')}</Button>
          <Button
            variant="primary"
            icon={Save}
            loading={saving}
            disabled={!valid}
            onClick={() => onSave({ name: name.trim(), email: email.trim(), phone: phone.trim() || null })}
          >
            {<StaticText source={"Enregistrer"} />}
          </Button>
        </>
      }
    >
      <div className="form-grid">
        <Field label={__snaT('Nom complet')}>
          <Input value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label={__snaT('Adresse e-mail')}>
          <Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} />
        </Field>
        <Field label={__snaT('Téléphone')}>
          <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+242 06 000 00 00" />
        </Field>
      </div>
      <p className="tiny muted">{__snaT('Le changement d’adresse e-mail prend effet à la prochaine connexion.')}</p>
    </Modal>
  );
}

function StaffTab({ canWrite, isOwner, onChanged }: { canWrite: boolean; isOwner: boolean; onChanged: () => void }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const [open, setOpen] = useState(false);
  const [form, setForm] = useState<{ name: string; email: string; platformRole: PlatformRole; customRoleId: string | null; phone: string }>({
    name: '', email: '', platformRole: 'support', customRoleId: null, phone: '',
  });
  const [tempLink, setTempLink] = useState<{ url: string; expiresAt: string } | null>(null);
  const [staffSearch, setStaffSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [cardMember, setCardMember] = useState<PlatformStaff | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'staff'],
    queryFn: () => get<{ items: PlatformStaff[]; customRoles?: PlatformCustomRole[] }>('/platform/staff'),
  });

  const create = useMutation({
    mutationFn: () => post<{ member: PlatformStaff; accessLink?: { url: string; expiresAt: string } | null }>('/platform/staff', {
      name: form.name, email: form.email, phone: form.phone || null,
      ...(form.customRoleId ? { customRoleId: form.customRoleId } : { platformRole: form.platformRole }),
    }),
    onSuccess: (result) => {
      success(__snaT("{value1} a rejoint l'équipe.", { value1: result.member.name }));
      setTempLink(result.accessLink ?? null);
      setForm({ name: '', email: '', platformRole: 'support', customRoleId: null, phone: '' });
      onChanged();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Création impossible.'))),
  });

  const updateRole = useMutation({
    mutationFn: ({ id, ...body }: { id: string; platformRole?: PlatformRole; customRoleId?: string | null }) => patch(`/platform/staff/${id}`, body),
    onSuccess: () => { success(__snaT('Rôle mis à jour.')); onChanged(); },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Modification impossible.'))),
  });

  /*
   * Suspendre plutôt que supprimer : l'agent garde son historique (audit,
   * tickets traités) et peut être réactivé si la collaboration reprend.
   */
  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'actif' | 'suspendu' }) => patch(`/platform/staff/${id}`, { status }),
    onSuccess: (_result, variables) => {
      success((variables.status === 'suspendu' ? __snaT('Agent suspendu') : __snaT('Agent réactivé')),
        variables.status === 'suspendu'
          ? __snaT('Ses sessions sont fermées immédiatement ; son historique est conservé.')
          : __snaT('Il peut se reconnecter dès maintenant.'));
      onChanged();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Modification impossible.'))),
  });

  const [editing, setEditing] = useState<PlatformStaff | null>(null);
  const updateInfo = useMutation({
    mutationFn: ({ id, ...body }: { id: string; name: string; email: string; phone: string | null }) => patch(`/platform/staff/${id}`, body),
    onSuccess: () => { success(__snaT('Informations mises à jour.')); setEditing(null); onChanged(); },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Modification impossible.'))),
  });

  const remove = useMutation({
    mutationFn: (id: string) => del(`/platform/staff/${id}`),
    onSuccess: () => { success(__snaT('Agent retiré de la plateforme.')); onChanged(); },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Suppression impossible.'))),
  });

  const items = data?.items ?? [];
  const customRoles = data?.customRoles ?? [];
  const activeCustomRoles = customRoles.filter((role) => role.status === 'actif');
  const normalizedSearch = staffSearch.trim().toLowerCase();
  const visibleItems = items.filter((member) => {
    const matchesSearch = !normalizedSearch
      || member.name.toLowerCase().includes(normalizedSearch)
      || member.email.toLowerCase().includes(normalizedSearch);
    const matchesRole = !roleFilter
      || (roleFilter.startsWith('custom:')
        ? member.customRoleId === roleFilter.slice('custom:'.length)
        : !member.customRoleId && member.platformRole === roleFilter);
    const matchesStatus = !statusFilter || member.status === statusFilter;
    return matchesSearch && matchesRole && matchesStatus;
  });

  return (
    <div className="stack gap-16">
      <div className="grid grid-4">
        {(Object.keys(PLATFORM_ROLE_LABEL) as PlatformRole[]).filter((role) => role !== 'owner').map((role) => {
          const Icon = ROLE_ICON[role];
          const count = items.filter((member) => member.platformRole === role).length;
          return (
            <Card key={role} className="card-pad role-card">
              <div className="row gap-8">
                <span className="role-banner-icon"><Icon size={15} /></span>
                <strong className="grow">{__snaT(PLATFORM_ROLE_LABEL[role])}</strong>
                <Badge tone="neutral">{count}</Badge>
              </div>
              <p className="small muted" style={{ marginTop: 8 }}>{__snaT(ROLE_MISSION[role])}</p>
              <div className="row gap-6 wrap" style={{ marginTop: 10 }}>
                {ROLE_CAPS[role].map((id) => <span key={id} className="pill-soft">{__snaT(TABS.find((t) => t.id === id)?.label ?? id)}</span>)}
              </div>
            </Card>
          );
        })}
      </div>

      {isOwner && <CustomRolesPanel roles={customRoles} onChanged={onChanged} />}

      <Card>
        <div className="card-head">
          <h3>{<StaticText source={"Agents de la plateforme"} />}</h3>
          <div className="row gap-8">
            <Badge tone="neutral">{items.length}</Badge>
            <Button size="sm" variant="primary" icon={UserPlus} onClick={() => { setTempLink(null); setOpen(true); }} disabled={!canWrite}>{<StaticText source={"Ajouter un agent"} />}</Button>
          </div>
        </div>
        <div className="card-body stack gap-10">
          <div className="grid grid-3">
            <Field label={__snaT("Rechercher un agent")}>
              <Input
                value={staffSearch}
                onChange={(event) => setStaffSearch(event.target.value)}
                placeholder={__snaT("Nom ou adresse e-mail")}
              />
            </Field>
            <Field label={__snaT("Filtrer par rôle")}>
              <Select value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)}>
                <option value="">{<StaticText source={"Tous les rôles"} />}</option>
                {(Object.keys(PLATFORM_ROLE_LABEL) as PlatformRole[]).map((role) => (
                  <option key={role} value={role}>{__snaT(PLATFORM_ROLE_LABEL[role])}</option>
                ))}
                {activeCustomRoles.map((role) => (
                  <option key={role.id} value={`custom:${role.id}`}>{role.label}</option>
                ))}
              </Select>
            </Field>
            <Field label={<StaticText source={"Filtrer par statut"} />}>
              <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                <option value="">{<StaticText source={"Tous les statuts"} />}</option>
                <option value="actif">{<StaticText source={"Actifs"} />}</option>
                <option value="suspendu">{<StaticText source={"Suspendus"} />}</option>
              </Select>
            </Field>
          </div>
          <div className="row gap-8 wrap small muted">
            <span>{visibleItems.length}{<StaticText source={" agent(s) affiché(s) sur "} />}{items.length}.</span>
            {(staffSearch || roleFilter || statusFilter) && (
              <Button size="sm" variant="ghost" onClick={() => {
                setStaffSearch(''); setRoleFilter(''); setStatusFilter('');
              }}>{<StaticText source={"Effacer les filtres"} />}</Button>
            )}
          </div>
        </div>
        {isLoading ? (
          <div className="card-body"><TableSkeleton rows={4} cols={4} /></div>
        ) : !items.length ? (
          <div className="card-body"><EmptyState title={__snaT("Aucun agent")} description={__snaT("Ajoutez les personnes qui accompagnent les établissements.")} icon={Users} /></div>
        ) : !visibleItems.length ? (
          <div className="card-body"><EmptyState title={__snaT("Aucun agent correspondant")} description={__snaT("Modifiez ou effacez les filtres pour afficher d'autres agents.")} icon={Search} /></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{<StaticText source={"Agent"} />}</th>
                  <th>{__snaT("Rôle")}</th>
                  <th>{__snaT("Statut")}</th>
                  <th>{<StaticText source={"Dernière connexion"} />}</th>
                  <th>{__snaT("Créé le")}</th>
                  <th className="right">{__snaT("Actions")}</th>
                </tr>
              </thead>
              <tbody>
                {visibleItems.map((member) => (
                  <tr key={member.id}>
                    <td>
                      <div className="strong">{member.name}</div>
                      <div className="tiny muted">{member.email}</div>
                    </td>
                    <td>
                      <Select
                        value={member.customRoleId ? `custom:${member.customRoleId}` : member.platformRole}
                        disabled={!canWrite || member.platformRole === 'owner'}
                        onChange={(event) => {
                          const value = event.target.value;
                          if (value.startsWith('custom:')) updateRole.mutate({ id: member.id, customRoleId: value.slice('custom:'.length) });
                          else updateRole.mutate({ id: member.id, platformRole: value as PlatformRole, customRoleId: null });
                        }}
                        style={{ maxWidth: 190 }}
                      >
                        {(Object.keys(PLATFORM_ROLE_LABEL) as PlatformRole[]).filter((role) => role !== 'owner' || member.platformRole === 'owner').map((role) => (
                          <option key={role} value={role}>{__snaT(PLATFORM_ROLE_LABEL[role])}</option>
                        ))}
                        {customRoles
                          .filter((role) => role.status === 'actif' || role.id === member.customRoleId)
                          .map((role) => (
                            <option key={role.id} value={`custom:${role.id}`}>{role.label}{role.status === 'archive' ? ` (${__snaT('archivé')})` : ''}</option>
                          ))}
                      </Select>
                    </td>
                    <td>
                      <Badge tone={member.status === 'suspendu' ? 'danger' : 'success'} dot>
                        {__snaT(member.status === 'suspendu' ? 'Suspendu' : 'Actif')}
                      </Badge>
                    </td>
                    <td>{member.lastLoginAt ? formatDateTime(member.lastLoginAt) : __snaT('Jamais')}</td>
                    <td>{formatDate(member.createdAt)}</td>
                    <td>
                      <div className="row gap-6" style={{ justifyContent: 'flex-end' }}>
                        {isOwner && (
                          <IconButton icon={CreditCard} label={__snaT('Carte de l’agent')} onClick={() => setCardMember(member)} />
                        )}
                        <IconButton
                          icon={Pencil}
                          label={__snaT('Modifier les informations')}
                          disabled={!canWrite || member.platformRole === 'owner'}
                          onClick={() => setEditing(member)}
                        />
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={member.status === 'suspendu' ? Power : Ban}
                          disabled={!canWrite || member.platformRole === 'owner'}
                          loading={setStatus.isPending && setStatus.variables?.id === member.id}
                          onClick={() => {
                            const next = member.status === 'suspendu' ? 'actif' : 'suspendu';
                            if (next === 'suspendu' && !window.confirm(__snaT('Suspendre {name} ? Ses sessions seront fermées.', { name: member.name }))) return;
                            setStatus.mutate({ id: member.id, status: next });
                          }}
                        >
                          {__snaT(member.status === 'suspendu' ? 'Réactiver' : 'Suspendre')}
                        </Button>
                        <IconButton
                          icon={Trash2}
                          label={__snaT("Retirer cet agent")}
                          tone="danger"
                          disabled={!canWrite || member.platformRole === 'owner'}
                          onClick={() => { if (window.confirm(__snaT('Retirer {name} de l’équipe ?', { name: member.name }))) remove.mutate(member.id); }}
                        />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(cardMember)}
        onClose={() => setCardMember(null)}
        title={__snaT('Carte de l’agent')}
        description={cardMember ? `${cardMember.name} — ${cardMember.roleLabel ?? __snaT('Équipe plateforme')}` : undefined}
        footer={<Button variant="ghost" onClick={() => setCardMember(null)}>{__snaT('Fermer')}</Button>}
      >
        {cardMember && <StaffCardDialog memberId={cardMember.id} canManage={isOwner} />}
      </Modal>

      <StaffEditDialog
        member={editing}
        saving={updateInfo.isPending}
        onClose={() => setEditing(null)}
        onSave={(body) => { if (editing) updateInfo.mutate({ id: editing.id, ...body }); }}
      />

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={__snaT("Ajouter un agent")}
        description={__snaT('Chaque agent dispose de son propre espace et de ses accès selon son rôle.')}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(false)}>{__snaT("Fermer")}</Button>
            <Button variant="primary" icon={Plus} loading={create.isPending} onClick={() => create.mutate()} disabled={!form.name || !form.email}>{<StaticText source={"Créer le compte"} />}</Button>
          </>
        }
      >
        <div className="stack gap-14">
          <div className="form-grid">
            <Field label={__snaT("Nom complet")}>
              <Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder={__snaT("Ex. Léa Mouyabi")} />
            </Field>
            <Field label={__snaT("Adresse e-mail")}>
              <Input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="prenom.nom@schoolnet.academy" />
            </Field>
            <Field label={__snaT("Rôle")}>
              <Select
                value={form.customRoleId ? `custom:${form.customRoleId}` : form.platformRole}
                onChange={(event) => {
                  const value = event.target.value;
                  if (value.startsWith('custom:')) setForm({ ...form, customRoleId: value.slice('custom:'.length) });
                  else setForm({ ...form, platformRole: value as PlatformRole, customRoleId: null });
                }}
              >
                {(Object.keys(PLATFORM_ROLE_LABEL) as PlatformRole[]).filter((role) => role !== 'owner').map((role) => (
                  <option key={role} value={role}>{__snaT(PLATFORM_ROLE_LABEL[role])}</option>
                ))}
                {(data?.customRoles ?? []).filter((role) => role.status === 'actif').map((role) => (
                  <option key={role.id} value={`custom:${role.id}`}>{role.label}</option>
                ))}
              </Select>
            </Field>
            <Field label={__snaT("Téléphone")}>
              <Input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+242 06 000 00 00" />
            </Field>
          </div>
          <p className="tiny muted">{__snaT(ROLE_MISSION[form.platformRole])}</p>
          {tempLink && (
            <div className="callout success">
              <ShieldCheck size={16} />
              <div>
                <strong>{<StaticText source={"Lien d’accès personnel créé"} />}</strong>
                <p className="small"><StaticText source="Lien à usage unique, valable 72 heures : le membre choisit lui-même son mot de passe." /></p>
                <code className="tiny" style={{ wordBreak: 'break-all' }}>{tempLink.url}</code>
              </div>
            </div>
          )}
        </div>
      </Modal>
    </div>
  );
}

/* ------------------------------- Abonnements ------------------------------ */

function SubscriptionsTab({ onChanged, canArchive, canManagePlans = false, canEditCustomPlans = false, canEdit = false, canRunAutomation = false }: { onChanged: () => void; canArchive: boolean; canManagePlans?: boolean; canEditCustomPlans?: boolean; canEdit?: boolean; canRunAutomation?: boolean }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const methodLabel = (id: string) => {
    const label = METHODS.find((method) => method.id === id)?.label;
    return label ? __snaT(label) : id;
  };
  const { success, error: toastError } = useToast();
  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'subscriptions'],
    queryFn: () => get<{ items: SubscriptionInvoice[]; stats: { count: number; total: number } }>('/platform/subscriptions'),
  });

  const [invoice, setInvoice] = useState<SubscriptionInvoice | null>(null);
  const [editing, setEditing] = useState<{ tenantId: string; currency: string; subscription: EditableSubscription } | null>(null);
  const items = data?.items ?? [];

  const runReminders = useMutation({
    mutationFn: () => post<{ ok: boolean; checked: number; sent: number; failed: number }>('/platform/subscription-reminders/run'),
    onSuccess: (result) => {
      if (result.failed) toastError(__snaT('{count} rappel(s) n’ont pas pu être envoyés. Ils seront repris au prochain lancement.', { count: result.failed }));
      else success(__snaT('{count} rappel(s) envoyé(s) à la direction.', { count: result.sent }));
      onChanged();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Lancement impossible.')),
  });

  const runDunning = useMutation({
    mutationFn: () => post<{ ok: boolean; attempted: number; sent: number; failed: number; reason?: string }>('/platform/dunning/run'),
    onSuccess: (result) => {
      if (!result.ok) toastError(__snaT('Relances reportées : verrou partagé ou restauration indisponible.'));
      else success(__snaT('{count} relance(s) envoyée(s) aux familles.', { count: result.sent }));
      onChanged();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Lancement impossible.')),
  });

  return (
    <div className="stack gap-16">
      {canRunAutomation && (
        <Card className="automatic-runs-card">
          <div className="card-head">
            <div>
              <h3>{<StaticText source={"Tâches automatiques"} />}</h3>
              <p className="card-sub">{<StaticText source={"Lancez maintenant les tâches du jour. Sans effet si elles ont déjà été faites : rien n’est envoyé deux fois."} />}</p>
            </div>
          </div>
          <div className="card-body row wrap gap-8 automatic-runs-actions">
            <Button variant="secondary" icon={Send} loading={runReminders.isPending} disabled={runReminders.isPending || runDunning.isPending} onClick={() => runReminders.mutate()}>{<StaticText source={"Lancer les rappels d’échéance"} />}</Button>
            <Button variant="secondary" icon={RefreshCw} loading={runDunning.isPending} disabled={runDunning.isPending || runReminders.isPending} onClick={() => {
              if (window.confirm(__snaT("Lancer maintenant les relances de paiement des familles pour tous les établissements qui les ont activées ?"))) runDunning.mutate();
            }}>{<StaticText source={"Lancer les relances familles"} />}</Button>
          </div>
        </Card>
      )}
      <div className="grid grid-4">
        <StatCard label={__snaT("Paiements enregistrés")} value={formatNumber(data?.stats.count ?? 0)} icon={CreditCard} />
        <StatCard label={__snaT("Encaissé (équivalent FCFA)")} value={formatCurrency(data?.stats.total ?? 0, 'XAF')} icon={Wallet} tone="primary" />
        <StatCard label={__snaT("Panier moyen")} value={formatCurrency(data?.stats.count ? Math.round((data.stats.total ?? 0) / data.stats.count) : 0, 'XAF')} icon={TrendingUp} />
      </div>

      <Card>
        <div className="card-head">
          <h3>{<StaticText source={"Historique des abonnements"} />}</h3>
          <Badge tone="neutral">{items.length}</Badge>
        </div>
        {isLoading ? (
          <div className="card-body"><TableSkeleton rows={5} cols={5} /></div>
        ) : !items.length ? (
          <div className="card-body"><EmptyState title={__snaT("Aucun abonnement payé")} description={__snaT("Les conversions d'essais apparaîtront ici.")} icon={CreditCard} /></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT("Référence")}</th>
                  <th>{__snaT("Établissement")}</th>
                  <th>{__snaT("Offre")}</th>
                  <th>{__snaT("Montant")}</th>
                  <th>{__snaT("Période")}</th>
                  <th className="right">{<StaticText source={"Détail"} />}</th>
                </tr>
              </thead>
              <tbody>
                {items.map((row) => (
                  <tr key={row.id}>
                    <td className="strong">{row.reference}</td>
                    <td>
                      <div>{row.tenantName}</div>
                      <div className="tiny muted">{row.tenantCountry}</div>
                    </td>
                    <td>{row.plan}</td>
                    <td>
                      <div className="strong">{formatCurrency(row.amount, row.currency)}</div>
                      {row.amountFcfa ? <div className="tiny muted">{formatCurrency(row.amountFcfa, 'XAF')}</div> : null}
                    </td>
                    <td className="small">{formatDate(row.periodStart)} → {formatDate(row.periodEnd)}</td>
                    <td className="right">
                      {canEdit && <Button size="sm" variant="ghost" icon={Pencil} onClick={() => row.tenantId && setEditing({
                              tenantId: row.tenantId, currency: row.currency,
                              subscription: { ...row, periodStart: row.periodStart ?? '', periodEnd: row.periodEnd ?? '' },
                            })}>{__snaT('Modifier')}</Button>}
                      <Button size="sm" variant="ghost" icon={Mail} onClick={() => setInvoice(row)}>{<StaticText source={"Reçu"} />}</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <PlansPanel canWrite={canManagePlans} isOwner={canEditCustomPlans} />

      {canArchive && <FinancialArchives />}

      <SubscriptionEditModal target={editing} onClose={() => setEditing(null)} />

      <Modal
        open={Boolean(invoice)}
        onClose={() => setInvoice(null)}
        title={__snaT('Reçu {reference}', { reference: invoice?.reference ?? '' })}
        footer={<Button variant="primary" onClick={() => { success(__snaT('Reçu envoyé par e-mail au client.')); setInvoice(null); onChanged(); }}>{<StaticText source={"Envoyer au client"} />}</Button>}
      >
        {invoice && (
          <div className="receipt">
            <div className="row gap-8"><ShieldCheck size={16} /> <strong>{<StaticText source={"School Net Academy"} />}</strong></div>
            <p className="small muted">{<StaticText source={"Brazzaville, République du Congo · service@schoolnet.academy"} />}</p>
            <div className="sep" />
            <div className="receipt-line"><span>{<StaticText source={"Client"} />}</span><strong>{invoice.tenantName}</strong></div>
            <div className="receipt-line"><span>{__snaT("Offre")}</span><strong>{invoice.plan}</strong></div>
            <div className="receipt-line"><span>{__snaT("Moyen")}</span><strong>{methodLabel(invoice.method)}</strong></div>
            <div className="receipt-line"><span>{__snaT("Période")}</span><strong>{formatDate(invoice.periodStart)} → {formatDate(invoice.periodEnd)}</strong></div>
            <div className="receipt-line"><span>{__snaT("Statut")}</span><Badge tone="success">{invoice.status}</Badge></div>
            <div className="sep" />
            <div className="receipt-line total"><span>{__snaT("Total")}</span><strong>{formatCurrency(invoice.amount, invoice.currency)}</strong></div>
          </div>
        )}
      </Modal>
    </div>
  );
}

/* ------------------------------- Newsletter ------------------------------- */

function NewsletterTab({ notify }: { notify: (message: string, kind?: 'error' | 'success') => void }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const audienceLabel = (id: string) => {
    const label = AUDIENCES.find((item) => item.id === id)?.label;
    return label ? __snaT(label) : id;
  };
  const queryClient = useQueryClient();
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [audience, setAudience] = useState('abonnes');
  const [imageUrl, setImageUrl] = useState('');
  const [uploading, setUploading] = useState(false);
  const [copiedFrom, setCopiedFrom] = useState<string | null>(null);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['platform', 'newsletter'],
    queryFn: () => get<{
      subscribers: NewsletterSubscriber[]; campaigns: NewsletterCampaign[];
      stats: { actifs: number; desinscrits: number; total: number };
    }>('/platform/newsletter'),
  });

  type SendResult = { delivered: number; queued: number; failed: number; recipients: number };
  const summary = (result: SendResult) => `${result.delivered} envoyé(s), ${result.queued} en attente, ${result.failed} en échec sur ${result.recipients} destinataire(s).`;
  const create = useMutation({
    mutationFn: async (sendNow: boolean) => {
      const result = await post<{ campaign: NewsletterCampaign }>('/platform/newsletter', { subject, body, audience, imageUrl: imageUrl || null, send: false });
      if (!sendNow) return { sendResult: null, sendError: false };
      try {
        const sendResult = await post<SendResult>(`/platform/newsletter/${result.campaign.id}/send`, {});
        return { sendResult, sendError: false };
      } catch {
        return { sendResult: null, sendError: true };
      }
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['platform'] });
      if (result.sendError) notify(__snaT('Campagne enregistrée, mais résultat de l’envoi inconnu. Vérifiez la liste et le journal avant de réessayer pour éviter les doublons.'), 'error');
      else if (result.sendResult) notify(summary(result.sendResult));
      else notify(__snaT('Campagne enregistrée en brouillon.'));
      setSubject(''); setBody(''); setImageUrl(''); setAudience('abonnes'); setCopiedFrom(null);
    },
    onError: (err) => notify((err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.')), 'error'),
  });

  const send = useMutation({
    mutationFn: (id: string) => post<SendResult>(`/platform/newsletter/${id}/send`, {}),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['platform'] });
      notify(summary(result));
    },
    onError: (err) => notify((err instanceof ApiError ? err.message : __snaT('Envoi impossible.')), 'error'),
  });

  const deleteCampaign = useMutation({
    mutationFn: (id: string) => del<{ ok: boolean }>(`/platform/newsletter/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['platform'] }); notify(__snaT('Campagne supprimée de l’historique.')); },
    onError: (err) => notify((err instanceof ApiError ? err.message : __snaT('Suppression impossible.')), 'error'),
  });

  const deleteSubscriber = useMutation({
    mutationFn: (id: string) => del<{ ok: boolean }>(`/platform/newsletter/subscribers/${id}`),
    onSuccess: () => { queryClient.invalidateQueries({ queryKey: ['platform'] }); notify(__snaT('Abonné supprimé.')); },
    onError: (err) => notify((err instanceof ApiError ? err.message : __snaT('Suppression impossible.')), 'error'),
  });

  const relaunch = useMutation({
    mutationFn: async (campaign: NewsletterCampaign) => {
      const copy = await post<{ campaign: NewsletterCampaign }>('/platform/newsletter', {
        subject: campaign.subject, body: campaign.body, audience: campaign.audience,
        imageUrl: campaign.imageUrl || null, send: false,
      });
      try {
        return { result: await post<SendResult>(`/platform/newsletter/${copy.campaign.id}/send`, {}), failed: false };
      } catch {
        return { result: null, failed: true };
      }
    },
    onSuccess: ({ result, failed }) => {
      queryClient.invalidateQueries({ queryKey: ['platform'] });
      if (failed) notify(__snaT('Copie enregistrée, mais résultat de la relance inconnu. Vérifiez la liste et le journal avant de réessayer pour éviter les doublons.'), 'error');
      else if (result) notify(summary(result));
    },
    onError: (err) => notify((err instanceof ApiError ? err.message : __snaT('Création de la copie impossible.')), 'error'),
  });

  function editCopy(campaign: NewsletterCampaign) {
    if ((subject || body || imageUrl) && !window.confirm(__snaT('Remplacer le contenu du formulaire ? Les modifications non enregistrées seront perdues.'))) return;
    setSubject(campaign.subject); setBody(campaign.body); setAudience(campaign.audience);
    setImageUrl(campaign.imageUrl || ''); setCopiedFrom(campaign.subject);
  }

  async function chooseImage(file?: File) {
    if (!file) return;
    setUploading(true);
    try {
      if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choisissez une image JPG, PNG ou WebP.');
      const data = await prepareBrandingImage(file, { maxSize: 1200, maxBytes: 160000 });
      const uploaded = await post<{ url: string }>('/platform/content/assets', { data });
      setImageUrl(uploaded.url);
    } catch (error) {
      notify((error instanceof Error ? error.message : __snaT('Import impossible.')), 'error');
    } finally { setUploading(false); }
  }

  const campaigns = data?.campaigns ?? [];
  const subscribers = data?.subscribers ?? [];
  const stats = data?.stats ?? { actifs: 0, desinscrits: 0, total: 0 };

  const sentCount = campaigns.filter((campaign) => campaign.status === 'envoyee').length;
  const draftCount = campaigns.filter((campaign) => campaign.status !== 'envoyee').length;

  return (
    <div className="stack gap-16 newsletter-page">
      <div className="newsletter-intro">
        <span className="newsletter-intro-icon"><Megaphone size={19} /></span>
        <div className="newsletter-intro-copy">
          <span className="newsletter-eyebrow">{<StaticText source={"RELATION AVEC LES ÉCOLES"} />}</span>
          <p>{<StaticText source={"Créez des campagnes ciblées, suivez les envois et consultez les inscriptions à la newsletter."} />}</p>
        </div>
        <div className="newsletter-intro-meta">
          <Badge tone={isLoading ? 'neutral' : isError ? 'warning' : 'primary'} dot>
            {__snaT(isLoading ? 'Chargement' : isError ? 'Données à vérifier' : 'Audience disponible')}
          </Badge>
          {data && <span>{formatNumber(stats.actifs)}{<StaticText source={" abonnés actifs"} />}</span>}
        </div>
      </div>

      {isError && (
        <div className="newsletter-data-warning" role="alert">
          <AlertTriangle size={17} />
          <div className="grow">
            <strong>{__snaT(data ? 'Actualisation impossible' : 'Newsletter indisponible')}</strong>
            <span>{__snaT(data ? 'Les données précédentes restent affichées.' : 'Impossible de charger les campagnes et les abonnés.')}</span>
          </div>
          <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => { void refetch(); }}>{<StaticText source={"Réessayer"} />}</Button>
        </div>
      )}

      <div className="grid grid-4 newsletter-stats">
        <StatCard
          label={__snaT("Abonnés actifs")}
          value={data ? formatNumber(stats.actifs) : '—'}
          icon={Mail}
          tone="primary"
          loading={isLoading}
          foot={data ? __snaT('{count} contacts au total', { count: formatNumber(stats.total) }) : __snaT('Base newsletter')}
        />
        <StatCard
          label={__snaT("Désinscrits")}
          value={data ? formatNumber(stats.desinscrits) : '—'}
          icon={XCircle}
          tone="amber"
          loading={isLoading}
          foot={__snaT('Ne reçoivent plus de campagnes')}
        />
        <StatCard
          label={__snaT("Campagnes envoyées")}
          value={data ? formatNumber(sentCount) : '—'}
          icon={Send}
          tone="info"
          loading={isLoading}
          foot={__snaT('Parmi les 50 dernières campagnes')}
        />
        <StatCard
          label={__snaT("Brouillons")}
          value={data ? formatNumber(draftCount) : '—'}
          icon={Pencil}
          tone="violet"
          loading={isLoading}
          foot={__snaT('À finaliser ou envoyer')}
        />
      </div>

      <div className="grid grid-2 newsletter-workspace" style={{ alignItems: 'start' }}>
        <Card className="newsletter-compose-card">
          <div className="card-head newsletter-compose-head">
            <div>
              <h3>{__snaT(copiedFrom ? 'Modifier une copie' : 'Nouvelle campagne')}</h3>
              <p className="card-sub">
                {copiedFrom
                  ? __snaT('Copie de « {campaign} ». L’original reste inchangé ; enregistrez ou envoyez cette nouvelle campagne.', { campaign: copiedFrom })
                  : __snaT('Rédigez votre message, choisissez une audience et prévisualisez-le avant envoi.')}
              </p>
            </div>
            {copiedFrom && <Badge tone="violet">{<StaticText source={"Copie en préparation"} />}</Badge>}
          </div>
          <div className="card-body">
            <div className="stack gap-14 newsletter-compose-fields">
              <Field label={__snaT("Objet")} htmlFor="newsletter-subject" required>
                <Input
                  id="newsletter-subject"
                  value={subject}
                  maxLength={140}
                  required
                  onChange={(event) => setSubject(event.target.value)}
                  placeholder={__snaT("Ex. Rentrée : découvrez les cartes scolaires NFC")}
                />
                <span className="newsletter-character-count">{subject.length}{<StaticText source={"/140 caractères"} />}</span>
              </Field>
              <Field label={<StaticText source={"Message"} />} htmlFor="newsletter-body" required hint={__snaT("Le prénom de l’établissement peut être inséré avec {{ecole}}.")}>
                <Textarea
                  id="newsletter-body"
                  rows={7}
                  maxLength={6000}
                  required
                  value={body}
                  onChange={(event) => setBody(event.target.value)}
                  placeholder={__snaT('Bonjour,\n\nCette rentrée, ...')}
                />
                <span className="newsletter-character-count">{formatNumber(body.length)}{<StaticText source={"/6 000 caractères"} />}</span>
              </Field>
              <Field
                label={__snaT("Photo de la newsletter (facultative)")}
                htmlFor="newsletter-image"
                hint={__snaT("JPG, PNG ou WebP. Certains lecteurs de courriel bloquent les images par défaut.")}
              >
                <input
                  id="newsletter-image"
                  className="newsletter-file-input"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  disabled={uploading || create.isPending}
                  onChange={(event) => { void chooseImage(event.target.files?.[0]); event.target.value = ''; }}
                />
              </Field>
              {uploading && <p className="small muted" role="status">{<StaticText source={"Préparation de la photo…"} />}</p>}
              {imageUrl && (
                <div className="newsletter-image-preview">
                  <img src={imageUrl} alt={__snaT("Aperçu de la photo de la newsletter")} />
                  <Button size="sm" variant="secondary" icon={Trash2} onClick={() => setImageUrl('')} disabled={uploading}>{<StaticText source={"Retirer la photo"} />}</Button>
                </div>
              )}
              <Field label={__snaT("Audience")} htmlFor="newsletter-audience" required>
                <Select id="newsletter-audience" value={audience} onChange={(event) => setAudience(event.target.value)}>
                  {AUDIENCES.map((item) => <option key={item.id} value={item.id}>{__snaT(item.label)}</option>)}
                </Select>
              </Field>

              <details className="newsletter-live-preview">
                <summary><MailCheck size={15} />{<StaticText source={" Aperçu du message"} />}</summary>
                <div className="newsletter-preview-paper">
                  <div className="newsletter-preview-brand">{<StaticText source={"School Net Academy "} />}<span>{<StaticText source={"Newsletter"} />}</span></div>
                  {imageUrl && <img src={imageUrl} alt={__snaT("Illustration de la campagne")} />}
                  <h4>{subject || __snaT('Objet de votre message')}</h4>
                  <p>{body || __snaT('Le contenu de votre message apparaîtra ici.')}</p>
                </div>
              </details>

              <div className="row gap-8 newsletter-actions">
                <Button
                  variant="secondary"
                  icon={Pencil}
                  loading={create.isPending}
                  disabled={uploading || subject.trim().length < 3 || body.trim().length < 10}
                  onClick={() => create.mutate(false)}
                >{<StaticText source={"Enregistrer en brouillon"} />}</Button>
                <Button
                  variant="primary"
                  icon={Send}
                  loading={create.isPending}
                  disabled={uploading || subject.trim().length < 3 || body.trim().length < 10}
                  onClick={() => { if (window.confirm(__snaT("Envoyer cette campagne à l’audience sélectionnée ? Les destinataires pourront recevoir à nouveau ce message."))) create.mutate(true); }}
                >{<StaticText source={"Envoyer maintenant"} />}</Button>
              </div>
            </div>
          </div>
        </Card>

        <Card className="newsletter-campaigns-card">
          <div className="card-head">
            <div>
              <h3>{<StaticText source={"Campagnes récentes"} />}</h3>
              <p className="card-sub">{<StaticText source={"Les 50 dernières campagnes, avec brouillons et relances."} />}</p>
            </div>
            <Badge tone="neutral">{isLoading ? '… / 50' : `${formatNumber(campaigns.length)} / 50`}</Badge>
          </div>
          {isLoading ? (
            <div className="card-body"><TableSkeleton rows={4} cols={3} /></div>
          ) : isError && !data ? (
            <div className="card-body">
              <EmptyState title={__snaT("Liste indisponible")} description={__snaT("Réessayez pour charger les campagnes.")} icon={AlertTriangle} action={<Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => { void refetch(); }}>{<StaticText source={"Réessayer"} />}</Button>} />
            </div>
          ) : !campaigns.length ? (
            <div className="card-body"><EmptyState title={__snaT("Aucune campagne")} description={__snaT("Créez votre première newsletter pour animer votre base.")} icon={Megaphone} /></div>
          ) : (
            <div className="card-body newsletter-campaign-list">
              {campaigns.map((campaign) => (
                <article key={campaign.id} className="newsletter-campaign-row">
                  <div className="newsletter-campaign-content">
                    <div className="newsletter-campaign-heading">
                      <h4>{campaign.subject}</h4>
                      <Badge tone={campaign.status === 'envoyee' ? 'success' : 'neutral'}>
                        {__snaT(campaign.status === 'envoyee' ? 'Envoyée' : 'Brouillon')}
                      </Badge>
                    </div>
                    <p className="newsletter-campaign-excerpt">
                      {campaign.body.length > 180 ? `${campaign.body.slice(0, 180)}…` : campaign.body}
                    </p>
                    {campaign.imageUrl && <img className="newsletter-campaign-image" src={campaign.imageUrl} alt={__snaT("Photo de la campagne")} loading="lazy" />}
                    <div className="newsletter-campaign-meta">
                      <span>{campaign.status === 'envoyee'
                        ? __snaT('{time} · {count} destinataires', { time: relativeTime(campaign.sentAt), count: formatNumber(campaign.recipients) })
                        : __snaT('En attente d’envoi')}</span>
                      <span>{audienceLabel(campaign.audience)}</span>
                    </div>
                  </div>
                  <div className="row gap-8 newsletter-actions newsletter-campaign-actions">
                    <Button size="sm" variant="secondary" icon={Pencil} disabled={uploading || create.isPending} onClick={() => editCopy(campaign)}>{<StaticText source={"Modifier une copie"} />}</Button>
                    {campaign.status === 'envoyee' ? (
                      <Button size="sm" variant="soft" icon={RefreshCw} loading={relaunch.isPending} disabled={relaunch.isPending || send.isPending} onClick={() => {
                        if (window.confirm(__snaT("Relancer « {value1} » ? Une nouvelle copie sera envoyée à l’audience actuelle, y compris aux personnes qui l’ont déjà reçue.", { value1: campaign.subject }))) relaunch.mutate(campaign);
                      }}>{<StaticText source={"Relancer"} />}</Button>
                    ) : (
                      <Button size="sm" variant="soft" icon={Send} loading={send.isPending} disabled={send.isPending || relaunch.isPending} onClick={() => {
                        if (window.confirm(__snaT("Envoyer « {value1} » à l’audience actuelle ?", { value1: campaign.subject }))) send.mutate(campaign.id);
                      }}>{<StaticText source={"Envoyer"} />}</Button>
                    )}
                    <Button size="sm" variant="ghost" icon={Trash2} loading={deleteCampaign.isPending} disabled={deleteCampaign.isPending || send.isPending || relaunch.isPending} onClick={() => {
                      if (window.confirm(__snaT("Supprimer « {value1} » de l’historique ? Les e-mails déjà envoyés ne sont pas rappelés.", { value1: campaign.subject }))) deleteCampaign.mutate(campaign.id);
                    }}>{<StaticText source={"Supprimer"} />}</Button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </Card>
      </div>

      <TestimonialModerationPanel notify={notify} />

      <NewsletterAutomationPanel notify={notify} />

      <Card className="newsletter-subscribers-card">
        <div className="card-head">
          <div>
            <h3>{<StaticText source={"Abonnés"} />}</h3>
            <p className="card-sub">
              {isLoading
                ? __snaT('Chargement des inscriptions…')
                : __snaT('Inscriptions récentes affichées : {count} (maximum 200).', { count: formatNumber(subscribers.length) })}
            </p>
          </div>
          <Badge tone="neutral">{data ? formatNumber(stats.total) : '—'}{<StaticText source={" au total"} />}</Badge>
        </div>
        {isLoading ? (
          <div className="card-body"><TableSkeleton rows={5} cols={5} /></div>
        ) : isError && !data ? (
          <div className="card-body">
            <EmptyState title={__snaT("Liste indisponible")} description={__snaT("Réessayez pour charger les abonnés.")} icon={AlertTriangle} action={<Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => { void refetch(); }}>{<StaticText source={"Réessayer"} />}</Button>} />
          </div>
        ) : !subscribers.length ? (
          <div className="card-body"><EmptyState title={__snaT("Pas encore d'abonné")} description={__snaT("Le formulaire du site alimente cette liste automatiquement.")} icon={Mail} /></div>
        ) : (
          <div className="table-wrap newsletter-subscriber-table">
            <table className="table">
              <thead>
                <tr><th>{<StaticText source={"E-mail"} />}</th><th>{__snaT("Nom")}</th><th>{__snaT("Pays")}</th><th>{<StaticText source={"Source"} />}</th><th>{__snaT("Statut")}</th><th>{<StaticText source={"Inscrit le"} />}</th><th>{<StaticText source={"Actions"} />}</th></tr>
              </thead>
              <tbody>
                {subscribers.map((subscriber) => (
                  <tr key={subscriber.id}>
                    <td className="strong">{subscriber.email}</td>
                    <td>{subscriber.name ?? '—'}</td>
                    <td>{subscriber.countryCode ?? '—'}</td>
                    <td className="small muted">{subscriber.source ?? '—'}</td>
                    <td>
                      <Badge tone={subscriber.status === 'actif' ? 'success' : 'neutral'}>{subscriber.status}</Badge>
                    </td>
                    <td className="small">{formatDate(subscriber.createdAt)}</td>
                    <td>
                      <Button size="sm" variant="ghost" icon={Trash2} loading={deleteSubscriber.isPending} disabled={deleteSubscriber.isPending} onClick={() => {
                        if (window.confirm(__snaT("Supprimer définitivement {value1} de la liste ? Cette personne pourra se réinscrire depuis le site.", { value1: subscriber.email }))) deleteSubscriber.mutate(subscriber.id);
                      }}>{<StaticText source={"Supprimer"} />}</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

type NewsroomSource = {
  id: string; countryCode: string; countryName: string; region: string;
  ministryName: string; feedUrl: string; active: boolean; officialConfirmedAt: string;
};
type NewsroomPublication = {
  id: string; slotDate: string; slotName: string; status: string; subject: string | null;
  title: string | null; recipients: number; delivered: number; queued: number; failed: number;
  publishedAt: string | null; error: string | null;
};
type NewsroomData = {
  countries: { code: string; name: string; region: string }[];
  sources: NewsroomSource[];
  settings: { enabled: boolean; timeZone: string; times: string[]; language: string };
  publications: NewsroomPublication[];
  aiConfigured: boolean; mailConfigured: boolean; activeSubscribers: number;
  coverage: { monitoredCountries: number; totalCountries: number; priorityRegions: string[] };
};

type TestimonialItem = {
  id: string; authorName: string; authorRole: string | null; schoolName: string | null; countryCode: string | null;
  message: string; authorEmail: string | null; status: 'en_attente' | 'approuve' | 'rejete' | 'retire';
  flags: string[]; submittedAt: string; reviewedAt: string | null; reviewedBy: string | null;
  reviewNote: string | null; publishedAt: string | null;
};
type TestimonialFilter = 'en_attente' | 'approuve' | 'rejete' | 'retire' | 'tous';
type TestimonialAction = 'approve' | 'reject' | 'withdraw';

/** Relecture des témoignages : rien n’est publié sans validation explicite. */
function TestimonialModerationPanel({ notify }: { notify: (message: string, kind?: 'error' | 'success') => void }) {
  const language = useLanguage();
  const t = (text: string, values?: Readonly<Record<string, string | number>>) => translate(language, text, values);
  const queryClient = useQueryClient();
  const [filter, setFilter] = useState<TestimonialFilter>('en_attente');
  const [params, setParams] = useSearchParams();
  const anchorRef = useRef<HTMLDivElement | null>(null);

  // Arrivée depuis un raccourci (« focus=avis ») : défilement jusqu'à la file.
  // Le délai laisse passer le retour en haut de page déclenché au changement d'onglet.
  useEffect(() => {
    if (params.get('focus') !== 'avis') return;
    const timer = window.setTimeout(() => {
      anchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      setParams((previous) => {
        const next = new URLSearchParams(previous);
        next.delete('focus');
        return next;
      }, { replace: true });
    }, 400);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const testimonials = useQuery({
    queryKey: ['platform', 'testimonials', filter],
    queryFn: () => get<{ items: TestimonialItem[]; counts: Record<string, number> }>(`/platform/testimonials?status=${filter}`),
  });
  const decide = useMutation({
    mutationFn: ({ id, action, note }: { id: string; action: TestimonialAction; note: string }) =>
      post<{ testimonial: TestimonialItem }>(`/platform/testimonials/${id}/${action}`, { note: note.trim() || null }),
    onSuccess: (_result, variables) => {
      void queryClient.invalidateQueries({ queryKey: ['platform', 'testimonials'] });
      notify(variables.action === 'approve' ? t('Témoignage publié sur le site.')
        : variables.action === 'reject' ? t('Témoignage refusé. Il ne sera pas publié.')
          : t('Témoignage retiré du site.'), 'success');
    },
    onError: (error) => notify(error instanceof ApiError ? error.message : t('Action impossible.'), 'error'),
  });
  const counts = testimonials.data?.counts ?? {};
  const flagLabel = (flag: string) => {
    const labels: Record<string, string> = {
      lien: t('Lien dans le texte'),
      'e-mail': t('Adresse e-mail dans le texte'),
      téléphone: t('Numéro de téléphone dans le texte'),
      majuscules: t('Texte en majuscules'),
      répétitions: t('Caractères répétés'),
    };
    return labels[flag] ?? flag;
  };
  const statusLabel = (status: TestimonialItem['status']) => (
    status === 'en_attente' ? t('À valider')
      : status === 'approuve' ? t('Publié')
        : status === 'rejete' ? t('Refusé')
          : t('Retiré')
  );
  const filters: { id: TestimonialFilter; label: string; count?: number }[] = [
    { id: 'en_attente', label: t('À valider'), count: counts.en_attente },
    { id: 'approuve', label: t('Publiés'), count: counts.approuve },
    { id: 'rejete', label: t('Refusés'), count: counts.rejete },
    { id: 'retire', label: t('Retirés'), count: counts.retire },
    { id: 'tous', label: t('Tous') },
  ];

  return (
    <div ref={anchorRef}>
      <Card className="testimonial-moderation-card">
        <div className="card-head">
          <div>
            <strong>{t('Témoignages des utilisateurs')}</strong>
            <div className="card-sub">{t('Lisez chaque témoignage avant de le publier. Seuls les témoignages approuvés apparaissent sur le site public.')}</div>
          </div>
        </div>
        <div className="card-body stack gap-12">
          <div className="testimonial-filters" role="tablist">
            {filters.map((entry) => (
              <button key={entry.id} type="button" role="tab" aria-selected={filter === entry.id}
                className={`testimonial-filter${filter === entry.id ? ' active' : ''}`} onClick={() => setFilter(entry.id)}>
                {entry.label}{entry.count !== undefined && <span className="testimonial-filter-count">{entry.count}</span>}
              </button>
            ))}
          </div>
          {testimonials.isLoading && <TableSkeleton rows={2} />}
          {!testimonials.isLoading && !testimonials.data?.items.length && (
            <p className="small muted">{t('Aucun témoignage dans cette liste.')}</p>
          )}
          <div className="testimonial-review-list">
            {testimonials.data?.items.map((item) => (
              <TestimonialReviewRow key={item.id} item={item} busy={decide.isPending}
                flagLabel={flagLabel} statusLabel={statusLabel}
                onDecide={(action, note) => decide.mutate({ id: item.id, action, note })} />
            ))}
          </div>
        </div>
      </Card>
    </div>
  );
}

function TestimonialReviewRow({ item, busy, flagLabel, statusLabel, onDecide }: {
  item: TestimonialItem; busy: boolean;
  flagLabel: (flag: string) => string; statusLabel: (status: TestimonialItem['status']) => string;
  onDecide: (action: TestimonialAction, note: string) => void;
}) {
  const language = useLanguage();
  const t = (text: string, values?: Readonly<Record<string, string | number>>) => translate(language, text, values);
  const [note, setNote] = useState('');
  const tone = item.status === 'approuve' ? 'success' : item.status === 'en_attente' ? 'warning' : 'neutral';
  return (
    <article className="testimonial-review-row">
      <header className="testimonial-review-head">
        <span>
          <strong>{item.authorName}</strong>
          <small>
            {[item.authorRole, item.schoolName, item.countryCode].filter(Boolean).join(' · ') || t('Sans fonction renseignée')}
            {' · '}{t('Reçu le {date}', { date: new Date(item.submittedAt).toLocaleDateString('fr-FR') })}
          </small>
        </span>
        <Badge tone={tone}>{statusLabel(item.status)}</Badge>
      </header>
      <blockquote className="testimonial-review-message">{item.message}</blockquote>
      {item.flags.length > 0 && (
        <div className="testimonial-flags" aria-label={t('Indicateurs à vérifier')}>
          {item.flags.map((flag) => <Badge key={flag} tone="warning"><AlertTriangle size={12} /> {flagLabel(flag)}</Badge>)}
        </div>
      )}
      <p className="small muted">
        {t('Contact :')} {item.authorEmail ? <a href={`mailto:${item.authorEmail}`}>{item.authorEmail}</a> : t('non renseigné')}
      </p>
      {item.reviewNote && <p className="small"><strong>{t('Note interne :')}</strong> {item.reviewNote}</p>}
      {(item.status === 'en_attente' || item.status === 'retire' || item.status === 'approuve') && (
        <div className="testimonial-review-actions">
          <Input value={note} maxLength={300} placeholder={t('Note interne (facultatif)')} aria-label={t('Note interne (facultatif)')}
            onChange={(event) => setNote(event.target.value)} />
          {(item.status === 'en_attente' || item.status === 'retire') && (
            <Button variant="primary" size="sm" icon={Check} loading={busy}
              onClick={() => onDecide('approve', note)}>
              {item.status === 'retire' ? t('Republier') : t('Approuver et publier')}
            </Button>
          )}
          {item.status === 'en_attente' && (
            <Button variant="ghost" size="sm" icon={XCircle} disabled={busy}
              onClick={() => onDecide('reject', note)}>
              {t('Refuser')}
            </Button>
          )}
          {item.status === 'approuve' && (
            <Button variant="ghost" size="sm" icon={Undo2} disabled={busy}
              onClick={() => { if (window.confirm(t('Retirer ce témoignage du site public ?'))) onDecide('withdraw', note); }}>
              {t('Retirer du site')}
            </Button>
          )}
        </div>
      )}
    </article>
  );
}

function NewsletterAutomationPanel({ notify }: { notify: (message: string, kind?: 'error' | 'success') => void }) {
  const language = useLanguage();
  const t = (text: string, values?: Readonly<Record<string, string | number>>) => translate(language, text, values);
  const queryClient = useQueryClient();
  const [countryCode, setCountryCode] = useState('CG');
  const [ministryName, setMinistryName] = useState('');
  const [feedUrl, setFeedUrl] = useState('');
  const [officialConfirmed, setOfficialConfirmed] = useState(false);
  const [testEmail, setTestEmail] = useState('');
  const newsroom = useQuery({
    queryKey: ['platform', 'newsletter-automation'],
    queryFn: () => get<NewsroomData>('/platform/newsletter-automation'),
  });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['platform', 'newsletter-automation'] });
  const saveSettings = useMutation({
    mutationFn: (enabled: boolean) => put<{ settings: NewsroomData['settings'] }>('/platform/newsletter-automation/settings', { enabled }),
    onSuccess: () => { void refresh(); notify(t('Préférences de publication mises à jour.'), 'success'); },
    onError: (error) => notify(error instanceof ApiError ? error.message : t('Modification impossible.'), 'error'),
  });
  const addSource = useMutation({
    mutationFn: async () => {
      return post<{ source: NewsroomSource; verifiedItems: number; discovered?: boolean }>('/platform/newsletter-automation/sources', {
        countryCode, ministryName, feedUrl, officialConfirmed,
      });
    },
    onSuccess: (result) => {
      void refresh();
      notify(result.discovered
        ? t('Flux officiel trouvé sur le site · {count} actualité(s) détectée(s).', { count: result.verifiedItems })
        : t('Flux officiel ajouté · {count} actualité(s) détectée(s).', { count: result.verifiedItems }), 'success');
      setMinistryName(''); setFeedUrl(''); setOfficialConfirmed(false);
    },
    onError: (error) => notify(error instanceof ApiError ? error.message : t('Flux impossible à vérifier.'), 'error'),
  });
  const sendTest = useMutation({
    mutationFn: () => post<{ ok: boolean; status: string; recipient?: string; error?: string | null; advice?: string; stories?: number }>(
      '/platform/newsletter-automation/test', { email: testEmail.trim() },
    ),
    onSuccess: (result) => {
      if (result.ok) notify(t('Test envoyé à {email} · {count} actualité(s).', { email: result.recipient ?? testEmail, count: result.stories ?? 0 }), 'success');
      else notify(result.advice || result.error || t('Test non envoyé. Vérifiez les flux officiels et la configuration e-mail.'), 'error');
    },
    onError: (error) => notify(error instanceof ApiError ? error.message : t('Test impossible.'), 'error'),
  });
  const removeSource = useMutation({
    mutationFn: (id: string) => del(`/platform/newsletter-automation/sources/${id}`),
    onSuccess: () => { void refresh(); notify(t('Flux retiré.'), 'success'); },
    onError: (error) => notify(error instanceof ApiError ? error.message : t('Suppression impossible.'), 'error'),
  });
  const sources = newsroom.data?.sources ?? [];
  const coveredCountries = new Set(sources.filter((source) => source.active).map((source) => source.countryCode)).size;
  const regionLabel = (region: string) => t(region === 'central' ? 'Afrique centrale' : region === 'west' ? 'Afrique de l’Ouest' : 'Autre région');
  const publicationLabel = (status: string) => t(status === 'published' ? 'Publié' : status === 'published_partial' ? 'Publié, envois partiels'
    : status === 'skipped_no_news' ? 'Aucune nouvelle actualité' : status === 'skipped_no_sources' ? 'Aucun flux officiel'
      : status === 'failed_fetch' ? 'Flux indisponible · reprise prévue'
        : status === 'failed' ? 'Échec technique · reprise prévue'
          : ['failed_persistence', 'lock_unavailable'].includes(status) ? 'Sécurité de stockage indisponible'
            : status === 'processing' ? 'En cours' : 'À vérifier');

  return (
    <Card className="newsletter-automation-card">
      <div className="card-head newsletter-automation-head">
        <div>
          <h3>{t('Veille éducative & publication automatique')}</h3>
          <p className="card-sub">{t('Configurez les flux officiels des ministères des 54 pays · priorité éditoriale à l’Afrique centrale et à l’Afrique de l’Ouest.')}</p>
        </div>
        <Badge tone={newsroom.data?.settings.enabled ? 'success' : 'neutral'} dot>
          {t(newsroom.data?.settings.enabled ? 'Automatisation activée' : 'Automatisation en pause')}
        </Badge>
      </div>
      <div className="card-body stack gap-14">
        <div className="newsletter-automation-status">
          <div><strong>{t('Créneaux')}</strong><span>07:00 · 18:00 · Africa/Brazzaville</span></div>
          <div><strong>{t('Couverture enregistrée')}</strong><span>{t('{count}/54 pays', { count: coveredCountries })}</span></div>
          <div><strong>{t('IA éditoriale')}</strong><span>{t(newsroom.data?.aiConfigured ? 'Configurée' : 'À configurer')}</span></div>
          <div><strong>{t('Envoi e-mail')}</strong><span>{t(newsroom.data?.mailConfigured ? 'Configuré' : 'À configurer')}</span></div>
          <div><strong>{t('Abonnés actifs')}</strong><span>{formatNumber(newsroom.data?.activeSubscribers ?? 0)}</span></div>
        </div>
        <div className="newsletter-automation-callout">
          <ShieldCheck size={16} />
          <span>{t('Seuls les flux RSS/API officiels ajoutés ici sont lus. Le registre couvre les ministères des 54 pays, mais la veille est active uniquement là où un flux officiel a été configuré. Les actualités d’Afrique centrale et de l’Ouest sont prioritaires, sans exclure les autres pays. Sans nouvelle source vérifiée, aucun e-mail n’est envoyé. Les campagnes visent uniquement les abonnés actifs.')}</span>
        </div>
        <label className="checkbox newsletter-automation-toggle">
          <input type="checkbox" checked={Boolean(newsroom.data?.settings.enabled)} disabled={!newsroom.data || saveSettings.isPending}
            onChange={(event) => saveSettings.mutate(event.target.checked)} />
          <span><strong>{t('Autoriser les publications et envois automatiques')}</strong><small>{t('L’activation prend effet aux prochains créneaux horaires.')}</small></span>
        </label>

        <form className="newsletter-feed-form" onSubmit={(event) => { event.preventDefault(); sendTest.mutate(); }}>
          <div className="newsletter-feed-form-heading">
            <div><strong>{t('Tester l’édition')}</strong><span>{t('Envoie une seule édition, rédigée maintenant, à une adresse interne. Aucun abonné n’est touché et l’édition automatique n’est pas modifiée.')}</span></div>
          </div>
          <div className="newsletter-feed-fields">
            <Field label={t('Adresse de test')} htmlFor="news-test-email">
              <Input id="news-test-email" type="email" value={testEmail} maxLength={160} required onChange={(event) => setTestEmail(event.target.value)} placeholder="direction@exemple.org" />
            </Field>
          </div>
          <div className="newsletter-feed-actions">
            <span />
            <Button type="submit" variant="secondary" loading={sendTest.isPending} disabled={!testEmail.trim()}>
              {t('Envoyer le test')}
            </Button>
          </div>
        </form>

        <form className="newsletter-feed-form" onSubmit={(event) => { event.preventDefault(); addSource.mutate(); }}>
          <div className="newsletter-feed-form-heading">
            <div><strong>{t('Ajouter un flux officiel')}</strong><span>{t('Collez le site du ministère : son flux officiel est recherché puis vérifié avant l’enregistrement. Un lien http est essayé en https.')}</span></div>
          </div>
          <div className="newsletter-feed-fields">
            <Field label={t('Pays')} htmlFor="news-feed-country">
              <Select id="news-feed-country" value={countryCode} onChange={(event) => setCountryCode(event.target.value)}>
                {(newsroom.data?.countries ?? []).map((country) => <option key={country.code} value={country.code}>{country.name} · {regionLabel(country.region)}</option>)}
              </Select>
            </Field>
            <Field label={t('Ministère')} htmlFor="news-feed-ministry">
              <Input id="news-feed-ministry" value={ministryName} maxLength={140} required onChange={(event) => setMinistryName(event.target.value)} placeholder={t('Ministère de l’Éducation et de la Formation professionnelle')} />
            </Field>
            <Field label={t('URL du site ou du flux RSS/API officiel')} htmlFor="news-feed-url">
              <Input id="news-feed-url" type="url" value={feedUrl} maxLength={700} required onChange={(event) => setFeedUrl(event.target.value)} placeholder="https://…" />
            </Field>
          </div>
          <div className="newsletter-feed-actions">
            <label className="checkbox">
              <input type="checkbox" checked={officialConfirmed} onChange={(event) => setOfficialConfirmed(event.target.checked)} />
              <span>{t('Je confirme que cette adresse est le flux officiel du ministère.')}</span>
            </label>
            <Button type="submit" variant="primary" icon={Plus} loading={addSource.isPending} disabled={!ministryName.trim() || !feedUrl.trim() || !officialConfirmed}>
              {t('Vérifier et ajouter le flux')}
            </Button>
          </div>
        </form>

        <div className="newsletter-automation-lists">
          <section>
            <div className="newsletter-feed-list-head"><strong>{t('Flux enregistrés')}</strong><Badge tone="neutral">{sources.length}</Badge></div>
            {!sources.length ? <p className="small muted">{t('Aucun flux n’est configuré. Les éditions programmées resteront vides jusqu’à l’ajout de sources officielles.')}</p> : (
              <div className="newsletter-feed-list">
                {sources.map((source) => (
                  <div className="newsletter-feed-row" key={source.id}>
                    <span className="newsletter-feed-country"><strong>{source.countryName}</strong><small>{source.ministryName} · {regionLabel(source.region)}</small></span>
                    <a href={source.feedUrl} target="_blank" rel="noreferrer" className="newsletter-feed-url">{source.feedUrl}</a>
                    <Button size="sm" variant="ghost" icon={Trash2} loading={removeSource.isPending} aria-label={t('Retirer le flux de {country}', { country: source.countryName })}
                      onClick={() => { if (window.confirm(t('Retirer le flux officiel de {country} ?', { country: source.countryName }))) removeSource.mutate(source.id); }}>
                      {t('Retirer')}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </section>
          <section>
            <div className="newsletter-feed-list-head"><strong>{t('Dernières éditions')}</strong><Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => { void newsroom.refetch(); }}>{t('Actualiser')}</Button></div>
            {!newsroom.data?.publications.length ? <p className="small muted">{t('Aucune édition n’a encore été exécutée.')}</p> : (
              <div className="newsletter-feed-list">
                {newsroom.data.publications.slice(0, 8).map((publication) => (
                  <div className="newsletter-publication-row" key={publication.id}>
                    <span><strong>{publication.title || publication.subject || t('Édition automatique')}</strong><small>{publication.slotDate} · {publication.slotName === 'morning' ? '07:00' : '18:00'}</small>
                      {publication.recipients > 0 && <small>{t('{delivered} livré(s) · {queued} en attente · {failed} échec(s)', { delivered: publication.delivered, queued: publication.queued, failed: publication.failed })}</small>}
                    </span>
                    <Badge tone={publication.status === 'published' ? 'success' : publication.status === 'published_partial' ? 'warning' : 'neutral'}>{publicationLabel(publication.status)}</Badge>
                    {publication.error && <small className="error-text">{publication.error}</small>}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </Card>
  );
}

/* ---------------------------------- SMS ---------------------------------- */

function isTwilioComplianceApprovalError(message: string | null | undefined) {
  return /primary compliance profile.*not approved|compliance profile.*not approved|trust hub|kyc/i.test(message ?? '');
}

function SmsTab({ canManage, canConfigureSms, canRetry, canToggleMessaging }: { canManage: boolean; canConfigureSms: boolean; canRetry: boolean; canToggleMessaging: boolean }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'sms'],
    queryFn: () => get<{
      items: SmsMessage[];
      messagingEnabled: boolean;
      stats: { total: number; envoyes: number; simules: number; echecs: number };
      configured: boolean; provider: string | null; sender: string; mode: 'sandbox' | 'live' | null; hint: string | null; source: string | null;
      accountSid?: string | null; authMode?: 'auth_token' | 'api_key' | null; apiKeySid?: string | null;
      device?: {
        provider: boolean; name: string; tokenHint: string | null; lastSeenAt: string | null;
        waiting: number; sending: number; sent: number; failed: number;
      };
    }>('/platform/sms'),
  });
  const { data: whatsappData } = useQuery({
    queryKey: ['platform', 'integration', 'whatsapp'],
    queryFn: () => get<{ whatsapp: {
      configured: boolean; from: string; useSmsCredentials: boolean; accountSid: string | null;
      authMode: 'auth_token' | 'api_key'; apiKeySid: string; contentSid: string; hint: string | null; source: string | null;
    } }>('/platform/integration/whatsapp'),
    enabled: canManage,
  });

  const [form, setForm] = useState({
    provider: 'webhook', url: '', username: '', apiKey: '', authMode: 'auth_token' as 'auth_token' | 'api_key',
    apiKeySid: '', apiKeySecret: '', sender: 'SchoolNet', deviceName: 'Téléphone de l’école',
  });
  const [whatsappForm, setWhatsappForm] = useState({
    useSmsCredentials: true, accountSid: '', authMode: 'auth_token' as 'auth_token' | 'api_key',
    authToken: '', apiKeySid: '', apiKeySecret: '', from: '', contentSid: '',
  });
  const [whatsappInitialised, setWhatsappInitialised] = useState(false);
  const [whatsappTestTo, setWhatsappTestTo] = useState('');
  const [testTo, setTestTo] = useState('');
  const [smsTestError, setSmsTestError] = useState<string | null>(null);
  const [initialised, setInitialised] = useState(false);
  // Jeton d'appairage du téléphone : affiché une seule fois, à recopier.
  const [deviceToken, setDeviceToken] = useState('');
  const [tokenCopied, setTokenCopied] = useState(false);
  const [esmsCheck, setEsmsCheck] = useState<{
    ok: boolean; mode?: string | null; country?: string; dialCode?: string; routeAvailable?: boolean;
    routeCode?: string | null; countryName?: string; currency?: string | null;
    pricePerSegment?: number | null; noSmsSent?: boolean; error?: string;
  } | null>(null);

  if (data && !initialised) {
    const provider = data.provider || 'webhook';
    setForm((current) => ({
      ...current,
      provider,
      username: data.accountSid ?? current.username,
      authMode: data.authMode ?? current.authMode,
      apiKeySid: data.apiKeySid ?? current.apiKeySid,
      sender: data.sender || current.sender,
      url: (data as unknown as { url?: string }).url ?? '',
      deviceName: data.device?.name || current.deviceName,
    }));
    setInitialised(true);
  }
  if (whatsappData?.whatsapp && !whatsappInitialised) {
    const whatsapp = whatsappData.whatsapp;
    setWhatsappForm((current) => ({
      ...current,
      useSmsCredentials: whatsapp.useSmsCredentials,
      accountSid: whatsapp.accountSid ?? current.accountSid,
      authMode: whatsapp.authMode,
      apiKeySid: whatsapp.apiKeySid || current.apiKeySid,
      from: whatsapp.from || current.from,
      contentSid: whatsapp.contentSid || current.contentSid,
    }));
    setWhatsappInitialised(true);
  }

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['platform'] });

  const toggleMessaging = useMutation({
    mutationFn: (enabled: boolean) => put<{ ok: boolean; enabled: boolean }>(
      '/platform/integration/messaging-service', { enabled },
    ),
    onSuccess: (result) => {
      setSmsTestError(null);
      success(result.enabled
        ? __snaT('SMS et WhatsApp sont réactivés pour tous les établissements.')
        : __snaT('SMS et WhatsApp sont suspendus; aucun envoi fournisseur ne sera facturé par l’application.'),
      );
      invalidate();
    },
    onError: (error) => {
      toastError((error instanceof ApiError ? error.message : __snaT('Modification du service de messagerie impossible.')));
      invalidate();
    },
  });

  const save = useMutation({
    mutationFn: () => put<{ ok: boolean; deviceToken?: string }>('/platform/integration/sms', {
      provider: form.provider,
      url: form.provider === 'brevo' || form.provider === 'esmsafrica' ? null : form.url || null,
      username: form.username || null,
      authMode: form.provider === 'twilio' ? form.authMode : undefined,
      apiKeySid: form.provider === 'twilio' && form.authMode === 'api_key' ? form.apiKeySid || null : undefined,
      apiKeySecret: form.provider === 'twilio' && form.authMode === 'api_key' ? form.apiKeySecret || undefined : undefined,
      apiKey: form.apiKey || undefined,
      sender: form.sender || 'SchoolNet',
      deviceName: form.deviceName || null,
    }),
    onSuccess: (result) => {
      setSmsTestError(null);
      success((form.provider === 'device' ? __snaT('Passerelle téléphone enregistrée : recopiez le jeton dans le téléphone.') : __snaT('Passerelle SMS enregistrée.')));
      if (result?.deviceToken) setDeviceToken(result.deviceToken);
      setForm((current) => ({ ...current, apiKey: '', apiKeySecret: '' }));
      invalidate();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.'))),
  });

  const saveWhatsapp = useMutation({
    mutationFn: () => put<{ ok: boolean; whatsapp: NonNullable<typeof whatsappData>['whatsapp'] }>('/platform/integration/whatsapp', {
      useSmsCredentials: whatsappForm.useSmsCredentials,
      accountSid: whatsappForm.useSmsCredentials ? undefined : whatsappForm.accountSid || null,
      authMode: whatsappForm.authMode,
      authToken: !whatsappForm.useSmsCredentials && whatsappForm.authMode === 'auth_token' ? whatsappForm.authToken || undefined : undefined,
      apiKeySid: !whatsappForm.useSmsCredentials && whatsappForm.authMode === 'api_key' ? whatsappForm.apiKeySid || null : undefined,
      apiKeySecret: !whatsappForm.useSmsCredentials && whatsappForm.authMode === 'api_key' ? whatsappForm.apiKeySecret || undefined : undefined,
      from: whatsappForm.from || null,
      contentSid: whatsappForm.contentSid || null,
    }),
    onSuccess: (result) => {
      success(__snaT('Configuration WhatsApp enregistrée.'));
      setWhatsappForm((current) => ({ ...current, authToken: '', apiKeySecret: '' }));
      queryClient.setQueryData(['platform', 'integration', 'whatsapp'], result);
      invalidate();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Enregistrement WhatsApp impossible.'))),
  });

  const testWhatsapp = useMutation({
    mutationFn: () => post<{
      ok: boolean; status: string; latencyMs: number; simulated?: boolean; error?: string | null;
    }>('/platform/integration/whatsapp/test', { to: whatsappTestTo }),
    onSuccess: (result) => {
      if (result.simulated) success(__snaT('Test simulé : aucun message WhatsApp réel n’a été envoyé.'));
      else if (result.ok) success(__snaT("Message de test accepté par Twilio ({value1} ms).", { value1: result.latencyMs }));
      else toastError(result.error ?? __snaT('Envoi WhatsApp impossible.'));
      invalidate();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Test WhatsApp impossible.'))),
  });

  const test = useMutation({
    mutationFn: () => post<{
      ok: boolean; status: string; latencyMs: number; queued?: boolean; simulated?: boolean;
      message?: string; error?: string | null;
    }>('/platform/integration/sms/test', { to: testTo }),
    onMutate: () => setSmsTestError(null),
    onSuccess: (result) => {
      if (result.simulated) success(result.message ?? __snaT('SMS simulé : aucun SMS réel envoyé.'));
      else if (result.queued) success(result.message ?? __snaT('SMS en file : il part au prochain passage du téléphone.'));
      else if (result.ok) success(__snaT("SMS de test remis à la passerelle ({value1} ms).", { value1: result.latencyMs }));
      else {
        const message = result.error ?? "Envoi impossible : vérifiez la passerelle.";
        setSmsTestError(message);
        toastError(form.provider === 'twilio' && isTwilioComplianceApprovalError(message)
          ? __snaT('Twilio bloque l’envoi : le profil de conformité principal doit être approuvé dans Trust Hub.')
          : message);
      }
      invalidate();
    },
    onError: (err) => {
      const message = err instanceof ApiError ? err.message : 'Test impossible.';
      setSmsTestError(message);
      toastError(form.provider === 'twilio' && isTwilioComplianceApprovalError(message)
        ? __snaT('Twilio bloque l’envoi : le profil de conformité principal doit être approuvé dans Trust Hub.')
        : message);
      invalidate();
    },
  });

  const verifyEsms = useMutation({
    mutationFn: () => post<{
      ok: boolean; mode?: string | null; country?: string; dialCode?: string;
      routeAvailable?: boolean; routeCode?: string | null; countryName?: string;
      currency?: string | null; pricePerSegment?: number | null; noSmsSent?: boolean; error?: string;
    }>('/platform/integration/sms/verify', {}),
    onSuccess: (result) => {
      setEsmsCheck(result);
      if (!result.ok) toastError(result.error ?? __snaT('Vérification eSMS impossible.'));
      else if (result.routeAvailable) success(__snaT('Clé eSMS valide et route +242 active. Aucun SMS envoyé.'));
      else toastError(__snaT('Clé valide, mais la route +242 n’est pas active dans ce compte eSMS. Aucun SMS envoyé.'));
    },
    onError: (err) => {
      const message = err instanceof ApiError ? err.message : 'Vérification eSMS impossible.';
      setEsmsCheck({ ok: false, noSmsSent: true, error: message });
      toastError(message);
    },
  });

  const rotateToken = useMutation({
    mutationFn: () => post<{ ok: boolean; deviceToken: string }>('/platform/integration/sms/device-token', {}),
    onSuccess: (result) => {
      setDeviceToken(result.deviceToken);
      setTokenCopied(false);
      success(__snaT('Nouveau jeton créé : l’ancien ne fonctionne plus. Recopiez-le dans le téléphone.'));
      invalidate();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Génération impossible.'))),
  });

  const retryOne = useMutation({
    mutationFn: (id: string) => post<{ ok: boolean; status: string }>(`/platform/sms/${id}/retry`, {}),
    onSuccess: (result) => {
      if (result.status === 'simule') success(__snaT('Simulation relancée : aucun message réel n’a été envoyé.'));
      else if (result.ok) success(__snaT('Message renvoyé à la passerelle.'));
      else toastError(__snaT('Nouvel échec : la passerelle n’a pas accepté le message.'));
      invalidate();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Relance impossible.'))),
  });

  const retryAll = useMutation({
    mutationFn: () => post<{ tentatives: number; envoye: number; echec: number; simule: number }>('/platform/sms/retry-failed', {}),
    onSuccess: (result) => {
      if (!result.tentatives) success(__snaT('Aucun SMS en échec à relancer.'));
      else success(__snaT("{value1} message(s) renvoyé(s) · {value2} échec(s) · {value3} simulé(s).", { value1: result.envoye, value2: result.echec, value3: result.simule }));
      invalidate();
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Relance impossible.'))),
  });

  const items = data?.items ?? [];
  const failures = items.filter((message) => message.status === 'echec');
  const messagingEnabled = data?.messagingEnabled !== false;
  const esmsSandbox = data?.provider === 'esmsafrica' && data.mode === 'sandbox';

  return (
    <div className="stack gap-16">
      <Card>
        <div className="card-head">
          <div>
            <h3>{__snaT('Contrôle global SMS & WhatsApp')}</h3>
            <p className="card-sub">{__snaT('Interrupteur réservé au super-administrateur; les e-mails ne sont pas concernés.')}</p>
          </div>
          <Badge tone={!data ? 'neutral' : messagingEnabled ? 'success' : 'warning'} dot>
            {!data ? __snaT('Chargement') : messagingEnabled ? __snaT('Service actif') : __snaT('Suspendu globalement')}
          </Badge>
        </div>
        <div className="card-body row gap-12 wrap" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
          <p className="small muted grow" style={{ minWidth: 260, maxWidth: 760 }}>
            {messagingEnabled
              ? __snaT('Actifs : les SMS et WhatsApp peuvent être transmis aux fournisseurs et entraîner des frais. Désactivez pour bloquer tous les nouveaux envois.')
              : __snaT('En pause : aucun nouvel SMS ou message WhatsApp ne partira vers un fournisseur. Les messages générés pendant l’arrêt ne seront pas envoyés après réactivation; configurations et préférences sont conservées.')}
          </p>
          {canToggleMessaging && (
            <Button
              variant={messagingEnabled ? 'soft-danger' : 'primary'}
              icon={Power}
              loading={toggleMessaging.isPending}
              disabled={!data}
              onClick={() => {
                const nextEnabled = !messagingEnabled;
                if (!nextEnabled && !window.confirm(__snaT('Désactiver SMS et WhatsApp pour tous les établissements ? Les messages déjà acceptés par le fournisseur ne peuvent pas être annulés.'))) return;
                toggleMessaging.mutate(nextEnabled);
              }}
            >
              {messagingEnabled ? __snaT('Désactiver SMS & WhatsApp') : __snaT('Réactiver SMS & WhatsApp')}
            </Button>
          )}
        </div>
      </Card>

      <div className="grid grid-4">
        <StatCard label={__snaT("Messages journalisés")} value={formatNumber(data?.stats.total ?? 0)} icon={MessageSquare} />
        <StatCard label={__snaT("Acceptés par l’opérateur")} value={formatNumber(data?.stats.envoyes ?? 0)} icon={Send} tone="primary" />
        <StatCard label={__snaT("Simulés")} value={formatNumber(data?.stats.simules ?? 0)} icon={Headphones} foot="Aucune passerelle" />
        <StatCard label={__snaT("Échecs")} value={formatNumber(data?.stats.echecs ?? 0)} icon={AlertTriangle} tone={data?.stats.echecs ? 'danger' : undefined} />
      </div>

      <div className={`callout ${!messagingEnabled ? 'warning' : esmsSandbox ? 'info' : data?.configured ? '' : 'warning'}`}>
        <MessageSquare size={16} />
        <div className="grow">
          <strong>{!messagingEnabled
            ? __snaT('SMS et WhatsApp suspendus globalement')
            : data?.configured
              ? esmsSandbox
                ? __snaT('eSMS Africa configuré — sandbox sans livraison')
                : __snaT('Passerelle SMS configurée — {provider}', { provider: data.provider ?? '—' })
              : __snaT('Mode simulation')}</strong>
          <p className="small">
            {!messagingEnabled
              ? __snaT('Aucun nouvel SMS ou message WhatsApp ne sera transmis. La configuration et les préférences sont conservées.')
              : data?.configured
                ? esmsSandbox
                  ? __snaT('La clé eSMS de test simule les messages : aucun SMS réel n’est livré. Expéditeur configuré « {sender} ».', { sender: data.sender })
                  : __snaT('Les SMS sont transmis au fournisseur configuré (expéditeur « {sender} »); leur livraison dépend de son statut. Secret {secret}.', { sender: data.sender, secret: data.hint ?? '—' })
                : __snaT("Sans passerelle, chaque SMS est journalisé ici sans être envoyé. Renseignez un fournisseur ci-dessous pour activer les envois réels.")}
          </p>
        </div>
        {canRetry && failures.length > 0 && (
          <Button
            size="sm"
            variant="secondary"
            icon={RefreshCw}
            loading={retryAll.isPending}
            disabled={!messagingEnabled}
            onClick={() => retryAll.mutate()}
          >{<StaticText source={"Relancer les échecs"} />}</Button>
        )}
      </div>

      {canConfigureSms && (
        <Card>
          <div className="card-head">
            <h3>{<StaticText source={"Passerelle SMS"} />}</h3>
            <Badge tone={!messagingEnabled ? 'warning' : esmsSandbox ? 'info' : data?.configured ? 'success' : 'warning'} dot>
              {__snaT(!messagingEnabled ? 'Arrêt global' : esmsSandbox ? 'Sandbox' : data?.configured ? 'Configurée' : 'Non configurée')}
            </Badge>
          </div>
          <div className="card-body stack gap-14">
            <div className="grid grid-2">
              <Field label={__snaT("Fournisseur")} hint={__snaT("Brevo, eSMS Africa, Twilio et Africa's Talking sont pris en charge nativement.")}>
                <Select value={form.provider} onChange={(event) => {
                  setForm((current) => ({
                    ...current,
                    provider: event.target.value,
                    apiKey: '',
                    apiKeySid: '',
                    apiKeySecret: '',
                    authMode: 'auth_token',
                    username: '',
                    url: '',
                  }));
                  setEsmsCheck(null);
                }}>
                  <option value="device">{<StaticText source={"Téléphone de l’école — gratuit, sans service externe"} />}</option>
                  <option value="esmsafrica">{<StaticText source={"eSMS Africa — routes africaines, +242 à vérifier"} />}</option>
                  <option value="brevo">{<StaticText source={"Brevo — SMS transactionnel"} />}</option>
                  <option value="webhook">{<StaticText source={"Passerelle HTTP (JSON)"} />}</option>
                  <option value="twilio">{<StaticText source={"Twilio"} />}</option>
                  <option value="africastalking">{<StaticText source={"Africa's Talking"} />}</option>
                </Select>
              </Field>
              <Field
                label={__snaT(form.provider === 'twilio' ? 'Expéditeur Twilio (SMS)' : 'Expéditeur affiché')}
                hint={__snaT(form.provider === 'twilio'
                  ? 'Numéro Twilio au format international (+E.164) ou identifiant alphanumérique approuvé (11 caractères max).'
                  : '11 caractères alphanumériques au maximum.') }
              >
                <Input
                  value={form.sender}
                  maxLength={form.provider === 'twilio' ? 30 : 11}
                  placeholder={form.provider === 'twilio' ? '+242… / SchoolNet' : 'SchoolNet'}
                  onChange={(event) => setForm({ ...form, sender: event.target.value })}
                />
              </Field>
              {form.provider !== 'brevo' && form.provider !== 'esmsafrica' && <Field
                label={__snaT(form.provider === 'webhook' ? 'URL de la passerelle' : 'URL (facultatif)')}
                hint={__snaT(form.provider === 'webhook' ? 'POST JSON { to, from, message } avec la clé en Bearer.' : 'Laissez vide pour utiliser l’adresse officielle du fournisseur.')}
              >
                <Input
                  value={form.url}
                  placeholder={form.provider === 'twilio' ? 'https://api.twilio.com/2010-04-01/Accounts/…' : 'https://…'}
                  onChange={(event) => setForm({ ...form, url: event.target.value })}
                />
              </Field>}
              <Field
                label={__snaT(form.provider === 'brevo' ? 'Clé API Brevo'
                  : form.provider === 'esmsafrica' ? 'Clé API eSMS Africa'
                    : form.provider === 'webhook' ? 'Clé API'
                      : form.provider === 'twilio' ? 'Account SID' : 'Nom d’utilisateur')}
                  hint={form.provider === 'twilio'
                    ? __snaT('Account SID Twilio (identifiant de compte, commence par AC).')
                    : data?.provider === form.provider && data?.hint
                      ? __snaT('Clé enregistrée : {hint}', { hint: data.hint })
                      : form.provider === 'esmsafrica'
                        ? __snaT('Collez une clé esms_test_ (sandbox) ou esms_live_ (production). Elle reste côté serveur.')
                        : __snaT('La clé est conservée côté serveur et jamais réaffichée.') }
              >
                <Input
                  value={form.provider === 'webhook' || form.provider === 'brevo' || form.provider === 'esmsafrica' ? form.apiKey : form.username}
                  type={form.provider === 'webhook' || form.provider === 'brevo' || form.provider === 'esmsafrica' ? 'password' : 'text'}
                  placeholder={form.provider === 'webhook' || form.provider === 'brevo' || form.provider === 'esmsafrica' ? '••••' : __snaT('identifiant')}
                  onChange={(event) => setForm(
                    form.provider === 'webhook' || form.provider === 'brevo' || form.provider === 'esmsafrica'
                      ? { ...form, apiKey: event.target.value }
                      : { ...form, username: event.target.value },
                  )}
                />
              </Field>
              {form.provider === 'twilio' && (
                <Field label={__snaT("Authentification Twilio")}>
                  <Select value={form.authMode} onChange={(event) => setForm({ ...form, authMode: event.target.value as 'auth_token' | 'api_key' })}>
                    <option value="auth_token">{<StaticText source={"Account SID + Auth Token"} />}</option>
                    <option value="api_key">{<StaticText source={"Account SID + API Key SID + Secret"} />}</option>
                  </Select>
                </Field>
              )}
              {(form.provider === 'twilio' && form.authMode === 'auth_token' || form.provider === 'africastalking') && (
                <Field
                  label={__snaT(form.provider === 'twilio' ? 'Auth Token Twilio' : 'Clé API')}
                  hint={form.provider === 'twilio' && data?.provider === 'twilio' && data.hint ? __snaT('Secret enregistré : {hint}', { hint: data.hint }) : __snaT('Secret conservé côté serveur et jamais réaffiché.')}
                >
                  <Input
                    value={form.apiKey}
                    type="password"
                    placeholder={data?.provider === 'twilio' && data.hint ? data.hint : '••••'}
                    onChange={(event) => setForm({ ...form, apiKey: event.target.value })}
                  />
                </Field>
              )}
              {form.provider === 'twilio' && form.authMode === 'api_key' && (
                <>
                  <Field label={__snaT("API Key SID")} hint={__snaT("Identifiant de clé Twilio (commence par SK).")}>
                    <Input value={form.apiKeySid} onChange={(event) => setForm({ ...form, apiKeySid: event.target.value })} />
                  </Field>
                  <Field label={__snaT("API Key Secret")} hint={data?.provider === 'twilio' && data.hint ? __snaT('Secret enregistré : {hint}', { hint: data.hint }) : __snaT('Créé une seule fois dans Twilio; copiez-le ici. Il ne sera jamais réaffiché.')}>
                    <Input value={form.apiKeySecret} type="password" placeholder={data?.provider === 'twilio' && data.hint ? data.hint : '••••'} onChange={(event) => setForm({ ...form, apiKeySecret: event.target.value })} />
                  </Field>
                </>
              )}
            </div>
            {form.provider === 'device' ? (
              <div className="callout info">
                <Info size={17} />
                <div className="grow small">
                  <strong>{<StaticText source={"Le téléphone de l’école envoie les SMS — aucun abonnement"} />}</strong>
                  <p>{<StaticText source={"Un téléphone Android avec la carte SIM de l’école interroge l’application toutes les 10 secondes, envoie les SMS par sa carte, puis confirme. Seul le forfait SMS de l’école est consommé : ni Twilio, ni agrégateur, ni carte bancaire. Le numéro affiché chez les familles est celui de l’école."} />}</p>
                  <p className="muted row gap-8 wrap">
                    <Badge tone={data?.device?.lastSeenAt ? 'success' : 'warning'} dot>
                      {__snaT(data?.device?.lastSeenAt ? 'Téléphone vu récemment' : 'Téléphone jamais connecté')}
                    </Badge>
                    <span>
                      {data?.device?.lastSeenAt
                        ? __snaT('Dernier contact : {date}', { date: formatDateTime(data.device.lastSeenAt) })
                        : __snaT('Démarrez le script sur le téléphone pour le premier contact.') }
                    </span>
                    <span>·</span>
                    <span>{data?.device?.waiting ?? 0}{<StaticText source={" en file"} />}</span>
                    <span>·</span>
                    <span>{data?.device?.sending ?? 0}{<StaticText source={" en cours"} />}</span>
                    <span>·</span>
                    <span>{data?.device?.sent ?? 0}{<StaticText source={" envoyé(s)"} />}</span>
                  </p>
                  <div className="row gap-8 wrap" style={{ alignItems: 'center', marginTop: 6 }}>
                    <Button size="sm" variant="secondary" icon={RefreshCw} loading={rotateToken.isPending} onClick={() => rotateToken.mutate()}>
                      {__snaT(deviceToken ? 'Générer un autre jeton' : 'Générer le jeton d’appairage')}
                    </Button>
                    <span className="tiny muted">
                      {deviceToken ? __snaT('Jeton affiché une seule fois : recopiez-le maintenant.') : __snaT('Jeton enregistré : {hint}', { hint: data?.device?.tokenHint ?? '—' })}
                    </span>
                  </div>
                  {deviceToken ? (
                    <div className="row gap-8" style={{ alignItems: 'center', marginTop: 8 }}>
                      <Input readOnly value={deviceToken} style={{ fontFamily: 'monospace', fontSize: 12 }} />
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={tokenCopied ? Check : Copy}
                        onClick={async () => {
                          try { await navigator.clipboard.writeText(deviceToken); setTokenCopied(true); } catch { setTokenCopied(false); }
                        }}
                      >
                        {__snaT(tokenCopied ? 'Copié' : 'Copier')}
                      </Button>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {form.provider === 'brevo' && (
              <div className="callout info">
                <Info size={17} />
                <div className="grow small">
                  <strong>{<StaticText source={"Brevo envoie des SMS transactionnels (sortants)"} />}</strong>
                  <p>{<StaticText source={"Créez une clé API v3 dans Brevo, ajoutez des crédits SMS et utilisez un expéditeur autorisé. Cette passerelle envoie les alertes aux familles; elle ne reçoit pas leurs réponses par SMS."} />}</p>
                </div>
              </div>
            )}

            {form.provider === 'esmsafrica' && (
              <div className="stack gap-10">
                <div className="callout info">
                  <Info size={17} />
                  <div className="grow small">
                    <strong>{<StaticText source={"eSMS Africa pour les destinations internationales"} />}</strong>
                    <p>{<StaticText source={"La clé "} />}<code>{<StaticText source={"esms_test_…"} />}</code>{<StaticText source={" est une sandbox, sans livraison ni débit; la clé"} />}<code>{<StaticText source={" esms_live_…"} />}</code>{<StaticText source={" peut envoyer et facturer. L’expéditeur alphanumérique doit être approuvé pour chaque destination. Les numéros +242 désignent le Congo-Brazzaville; +243 désigne la RDC."} />}</p>
                    <p>{<StaticText source={"Enregistrez d’abord une clé de test, puis vérifiez la connexion et l’état de la route +242 ci-dessous."} />}</p>
                  </div>
                </div>
                {data?.provider === 'esmsafrica' && data.mode && (
                  <div className={`callout ${data.mode === 'sandbox' ? 'info' : 'warning'}`}>
                    <Info size={17} />
                    <div className="grow small">
                      <strong>{__snaT(data.mode === 'sandbox' ? 'Mode sandbox — aucun SMS livré' : 'Mode live — envois réels et facturables')}</strong>
                      <p>{__snaT(data.mode === 'sandbox'
                        ? 'La clé enregistrée est une clé de test. L’API simule les envois sans joindre le destinataire.'
                        : 'La clé enregistrée est une clé de production. Le bouton de test enverra un véritable SMS et pourra débiter votre solde.')}</p>
                    </div>
                  </div>
                )}
                <div className={`callout ${esmsCheck?.ok && esmsCheck.routeAvailable ? 'success' : esmsCheck && !esmsCheck.ok ? 'warning' : 'info'}`}>
                  <Info size={17} />
                  <div className="grow small">
                    <strong>{__snaT(esmsCheck
                      ? esmsCheck.ok
                        ? esmsCheck.routeAvailable ? 'Vérification réussie — route +242 active' : 'Clé valide — route +242 non active'
                        : 'Vérification eSMS Africa échouée'
                      : 'Vérifier sans envoyer de SMS')}</strong>
                    <p>
                      {esmsCheck
                        ? esmsCheck.error ?? (esmsCheck.routeAvailable
                          ? `${esmsCheck.countryName ?? 'Congo-Brazzaville'} (+${esmsCheck.dialCode})${esmsCheck.routeCode ? ` · ${__snaT('route {code}', { code: esmsCheck.routeCode })}` : ''}${esmsCheck.pricePerSegment !== null && esmsCheck.pricePerSegment !== undefined ? ` · ${esmsCheck.pricePerSegment.toLocaleString(__snaLanguage === 'fr' ? 'fr-FR' : __snaLanguage)} ${esmsCheck.currency ?? ''} ${__snaT('par segment')}` : ''}. ${__snaT('Aucun SMS envoyé.')}`
                          : __snaT('eSMS a accepté la clé, mais ne présente pas de route active vers le Congo-Brazzaville (+242). Aucun SMS envoyé.'))
                        : __snaT('Cette vérification lit les routes du compte eSMS avec une requête GET. Elle ne contacte aucun numéro et ne facture pas de SMS.') }
                    </p>
                    <Button size="sm" variant="secondary" icon={RefreshCw} loading={verifyEsms.isPending}
                      onClick={() => verifyEsms.mutate()}>{<StaticText source={"Vérifier connexion et route +242 (sans envoi)"} />}</Button>
                  </div>
                </div>
              </div>
            )}

            {form.provider === 'device' ? (
              <>
                <Field label={__snaT("Nom de l’appareil")} hint={__snaT("Affiché dans la console (ex. « Téléphone de la direction »).")}>
                  <Input value={form.deviceName} onChange={(event) => setForm({ ...form, deviceName: event.target.value })} />
                </Field>
                <details className="card-pad" style={{ border: '1px solid var(--border)', borderRadius: 12 }}>
                  <summary className="strong" style={{ cursor: 'pointer' }}>{<StaticText source={"Voir le script à installer sur le téléphone (Termux, gratuit)"} />}</summary>
                  <p className="small muted" style={{ marginTop: 10 }}>{<StaticText source={"Installez "} />}<strong>{<StaticText source={"Termux"} />}</strong>{<StaticText source={" et "} />}<strong>{<StaticText source={"Termux:API"} />}</strong>{<StaticText source={" depuis F-Droid, puis collez le script dans Termux. Laissez le téléphone branché et Termux ouvert : il enverra les SMS au fur et à mesure."} />}</p>
                  <pre style={{ maxHeight: 300, overflow: 'auto', fontSize: 11.5, padding: 12, borderRadius: 10, background: 'var(--surface-2)' }}>
                    {smsGatewayScript(typeof window !== 'undefined' ? window.location.origin : 'https://school-net-academy.onrender.com', deviceToken || 'GÉNÉREZ-D’ABORD-LE-JETON')}
                  </pre>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={Copy}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(smsGatewayScript(window.location.origin, deviceToken));
                        success(__snaT('Script copié.'));
                      } catch { toastError(__snaT('Copie impossible : sélectionnez le texte à la main.')); }
                    }}
                  >{<StaticText source={"Copier le script"} />}</Button>
                </details>
              </>
            ) : null}

            <div className="row gap-8 wrap">
              <Button variant="primary" icon={Save} loading={save.isPending} onClick={() => save.mutate()}>{<StaticText source={"Enregistrer la passerelle"} />}</Button>
              <Input
                placeholder={__snaT("Numéro de test (+242 Congo / +243 RDC)")}
                value={testTo}
                onChange={(event) => setTestTo(event.target.value)}
                style={{ maxWidth: 220 }}
              />
              <Button
                variant="secondary"
                icon={Send}
                loading={test.isPending}
                disabled={!testTo.trim() || !messagingEnabled}
                onClick={() => test.mutate()}
              >
                {__snaT(!messagingEnabled ? 'Service en pause' : esmsSandbox ? 'Simuler un envoi eSMS' : data?.configured ? 'Envoyer un vrai SMS de contrôle' : 'Envoyer un SMS de test')}
              </Button>
            </div>
            {form.provider === 'twilio' && isTwilioComplianceApprovalError(smsTestError) && (
              <div className="callout warning" role="alert">
                <AlertTriangle size={17} />
                <div className="grow small">
                  <strong>{__snaT('Profil de conformité Twilio à approuver')}</strong>
                  <p>{__snaT('Twilio bloque l’envoi tant que le profil de conformité principal du compte n’est pas approuvé. Cette restriction vient de Twilio et ne peut pas être levée depuis School Net Academy.')}</p>
                  <p>{__snaT('Dans Twilio Console, ouvrez Trust Hub → Customer Profiles, complétez le profil principal (KYC) et soumettez-le pour examen. Attendez le statut « Approved », puis relancez le test.')}</p>
                  <p className="row gap-8 wrap">
                    <a href="https://1console.twilio.com/" target="_blank" rel="noopener noreferrer">
                      {__snaT('Ouvrir Twilio Console')} <ExternalLink size={13} />
                    </a>
                    <span>{__snaT('La configuration enregistrée est conservée; le SID et le jeton n’ont pas besoin d’être remplacés pour cette erreur.')}</span>
                  </p>
                  <details style={{ marginTop: 8 }}>
                    <summary>{__snaT('Détail retourné par Twilio')}</summary>
                    <p>{smsTestError}</p>
                  </details>
                </div>
              </div>
            )}
          </div>
        </Card>
      )}

      {canManage && (
        <Card>
          <div className="card-head">
            <h3>{<StaticText source={"WhatsApp via Twilio"} />}</h3>
            <Badge tone={!messagingEnabled ? 'warning' : whatsappData?.whatsapp.configured ? 'success' : 'warning'} dot>
              {__snaT(!messagingEnabled ? 'Arrêt global' : whatsappData?.whatsapp.configured ? 'Configuré' : 'À configurer')}
            </Badge>
          </div>
          <div className="card-body stack gap-14">
            <div className="callout info">
              <Info size={16} />
              <div className="grow small">
                <strong>{<StaticText source={"Configuration globale pour les établissements"} />}</strong>
                <p>{<StaticText source={"Le numéro expéditeur doit être activé pour WhatsApp dans Twilio. Les destinataires doivent avoir donné leur accord; hors de la fenêtre de conversation WhatsApp, Twilio exige un modèle approuvé. Le test ci-dessous peut envoyer un vrai message et entraîner des frais."} />}</p>
              </div>
            </div>
            <div className="grid grid-2">
              <Field label={__snaT("Identifiants Twilio")}>
                <Select value={whatsappForm.useSmsCredentials ? 'sms' : 'separate'} onChange={(event) => setWhatsappForm({ ...whatsappForm, useSmsCredentials: event.target.value === 'sms' })}>
                  <option value="sms" disabled={data?.provider !== 'twilio'}>{<StaticText source={"Réutiliser le compte Twilio de la passerelle SMS"} />}</option>
                  <option value="separate">{<StaticText source={"Saisir des identifiants WhatsApp séparés"} />}</option>
                </Select>
              </Field>
              <Field label={__snaT("Numéro WhatsApp expéditeur")} hint={__snaT("Format international, par exemple +242061234567; sera transmis à Twilio comme whatsapp:+242…")}>
                <Input value={whatsappForm.from.replace(/^whatsapp:/i, '')} placeholder="+242…" onChange={(event) => setWhatsappForm({ ...whatsappForm, from: event.target.value })} />
              </Field>
              <Field label={__snaT("Content SID (facultatif)")} hint={__snaT("Pour les notifications hors fenêtre de conversation, indiquez un modèle approuvé HX… contenant la variable {{1}}; le texte de SchoolNet sera transmis en valeur.")}>
                <Input value={whatsappForm.contentSid} placeholder={__snaT("HX…")} onChange={(event) => setWhatsappForm({ ...whatsappForm, contentSid: event.target.value })} />
              </Field>
              {whatsappForm.useSmsCredentials ? (
                <div className="callout info small" style={{ gridColumn: '1 / -1' }}>
                  {data?.provider === 'twilio'
                    ? <>{<StaticText source={"Identifiants partagés avec la passerelle SMS · Account SID : "} />}<strong>{data.accountSid || __snaT('à renseigner')}</strong>{<StaticText source={" · Authentification : "} />}{__snaT(data.authMode === 'api_key' ? 'API Key' : 'Auth Token')}.</>
                    : __snaT('Choisissez Twilio comme fournisseur SMS et enregistrez ses identifiants, ou utilisez des identifiants WhatsApp séparés.')}
                </div>
              ) : (
                <>
                  <Field label={__snaT("Account SID")} hint={__snaT("Identifiant de compte Twilio, commence par AC.")}>
                    <Input value={whatsappForm.accountSid} onChange={(event) => setWhatsappForm({ ...whatsappForm, accountSid: event.target.value })} />
                  </Field>
                  <Field label={__snaT("Méthode d’authentification")}>
                    <Select value={whatsappForm.authMode} onChange={(event) => setWhatsappForm({ ...whatsappForm, authMode: event.target.value as 'auth_token' | 'api_key' })}>
                      <option value="auth_token">{<StaticText source={"Auth Token du compte"} />}</option>
                      <option value="api_key">{<StaticText source={"API Key SID + Secret"} />}</option>
                    </Select>
                  </Field>
                  {whatsappForm.authMode === 'auth_token' ? (
                    <Field label={__snaT("Auth Token")} hint={whatsappData?.whatsapp.hint ? __snaT('Secret enregistré : {hint}', { hint: whatsappData.whatsapp.hint }) : __snaT('Conservé côté serveur et jamais réaffiché.')}>
                      <Input type="password" value={whatsappForm.authToken} placeholder={whatsappData?.whatsapp.hint || '••••'} onChange={(event) => setWhatsappForm({ ...whatsappForm, authToken: event.target.value })} />
                    </Field>
                  ) : (
                    <>
                      <Field label={__snaT("API Key SID")} hint={__snaT("Identifiant de clé Twilio, commence par SK.")}>
                        <Input value={whatsappForm.apiKeySid} onChange={(event) => setWhatsappForm({ ...whatsappForm, apiKeySid: event.target.value })} />
                      </Field>
                      <Field label={__snaT("API Key Secret")} hint={whatsappData?.whatsapp.hint ? __snaT('Secret enregistré : {hint}', { hint: whatsappData.whatsapp.hint }) : __snaT('Créé une seule fois dans Twilio; gardé côté serveur.')}>
                        <Input type="password" value={whatsappForm.apiKeySecret} placeholder={whatsappData?.whatsapp.hint || '••••'} onChange={(event) => setWhatsappForm({ ...whatsappForm, apiKeySecret: event.target.value })} />
                      </Field>
                    </>
                  )}
                </>
              )}
            </div>
            <div className="row gap-8 wrap">
              <Button variant="primary" icon={Save} loading={saveWhatsapp.isPending} onClick={() => saveWhatsapp.mutate()}>{<StaticText source={"Enregistrer WhatsApp"} />}</Button>
              <Input
                placeholder={__snaT("Numéro destinataire (+242…)")}
                value={whatsappTestTo}
                onChange={(event) => setWhatsappTestTo(event.target.value)}
                style={{ maxWidth: 240 }}
              />
              <Button
                variant="secondary"
                icon={Send}
                loading={testWhatsapp.isPending}
                disabled={!messagingEnabled || !whatsappTestTo.trim() || !whatsappData?.whatsapp.configured}
                onClick={() => testWhatsapp.mutate()}
              >
                {__snaT(!messagingEnabled ? 'Service en pause' : 'Envoyer un test WhatsApp (réel)')}
              </Button>
            </div>
          </div>
        </Card>
      )}

      <Card>
        <div className="card-head">
          <h3>{<StaticText source={"Derniers messages"} />}</h3>
          <Badge tone="neutral">{items.length}</Badge>
        </div>
        {isLoading ? (
          <div className="card-body"><TableSkeleton rows={5} cols={5} /></div>
        ) : !items.length ? (
          <div className="card-body"><EmptyState title={__snaT("Aucun message")} description={__snaT("Les SMS et WhatsApp envoyés aux familles apparaîtront ici.")} icon={MessageSquare} /></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>{<StaticText source={"Destinataire"} />}</th><th>{<StaticText source={"Message"} />}</th><th>{__snaT("Statut")}</th><th>{__snaT("Date")}</th><th className="right">{__snaT("Action")}</th></tr>
              </thead>
              <tbody>
                {items.map((message) => (
                  <tr key={message.id}>
                    <td className="strong nowrap">
                      {message.to}
                      {message.provider === 'twilio-whatsapp' && <Badge tone="success">{<StaticText source={"WhatsApp"} />}</Badge>}
                    </td>
                    <td className="small">{message.sensitive ? __snaT('Identifiants parent — contenu masqué') : message.body}</td>
                    <td>
                      <Badge tone={message.status === 'envoye' ? 'success' : message.status === 'echec' ? 'danger' : message.status === 'bloque_abonnement' ? 'warning' : message.status === 'en_attente' || message.status === 'envoi' ? 'info' : 'neutral'}>
                        {message.status === 'bloque_abonnement'
                          ? __snaT('Bloqué · abonnement requis')
                          : ({ envoye: 'Envoyé', simule: 'Simulé', echec: 'Échec', en_attente: 'En file', envoi: 'En cours' }[message.status] ?? message.status)}
                      </Badge>
                      {message.error && message.status !== 'envoye' && (
                        <div className="tiny muted" style={{ maxWidth: 220 }}>{message.error}</div>
                      )}
                      {message.sensitive && (
                        <div className="tiny muted" style={{ maxWidth: 220 }}>{__snaT('Contenu confidentiel non conservé; réinitialisez les identifiants pour générer un nouvel envoi.')}</div>
                      )}
                    </td>
                    <td className="small nowrap">{formatDateTime(message.createdAt)}</td>
                    <td className="right">
                      {!message.sensitive && message.status !== 'envoye' && message.status !== 'bloque_abonnement' && canRetry && (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={RefreshCw}
                          loading={retryOne.isPending && retryOne.variables === message.id}
                          disabled={!messagingEnabled}
                          onClick={() => retryOne.mutate(message.id)}
                        >{<StaticText source={"Relancer"} />}</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

/* ------------------------------ Intégrations ------------------------------ */

type IntegrationsPayload = {
  supabase: { configured: boolean; url: string | null; project: string | null; auth: boolean };
  mail: {
    configured: boolean; provider: string | null; availableProviders?: string[]; from: string; replyTo: string | null;
    quotaFallbackProvider?: string; quotaFallbackFrom?: string; brevoConfigured?: boolean;
    counts: { total: number; sent: number; pending: number; failed: number };
    smtp: { host: string; port: number; user: string };
    relayConfigured?: boolean; relayUrl?: string | null;
    lastSentAt: string | null;
    lastError: { message: string; at: string } | null;
  };
  sender: {
    from: string; domain: string | null; provider: string | null; resendDev?: boolean;
    exists: boolean | null; domainMissing?: boolean; advice?: string;
    verified?: boolean | null; providerStatus?: string | null; providerChecked?: boolean;
    records?: { type: string | null; name: string; value: string; status: string | null; priority?: number | null }[];
    providerError?: string | null; fallbackDomain?: string | null;
  };
  persistence: { mode: string; version: number | null; lastSyncAt: string | null; lastError: string | null };
  sms: { configured: boolean; provider: string | null; sender: string; hint: string | null; source: string | null };
  emails: { id: string; to: string; subject: string; kind: string; status: string; provider: string | null; error: string | null; createdAt: string; sentAt: string | null; attempts?: number; nextAttemptAt?: string | null }[];
  ai: {
    configured: boolean; model: string; origin: string | null; hint: string | null;
    lastCheck: { ok: boolean; at: string; model: string; latencyMs: number; error: string | null } | null;
  };
  settings: { key: string; value: Record<string, unknown>; updatedAt: string }[];
};


/**
 * Script de la passerelle SMS « téléphone de l'école ».
 *
 * Le téléphone interroge l'application, envoie les SMS par sa carte SIM, puis
 * confirme. Aucun service tiers, aucune adresse publique côté école : seul le
 * forfait SMS de l'école est consommé.
 */
const smsGatewayScript = (apiUrl: string, token: string) => `# Passerelle SMS School Net Academy — Android (Termux, gratuit)
# 1. Installez Termux et Termux:API depuis F-Droid
# 2. Dans Termux :
#      pkg update && pkg install -y curl jq termux-api
# 3. Collez ce script :  nano passerelle-sms.sh   (puis Ctrl+O, Entrée, Ctrl+X)
# 4. Lancez-le :         bash passerelle-sms.sh
#    (laissez le téléphone branché, Termux ouvert ; accordez l'autorisation SMS)

API="${apiUrl}"
JETON="${token}"
APPAREIL="Téléphone de l’école"

while true; do
  REPONSE=$(curl -s -m 25 -H "x-gateway-token: $JETON" -H "x-device-name: $APPAREIL" \
    "$API/api/gateway/sms?limit=10")
  echo "$REPONSE" | jq -c '.messages[]?' | while read -r MESSAGE; do
    ID=$(echo "$MESSAGE" | jq -r '.id')
    NUMERO=$(echo "$MESSAGE" | jq -r '.to')
    TEXTE=$(echo "$MESSAGE" | jq -r '.body')
    if termux-sms-send -n "$NUMERO" "$TEXTE"; then
      curl -s -X POST -H "x-gateway-token: $JETON" -H 'Content-Type: application/json' \
        -d '{"status":"envoye"}' "$API/api/gateway/sms/$ID" > /dev/null
      echo "Envoyé à $NUMERO"
    else
      curl -s -X POST -H "x-gateway-token: $JETON" -H 'Content-Type: application/json' \
        -d '{"status":"echec","error":"refusé par le téléphone"}' "$API/api/gateway/sms/$ID" > /dev/null
      echo "Échec pour $NUMERO"
    fi
  done
  sleep 10
done
`;

/** Mode d'emploi du relais maison, avec le script prêt à coller. */
function AppsScriptRelay() {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(RELAY_SCRIPT);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setCopied(false);
    }
  };
  return (
    <details className="card-pad" style={{ border: '1px solid var(--border)', borderRadius: 12 }}>
      <summary className="strong" style={{ cursor: 'pointer' }}>{<StaticText source={"Voir le script du relais (Google Apps Script)"} />}</summary>
      <p className="small muted" style={{ marginTop: 10 }}>{<StaticText source={"Le quota Apps Script est limité : actuellement 100 destinataires par période de 24 h pour un compte Gmail personnel et 1 500 pour Google Workspace. Les limites peuvent changer; ce n’est pas un envoi illimité."} />}</p>
      <p className="small muted">{<StaticText source={"Dans Apps Script, ajoutez la propriété de script SNA_RELAY_SECRET et saisissez la même valeur dans le champ « Secret partagé ». Ne mettez pas le secret dans le code et ne partagez pas l’accès d’édition du projet."} />}</p>
      <pre style={{ maxHeight: 320, overflow: 'auto', fontSize: 12, padding: 12, borderRadius: 10, background: 'var(--surface-2)' }}>
        {RELAY_SCRIPT}
      </pre>
      <Button size="sm" variant="secondary" icon={copied ? Check : Copy} onClick={copy}>
        {__snaT(copied ? 'Script copié' : 'Copier le script')}
      </Button>
    </details>
  );
}

/**
 * Intégration Monerails (paiement en ligne) : clé API, secret de webhook, test.
 *
 * Monerails regroupe MTN MoMo, Orange Money, Airtel Money, Wave… dans 22 pays
 * et affiche une page de paiement hébergée : le parent choisit son opérateur et
 * valide sur son téléphone. La clé se configure ici, sans redéploiement.
 */
function PaymentsIntegrationCard() {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const { success, info, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'payments-integration'],
    queryFn: () => get<{
      configured: boolean; mode: string | null; keyHint: string | null;
      webhookConfigured: boolean; webhookUrl: string; baseUrl: string; country: string; source: string | null;
      webhookSecretHint: { length: number; prefix: string; suffix: string; hasPrefix: boolean } | null;
      lastCheck: { ok: boolean; at: string; error: string | null } | null;
      lastSelfTest: { at: string; reference: string; url: string | null; mode: string } | null;
      lastSelfTestEvent: { at: string; type: string; reference: string; paid: boolean; amount: number | null } | null;
      lastWebhookError: { at: string; reason: string } | null;
    }>('/platform/integration/payments'),
  });
  const [form, setForm] = useState({ apiKey: '', webhookSecret: '', country: 'CG' });
  const [copied, setCopied] = useState(false);
  /*
   * Onglet ouvert dès le clic : après une réponse réseau, les navigateurs
   * bloquent window.open (« fenêtre surgissante »). On ouvre donc une page
   * vide tout de suite, puis on la redirige vers la page Monerails.
   */
  const pendingTab = useRef<Window | null>(null);

  const save = useMutation({
    mutationFn: () => put<{ ok: boolean; configured: boolean; mode: string | null }>('/platform/integration/payments', {
      apiKey: form.apiKey || undefined,
      webhookSecret: form.webhookSecret || undefined,
      country: form.country || undefined,
    }),
    onSuccess: (result) => {
      success((result.configured ? __snaT("Monerails enregistré ({value1}).", { value1: (result.mode === 'live' ? __snaT('clés réelles') : __snaT('mode test')) }) : __snaT('Clé enregistrée, mais l’intégration reste incomplète.')));
      setForm({ apiKey: '', webhookSecret: '', country: form.country });
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.'))),
  });

  const test = useMutation({
    mutationFn: () => post<{ ok: boolean; mode?: string; latencyMs?: number; error?: string }>('/platform/integration/payments/test', {}),
    onSuccess: (result) => {
      if (result.ok) success(__snaT("Clé Monerails validée ({value1}) en {value2} ms.", { value1: (result.mode === 'live' ? __snaT('réelle') : __snaT('test')), value2: result.latencyMs ?? 0 }));
      else toastError(result.error ?? __snaT('Clé Monerails refusée.'));
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Test impossible.'))),
  });

  // Le pays conditionne les opérateurs affichés sur la page de paiement.
  const [countryInit, setCountryInit] = useState(false);
  if (data?.country && !countryInit) {
    setForm((current) => ({ ...current, country: data.country }));
    setCountryInit(true);
  }

  /*
   * Rattrapage : interroge Monerails pour les abonnements payés dont le webhook
   * n'est jamais arrivé (signature refusée, endpoint recréé, panne).
   */
  const reconcile = useMutation({
    mutationFn: () => post<{ ok: boolean; checked: number; activated: number }>('/platform/integration/payments/reconcile', {}),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'payments-integration'] });
      queryClient.invalidateQueries({ queryKey: ['platform', 'subscriptions'] });
      if (result.activated > 0) success(__snaT("{value1} abonnement(s) activé(s) sur {value2} paiement(s) vérifié(s).", { value1: result.activated, value2: result.checked }));
      else info(`${result.checked} paiement(s) vérifié(s) — aucun encaissement à activer.`);
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Vérification impossible.'))),
  });

  const selfTest = useMutation({
    mutationFn: () => post<{ ok: boolean; url?: string | null; reference?: string; error?: string }>('/platform/integration/payments/self-test', {}),
    onSuccess: (result) => {
      const tab = pendingTab.current;
      pendingTab.current = null;
      if (!result.ok) {
        if (tab) tab.close();
        toastError(result.error ?? __snaT('Monerails a refusé la création du lien.'));
        return;
      }
      if (tab && result.url) {
        tab.location.href = result.url;
        success(__snaT("Lien de paiement créé ({value1}) : la page s’ouvre dans l’onglet.", { value1: result.reference ?? '' }));
      } else {
        if (tab) tab.close();
        success(__snaT("Lien de paiement créé ({value1}) : cliquez sur « Ouvrir la page de paiement » ci-dessous.", { value1: result.reference ?? '' }));
      }
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => {
      if (pendingTab.current) { pendingTab.current.close(); pendingTab.current = null; }
      toastError((err instanceof ApiError ? err.message : __snaT('Création impossible.')));
    },
  });

  return (
    <Card>
      <div className="card-head">
        <div>
          <h3>{<StaticText source={"Paiements en ligne (Monerails)"} />}</h3>
          <p className="small muted">{<StaticText source={"Mobile Money (MTN, Orange, Airtel…) et carte, dans 22 pays africains, par une seule API. Le parent paie sur une page sécurisée hébergée par Monerails ; la confirmation revient par webhook signé et la facture se solde toute seule."} />}</p>
        </div>
        <Badge tone={data?.configured ? 'success' : 'warning'}>
          {__snaT(isLoading ? '…' : data?.configured ? (data.mode === 'live' ? 'Actif (réel)' : 'Actif (test)') : 'Non configuré')}
        </Badge>
      </div>
      <div className="card-body stack gap-14">
        <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
          <Field
            label={__snaT("Clé API Monerails")}
            hint={data?.keyHint ? __snaT('Clé enregistrée : {hint}', { hint: data.keyHint }) : __snaT('Console Monerails → Developers → API keys (mr_test_… ou mr_live_…).')}
          >
            <Input
              type="password"
              value={form.apiKey}
              onChange={(event) => setForm({ ...form, apiKey: event.target.value })}
              placeholder={__snaT("mr_live_…")}
            />
          </Field>
          <Field
            label={__snaT("Pays des paiements")}
            hint={__snaT("Code ISO à 2 lettres : CG (Congo), CM, GA, CD, SN, CI… La page n’affiche que les opérateurs de ce pays.")}
          >
            <Input
              value={form.country}
              maxLength={2}
              onChange={(event) => setForm({ ...form, country: event.target.value.toUpperCase() })}
              placeholder={__snaT("CG")}
            />
          </Field>
          <Field
            label={__snaT("Secret du webhook")}
            hint={data?.webhookSecretHint
              ? __snaT('Enregistré : {length} caractères, début « {prefix}… », fin « …{suffix} ». Comparez avec le secret de cet endpoint dans Monerails.', {
                length: data.webhookSecretHint.length, prefix: data.webhookSecretHint.prefix, suffix: data.webhookSecretHint.suffix,
              })
              : __snaT('Fourni à la création du webhook dans Monerails (whsec_…).')}
          >
            <Input
              type="password"
              value={form.webhookSecret}
              onChange={(event) => setForm({ ...form, webhookSecret: event.target.value })}
              placeholder={__snaT("whsec_…")}
            />
          </Field>
        </div>
        <div className="callout info">
          <Info size={17} />
          <div className="small grow">
            <strong>{<StaticText source={"Adresse à déclarer dans Monerails"} />}</strong>
            <p>{<StaticText source={"Dans la console Monerails → "} />}<em>{<StaticText source={"Developers"} />}</em> → <em>{<StaticText source={"Webhooks"} />}</em>{<StaticText source={", créez un endpoint avec l’adresse ci-dessous et cochez les événements "} />}<em>{<StaticText source={"Payments"} />}</em>{<StaticText source={". Le secret affiché à la création (une seule fois) se colle dans le champ ci-dessus."} />}</p>
            <div className="row gap-8" style={{ alignItems: 'center' }}>
              <Input readOnly value={data?.webhookUrl ?? ''} style={{ fontFamily: 'monospace', fontSize: 12 }} />
              <Button
                size="sm"
                variant="secondary"
                icon={copied ? Check : Copy}
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(data?.webhookUrl ?? '');
                    setCopied(true);
                    setTimeout(() => setCopied(false), 2000);
                  } catch { setCopied(false); }
                }}
              >
                {__snaT(copied ? 'Copié' : 'Copier')}
              </Button>
            </div>
            <p className="tiny muted">
              {data?.lastCheck
                ? __snaT('Dernier test : {result} le {date}{error}', {
                  result: __snaT(data.lastCheck.ok ? 'réussi' : 'échec'),
                  date: formatDateTime(data.lastCheck.at),
                  error: data.lastCheck.error ? ` — ${data.lastCheck.error}` : '',
                })
                : __snaT('Aucun test effectué pour l’instant.')}
            </p>
          </div>
        </div>
        <div className="row gap-8 wrap">
          <Button variant="primary" icon={Save} loading={save.isPending} onClick={() => save.mutate()}>{<StaticText source={"Enregistrer les clés"} />}</Button>
          <Button variant="secondary" icon={ShieldCheck} loading={test.isPending} onClick={() => test.mutate()}>{<StaticText source={"Vérifier la connexion"} />}</Button>
          <Button
            variant="secondary"
            icon={RefreshCw}
            loading={reconcile.isPending}
            disabled={!data?.configured}
            onClick={() => reconcile.mutate()}
          >{<StaticText source={"Rattraper les paiements en attente"} />}</Button>
          <Button
            variant="secondary"
            icon={Copy}
            loading={selfTest.isPending}
            disabled={!data?.configured}
            onClick={() => {
              pendingTab.current = window.open('about:blank', '_blank');
              selfTest.mutate();
            }}
          >{<StaticText source={"Tester un paiement (100 FCFA)"} />}</Button>
        </div>
        {data?.lastSelfTest ? (
          <div className="callout info">
            <Info size={17} />
            <div className="small grow">
              <strong>{<StaticText source={"Dernier test : "} />}{data.lastSelfTest.reference}</strong>
              <p>{<StaticText source={"Lien créé le "} />}{formatDateTime(data.lastSelfTest.at)} ({__snaT(data.lastSelfTest.mode === 'live' ? 'clés réelles' : 'mode test')}).
                {data.lastSelfTestEvent
                  ? ` ${__snaT('Webhook reçu le {date} — {type}{paid}.', {
                    date: formatDateTime(data.lastSelfTestEvent.at), type: data.lastSelfTestEvent.type,
                    paid: data.lastSelfTestEvent.paid ? ` (${__snaT('payé')})` : '',
                  })}`
                  : ` ${__snaT('En attente du webhook : payez sur la page, puis rechargez cet écran.')}`}
              </p>
              {data.lastSelfTest.url ? (
                <div className="row gap-8 wrap" style={{ alignItems: 'center', marginTop: 6 }}>
                  <Button
                    size="sm"
                    variant="primary"
                    icon={LogIn}
                    onClick={() => window.open(data.lastSelfTest?.url ?? '', '_blank', 'noopener,noreferrer')}
                  >{<StaticText source={"Ouvrir la page de paiement"} />}</Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={Copy}
                    onClick={async () => {
                      try {
                        await navigator.clipboard.writeText(data.lastSelfTest?.url ?? '');
                        success(__snaT('Lien copié : ouvrez-le sur le téléphone du parent.'));
                      } catch { toastError(__snaT('Copie impossible.')); }
                    }}
                  >{<StaticText source={"Copier le lien"} />}</Button>
                  <span className="tiny muted">{<StaticText source={"Utile sur téléphone : ce lien fonctionne dans n’importe quel navigateur, sans session."} />}</span>
                </div>
              ) : null}
              {!data.lastSelfTestEvent ? (
                <p className="tiny muted">{<StaticText source={"Si rien n’arrive après le paiement : vérifiez que l’URL déclarée dans Monerails (Developers → Webhooks) est bien celle ci-dessus, et que le secret du webhook est enregistré."} />}</p>
              ) : null}
              {data.lastWebhookError ? (
                <p className="tiny" style={{ color: 'var(--danger, #b91c1c)' }}>{<StaticText source={"Dernier webhook refusé le "} />}{formatDateTime(data.lastWebhookError.at)} : {data.lastWebhookError.reason}{<StaticText source={". Recopiez le secret affiché dans Monerails (Developers → Webhooks) — ou faites-le tourner."} />}</p>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </Card>
  );
}

type GmailInboxStatus = {
  account: string;
  oauthConfigured: boolean;
  redirectUri: string;
  connected: boolean;
  connectedAt: string | null;
  lastSyncAt: string | null;
  lastSyncStatus: string;
  lastSyncError: string | null;
  needsReauthorization: boolean;
  messageCount: number;
  lastMessageAt: string | null;
  retentionDays: number;
};

type GmailInboxMessage = {
  id: string;
  threadId: string | null;
  receivedAt: string;
  importedAt: string;
  expiresAt: string;
  headers: { name: string; value: string }[];
  text: string;
  bodyTruncated: boolean;
};

type GmailInboxMessagePage = { messages: GmailInboxMessage[]; nextCursor: string | null };

type GmailInboxSyncResult = {
  ok: boolean;
  skipped?: boolean;
  connected?: boolean;
  pages?: number;
  listed?: number;
  imported?: number;
  skippedMessages?: number;
  complete?: boolean;
};

function gmailHeaderValue(message: GmailInboxMessage, name: string) {
  return message.headers.find((header) => header.name.toLowerCase() === name.toLowerCase())?.value ?? '';
}

function GmailInboxCard() {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const { user } = useAuth();
  const { success, info, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const isOwner = user?.platformRole === 'owner';
  const [oauthNotice, setOauthNotice] = useState<string | null>(null);
  const [olderMessages, setOlderMessages] = useState<GmailInboxMessage[]>([]);
  const [olderCursor, setOlderCursor] = useState<string | null>(null);
  const [hasLoadedOlder, setHasLoadedOlder] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const result = searchParams.get('gmail');
    if (!isOwner || !result) return;
    setOauthNotice(result);
    const next = new URLSearchParams(searchParams);
    next.delete('gmail');
    setSearchParams(next, { replace: true });
  }, [isOwner, searchParams, setSearchParams]);

  const statusQuery = useQuery({
    queryKey: ['platform', 'gmail-inbox', 'status'],
    queryFn: () => get<GmailInboxStatus>('/platform/gmail-inbox/status'),
    enabled: isOwner,
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const messagesQuery = useQuery({
    queryKey: ['platform', 'gmail-inbox', 'messages'],
    queryFn: () => get<GmailInboxMessagePage>('/platform/gmail-inbox/messages?limit=25'),
    enabled: isOwner && (statusQuery.data?.connected === true || Number(statusQuery.data?.messageCount ?? 0) > 0),
    staleTime: 30_000,
  });

  const connect = useMutation({
    mutationFn: () => post<{ url: string }>('/platform/gmail-inbox/oauth/start', {}),
    onSuccess: (result) => { window.location.assign(result.url); },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Connexion Gmail impossible.')),
  });
  const sync = useMutation({
    mutationFn: () => post<GmailInboxSyncResult>('/platform/gmail-inbox/sync', {}),
    onSuccess: (result) => {
      setOlderMessages([]);
      setOlderCursor(null);
      setHasLoadedOlder(false);
      setSelectedId(null);
      queryClient.invalidateQueries({ queryKey: ['platform', 'gmail-inbox'] });
      if (result.skipped) info(__snaT('La boîte Gmail n’est pas encore connectée.'));
      else if (result.complete) success(__snaT('Synchronisation Gmail terminée.'), __snaT('{count} nouveau(x) message(s) importé(s).', { count: result.imported ?? 0 }));
      else info(__snaT('Import partiel : la suite sera reprise automatiquement au prochain passage.'));
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Synchronisation Gmail impossible.')),
  });
  const disconnect = useMutation({
    mutationFn: () => del<{ ok: boolean }>('/platform/gmail-inbox/connection'),
    onSuccess: () => {
      setOlderMessages([]);
      setOlderCursor(null);
      setHasLoadedOlder(false);
      setSelectedId(null);
      success(__snaT('Boîte Gmail déconnectée.'), __snaT('Les messages importés restent consultables jusqu’à leur suppression automatique à 90 jours.'));
      queryClient.invalidateQueries({ queryKey: ['platform', 'gmail-inbox'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Déconnexion Gmail impossible.')),
  });
  const loadOlder = useMutation({
    mutationFn: (cursor: string) => get<GmailInboxMessagePage>(`/platform/gmail-inbox/messages${qs({ limit: 25, before: cursor })}`),
    onSuccess: (page) => {
      setOlderMessages((current) => [...current, ...page.messages]);
      setOlderCursor(page.nextCursor);
      setHasLoadedOlder(true);
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Chargement des anciens messages impossible.')),
  });

  if (!isOwner) return null;

  const status = statusQuery.data;
  const messages = [...(messagesQuery.data?.messages ?? []), ...olderMessages];
  const selected = messages.find((message) => message.id === selectedId) ?? messages[0] ?? null;
  const connectLabel = status?.connected ? __snaT('Reconnecter la boîte') : __snaT('Connecter la boîte Gmail');

  return (
    <Card>
      <div className="card-head">
        <div>
          <h3>{__snaT('Boîte de réception Gmail')}</h3>
          <p className="small muted">{__snaT('Import en lecture seule de businesscongo.info@gmail.com. Seuls les en-têtes et le texte sont conservés; les pièces jointes ne sont pas importées.')}</p>
        </div>
        <Badge tone={status?.connected ? 'success' : 'warning'}>
          {__snaT(statusQuery.isLoading ? 'Vérification…' : status?.connected ? 'Connecté' : 'Non connecté')}
        </Badge>
      </div>
      <div className="card-body stack gap-14">
        <div className="callout info">
          <Mail size={17} />
          <div className="small">
            <strong>{__snaT('Lecture réservée au propriétaire de la plateforme')}</strong>
            <p>{__snaT('Les nouveaux messages entrants dans la boîte de réception sont recherchés toutes les cinq minutes. Chaque message est supprimé 90 jours après sa réception; la connexion peut être coupée sans effacer les messages déjà importés.')}</p>
          </div>
        </div>

        {oauthNotice === 'connected' && (
          <div className="callout info"><Check size={17} /><p className="small">{__snaT('Boîte Gmail connectée. Le premier import sera lancé au prochain passage de synchronisation.')}</p></div>
        )}
        {oauthNotice && ['error', 'denied', 'state-error'].includes(oauthNotice) && (
          <div className="callout warning"><AlertTriangle size={17} /><p className="small">{__snaT(oauthNotice === 'denied'
            ? 'Autorisation Google annulée; aucun nouveau message n’a été importé.'
            : oauthNotice === 'state-error'
              ? 'État OAuth expiré ou invalide. Relancez la connexion depuis cette page.'
              : 'La connexion n’a pas abouti. Vérifiez le consentement Google et sélectionnez exactement businesscongo.info@gmail.com.')}</p></div>
        )}

        {!status?.oauthConfigured && (
          <div className="callout warning">
            <AlertTriangle size={17} />
            <div className="small">
              <strong>{__snaT('Configuration OAuth Google requise')}</strong>
              <p>{__snaT('Ajoutez GMAIL_OAUTH_CLIENT_ID et GMAIL_OAUTH_CLIENT_SECRET aux variables du serveur, puis autorisez cette URL de redirection dans le client OAuth Google :')}</p>
              <code style={{ overflowWrap: 'anywhere' }}>{status?.redirectUri ?? '/api/platform/gmail-inbox/oauth/callback'}</code>
            </div>
          </div>
        )}

        {status?.lastSyncError && (
          <div className="callout warning">
            <AlertTriangle size={17} />
            <div className="small">
              <strong>{__snaT(status.needsReauthorization ? 'Autorisation Gmail à renouveler' : 'Dernière synchronisation incomplète')}</strong>
              <p>{status.lastSyncError}</p>
            </div>
          </div>
        )}

        {statusQuery.isError && (
          <div className="callout warning"><AlertTriangle size={17} /><p className="small">{__snaT('État Gmail indisponible. Actualisez la page ou vérifiez les droits du propriétaire.')}</p></div>
        )}

        <div className="row gap-8 wrap">
          {!status?.connected || status.needsReauthorization ? (
            <Button variant="primary" icon={MailCheck} loading={connect.isPending} disabled={!status?.oauthConfigured} onClick={() => connect.mutate()}>
              {connectLabel}
            </Button>
          ) : (
            <>
              <Button variant="secondary" icon={RefreshCw} loading={sync.isPending} onClick={() => sync.mutate()}>
                {__snaT('Synchroniser maintenant')}
              </Button>
              <Button variant="ghost" icon={RefreshCw} loading={statusQuery.isFetching || messagesQuery.isFetching} onClick={() => {
                setOlderMessages([]);
                setOlderCursor(null);
                setHasLoadedOlder(false);
                setSelectedId(null);
                void statusQuery.refetch();
                void messagesQuery.refetch();
              }}>{__snaT('Actualiser')}</Button>
            </>
          )}
          {!status?.connected && status && status.messageCount > 0 && (
            <Button variant="ghost" icon={RefreshCw} loading={messagesQuery.isFetching} onClick={() => {
              setOlderMessages([]);
              setOlderCursor(null);
              setHasLoadedOlder(false);
              setSelectedId(null);
              void messagesQuery.refetch();
            }}>
              {__snaT('Actualiser')}
            </Button>
          )}
          {status?.connected && (
            <Button variant="danger" icon={XCircle} loading={disconnect.isPending} onClick={() => {
              if (window.confirm(__snaT('Déconnecter Gmail ? Les messages archivés resteront jusqu’à leur échéance de 90 jours.'))) disconnect.mutate();
            }}>{__snaT('Déconnecter')}</Button>
          )}
        </div>

        {status && (status.connected || status.messageCount > 0) && (
          <>
            <div className="row gap-8 wrap small muted">
              <span><strong>{status.messageCount}</strong> {__snaT('message(s) conservé(s)')}</span>
              <span>·</span>
              <span>{status.lastSyncAt
                ? __snaT('Dernière synchronisation : {date}', { date: formatDateTime(status.lastSyncAt) })
                : __snaT('Aucune synchronisation terminée')}</span>
              <span>·</span>
              <span>{__snaT('Rétention : 90 jours')}</span>
            </div>

            {messagesQuery.isLoading ? <TableSkeleton rows={3} cols={2} /> : messagesQuery.isError ? (
              <div className="callout warning"><AlertTriangle size={17} /><p className="small">{__snaT('Impossible de charger les messages importés. Actualisez la liste.')}</p></div>
            ) : messages.length === 0 ? (
              <div className="empty-state"><Mail size={20} /><p>{__snaT('Aucun nouveau message importé pour le moment.')}</p></div>
            ) : (
              <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: 'minmax(220px, 0.85fr) minmax(0, 1.6fr)', gap: 14 }}>
                <div className="stack gap-8" aria-label={__snaT('Messages importés')}>
                  {messages.map((message) => {
                    const subject = gmailHeaderValue(message, 'Subject') || __snaT('(sans objet)');
                    const from = gmailHeaderValue(message, 'From') || __snaT('Expéditeur inconnu');
                    const active = selected?.id === message.id;
                    return (
                      <button key={message.id} type="button" onClick={() => setSelectedId(message.id)}
                        style={{ textAlign: 'left', width: '100%', padding: 12, border: '1px solid var(--border)', borderRadius: 12, background: active ? 'var(--surface-2)' : 'transparent', color: 'inherit', cursor: 'pointer' }}>
                        <strong className="small" style={{ display: 'block', overflowWrap: 'anywhere' }}>{subject}</strong>
                        <span className="tiny muted" style={{ display: 'block', marginTop: 4, overflowWrap: 'anywhere' }}>{from}</span>
                        <span className="tiny muted">{formatDateTime(message.receivedAt)}</span>
                      </button>
                    );
                  })}
                  {(hasLoadedOlder ? olderCursor : messagesQuery.data?.nextCursor) && (
                    <Button size="sm" variant="secondary" loading={loadOlder.isPending} onClick={() => {
                      const cursor = hasLoadedOlder ? olderCursor : messagesQuery.data?.nextCursor;
                      if (cursor) loadOlder.mutate(cursor);
                    }}>{__snaT('Charger les messages plus anciens')}</Button>
                  )}
                </div>
                {selected && (
                  <div className="stack gap-10" style={{ minWidth: 0 }}>
                    <div className="stack gap-4 small" style={{ overflowWrap: 'anywhere' }}>
                      {selected.headers.map((header, index) => (
                        <div key={`${header.name}-${index}`}><strong>{header.name}:</strong> {header.value}</div>
                      ))}
                    </div>
                    <div className="callout info"><div className="small">
                      <strong>{__snaT('Texte du message')}</strong>
                      {selected.bodyTruncated && <p>{__snaT('Le texte dépasse la limite de conservation et a été tronqué.')}</p>}
                      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 420, overflow: 'auto', margin: '8px 0 0', font: 'inherit' }}>
                        {selected.text || __snaT('Aucun texte lisible dans ce message.')}
                      </pre>
                    </div></div>
                    <span className="tiny muted">{__snaT('Suppression automatique prévue le {date}', { date: formatDateTime(selected.expiresAt) })}</span>
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

function IntegrationsTab({ role }: { role: PlatformRole }) {
  // Le support gère la messagerie (e-mail, SMS) ; le reste est réservé au propriétaire et au responsable.
  const coreAccess = role === 'owner' || role === 'manager';
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, refetch } = useQuery({
    queryKey: ['platform', 'integrations'],
    queryFn: () => get<IntegrationsPayload>('/platform/integrations'),
  });
  const stored = (key: string) => (data?.settings ?? []).find((entry) => entry.key === key)?.value ?? {};

  const [mailForm, setMailForm] = useState({
    provider: 'resend', from: 'School Net Academy <no-reply@schoolnetacademy.com>',
    replyTo: '', apiKey: '', smtpHost: '', smtpPort: '587', smtpUser: '', smtpPass: '',
    relayUrl: '', relaySecret: '', brevoApiKey: '',
    quotaFallbackProvider: 'none', quotaFallbackFrom: '',
  });
  const [testTo, setTestTo] = useState('');
  const [initialised, setInitialised] = useState(false);
  const [aiForm, setAiForm] = useState({ apiKey: '', model: 'gpt-4o-mini' });

  // Pré-remplissage depuis les réglages enregistrés
  if (data && !initialised) {
    const mail = stored('mail') as Record<string, unknown>;
    setMailForm((current) => ({
      ...current,
      provider: String(mail.provider || (data.mail.provider ?? 'resend')),
      from: String(mail.from || data.mail.from || current.from),
      replyTo: String(mail.replyTo || data.mail.replyTo || current.replyTo),
      smtpHost: String(mail.smtpHost || data.mail.smtp.host || ''),
      smtpPort: String(mail.smtpPort || data.mail.smtp.port || 587),
      smtpUser: String(mail.smtpUser || data.mail.smtp.user || ''),
      relayUrl: String(mail.relayUrl || data.mail.relayUrl || ''),
      brevoApiKey: String(mail.brevoApiKey || ''),
      quotaFallbackProvider: String(mail.quotaFallbackProvider || data.mail.quotaFallbackProvider || 'none'),
      quotaFallbackFrom: String(mail.quotaFallbackFrom || data.mail.quotaFallbackFrom || ''),
    }));
    setTestTo(String(data.mail.replyTo || ''));
    const ai = stored('ai') as Record<string, unknown>;
    setAiForm((current) => ({ ...current, model: String(ai.model || data.ai.model || current.model) }));
    setInitialised(true);
  }

  /*
   * Un test lancé sur un formulaire non enregistré donne un résultat trompeur
   * (« le relais ne répond pas » alors que l'URL n'a jamais été sauvegardée).
   * On enregistre donc la configuration saisie juste avant chaque test.
   */
  const mailPayload = () => {
    // Un relais SMTP n'accepte que l'adresse du compte utilisé : si l'adresse
    // d'expédition saisie n'en contient pas, on prend celle de l'utilisateur.
    const account = mailForm.smtpUser.trim();
    const from = mailForm.provider === 'smtp' && !/@/.test(mailForm.from) && account.includes('@')
      ? `School Net Academy <${account}>`
      : mailForm.from;
    return {
      provider: mailForm.provider,
      from,
      replyTo: mailForm.replyTo,
      apiKey: mailForm.apiKey || undefined,
      smtpHost: mailForm.smtpHost || null,
      smtpPort: Number(mailForm.smtpPort) || 587,
      smtpUser: mailForm.smtpUser || null,
      smtpPass: mailForm.smtpPass || undefined,
      relayUrl: mailForm.relayUrl || null,
      relaySecret: mailForm.relaySecret || undefined,
      brevoApiKey: mailForm.brevoApiKey || undefined,
      quotaFallbackProvider: mailForm.provider === 'relay' ? mailForm.quotaFallbackProvider : 'none',
      quotaFallbackFrom: mailForm.quotaFallbackFrom,
    };
  };

  /*
   * Contrôle avant envoi : une adresse e-mail collée dans le champ « URL du
   * relais » doit être arrêtée ici, sinon chaque envoi échoue avec un message
   * technique (« Failed to parse URL from …@gmail.com »).
   */
  const mailFormProblem = (): string | null => {
    if (mailForm.provider === 'relay') {
      if (!mailForm.relayUrl.trim()) return "Collez l'URL du relais (https://script.google.com/macros/s/…/exec).";
      if (!/^https?:\/\//i.test(mailForm.relayUrl.trim())) {
        return "« URL du relais » doit être le lien du déploiement (https://…/exec), "
          + "pas une adresse e-mail : celle-ci se met dans « Adresse d'expédition ».";
      }
    }
    if (mailForm.provider === 'brevo' && !mailForm.brevoApiKey.trim()) {
      return 'Collez la clé API Brevo (xkeysib-…).';
    }
    if (mailForm.provider === 'relay' && mailForm.quotaFallbackProvider === 'brevo') {
      if (!mailForm.brevoApiKey.trim() && !data?.mail.brevoConfigured) {
        return 'Ajoutez une clé API Brevo avant d’activer ce secours.';
      }
      const fallbackFrom = mailForm.quotaFallbackFrom.trim() || mailForm.from.trim();
      if (!/[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+/.test(fallbackFrom)) {
        return 'Renseignez une adresse d’expédition valide et confirmée dans Brevo.';
      }
    }
    return null;
  };
  /** Lance une action après contrôle du formulaire (et affiche le problème sinon). */
  const guardedMail = (action: () => void) => () => {
    const problem = mailFormProblem();
    if (problem) { toastError(problem); return; }
    action();
  };

  const saveMail = useMutation({
    mutationFn: () => put('/platform/integration/mail', mailPayload()),
    onSuccess: (result) => {
      const queued = (result as { flushQueued?: boolean } | undefined)?.flushQueued;
      success(
        __snaT('Configuration e-mail enregistrée.'),
        queued ? __snaT('Les messages en attente partent maintenant.') : undefined,
      );
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.'))),
  });

  // Nettoyage d'un éventuel jeu de test sur un serveur d'essai.
  const { data: demo } = useQuery({
    queryKey: ['platform', 'demo'],
    queryFn: () => get<{
      present: boolean; seeding: boolean; accounts: number; students: number;
      tenants: { id: string; name: string; students: number; classes: number; users: number }[];
    }>('/platform/demo'),
  });
  const [purgeOpen, setPurgeOpen] = useState(false);
  const purgeDemo = useMutation({
    mutationFn: () => post<{ ok: boolean; tenants: number; users: number }>('/platform/demo/purge', {}),
    onSuccess: (result) => {
      success(
        (result.tenants ? __snaT("Données de test retirées ({value1} établissement(s), {value2} compte(s)).", { value1: result.tenants, value2: result.users }) : __snaT('Aucune donnée de test à retirer.')),
      );
      queryClient.invalidateQueries({ queryKey: ['platform'] });
      setPurgeOpen(false);
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Suppression impossible.'))),
  });

  const verifyMail = useMutation({
    mutationFn: async () => {
      await put('/platform/integration/mail', mailPayload());
      return post<{
        ok: boolean; provider: string | null; fallback?: boolean; senderFallback?: boolean;
        from?: string; host?: string; port?: number;
        latencyMs: number; error: string | null; advice?: string;
      }>('/platform/integration/mail/verify', {});
    },
    onSuccess: (result) => {
      if (result.ok) {
        // Un relais envoie réellement un message de test : le dire clairement.
        const canal = result.provider === 'smtp' ? 'SMTP'
          : result.provider === 'relay' ? 'relais e-mail'
          : result.provider === 'brevo' ? 'clé Brevo'
          : 'Resend';
        if (result.senderFallback) {
          success(
            __snaT('Clé Resend valide, mais l’expéditeur principal n’est pas vérifié.'),
            __snaT('Un domaine vérifié sera utilisé : {value1}. Ce contrôle n’envoie pas d’e-mail; utilisez ensuite « Envoyer un test » vers une adresse que vous contrôlez.', { value1: result.from ?? '—' }),
          );
        } else {
          success(
            result.fallback
              ? result.provider === 'relay'
                ? __snaT("Le relais de secours a accepté le test en {value1} ms; le fournisseur principal est indisponible. Vérifiez la boîte et les indésirables : l’acceptation ne confirme pas la livraison.", { value1: result.latencyMs })
                : result.provider === 'brevo'
                  ? __snaT("La clé API Brevo du secours est valide; vérifiez aussi l’expéditeur dans Brevo et envoyez un test pour confirmer la livraison.")
                  : __snaT("Le fournisseur de secours {value1} fonctionne; le fournisseur principal est indisponible.", { value1: canal })
              : result.provider === 'relay'
                ? __snaT("Relais joignable en {value1} ms — il a accepté le test. Vérifiez la boîte et les indésirables : cela ne confirme pas la livraison.", { value1: result.latencyMs })
                : __snaT("Connexion {value1} vérifiée en {value2} ms — les e-mails peuvent partir.", { value1: canal, value2: result.latencyMs }),
          );
        }
      } else {
        toastError(result.advice || result.error || __snaT('Vérification impossible.'));
      }
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Vérification impossible.'))),
  });

  const saveAi = useMutation({
    mutationFn: () => put('/platform/integration/ai', {
      apiKey: aiForm.apiKey || undefined,
      model: aiForm.model,
    }),
    onSuccess: () => {
      success(__snaT('Configuration OpenAI enregistrée. Testez la connexion pour vérifier sa disponibilité.'));
      setAiForm({ ...aiForm, apiKey: '' });
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.'))),
  });

  const testAi = useMutation({
    mutationFn: () => post<{ ok: boolean; latencyMs?: number; model?: string; answer?: string; error?: string }>('/platform/integration/ai/test', {}),
    onSuccess: (result) => {
      if (result.ok) success(__snaT("Modèle {value1} opérationnel ({value2} ms).", { value1: result.model ?? '', value2: result.latencyMs ?? 0 }));
      else toastError(result.error ?? __snaT('Test impossible.'));
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Test impossible.'))),
  });

  const retryEmail = useMutation({
    mutationFn: (id: string) => post<{ ok: boolean; status: string; error?: string }>(`/platform/emails/${id}/retry`, {}),
    onSuccess: (result) => {
      if (result.status === 'envoye') success(__snaT('E-mail renvoyé.'));
      else toastError(result.error ?? __snaT('Envoi impossible : vérifiez la configuration e-mail.'));
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Relance impossible.'))),
  });

  const retryFailedEmails = useMutation({
    mutationFn: () => post<{ tentatives: number; envoye: number; echec: number; en_attente: number }>('/platform/emails/retry-failed', {}),
    onSuccess: (result) => {
      if (!result.tentatives) success(__snaT('Aucun e-mail en échec à relancer.'));
      else success(__snaT("{value1} e-mail(s) renvoyé(s) · {value2} échec(s) · {value3} conservé(s).", { value1: result.envoye, value2: result.echec, value3: result.en_attente }));
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Relance impossible.'))),
  });

  const testMail = useMutation({
    mutationFn: async () => {
      await put('/platform/integration/mail', mailPayload());
      return post<{
      ok: boolean; status: string; error?: string; advice?: string; domainMissing?: boolean;
      sender?: { domain: string | null; exists: boolean | null };
    }>('/platform/integration/mail/test', { to: testTo });
    },
    onSuccess: (result) => {
      if (result.status === 'envoye') success(__snaT("Le relais ou fournisseur a accepté le test pour {value1}. Vérifiez la boîte et les indésirables : l’acceptation ne garantit pas la réception.", { value1: testTo }));
      else toastError(result.advice || result.error || __snaT("Envoi impossible : vérifiez la configuration."));
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toastError((err instanceof ApiError ? err.message : __snaT('Test impossible.'))),
  });

  if (isLoading) {
    return <Card className="card-pad"><TableSkeleton rows={4} cols={3} /></Card>;
  }

  const mail = data?.mail;
  const supabase = data?.supabase;
  const persistence = data?.persistence;
  const mailProviderLabel = (provider: string) => provider === 'relay' ? __snaT('Relais maison (HTTPS)')
    : provider === 'brevo' ? 'Brevo' : provider === 'resend' ? 'Resend'
      : provider === 'smtp' ? 'SMTP' : provider;

  // Verdict d'expédition : un expéditeur bien formé ne suffit pas, il faut un
  // domaine qui existe (DNS) et que le fournisseur ait validé (DKIM/SPF).
  const sender = data?.sender;
  const senderDomain = sender?.domain ?? null;
  const senderRecords = sender?.records ?? [];
  const senderProblem = mail?.provider === 'resend' && sender?.resendDev
    ? __snaT('L’adresse de test Resend @resend.dev n’est jamais utilisée pour les destinataires. Les envois nécessitent un domaine vérifié ou un expéditeur de secours autorisé; sinon, ils échouent.')
    : senderDomain && mail?.provider === 'resend'
      ? sender?.providerError
        ? __snaT('Vérification Resend impossible : {error}. Vérifiez la clé API; le statut d’envoi n’est pas confirmé.', { error: sender.providerError })
        : sender?.exists === false
          ? __snaT('Le domaine {domain} n’existe pas dans le DNS et cet expéditeur ne peut pas être vérifié. Un autre domaine vérifié ou un secours autorisé est nécessaire pour envoyer.', { domain: senderDomain })
          : sender?.verified === false || (sender?.providerChecked && !sender?.providerStatus)
            ? __snaT('Le domaine {domain} n’est pas vérifié dans ce compte Resend; cet expéditeur sera refusé. Vérifiez DKIM/SPF ou choisissez un autre domaine vérifié, puis envoyez un test.', { domain: senderDomain })
            : ''
      : '';

  return (
    <div className="stack gap-16">
      {coreAccess && <AccessRequestsPanel />}

      <div className="grid grid-cards">
        <Card className="card-pad">
          <div className="row gap-10">
            <span className={`status-dot ${supabase?.configured ? 'on' : 'off'}`} />
            <div className="grow">
              <div className="strong">{<StaticText source={"Supabase"} />}</div>
              <div className="tiny muted">{supabase?.configured ? supabase.project : __snaT('Non configuré')}</div>
            </div>
            <Badge tone={supabase?.configured ? 'success' : 'neutral'}>{__snaT(supabase?.configured ? 'Connecté' : 'Inactif')}</Badge>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>{<StaticText source={"Persistance des données et envoi des e-mails de réinitialisation."} />}</p>
        </Card>
        <Card className="card-pad">
          <div className="row gap-10">
            <span className={`status-dot ${mail?.configured ? 'on' : 'off'}`} />
            <div className="grow">
              <div className="strong">{<StaticText source={"E-mails"} />}</div>
              <div className="tiny muted">
                {mail?.configured
                  ? mailProviderLabel(mail.provider ?? '')
                  : __snaT('Aucun expéditeur')}
                {mail?.availableProviders && mail.availableProviders.length > 1 && (
                  <div className="tiny muted">
                    {__snaT('Secours actifs : {providers}', {
                      providers: mail.availableProviders.filter((provider) => provider !== mail.provider)
                        .map(mailProviderLabel).join(', '),
                    })}
                  </div>
                )}
              </div>
            </div>
            <Badge tone={mail?.configured ? 'success' : 'warning'}>{__snaT(mail?.configured ? 'Actif' : 'À configurer')}</Badge>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>
            {mail?.counts.sent ?? 0}{<StaticText source={" envoyés · "} />}{mail?.counts.pending ?? 0}{<StaticText source={" en attente · "} />}{mail?.counts.failed ?? 0}{<StaticText source={" échecs"} />}</p>
          <p className="tiny muted">{__snaT('« Envoyé » signifie accepté par le relais/fournisseur, pas nécessairement reçu dans la boîte du destinataire.')}</p>
        </Card>
        <Card className="card-pad">
          <div className="row gap-10">
            <span className={`status-dot ${persistence?.mode === 'supabase' ? 'on' : 'off'}`} />
            <div className="grow">
              <div className="strong">{<StaticText source={"Persistance"} />}</div>
              <div className="tiny muted">{__snaT(persistence?.mode === 'supabase' ? 'Supabase (durable)' : 'Locale (/tmp)')}</div>
            </div>
            <Badge tone={persistence?.mode === 'supabase' ? 'success' : 'warning'}>
              {__snaT(persistence?.mode === 'supabase' ? 'Sauvegardé' : 'Éphémère')}
            </Badge>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>
            {persistence?.lastSyncAt ? __snaT('Dernière sauvegarde : {date}', { date: formatDateTime(persistence.lastSyncAt) }) : __snaT('Aucune sauvegarde encore.')}
          </p>
        </Card>
        <Card className="card-pad">
          <div className="row gap-10">
            <span className={`status-dot ${data?.ai?.configured ? 'on' : 'off'}`} />
            <div className="grow">
              <div className="strong">{<StaticText source={"Assistant IA"} />}</div>
              <div className="tiny muted">{data?.ai?.configured ? data.ai.model : __snaT('Base locale')}</div>
            </div>
            <Badge tone={data?.ai?.configured ? 'success' : 'neutral'}>
              {data?.ai?.configured ? 'OpenAI' : __snaT('Local')}
            </Badge>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>
            {__snaT(data?.ai?.configured ? 'OpenAI configuré pour le tuteur des établissements abonnés ; testez la connexion.' : 'Tuteur pédagogique indisponible. L’aide publique reste locale.')}
          </p>
        </Card>
        <Card className="card-pad">
          <div className="row gap-10">
            <span className={`status-dot ${data?.sms?.configured ? 'on' : 'off'}`} />
            <div className="grow">
              <div className="strong">{<StaticText source={"SMS"} />}</div>
              <div className="tiny muted">
                {data?.sms?.configured ? __snaT('Passerelle {provider}', { provider: data.sms.provider ?? '—' }) : __snaT('Mode simulation')}
              </div>
            </div>
            <Badge tone={data?.sms?.configured ? 'success' : 'warning'}>
              {__snaT(data?.sms?.configured ? 'Actif' : 'À configurer')}
            </Badge>
          </div>
          <p className="small muted" style={{ marginTop: 10 }}>
            {data?.sms?.configured
              ? __snaT('Expéditeur « {sender} » · clé {hint}', { sender: data.sms.sender, hint: data.sms.hint ?? '—' })
              : __snaT('Les alertes parents restent journalisées tant qu’aucune passerelle n’est enregistrée.') }
          </p>
        </Card>
      </div>

      <Card>
        <div className="card-head">
          <div>
            <h3>{<StaticText source={"Envoi des e-mails"} />}</h3>
            <p className="small muted">{<StaticText source={"Réservations, reçus de paiement, newsletter, liens de réinitialisation : tout passe par ce fournisseur."} />}</p>
          </div>
          <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => refetch()}>{__snaT("Actualiser")}</Button>
        </div>
        <div className="card-body stack gap-14">
          {senderProblem && (
            <div className="callout warning">
              <AlertTriangle size={17} />
              <div className="grow">
                <strong>{<StaticText source={"Domaine d’expédition non exploitable"} />}</strong>
                <p className="small">{senderProblem}</p>
                {senderRecords.length > 0 && (
                  <div className="stack gap-6 mt-8">
                    <span className="small">{<StaticText source={"Enregistrements à publier chez votre hébergeur DNS :"} />}</span>
                    {senderRecords.map((record) => (
                      <div key={`${record.type}-${record.name}`} className="tiny" style={{ wordBreak: 'break-all' }}>
                        <strong>{record.type}</strong> · {record.name} → <code>{record.value}</code>
                        {record.status ? <span className="muted"> ({record.status})</span> : null}
                      </div>
                    ))}
                  </div>
                )}
                <p className="small muted">{<StaticText source={"En attendant la vérification, choisissez un fournisseur et un expéditeur déjà autorisés. Envoyez ensuite un test à une adresse que vous contrôlez; l’acceptation du relais ne garantit pas la réception."} />}{sender?.fallbackDomain ? ` ${__snaT('Repli automatique actuel : {domain}.', { domain: sender.fallbackDomain })}` : ''}
                </p>
              </div>
            </div>
          )}
          <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '1fr 1fr', gap: 14 }}>
            <Field label={__snaT("Fournisseur")}>
              <Select value={mailForm.provider} onChange={(event) => setMailForm({ ...mailForm, provider: event.target.value })}>
                <option value="relay">{<StaticText source={"Relais Google Apps Script — quota quotidien (recommandé)"} />}</option>
                <option value="brevo">{<StaticText source={"Brevo (clé API, sans domaine)"} />}</option>
                <option value="resend">{<StaticText source={"Resend (clé API)"} />}</option>
                <option value="smtp">{<StaticText source={"SMTP (Gmail, Brevo, Mailjet…)"} />}</option>
                <option value="none">{<StaticText source={"Désactivé"} />}</option>
              </Select>
            </Field>
            <Field label={__snaT("Adresse d'expédition")}>
              <Input value={mailForm.from} onChange={(event) => setMailForm({ ...mailForm, from: event.target.value })} placeholder={__snaT("School Net Academy <no-reply@votre-domaine.com>")} />
            </Field>
          </div>

          {mailForm.provider === 'relay' ? (
            <>
              <div className="callout info">
                <Info size={17} />
                <div className="small">
                  <strong>{<StaticText source={"Le relais Google Apps Script : quota quotidien, pas illimité"} />}</strong>
                  <p>{<StaticText source={"Aucun domaine à vérifier. Une petite passerelle Google Apps Script reliée à la boîte Gmail reçoit un appel HTTPS et envoie le message. Tout passe par le port 443, mais Google applique un quota quotidien : activez le secours Brevo ci-dessous si vous voulez éviter d’attendre son renouvellement."} />}</p>
                  <p className="muted">{<StaticText source={"Collez l’URL "} />}<code>/exec</code>{<StaticText source={" du déploiement, puis le même secret que dans le script. Les réglages saisis sont "} />}<strong>{<StaticText source={"enregistrés automatiquement"} />}</strong>{<StaticText source={" avant chaque test : cliquez sur "} />}<strong>{<StaticText source={"Envoyer un test"} />}</strong>{<StaticText source={" et lisez le résultat."} />}</p>
                </div>
              </div>
              <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '2fr 1fr', gap: 14 }}>
                <Field label={__snaT("URL du relais (HTTPS)")} hint={__snaT("Google Apps Script → Déployer → Application web → URL se terminant par /exec.")}>
                  <Input
                    value={mailForm.relayUrl}
                    onChange={(event) => setMailForm({ ...mailForm, relayUrl: event.target.value })}
                    placeholder={__snaT("https://script.google.com/macros/s/…/exec")}
                  />
                </Field>
                <Field label={__snaT("Secret partagé")} hint={__snaT("La même valeur que la propriété de script SNA_RELAY_SECRET dans Apps Script.")}>
                  <Input
                    type="password"
                    value={mailForm.relaySecret}
                    onChange={(event) => setMailForm({ ...mailForm, relaySecret: event.target.value })}
                    placeholder="••••••••"
                  />
                </Field>
              </div>
              <AppsScriptRelay />
              <Field label={__snaT('Secours quand le quota Google est épuisé')} hint={__snaT('Le relais reste prioritaire; cette option n’est appelée que sur l’erreur exacte de quota quotidien Apps Script.')}>
                <Select
                  value={mailForm.quotaFallbackProvider}
                  onChange={(event) => setMailForm({ ...mailForm, quotaFallbackProvider: event.target.value })}
                >
                  <option value="none">{<StaticText source={"Désactivé — attendre le renouvellement Google"} />}</option>
                  <option value="brevo">{<StaticText source={"Brevo — secours HTTPS (300 e-mails/jour en gratuit)"} />}</option>
                </Select>
              </Field>
              {mailForm.quotaFallbackProvider === 'brevo' ? (
                <>
                  <div className="callout info">
                    <Info size={17} />
                    <div className="small">
                      <strong>{<StaticText source={"Bascule contrôlée vers Brevo"} />}</strong>
                      <p>{<StaticText source={"Le relais Google reste le transport principal. Brevo est appelé seulement quand Apps Script renvoie « Service invoked too many times for one day: email »; une panne réseau ou une autre erreur ne déclenche pas la bascule."} />}</p>
                      <p>{<StaticText source={"En activant cette option, vous autorisez aussi l’envoi des codes et liens de sécurité par Brevo lorsque le quota Google est épuisé. Le corps qui contient le code ou le lien n’est pas conservé dans la base ou la file; il est transmis à Brevo pour l’envoi."} />}</p>
                      <p>{<StaticText source={"Dans Brevo, validez le téléphone du compte et confirmez l’adresse d’expédition dans Expéditeurs. Utilisez exactement cette adresse ci-dessous; la clé API v3 se trouve dans SMTP & API → Clés API."} />}</p>
                    </div>
                  </div>
                  <Field label={__snaT('Adresse confirmée chez Brevo')} hint={__snaT('Adresse exacte de Brevo → Expéditeurs. Si vide, l’adresse d’expédition ci-dessus est utilisée.')}>
                    <Input
                      value={mailForm.quotaFallbackFrom}
                      onChange={(event) => setMailForm({ ...mailForm, quotaFallbackFrom: event.target.value })}
                      placeholder={__snaT('School Net Academy <adresse-confirmée@domaine.com>')}
                    />
                  </Field>
                  <Field label={__snaT('Clé API v3 Brevo')} hint={__snaT('Stockée côté serveur et masquée dans les réglages après enregistrement.')}>
                    <Input
                      type="password"
                      value={mailForm.brevoApiKey}
                      onChange={(event) => setMailForm({ ...mailForm, brevoApiKey: event.target.value })}
                      placeholder={__snaT('xkeysib-…')}
                    />
                  </Field>
                </>
              ) : null}
            </>
          ) : null}

          {mailForm.provider === 'brevo' ? (
            <>
              <div className="callout info">
                <Info size={17} />
                <div className="small">
                  <strong>{<StaticText source={"Brevo : aucun domaine à acheter, 300 messages par jour"} />}</strong>
                  <p>{<StaticText source={"Brevo demande deux validations, une seule fois :"} />}<strong>1.</strong>{<StaticText source={" votre "} />}<strong>{<StaticText source={"numéro de téléphone"} />}</strong>{<StaticText source={" (bannière en haut du tableau de bord : « Vous devez vérifier votre téléphone avant d’envoyer ») ;"} />}<strong>2.</strong>{<StaticText source={" une "} />}<strong>{<StaticText source={"adresse d’expédition"} />}</strong>{<StaticText source={" — Brevo →"} />}<em>{<StaticText source={"Expéditeurs"} />}</em> → <em>{<StaticText source={"Ajouter un expéditeur"} />}</em>{<StaticText source={", puis cliquez sur le lien reçu par e-mail. L’adresse saisie ci-dessus doit être exactement celle confirmée (un Gmail suffit)."} />}</p>
                  <p className="muted">{<StaticText source={"Nous utilisons l’API "} />}<strong>{<StaticText source={"transactionnelle"} />}</strong> (<code>/v3/smtp/email</code>{<StaticText source={"), pas les campagnes marketing : chaque identifiant part individuellement à sa famille."} />}</p>
                  <p className="muted">{<StaticText source={"Clé API : Brevo → "} />}<em>{<StaticText source={"SMTP & API"} />}</em> → <em>{<StaticText source={"Clés API"} />}</em>{<StaticText source={" (commence par « xkeysib- »). L’envoi passe par HTTPS, donc les ports SMTP bloqués de l’hébergement gratuit ne gênent pas."} />}</p>
                </div>
              </div>
              <Field label={__snaT("Clé API Brevo")} hint={__snaT("Brevo → SMTP & API → Clés API v3.")}>
                <Input
                  type="password"
                  value={mailForm.brevoApiKey}
                  onChange={(event) => setMailForm({ ...mailForm, brevoApiKey: event.target.value })}
                  placeholder={__snaT("xkeysib-…")}
                />
              </Field>
            </>
          ) : null}

          {mailForm.provider === 'resend' ? (
            <Field label={__snaT("Clé API Resend")} hint={__snaT("resend.com → API Keys (quota gratuit selon l’offre; domaine d’expéditeur vérifié requis pour les destinataires).")}>
              <Input type="password" value={mailForm.apiKey} onChange={(event) => setMailForm({ ...mailForm, apiKey: event.target.value })} placeholder={__snaT("re_••••••••")} />
            </Field>
          ) : mailForm.provider === 'smtp' ? (
            <>
            <div className="row gap-8 wrap">
              <span className="small muted">{<StaticText source={"Préréglages :"} />}</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setMailForm({ ...mailForm, smtpHost: 'smtp.gmail.com', smtpPort: '587' })}
              >{<StaticText source={"Gmail"} />}</Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setMailForm({ ...mailForm, smtpHost: 'smtp-relay.brevo.com', smtpPort: '587' })}
              >{<StaticText source={"Brevo"} />}</Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => setMailForm({ ...mailForm, smtpHost: 'smtp-mail.outlook.com', smtpPort: '587' })}
              >{<StaticText source={"Outlook"} />}</Button>
            </div>
            <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '2fr 1fr 2fr 2fr', gap: 14 }}>
              <Field label={__snaT("Serveur SMTP")}>
                <Input value={mailForm.smtpHost} onChange={(event) => setMailForm({ ...mailForm, smtpHost: event.target.value })} placeholder={__snaT("smtp.brevo.com")} />
              </Field>
              <Field label={__snaT("Port")}>
                <Input value={mailForm.smtpPort} onChange={(event) => setMailForm({ ...mailForm, smtpPort: event.target.value })} placeholder="587" />
              </Field>
              <Field label={__snaT("Utilisateur")}>
                <Input value={mailForm.smtpUser} onChange={(event) => setMailForm({ ...mailForm, smtpUser: event.target.value })} placeholder={__snaT("apikey@…")} />
              </Field>
              <Field label={__snaT("Mot de passe / clé")}>
                <Input type="password" value={mailForm.smtpPass} onChange={(event) => setMailForm({ ...mailForm, smtpPass: event.target.value })} placeholder="••••••••" />
              </Field>
            </div>
            <div className="callout info">
              <Info size={17} />
              <div className="small">
                <strong>{<StaticText source={"Deux relais gratuits qui n’exigent aucun domaine"} />}</strong>
                <p>
                  <strong>{<StaticText source={"Gmail"} />}</strong>{<StaticText source={" — activez la validation en deux étapes, créez un « mot de passe d’application » (16 caractères), puis : serveur "} />}<code>{<StaticText source={"smtp.gmail.com"} />}</code>{<StaticText source={", port"} />}<code>587</code>{<StaticText source={", utilisateur = votre adresse Gmail complète, mot de passe = ce code."} />}</p>
                <p>
                  <strong>{<StaticText source={"Brevo"} />}</strong>{<StaticText source={" (300 e-mails/jour) — vérifiez simplement votre adresse d’expédition dans Brevo, puis : serveur "} />}<code>{<StaticText source={"smtp-relay.brevo.com"} />}</code>{<StaticText source={", port "} />}<code>587</code>{<StaticText source={", utilisateur = votre e-mail de compte, mot de passe = la clé SMTP Brevo."} />}</p>
                <p className="muted">{<StaticText source={"L’adresse d’expédition ci-dessus doit être celle du compte utilisé (sinon le relais refuse le message). Après avoir enregistré, cliquez sur "} />}<strong>{<StaticText source={"Vérifier la connexion"} />}</strong>{<StaticText source={" : la connexion et l’authentification sont testées sans envoyer d’e-mail."} />}</p>
              </div>
            </div>
            </>
          ) : null}

          <Field label={__snaT("Adresse de réponse")} hint={__snaT("Les réponses des établissements arrivent ici.")}>
            <Input value={mailForm.replyTo} onChange={(event) => setMailForm({ ...mailForm, replyTo: event.target.value })} />
          </Field>

          <div className="row gap-10 wrap">
            <Button variant="primary" icon={MailCheck} loading={saveMail.isPending} onClick={guardedMail(() => saveMail.mutate())}>{<StaticText source={"Enregistrer la configuration"} />}</Button>
            <Button variant="secondary" icon={ShieldCheck} loading={verifyMail.isPending} onClick={guardedMail(() => verifyMail.mutate())}>{<StaticText source={"Vérifier la connexion"} />}</Button>
            <div className="row gap-8" style={{ alignItems: 'center' }}>
              <Input value={testTo} onChange={(event) => setTestTo(event.target.value)} placeholder="votre@adresse.com" style={{ minWidth: 260 }} />
              <Button variant="secondary" icon={Send} loading={testMail.isPending} onClick={guardedMail(() => testMail.mutate())}>{<StaticText source={"Envoyer un test"} />}</Button>
            </div>
          </div>
          {!mail?.configured && (
            <div className="callout warning">
              <AlertTriangle size={17} />
              <div>
                <strong>{<StaticText source={"Aucun expéditeur configuré"} />}</strong>
                <p className="small">{<StaticText source={"Les messages (identifiants, reçus, newsletter) sont conservés en file d’attente et seront envoyés dès qu’un fournisseur sera actif. Tant que ce n’est pas le cas, aucun e-mail ne peut partir — y compris les liens de réinitialisation de mot de passe."} />}</p>
              </div>
            </div>
          )}

          {mail?.configured && (mail.counts.failed ?? 0) > 0 && (
            <div className="callout warning">
              <AlertTriangle size={17} />
              <div className="grow">
                <strong>{mail.counts.failed}{<StaticText source={" message(s) refusé(s) par le fournisseur"} />}</strong>
                <p className="small">
                  {data?.sender?.advice
                    || mail.lastError?.message
                    || __snaT("Vérifiez l'adresse d'expédition et la vérification du domaine chez le fournisseur.")}
                </p>
                {data?.sender?.exists === false && data.sender.domain && (
                  <p className="small">
                    <strong>{data.sender.domain}</strong>{<StaticText source={" n’existe pas dans le DNS : un fournisseur ne pourra jamais le vérifier. Enregistrez ici une adresse d’un domaine que vous possédez (ou une adresse déjà vérifiée chez Resend), puis relancez les échecs ci-dessous."} />}</p>
                )}
                <div className="row gap-8 wrap mt-8">
                  <Button size="sm" variant="secondary" icon={RefreshCw} loading={retryFailedEmails.isPending} onClick={() => retryFailedEmails.mutate()}>{<StaticText source={"Relancer les échecs"} />}</Button>
                  <span className="tiny muted">{<StaticText source={"Expéditeur actuel : "} />}<strong>{mail.from}</strong>
                    {mail.lastSentAt
                      ? ` · ${__snaT('Dernier envoi réussi : {date}', { date: formatDateTime(mail.lastSentAt) })}`
                      : ` · ${__snaT('Aucun envoi réussi à ce jour')}`}
                  </span>
                </div>
              </div>
            </div>
          )}
        </div>
      </Card>

      {coreAccess && <GmailInboxCard />}

      {coreAccess && <PaymentsIntegrationCard />}

      {coreAccess && (
      <Card>
        <div className="card-head">
          <div>
            <h3>{<StaticText source={"Assistant IA (OpenAI)"} />}</h3>
            <p className="small muted">{<StaticText source={"La clé OpenAI configure le tuteur pédagogique des établissements abonnés. L’assistant public utilise uniquement une base locale. Une clé enregistrée ne garantit pas que le service est disponible : utilisez le bouton de test."} />}</p>
          </div>
          <Badge tone={data?.ai?.configured ? 'success' : 'warning'}>
            {__snaT(data?.ai?.configured ? 'Clé active' : 'Aucune clé')}
          </Badge>
        </div>
        <div className="card-body stack gap-14">
          <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: '2fr 1fr', gap: 14 }}>
            <Field
              label={__snaT("Clé API secrète (sk-…)")}
              hint={data?.ai?.hint
                ? __snaT('Clé enregistrée : {hint} · source : {source}. Laissez vide pour la conserver.', {
                  hint: data.ai.hint,
                  source: __snaT(data.ai.origin === 'env' ? 'variable d’environnement' : 'interface'),
                })
                : __snaT('platform.openai.com → API keys → « Create new secret key ». La clé complète ne s’affiche qu’une seule fois : copiez-la immédiatement.') }
            >
              <Input
                type="password"
                autoComplete="off"
                spellCheck={false}
                value={aiForm.apiKey}
                onChange={(event) => setAiForm({ ...aiForm, apiKey: event.target.value })}
                placeholder={data?.ai?.configured ? __snaT('Laisser vide pour conserver la clé actuelle') : 'sk-proj-…'}
              />
            </Field>
            <Field label={__snaT("Modèle")}>
              <Select value={aiForm.model} onChange={(event) => setAiForm({ ...aiForm, model: event.target.value })}>
                <option value="gpt-4o-mini">{<StaticText source={"gpt-4o-mini (rapide, économique)"} />}</option>
                <option value="gpt-4o">{<StaticText source={"gpt-4o"} />}</option>
                <option value="gpt-4.1-mini">{<StaticText source={"gpt-4.1-mini"} />}</option>
                <option value="gpt-4.1">{<StaticText source={"gpt-4.1 (le plus précis)"} />}</option>
              </Select>
            </Field>
          </div>

          <div className="row gap-10 wrap">
            <Button variant="primary" icon={Save} loading={saveAi.isPending} onClick={() => saveAi.mutate()}>{<StaticText source={"Enregistrer la clé"} />}</Button>
            <Button variant="secondary" icon={Sparkles} loading={testAi.isPending} onClick={() => testAi.mutate()}>{<StaticText source={"Tester l’assistant"} />}</Button>
            {data?.ai?.lastCheck && (
              <span className={`row gap-8 small ${data.ai.lastCheck.ok ? 'success-text' : 'error-text'}`} style={{ alignItems: 'center' }}>
                <span className={`status-dot ${data.ai.lastCheck.ok ? 'on' : 'off'}`} />
                {data.ai.lastCheck.ok
                  ? __snaT('Dernier test réussi · {model} · {latency} ms · {date}', {
                    model: data.ai.lastCheck.model, latency: data.ai.lastCheck.latencyMs, date: formatDateTime(data.ai.lastCheck.at),
                  })
                  : __snaT('Dernier test en échec · {error}', { error: data.ai.lastCheck.error ?? __snaT('erreur inconnue') })}
              </span>
            )}
          </div>

          {!data?.ai?.configured && (
            <div className="callout warning">
              <AlertTriangle size={17} />
              <div>
                <strong>{<StaticText source={"Clé OpenAI non renseignée"} />}</strong>
                <p className="small">{<StaticText source={"L’aide publique répond aux questions fréquentes depuis la base locale. Le tuteur pédagogique nécessite une clé OpenAI valide et un abonnement établissement actif."} />}</p>
              </div>
            </div>
          )}
          {data?.ai?.configured && data?.ai?.lastCheck && !data.ai.lastCheck.ok && (
            <div className="callout warning">
              <KeyRound size={17} />
              <div>
                <strong>{<StaticText source={"La clé est enregistrée mais le dernier appel a échoué"} />}</strong>
                <p className="small">
                  {data.ai.lastCheck.error}{<StaticText source={". Vérifiez que la clé est complète (elle commence par "} />}<code>{<StaticText source={"sk-"} />}</code>{<StaticText source={" et fait plus de 40 caractères), qu’elle est active et que le projet dispose d’un crédit. Une clé révoquée renvoie « 401 clé API refusée »."} />}</p>
              </div>
            </div>
          )}
        </div>
      </Card>
      )}

      {coreAccess && (
      <Card>
        <div className="card-head">
          <div>
            <h3>{<StaticText source={"Données de test"} />}</h3>
            <p className="small muted">{<StaticText source={"Jeu d'essai de développement (School Net Academy, groupe scolaire en essai, institut expiré). Il n'est jamais créé en production et la base démarre vide ; ce bouton efface immédiatement d'éventuels restes sur un serveur d'essai."} />}</p>
          </div>
          <Badge tone={demo?.present ? 'warning' : 'success'}>
            {demo?.present ? __snaT('Établissements de test : {count}', { count: demo.tenants.length }) : __snaT('Base propre')}
          </Badge>
        </div>
        <div className="card-body stack gap-12">
          {demo?.present ? (
            <>
              <div className="small">
                {demo.tenants.map((tenant) => (
                  <div key={tenant.id} className="row gap-8 wrap" style={{ padding: '4px 0' }}>
                    <strong>{tenant.name}</strong>
                    <span className="muted tiny">
                      {tenant.students}{<StaticText source={" élève(s) · "} />}{tenant.classes}{<StaticText source={" classe(s) · "} />}{tenant.users}{<StaticText source={" compte(s)"} />}</span>
                  </div>
                ))}
              </div>
              <div className="row gap-8 wrap">
                <Button variant="secondary" icon={Trash2} onClick={() => setPurgeOpen(true)}>{<StaticText source={"Effacer les données de test"} />}</Button>
                <span className="tiny muted">{<StaticText source={"Les établissements réels et les comptes de la plateforme ne sont jamais touchés."} />}</span>
              </div>
            </>
          ) : (
            <div className="row gap-8">
              <ShieldCheck size={16} style={{ color: 'var(--primary)' }} />
              <span className="small">{__snaT('Base propre : aucun jeu de test. Les établissements réels ne sont jamais touchés')}{demo?.seeding === false ? ` ${__snaT('Aucune donnée fictive ne sera recréée')}` : ''}.
              </span>
            </div>
          )}
        </div>
      </Card>
      )}

      <Card>
        <div className="card-head">
          <h3>{<StaticText source={"Derniers e-mails"} />}</h3>
          <div className="row gap-8">
            {(mail?.counts.failed ?? 0) > 0 && (
              <Button size="sm" variant="secondary" icon={RefreshCw} loading={retryFailedEmails.isPending} onClick={() => retryFailedEmails.mutate()}>{<StaticText source={"Relancer les échecs ("} />}{mail?.counts.failed})
              </Button>
            )}
            <Badge tone="neutral">{(data?.emails ?? []).length}{<StaticText source={" messages"} />}</Badge>
          </div>
        </div>
        {(data?.emails ?? []).length === 0 ? (
          <div className="card-body">
            <EmptyState title={__snaT("Aucun e-mail")} description={__snaT("Les confirmations d'inscription, reçus et campagnes apparaîtront ici.")} icon={Mail} />
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>{<StaticText source={"Destinataire"} />}</th><th>{__snaT("Objet")}</th><th>{__snaT("Type")}</th><th>{__snaT("Statut")}</th><th>{__snaT("Date")}</th><th className="right">{__snaT("Action")}</th></tr></thead>
              <tbody>
                {(data?.emails ?? []).map((email) => (
                  <tr key={email.id}>
                    <td className="strong nowrap">{email.to}</td>
                    <td className="small">{email.subject}</td>
                    <td className="small muted">{email.kind}</td>
                    <td>
                      <Badge tone={email.status === 'envoye' ? 'success' : email.status === 'echec' ? 'danger' : 'warning'}>
                        {__snaT(email.status === 'envoye' ? 'Envoyé' : email.status === 'echec' ? 'Échec' : 'En attente')}
                      </Badge>
                      {email.status !== 'envoye' && email.attempts ? (
                        <div className="small muted" style={{ marginTop: 4 }}>
                          {__snaT('Tentatives : {value1}', { value1: email.attempts })}
                        </div>
                      ) : null}
                      {email.nextAttemptAt ? (
                        <div className="small muted" style={{ marginTop: 4 }}>
                          {__snaT('Nouvelle tentative : {value1}', { value1: formatDateTime(email.nextAttemptAt) })}
                        </div>
                      ) : null}
                    </td>
                    <td className="small nowrap">{formatDateTime(email.createdAt)}</td>
                    <td className="right">
                      {email.status !== 'envoye' && (
                        <Button
                          size="sm"
                          variant="ghost"
                          icon={RefreshCw}
                          loading={retryEmail.isPending && retryEmail.variables === email.id}
                          onClick={() => retryEmail.mutate(email.id)}
                        >{<StaticText source={"Relancer"} />}</Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <ConfirmDialog
        open={purgeOpen}
        onClose={() => setPurgeOpen(false)}
        onConfirm={() => purgeDemo.mutate()}
        loading={purgeDemo.isPending}
        title={__snaT("Effacer les données de test")}
        description="Les établissements fictifs (élèves, classes, paiements, notes, comptes parents) seront supprimés définitivement. Vos établissements réels ne sont pas concernés."
        confirmLabel="Effacer les données de test"
      />
    </div>
  );
}

export default Platform;
