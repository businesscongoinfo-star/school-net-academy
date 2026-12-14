import { NavLink } from 'react-router-dom';
import { LayoutDashboard, Users, UserCheck, Award, Menu, BookOpen, Wallet, UtensilsCrossed, ReceiptText, Library, ClipboardList, CalendarDays, MessagesSquare } from 'lucide-react';
import { clsx } from 'clsx';
import type { LucideIcon } from 'lucide-react';
import { useLanguage, translate } from '../lib/language';

type Tab = { to: string; label: string; icon: LucideIcon; end?: boolean; module?: string };

const TABS: Record<string, Tab[]> = {
  admin: [
    { to: '/app', label: 'Accueil', icon: LayoutDashboard, end: true },
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck },
    { to: '/app/resultats', label: 'Notes', icon: Award },
  ],
  teacher: [
    { to: '/app', label: 'Accueil', icon: LayoutDashboard, end: true },
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck },
    { to: '/app/resultats', label: 'Notes', icon: Award },
  ],
  parent: [
    { to: '/app', label: 'Accueil', icon: LayoutDashboard, end: true },
    { to: '/app/mes-enfants', label: 'Enfants', icon: Users },
    { to: '/app/paiements', label: 'Paiements', icon: Wallet },
    { to: '/app/resultats', label: 'Notes', icon: Award },
    { to: '/app/messages', label: 'Messages', icon: MessagesSquare },
  ],
  // Personnel : une entrée par domaine autorisé (le menu suit le rôle).
  staff: [
    { to: '/app', label: 'Accueil', icon: LayoutDashboard, end: true },
    { to: '/app/cantine', label: 'Cantine', icon: UtensilsCrossed, module: 'canteen' },
    { to: '/app/paiements-avances', label: 'Caisse', icon: ReceiptText, module: 'payments' },
    { to: '/app/eleves', label: 'Élèves', icon: Users, module: 'students' },
    { to: '/app/presences', label: 'Présences', icon: UserCheck, module: 'attendance' },
    { to: '/app/resultats', label: 'Notes', icon: Award, module: 'grades' },
    { to: '/app/bibliotheque', label: 'Livres', icon: Library, module: 'library' },
    { to: '/app/inscriptions', label: 'Dossiers', icon: ClipboardList, module: 'admissions' },
    { to: '/app/emploi-du-temps', label: 'Horaires', icon: CalendarDays, module: 'timetable' },
  ],
};

const FALLBACK: Tab[] = [
  { to: '/app', label: 'Accueil', icon: LayoutDashboard, end: true },
  { to: '/app/cours', label: 'Cours', icon: BookOpen },
  { to: '/app/resultats', label: 'Notes', icon: Award },
];

/**
 * Barre de navigation fixe en bas d'écran, uniquement sur téléphone et petite
 * tablette : les quatre gestes les plus fréquents à portée de pouce, le reste
 * restant accessible par « Plus » (tiroir latéral complet).
 */
export function MobileTabBar({ role, modules, onMore, moreOpen = false }: {
  role: string; modules?: string[] | null; onMore: () => void; moreOpen?: boolean;
}) {
  const language = useLanguage();
  const base = TABS[role] ?? FALLBACK;
  // Personnel : on garde l'accueil et les domaines réellement autorisés,
  // dans la limite de quatre gestes + « Plus ».
  const tabs = role === 'staff'
    ? base.filter((tab) => !tab.module || (modules ?? []).includes(tab.module)).slice(0, 4)
    : base;
  return (
    <nav className="mobile-tabbar" aria-label={translate(language, "Navigation principale")}>
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.end}
          className={({ isActive }) => clsx('mobile-tab', isActive && 'active')}
        >
          <tab.icon size={20} />
          <span lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>{translate(language, tab.label)}</span>
        </NavLink>
      ))}
      <button
        type="button"
        className={clsx('mobile-tab', moreOpen && 'active')}
        onClick={onMore}
        aria-label={translate(language, "Ouvrir toutes les sections")}
      >
        <Menu size={20} />
        <span>{translate(language, 'Plus')}</span>
      </button>
    </nav>
  );
}
