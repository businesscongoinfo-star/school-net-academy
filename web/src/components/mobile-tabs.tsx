import { NavLink } from 'react-router-dom';
import {
  LayoutDashboard, Users, UserCheck, Award, Menu, BookOpen, Wallet, UtensilsCrossed,
  ReceiptText, Library, ClipboardList, CalendarDays, MessagesSquare, Layers, GraduationCap,
} from 'lucide-react';
import { clsx } from 'clsx';
import type { LucideIcon } from 'lucide-react';
import type { User } from '../lib/types';
import { hasStaffModule, hasStaffPermission } from '../lib/staff-permissions';
import { useLanguage, translate } from '../lib/language';
import {
  institutionNavigationLabel, institutionRouteVisible, type InstitutionDashboardMode,
} from '../lib/institution-types';

type Tab = {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  module?: string;
  service?: string;
  permission?: string;
};

const HOME: Tab = { to: '/app', label: 'Accueil', icon: LayoutDashboard, end: true };

const ADMIN_TABS: Record<InstitutionDashboardMode, Tab[]> = {
  early_childhood: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck, service: 'presences' },
    { to: '/app/messages', label: 'Messagerie', icon: MessagesSquare, service: 'communication' },
  ],
  school: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck, service: 'presences' },
    { to: '/app/resultats', label: 'Notes', icon: Award, service: 'notes' },
  ],
  university: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/filieres', label: 'Filières', icon: GraduationCap, service: 'universite' },
    { to: '/app/emploi-du-temps', label: 'Planning', icon: CalendarDays, service: 'emploi_du_temps' },
  ],
  institute: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/unites', label: 'Unités', icon: Layers, service: 'universite' },
    { to: '/app/emploi-du-temps', label: 'Planning', icon: CalendarDays, service: 'emploi_du_temps' },
  ],
  training: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/cours', label: 'Cours', icon: BookOpen, service: 'cours_en_ligne' },
    { to: '/app/presences', label: 'Présences', icon: UserCheck, service: 'presences' },
  ],
  mixed: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users },
    { to: '/app/presences', label: 'Présences', icon: UserCheck, service: 'presences' },
    { to: '/app/filieres', label: 'Filières', icon: GraduationCap, service: 'universite' },
  ],
};

const TEACHER_TABS: Record<InstitutionDashboardMode, Tab[]> = {
  early_childhood: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users, module: 'students' },
    { to: '/app/presences', label: 'Présences', icon: UserCheck, module: 'attendance', service: 'presences' },
    { to: '/app/messages', label: 'Messagerie', icon: MessagesSquare, module: 'announcements', service: 'communication' },
  ],
  school: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users, module: 'students' },
    { to: '/app/presences', label: 'Présences', icon: UserCheck, module: 'attendance', service: 'presences' },
    { to: '/app/resultats', label: 'Notes', icon: Award, module: 'grades', service: 'notes' },
  ],
  university: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users, module: 'students' },
    { to: '/app/unites', label: 'Unités', icon: Layers, module: 'university', service: 'universite' },
    { to: '/app/emploi-du-temps', label: 'Planning', icon: CalendarDays, module: 'timetable', service: 'emploi_du_temps' },
  ],
  institute: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users, module: 'students' },
    { to: '/app/unites', label: 'Unités', icon: Layers, module: 'university', service: 'universite' },
    { to: '/app/resultats', label: 'Résultats', icon: Award, module: 'grades', service: 'notes' },
  ],
  training: [
    HOME,
    { to: '/app/cours', label: 'Cours', icon: BookOpen, module: 'courses', service: 'cours_en_ligne' },
    { to: '/app/presences', label: 'Présences', icon: UserCheck, module: 'attendance', service: 'presences' },
    { to: '/app/resultats', label: 'Résultats', icon: Award, module: 'grades', service: 'notes' },
  ],
  mixed: [
    HOME,
    { to: '/app/eleves', label: 'Élèves', icon: Users, module: 'students' },
    { to: '/app/presences', label: 'Présences', icon: UserCheck, module: 'attendance', service: 'presences' },
    { to: '/app/resultats', label: 'Résultats', icon: Award, module: 'grades', service: 'notes' },
  ],
};

const PARENT_TABS: Tab[] = [
  HOME,
  { to: '/app/mes-enfants', label: 'Enfants', icon: Users },
  { to: '/app/paiements', label: 'Paiements', icon: Wallet, service: 'paiements' },
  { to: '/app/resultats', label: 'Notes', icon: Award, service: 'notes' },
  { to: '/app/messages', label: 'Messages', icon: MessagesSquare, service: 'communication' },
];

const STAFF_TABS: Tab[] = [
  HOME,
  { to: '/app/cantine', label: 'Cantine', icon: UtensilsCrossed, module: 'canteen', service: 'cantine' },
  { to: '/app/paiements', label: 'Caisse', icon: ReceiptText, module: 'payments', service: 'paiements' },
  { to: '/app/paiements-avances', label: 'Finance', icon: Wallet, module: 'finance', permission: 'finance.manage', service: 'paiements' },
  { to: '/app/eleves', label: 'Élèves', icon: Users, module: 'students' },
  { to: '/app/presences', label: 'Présences', icon: UserCheck, module: 'attendance', service: 'presences' },
  { to: '/app/resultats', label: 'Notes', icon: Award, module: 'grades', service: 'notes' },
  { to: '/app/bibliotheque', label: 'Livres', icon: Library, module: 'library', service: 'bibliotheque' },
  { to: '/app/inscriptions', label: 'Dossiers', icon: ClipboardList, module: 'admissions' },
  { to: '/app/emploi-du-temps', label: 'Horaires', icon: CalendarDays, module: 'timetable', service: 'emploi_du_temps' },
];

const FALLBACK: Tab[] = [
  HOME,
  { to: '/app/cours', label: 'Cours', icon: BookOpen, service: 'cours_en_ligne' },
  { to: '/app/resultats', label: 'Notes', icon: Award, service: 'notes' },
];

/** Navigation mobile priorisée selon le rôle et l'activité de l'établissement. */
export function MobileTabBar({ user, enabledServices, institutionMode, onMore, moreOpen = false }: {
  user: User;
  enabledServices?: string[];
  institutionMode: InstitutionDashboardMode;
  onMore: () => void;
  moreOpen?: boolean;
}) {
  const language = useLanguage();
  const role = user.role;
  const base = role === 'admin' ? ADMIN_TABS[institutionMode]
    : role === 'teacher' ? TEACHER_TABS[institutionMode]
      : role === 'parent' ? PARENT_TABS
        : role === 'staff' ? STAFF_TABS : FALLBACK;
  const tabs = base
    .filter((tab) => institutionRouteVisible(institutionMode, tab.to))
    .filter((tab) => !tab.module || !['staff', 'teacher'].includes(role) || hasStaffModule(user, tab.module))
    .filter((tab) => !tab.permission || hasStaffPermission(user, tab.permission))
    .filter((tab) => !tab.service || !enabledServices || enabledServices.includes(tab.service))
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
