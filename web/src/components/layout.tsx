import { useEffect, useRef, useState } from 'react';
import { NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
  LayoutDashboard, Users, GraduationCap, School, ClipboardList, Wallet, BookOpen,
  Megaphone, Award, Settings, Menu, X, LogOut, ChevronDown, LifeBuoy, BellRing, MessagesSquare,
  Building2, Layers, CalendarDays, Library, UserCheck, CreditCard, BadgeDollarSign,
  ShieldCheck, Sparkles, BarChart3, Search, Sun, Moon, MonitorSmartphone, Keyboard, ReceiptText, Home,
  UtensilsCrossed, Banknote, ShoppingBag, Clock3, Mail, Phone, UsersRound, Landmark,
} from 'lucide-react';
import { clsx } from 'clsx';
import { useIsFetching, useQuery } from '@tanstack/react-query';
import { useAuth } from '../lib/auth';
import { get } from '../lib/api';
import { ROLE_LABEL } from '../lib/labels';
import { Avatar, Button, IconButton } from './ui';
import { Modal } from './overlays';
import { hasStaffModule, hasStaffPermission } from '../lib/staff-permissions';
import { Logo } from './logo';
import { NotificationsBell } from './notifications-bell';
import { MobileTabBar } from './mobile-tabs';
import { InstallAppBanner, InstallAppButton } from './install-app';
import { OfflineStatus } from './offline-status';
import { SubscriptionNotice } from './subscription-notice';
import { AiChat } from './ai-chat';
import { useToast } from './toast';
import { CommandPalette } from './command-palette';
import { ShortcutsDialog } from './shortcuts';
import { onPaymentRequired } from '../lib/api';
import { nextTheme, onThemeChange, readTheme, setTheme } from '../lib/theme';
import type { Theme } from '../lib/theme';
import { useLanguage, translate } from '../lib/language';
import { PUBLIC_COPY } from '../lib/public-languages';
import { LanguageSelector } from './language-selector';
import { mergeContent, useSiteContent } from '../lib/content';
import { StaticText } from './static-text';
import {
  institutionDashboardMode, institutionNavigationLabel, institutionRouteVisible, institutionSectionLabel,
} from '../lib/institution-types';


export interface NavItem {
  to: string;
  label: string;
  icon: typeof LayoutDashboard;
  roles: string[];
  /** Domaine requis pour un compte du personnel (voir `server/roles.js`). */
  module?: string;
  /** Service contrôlé par la super-administration pour l'établissement. */
  service?: string;
  /** Permission requise pour ouvrir la page (même règle que RoleGate). */
  permission?: string;
}

const SECTIONS: { title: string; items: NavItem[] }[] = [
  {
    title: 'Pilotage',
    items: [
      { to: '/app', label: 'Tableau de bord', icon: LayoutDashboard, roles: ['admin', 'teacher', 'parent', 'staff'] },
      { to: '/app/messages', label: 'Messagerie', icon: MessagesSquare, roles: ['admin', 'teacher', 'parent', 'staff'], module: 'announcements', service: 'communication' },
      { to: '/app/rapports', label: 'Rapports & analyses', icon: BarChart3, roles: ['admin', 'teacher', 'staff', 'parent'], module: 'analytics', service: 'analytique' },
    ],
  },
  {
    title: 'Scolarité',
    items: [
      { to: '/app/eleves', label: 'Élèves', icon: Users, roles: ['admin', 'teacher', 'staff'], module: 'students' },
      { to: '/app/mes-enfants', label: 'Mes enfants', icon: Users, roles: ['parent'] },
      { to: '/app/classes', label: 'Classes', icon: School, roles: ['admin', 'teacher', 'staff'], module: 'classes' },
      { to: '/app/enseignants', label: 'Enseignants', icon: GraduationCap, roles: ['admin', 'staff'], module: 'teachers' },
      { to: '/app/presences', label: 'Présences', icon: UserCheck, roles: ['admin', 'teacher', 'staff'], module: 'attendance', service: 'presences' },
      { to: '/app/presences-equipe', label: 'Présences du personnel', icon: UserCheck, roles: ['admin', 'teacher', 'staff'] },
      { to: '/app/cartes', label: 'Cartes scolaires', icon: CreditCard, roles: ['admin', 'teacher', 'staff'], module: 'cards', service: 'presences' },
    ],
  },
  {
    title: 'Université',
    items: [
      { to: '/app/facultes', label: 'Facultés', icon: Building2, roles: ['admin', 'teacher', 'staff'], module: 'university', service: 'universite' },
      { to: '/app/filieres', label: 'Filières', icon: Layers, roles: ['admin', 'teacher', 'staff'], module: 'university', service: 'universite' },
      { to: '/app/unites', label: "Unités d'enseignement", icon: BookOpen, roles: ['admin', 'teacher', 'staff'], module: 'university', service: 'universite' },
      { to: '/app/emploi-du-temps', label: 'Emploi du temps', icon: CalendarDays, roles: ['admin', 'teacher', 'staff'], module: 'timetable', service: 'emploi_du_temps' },
      { to: '/app/bibliotheque', label: 'Bibliothèque', icon: Library, roles: ['admin', 'teacher', 'staff'], module: 'library', service: 'bibliotheque' },
      { to: '/app/residences', label: 'Résidences & internat', icon: Home, roles: ['admin', 'teacher', 'staff'], module: 'residences', service: 'residences' }
    ],
  },
  {
    title: 'Administration',
    items: [
      { to: '/app/inscriptions', label: 'Inscriptions', icon: ClipboardList, roles: ['admin', 'staff'], module: 'admissions' },
      { to: '/app/parents', label: 'Parents & familles', icon: Users, roles: ['admin'] },
      { to: '/app/equipe', label: 'Équipe & accès', icon: Users, roles: ['admin'] },
      { to: '/app/etablissements', label: 'Établissements', icon: Building2, roles: ['admin'] },
      { to: '/app/cantine', label: 'Cantine', icon: UtensilsCrossed, roles: ['admin', 'staff'], module: 'canteen', service: 'cantine' },
      { to: '/app/paiements', label: 'Paiements', icon: Wallet, roles: ['admin', 'parent', 'staff'], module: 'payments', service: 'paiements' },
      { to: '/app/paiements-avances', label: 'Paiements avancés', icon: ReceiptText, roles: ['admin', 'staff'], module: 'finance', service: 'paiements', permission: 'finance.manage' },
      { to: '/app/paiements-avances?onglet=paie', label: 'Paie du personnel', icon: UsersRound, roles: ['admin', 'staff'], module: 'finance', service: 'paiements', permission: 'finance.manage' },
      { to: '/app/paiements-avances?onglet=encaissements', label: 'Encaissements & retraits', icon: Banknote, roles: ['admin', 'staff'], module: 'finance', service: 'paiements', permission: 'finance.manage' },
      { to: '/app/resultats', label: 'Résultats', icon: Award, roles: ['admin', 'teacher', 'parent', 'staff'], module: 'grades', service: 'notes' },
      { to: '/app/examens-nationaux', label: 'Examens nationaux', icon: ClipboardList, roles: ['admin'] },
      { to: '/app/ministere', label: 'Ministère de tutelle', icon: Landmark, roles: ['admin', 'teacher', 'staff'] },
      { to: '/app/abonnement', label: 'Abonnement', icon: BadgeDollarSign, roles: ['admin', 'staff'], permission: 'finance.manage' },
      { to: '/app/assistance', label: 'Assistance', icon: LifeBuoy, roles: ['admin', 'parent', 'teacher', 'staff'] },
    ],
  },
  {
    title: 'Pédagogie',
    items: [
      { to: '/app/cours', label: 'Cours en ligne', icon: BookOpen, roles: ['admin', 'teacher', 'staff'], module: 'courses', service: 'cours_en_ligne' },
      { to: '/app/ressources', label: 'Boutique de ressources', icon: ShoppingBag, roles: ['admin', 'parent'], service: 'boutique_ressources' },
      { to: '/app/apprendre', label: 'Apprendre à la maison', icon: BookOpen, roles: ['parent'], service: 'cours_en_ligne' },
      { to: '/app/tuteur', label: 'Assistant pédagogique', icon: BookOpen, roles: ['admin', 'teacher', 'parent', 'staff'], module: 'courses', service: 'assistant_pedagogique' },
      { to: '/app/dictionnaire', label: 'Dictionnaire', icon: BookOpen, roles: ['admin', 'teacher', 'parent', 'staff'], service: 'dictionnaire' },
      { to: '/app/calendrier', label: 'Calendrier', icon: CalendarDays, roles: ['admin', 'teacher', 'parent', 'staff'] },
      { to: '/app/annonces', label: 'Annonces', icon: Megaphone, roles: ['admin', 'teacher', 'parent', 'staff'], module: 'announcements', service: 'communication' }
    ],
  },
];

const PLATFORM_SECTION = {
  title: 'Plateforme',
  items: [
    { to: '/plateforme', label: 'Super administration', icon: ShieldCheck, roles: ['admin', 'teacher', 'parent'] },
  ] as NavItem[],
};

const ALL_ITEMS = SECTIONS.flatMap((section) => section.items);

export function AppShell() {
  const { user, logout } = useAuth();
  const siteContentQuery = useSiteContent();
  const platformContact = mergeContent(siteContentQuery.data).secretariat;
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const toast = useToast();
  const fetching = useIsFetching();
  const location = useLocation();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [secretariatOpen, setSecretariatOpen] = useState(false);
  const [theme, setThemeState] = useState<Theme>(() => readTheme());
  const menuRef = useRef<HTMLDivElement>(null);
  const tenantId = user?.tenantId ?? user?.tenant?.id ?? null;
  const serviceModulesQuery = useQuery({
    queryKey: ['tenant-modules', tenantId],
    queryFn: () => get<{ enabled: string[] }>('/modules'),
    enabled: Boolean(tenantId),
    staleTime: 30_000,
  });
  const enabledServices = serviceModulesQuery.data?.enabled;

  // Raccourci global ⌘K / Ctrl+K (et « / » hors champ de saisie).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      } else if (event.key === '/' && !typing) {
        event.preventDefault();
        setPaletteOpen(true);
      } else if (event.key === '?' && !typing) {
        event.preventDefault();
        setShortcutsOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const off = onThemeChange(setThemeState);
    return () => { off(); };
  }, []);

  /*
   * Mur d'abonnement : dès qu'une route métier répond 402, la direction est
   * conduite vers l'écran qui permet de payer — au lieu de rester bloquée sur
   * des pages vides avec des messages d'erreur.
   */
  useEffect(() => {
    const off = onPaymentRequired(() => {
      if (location.pathname.startsWith('/app/abonnement')) return;
      // Seule la direction peut renouveler : l'équipe voit l'écran d'accès suspendu (AccessGate).
      if (user?.role !== 'admin') return;
      toast.error(
        'Abonnement requis',
        'Votre essai est terminé ou votre compte est suspendu : choisissez une offre pour rouvrir votre espace.',
      );
      navigate('/app/abonnement', { replace: true });
    });
    return () => { off(); };
  }, [location.pathname, navigate, toast, user?.role]);

  // Indicateur réseau : prévient sans interrompre le travail en cours.
  useEffect(() => {
    const offline = () => toast.error('Connexion perdue', 'Les données affichées peuvent être incomplètes.');
    const online = () => toast.success('Connexion rétablie');
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    return () => {
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
    };
  }, [toast]);

  const cycleTheme = () => {
    const next = nextTheme(theme);
    setTheme(next);
    setThemeState(next);
  };

  useEffect(() => setSidebarOpen(false), [location.pathname]);

  useEffect(() => {
    if (!menuOpen) return;
    const onClick = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [menuOpen]);

  if (!user) return null;

  const role = user.role;
  const parentHelp = role === 'parent';
  const schoolName = user.tenant?.name ?? 'votre établissement';
  const helpPhone = parentHelp ? user.tenant?.phone ?? null : platformContact.phone;
  const helpEmail = parentHelp ? user.tenant?.email ?? null : platformContact.email;
  const helpHours = parentHelp ? '' : platformContact.hours;
  const helpButtonLabel = parentHelp ? 'Aide de l’école' : 'Aide plateforme';
  const helpTitle = parentHelp ? 'Contacts de l’établissement' : 'Assistance de la plateforme';
  const helpDescription = parentHelp
    ? 'Coordonnées de l’établissement de votre enfant.'
    : 'Contactez l’équipe de la plateforme School Net Academy.';
  const institutionMode = institutionDashboardMode(user.tenant?.institutionType, user.tenant?.kind);
  /** Un compte du personnel ne voit que les entrées de son domaine. */
  const visibleFor = (item: NavItem) => {
    if (!item.roles.includes(role) || !institutionRouteVisible(institutionMode, item.to)) return false;
    // Un agent de la plateforme (super administration) ne souscrit pas d'abonnement :
    // l'espace d'achat appartient aux établissements, pas à l'équipe plateforme.
    if (item.to === '/app/abonnement' && user?.platformRole) return false;
    // Une route à service activé n'est pas affichée tant que l'état du tenant
    // n'a pas été chargé : la barre latérale ne clignote pas avec des liens
    // auxquels l'API répondrait ensuite 403.
    if (item.service && tenantId && !enabledServices) return false;
    // L'historique des achats reste accessible aux familles et à la direction,
    // même lorsque le catalogue et les nouveaux achats sont suspendus.
    if (item.service && item.service !== 'boutique_ressources'
        && enabledServices && !enabledServices.includes(item.service)) return false;
    if (item.module && (role === 'staff' || role === 'teacher') && !hasStaffModule(user, item.module)) return false;
    if (item.permission && !hasStaffPermission(user, item.permission)) return false;
    return true;
  };
  // L'espace de paramètres plateforme reste dans sa coquille dédiée, même si le
  // compte super-admin est aussi rattaché à un établissement.
  const isPlatformOnly = Boolean(
    user.platformRole && (!user.tenantId || location.pathname === '/plateforme/parametres'),
  );
  const sections = isPlatformOnly
    ? [{ title: 'Plateforme', items: [PLATFORM_SECTION.items[0]] }]
    : user.platformRole
      ? [...SECTIONS, PLATFORM_SECTION]
      : SECTIONS;
  const navItems = [...ALL_ITEMS, ...PLATFORM_SECTION.items];
  const current = navItems
    .filter(visibleFor)
    .sort((a, b) => b.to.length - a.to.length)
    .find((item) => location.pathname === item.to || location.pathname.startsWith(`${item.to}/`));

  const soundSettingsOpen = new URLSearchParams(location.search).get('section') === 'sonnerie';
  const settingsPath = isPlatformOnly ? '/plateforme/parametres' : '/app/parametres';

  const access = user.access;
  // Un agent de la plateforme n'a pas d'abonnement : aucune pastille d'essai ni
  // d'état d'abonnement ne le concerne (la pastille renvoie vers la page d'achat).
  const trialLabel = user?.platformRole
    ? null
    : access?.status === 'essai'
      ? `Essai · ${access.daysLeft ?? 0} j`
      : access?.blocked
        ? 'Abonnement requis'
        : access?.status === 'actif'
          ? 'Abonnement actif'
          : null;
  // Seule la direction (admin) ou un personnel autorisé (droit « finance.manage »)
  // peut ouvrir et gérer l'abonnement. Les familles et les enseignants n'y accèdent pas.
  // La pastille d'abonnement/essai et l'accès à la facturation sont réservés aux
  // établissements. Un agent de la plateforme n'a pas d'abonnement à gérer.
  const canManageBilling = hasStaffPermission(user, 'finance.manage') && !user?.platformRole;

  const handleLogout = async () => {
    await logout();
    navigate('/connexion', { replace: true });
  };

  return (
    <div className="shell">
      <a className="skip-link" href="#contenu-principal">{<StaticText source={"Aller au contenu principal"} />}</a>
      {user.impersonation?.active && (
        <div className="impersonation-banner" role="alert">
          <span><StaticText source={"Accès d’assistance en cours : vous consultez l’espace de cet établissement. Les retraits, les réglages financiers et la sécurité du compte sont bloqués."} /></span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => { void logout(); }}>{<StaticText source={"Fermer l’accès"} />}</button>
        </div>
      )}
      <div className="global-progress" data-active={fetching > 0} aria-hidden="true">
        <span />
      </div>
      {sidebarOpen && <div className="sidebar-scrim" onClick={() => setSidebarOpen(false)} />}

      <aside className={clsx('sidebar', sidebarOpen && 'open')}>
        <div className="sidebar-brand">
          <Logo />
          <button className="icon-btn mobile-toggle" style={{ marginLeft: 'auto', color: '#aab4ca' }} onClick={() => setSidebarOpen(false)} aria-label="Fermer le menu" data-sna-i18n-aria-label={"Fermer le menu"}>
            <X size={18} />
          </button>
        </div>

        <nav className="sidebar-nav">
          {sections.map((section) => {
            const items = section.items.filter(visibleFor);
            if (!items.length) return null;
            return (
              <div key={section.title}>
                <div className="sidebar-section">{t(institutionSectionLabel(institutionMode, section.title))}</div>
                {items.map((item) => (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.to === '/app'}
                    className={({ isActive }) => {
                      if (!isActive || !item.to.startsWith('/app/paiements-avances')) {
                        return clsx('sidebar-link', isActive && 'active');
                      }
                      const targetTab = new URLSearchParams(item.to.split('?')[1] ?? '').get('onglet');
                      const currentTab = new URLSearchParams(location.search).get('onglet') ?? 'apercu';
                      const selected = targetTab
                        ? currentTab === targetTab
                        : !['paie', 'encaissements'].includes(currentTab);
                      return clsx('sidebar-link', selected && 'active');
                    }}
                  >
                    <item.icon size={17} />
                    <span lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>{t(institutionNavigationLabel(institutionMode, item.label))}</span>
                  </NavLink>
                ))}
              </div>
            );
          })}
          <div className="sidebar-section">{t('Compte')}</div>
          <NavLink
            to={isPlatformOnly ? '/plateforme/parametres' : '/app/parametres'}
            className={({ isActive }) => clsx('sidebar-link', isActive && !soundSettingsOpen && 'active')}
          >
            <Settings size={17} />
            <span>{t('Paramètres')}</span>
          </NavLink>
          <NavLink
            to={`${isPlatformOnly ? '/plateforme/parametres' : '/app/parametres'}?section=sonnerie`}
            className={({ isActive }) => clsx('sidebar-link', isActive && soundSettingsOpen && 'active')}
          >
            <BellRing size={17} />
            <span>{t('Sonnerie')}</span>
          </NavLink>
          {trialLabel && canManageBilling && (
            <NavLink to="/app/abonnement" className={clsx('sidebar-plan', access?.blocked && 'danger')}>
              <Sparkles size={14} />
              <span className="grow">{trialLabel}</span>
              <span className="tiny">{<StaticText source={"Gérer"} />}</span>
            </NavLink>
          )}
        </nav>

        <div className="sidebar-language"><LanguageSelector /></div>
        <div className="sidebar-foot">
          <div className="sidebar-help">
            <button
              type="button"
              className="sidebar-help-trigger"
              onClick={() => setSecretariatOpen(true)}
              aria-haspopup="dialog"
              aria-label={t(helpButtonLabel)}
              title={t(helpButtonLabel)}
              aria-expanded={secretariatOpen}
            >
              <LifeBuoy size={16} />
              <span>{t(helpButtonLabel)}</span>
            </button>
          </div>
          <div className="sidebar-user">
            <Avatar name={user.name} color={user.avatarColor} src={user.profilePhoto} size="sm" />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="name truncate">{user.name}</div>
              <div className="role">{ROLE_LABEL[user.role] ?? user.role}</div>
            </div>
            <button
              className="icon-btn"
              style={{ color: '#808dac', width: 30, height: 30 }}
              onClick={handleLogout}
              aria-label="Se déconnecter" data-sna-i18n-aria-label={"Se déconnecter"}
              title="Se déconnecter" data-sna-i18n-title={"Se déconnecter"}
            >
              <LogOut size={15} />
            </button>
          </div>
        </div>
      </aside>

      <div className="main">
        <header className="topbar">
          <button className="icon-btn mobile-toggle" onClick={() => setSidebarOpen(true)} aria-label="Ouvrir le menu" data-sna-i18n-aria-label={"Ouvrir le menu"}>
            <Menu size={19} />
          </button>
          <span className="topbar-logo"><Logo compact /></span>
          <div className="page-crumb">
            <span className="hide-sm">{<StaticText source={"School Net Academy"} />}</span>
            <span className="hide-sm">/</span>
            <strong>{t(institutionNavigationLabel(institutionMode, current?.label ?? 'Espace'))}</strong>
          </div>
          <div className="topbar-actions">
            <button type="button" className="topbar-search" onClick={() => setPaletteOpen(true)} aria-label="Rechercher" data-sna-i18n-aria-label={"Rechercher"} title="Rechercher (Ctrl/⌘ + K)" data-sna-i18n-title={"Rechercher (Ctrl/⌘ + K)"}>
              <Search size={15} />
              <span className="hide-sm">{<StaticText source={"Rechercher…"} />}</span>
              <kbd className="hide-sm">{<StaticText source={"⌘K"} />}</kbd>
            </button>
            <button
              type="button"
              className="icon-btn"
              onClick={cycleTheme}
              aria-label="Changer de thème" data-sna-i18n-aria-label={"Changer de thème"}
              title={theme === 'light' ? 'Thème clair' : theme === 'dark' ? 'Thème sombre' : 'Thème automatique'}
            >
              {theme === 'dark' ? <Moon size={17} /> : theme === 'light' ? <Sun size={17} /> : <MonitorSmartphone size={17} />}
            </button>
            {trialLabel && (
              <NavLink
                to="/app/abonnement"
                className={clsx('topbar-plan', access?.blocked && 'danger')}
                title="Abonnement et facturation" data-sna-i18n-title={"Abonnement et facturation"}
              >
                <BadgeDollarSign size={14} />
                <span className="hide-sm">{trialLabel}</span>
              </NavLink>
            )}
            {(!tenantId || enabledServices?.includes('communication')) && <NotificationsBell />}
            <div style={{ position: 'relative' }} ref={menuRef}>
              <button className="topbar-user" onClick={() => setMenuOpen((open) => !open)} aria-label="Menu du compte" data-sna-i18n-aria-label={"Menu du compte"} aria-expanded={menuOpen}>
                <Avatar name={user.name} color={user.avatarColor} src={user.profilePhoto} size="sm" />
                <span className="meta">
                  <strong>{user.name.split(' ')[0]}</strong>
                  <span>{ROLE_LABEL[user.role] ?? user.role}</span>
                </span>
                <ChevronDown size={14} style={{ color: 'var(--ink-400)', marginRight: 4 }} />
              </button>
              {menuOpen && (
                <div className="user-menu">
                  <div style={{ padding: '8px 10px 10px' }}>
                    <div className="strong truncate">{user.name}</div>
                    <div className="tiny muted truncate">{user.email}</div>
                  </div>
                  <div className="sep" />
                  <button className="item" onClick={() => { setMenuOpen(false); navigate(settingsPath); }}>
                    <Settings size={15} />{<StaticText source={" Paramètres"} />}</button>
                  <button className="item" onClick={() => { setMenuOpen(false); navigate(`${settingsPath}?section=sonnerie`); }}>
                    <BellRing size={15} />{<StaticText source={" Sonnerie"} />}</button>
                  <InstallAppButton
                    variant="ghost"
                    size="sm"
                    className="user-menu-install"
                    label="Installer l’application"
                  />
                  <button className="item" onClick={() => { setMenuOpen(false); setShortcutsOpen(true); }}>
                    <Keyboard size={15} />{<StaticText source={" Raccourcis clavier"} />}</button>
                  <button className="item" onClick={() => { setMenuOpen(false); cycleTheme(); }}>
                    {theme === 'dark' ? <Moon size={15} /> : theme === 'light' ? <Sun size={15} /> : <MonitorSmartphone size={15} />}{<StaticText source={"Thème "} />}{theme === 'dark' ? 'sombre' : theme === 'light' ? 'clair' : 'automatique'}
                  </button>
                  <div className="sep" />
                  <button className="item danger" onClick={handleLogout}>
                    <LogOut size={15} />{<StaticText source={" Se déconnecter"} />}</button>
                </div>
              )}
            </div>
          </div>
        </header>

        {language !== 'fr' && <div className="app-language-notice" role="status" lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>{PUBLIC_COPY[language].notice}</div>}
        <InstallAppBanner />
        <OfflineStatus />
        <SubscriptionNotice user={user} />
        <main className="page" id="contenu-principal" tabIndex={-1} dir={language === 'ar' ? 'rtl' : 'ltr'}>
          <Outlet />
        </main>
        <MobileTabBar user={user} enabledServices={tenantId ? enabledServices ?? [] : undefined} institutionMode={institutionMode} onMore={() => setSidebarOpen(true)} moreOpen={sidebarOpen} />
        <AiChat />
        <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
        <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        <Modal
          open={secretariatOpen}
          onClose={() => setSecretariatOpen(false)}
          title={t(helpTitle)}
          description={t(helpDescription)}
          footer={(
            <>
              <Button variant="ghost" onClick={() => setSecretariatOpen(false)}>{t('Fermer')}</Button>
              <Button
                variant="primary"
                icon={MessagesSquare}
                onClick={() => { setSecretariatOpen(false); navigate('/app/assistance'); }}
              >
                {t('Ouvrir l’assistance')}
              </Button>
            </>
          )}
        >
          {parentHelp && <p className="tiny muted mb-8">{schoolName}</p>}
          <div className="secretariat-contacts">
            {helpPhone && (
              <a className="secretariat-contact-row" href={`tel:${helpPhone.replace(/[^0-9+]/g, '')}`}>
                <span className="secretariat-contact-icon"><Phone size={16} /></span>
                <span className="secretariat-contact-copy">
                  <span className="secretariat-contact-label">{t(parentHelp ? 'Téléphone de l’école' : 'Téléphone de la plateforme')}</span>
                  <strong className="secretariat-contact-value">{helpPhone}</strong>
                </span>
              </a>
            )}
            {helpEmail && (
              <a className="secretariat-contact-row" href={`mailto:${helpEmail}`}>
                <span className="secretariat-contact-icon"><Mail size={16} /></span>
                <span className="secretariat-contact-copy">
                  <span className="secretariat-contact-label">{t(parentHelp ? 'E-mail de l’école' : 'E-mail de la plateforme')}</span>
                  <strong className="secretariat-contact-value">{helpEmail}</strong>
                </span>
              </a>
            )}
            {helpHours && (
              <div className="secretariat-contact-hours">
                <span className="secretariat-contact-icon"><Clock3 size={15} /></span>
                <span className="secretariat-contact-copy">
                  <span className="secretariat-contact-label">{t('Horaires')}</span>
                  <strong className="secretariat-contact-value">{helpHours}</strong>
                </span>
              </div>
            )}
            {!helpPhone && !helpEmail && !helpHours && (
              <p className="secretariat-empty">{t(parentHelp
                ? 'Votre établissement n’a pas encore renseigné ses coordonnées. Utilisez l’assistance intégrée.'
                : 'Les coordonnées de la plateforme ne sont pas disponibles pour le moment.')}</p>
            )}
          </div>
        </Modal>
      </div>
    </div>
  );
}

export { IconButton };
