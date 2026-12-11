import { NavLink } from 'react-router-dom';
import { LayoutDashboard, Users, UserCheck, Award, Menu, BookOpen, Wallet } from 'lucide-react';
import { clsx } from 'clsx';
import type { LucideIcon } from 'lucide-react';

type Tab = { to: string; label: string; icon: LucideIcon; end?: boolean };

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
export function MobileTabBar({ role, onMore, moreOpen = false }: {
  role: string; onMore: () => void; moreOpen?: boolean;
}) {
  const tabs = TABS[role] ?? FALLBACK;
  return (
    <nav className="mobile-tabbar" aria-label="Navigation principale">
      {tabs.map((tab) => (
        <NavLink
          key={tab.to}
          to={tab.to}
          end={tab.end}
          className={({ isActive }) => clsx('mobile-tab', isActive && 'active')}
        >
          <tab.icon size={20} />
          <span>{tab.label}</span>
        </NavLink>
      ))}
      <button
        type="button"
        className={clsx('mobile-tab', moreOpen && 'active')}
        onClick={onMore}
        aria-label="Ouvrir toutes les sections"
      >
        <Menu size={20} />
        <span>Plus</span>
      </button>
    </nav>
  );
}
