import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard, Users, UserCheck, Award, Menu, BookOpen, Wallet, UtensilsCrossed,
  ReceiptText, Library, ClipboardList, CalendarDays, MessagesSquare, Layers, GraduationCap,
} from 'lucide-react';
import { clsx } from 'clsx';
import type { LucideIcon } from 'lucide-react';
import { useLanguage, translate } from '../lib/language';
import {
  institutionNavigationLabel, institutionRouteVisible, type InstitutionDashboardMode,
} from '../lib/institution-types';

type Tab = { to: string; label: string; icon: LucideIcon; end?: boolean; module?: string };

const HOME: Tab = { to: '/app', label: 'Accueil', icon: LayoutDashboard, end: true };

const ADMIN_TABS: Record<InstitutionDashboardMode, Tab[]> = {
  early_childhood: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck },
    { to: '/app/messages', label: 'Messagerie', icon: MessagesSquare },
  ],
  school: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck },
    { to: '/app/resultats', label: 'Notes', icon: Award },
  ],
  university: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/filieres', label: 'Filières', icon: GraduationCap },
    { to: '/app/emploi-du-temps', label: 'Planning', icon: CalendarDays },
  ],
  institute: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/unites', label: 'Unités', icon: Layers },
    { to: '/app/emploi-du-temps', label: 'Planning', icon: CalendarDays },
  ],
  training: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/cours', label: 'Cours', icon: BookOpen },
    { to: '/app/presences', label: 'Présences', icon: UserCheck },
  ],
  mixed: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck },
    { to: '/app/filieres', label: 'Filières', icon: GraduationCap },
  ],
};

const TEACHER_TABS: Record<InstitutionDashboardMode, Tab[]> = {
  early_childhood: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck },
    { to: '/app/messages', label: 'Messagerie', icon: MessagesSquare },
  ],
  school: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck },
    { to: '/app/resultats', label: 'Notes', icon: Award },
  ],
  university: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/unites', label: 'Unités', icon: Layers },
    { to: '/app/emploi-du-temps', label: 'Planning', icon: CalendarDays },
  ],
  institute: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/unites', label: 'Unités', icon: Layers },
    { to: '/app/resultats', label: 'Résultats', icon: Award },
  ],
  training: [
    HOME,
    { to: '/app/cours', label: 'Cours', icon: BookOpen },
    { to: '/app/presences', label: 'Présences', icon: UserCheck },
    { to: '/app/resultats', label: 'Résultats', icon: Award },
  ],
  mixed: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck },
    { to: '/app/resultats', label: 'Résultats', icon: Award },
  ],
};

const PARENT_TABS: Tab[] = [
  HOME,
  { to: '/app/mes-enfants', label: 'Enfants', icon: Users },
  { to: '/app/paiements', label: 'Paiements', icon: Wallet },
  { to: '/app/resultats', label: 'Notes', icon: Award },
  { to: '/app/messages', label: 'Messages', icon: MessagesSquare },
];

const STAFF_TABS: Tab[] = [
  HOME,
  { to: '/app/cantine', label: 'Cantine', icon: UtensilsCrossed, module: 'canteen' },
  { to: '/app/paiements-avances', label: 'Caisse', icon: ReceiptText, module: 'payments' },
  { to: '/app/eleves', label: 'Élèves', icon: Users, module: 'students' },
  { to: '/app/presences', label: 'Présences', icon: UserCheck, module: 'attendance' },
  { to: '/app/resultats', label: 'Notes', icon: Award, module: 'grades' },
  { to: '/app/bibliotheque', label: 'Livres', icon: Library, module: 'library' },
  { to: '/app/inscriptions', label: 'Dossiers', icon: ClipboardList, module: 'admissions' },
  { to: '/app/emploi-du-temps', label: 'Horaires', icon: CalendarDays, module: 'timetable' },
];

const FALLBACK: Tab[] = [
  HOME,
  { to: '/app/cours', label: 'Cours', icon: BookOpen },
  { to: '/app/resultats', label: 'Notes', icon: Award },
];

/** Navigation mobile priorisée selon le rôle et l'activité de l'établissement. */
export function MobileTabBar({ role, modules, institutionMode, onMore, moreOpen = false }: {
  role: string;
  modules?: string[] | null;
  institutionMode: InstitutionDashboardMode;
  onMore: () => void;
  moreOpen?: boolean;
}) {
  const language = useLanguage();
  const base = role === 'admin' ? ADMIN_TABS[institutionMode]
    : role === 'teacher' ? TEACHER_TABS[institutionMode]
      : role === 'parent' ? PARENT_TABS
        : role === 'staff' ? STAFF_TABS : FALLBACK;
  const tabs = base
    .filter((tab) => institutionRouteVisible(institutionMode, tab.to))
    .filter((tab) => role !== 'staff' || !tab.module || (modules ?? []).includes(tab.module))
    .slice(0, 4);
  return (
    <nav className="mobile-tabbar" aria-label={translate(language, 'Navigation principale')}>
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.end}
          className={({ isActive }) => clsx('mobile-tab', isActive && 'active')}
        >
          <tab.icon size={20} />
          <span lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>
            {translate(language, institutionNavigationLabel(institutionMode, tab.label))}
          </span>
        </NavLink>
      ))}
      <button
        type="button"
        className={clsx('mobile-tab', moreOpen && 'active')}
        onClick={onMore}
        aria-label={translate(language, 'Ouvrir toutes les sections')}
      >
        <Menu size={20} />
        <span>{translate(language, 'Plus')}</span>
      </button>
    </nav>
  );
}
