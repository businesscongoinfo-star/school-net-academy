import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ArrowRight, CornerDownLeft, CreditCard, GraduationCap, Layers, LayoutDashboard, Loader2, LifeBuoy, Megaphone, MessagesSquare, ReceiptText, Search, School, Users, Wallet, X, UtensilsCrossed, Building2 } from 'lucide-react';
import { get } from '../lib/api';
import type { SearchItem, SearchResult } from '../lib/types';
import { useAuth } from '../lib/auth';
import { StaticText } from './static-text';
import {
  institutionDashboardMode, institutionNavigationLabel, institutionRouteVisible,
} from '../lib/institution-types';


/**
 * Palette de commandes globale (⌘K / Ctrl+K).
 * Recherche unifiée côté serveur (élèves, enseignants, classes, filières,
 * paiements, annonces) + accès direct aux pages de l'espace.
 */
const ICONS: Record<string, typeof Users> = {
  users: Users,
  teacher: GraduationCap,
  school: School,
  layers: Layers,
  wallet: Wallet,
  megaphone: Megaphone,
  cards: CreditCard,
};

type Entry = SearchItem & { group: string; icon: typeof Users };

const PAGES: { title: string; subtitle: string; href: string; icon: typeof Users; roles: string[]; module?: string }[] = [
  { title: 'Tableau de bord', subtitle: 'Vue d’ensemble', href: '/app', icon: LayoutDashboard, roles: ['admin', 'teacher', 'parent', 'staff'] },
  { title: 'Messagerie', subtitle: 'Écrire à l’école, support et sécurité', href: '/app/messages', icon: MessagesSquare, roles: ['admin', 'teacher', 'parent', 'staff'] },
  { title: 'Rapports & analyses', subtitle: 'Indicateurs et risques', href: '/app/rapports', icon: Search, roles: ['admin', 'teacher', 'staff', 'parent'], module: 'analytics' },
  { title: 'Élèves', subtitle: 'Fiches, import et export', href: '/app/eleves', icon: Users, roles: ['admin', 'teacher'] },
  { title: 'Classes', subtitle: 'Effectifs et niveaux', href: '/app/classes', icon: School, roles: ['admin', 'teacher'] },
  { title: 'Enseignants', subtitle: 'Équipe pédagogique', href: '/app/enseignants', icon: GraduationCap, roles: ['admin'] },
  { title: 'Présences', subtitle: 'Appel des élèves par classe', href: '/app/presences', icon: Users, roles: ['admin', 'teacher'] },
  { title: 'Présences du personnel', subtitle: 'Cartes enseignants, pointage, congés et calendrier', href: '/app/presences-equipe', icon: GraduationCap, roles: ['admin', 'teacher', 'staff'] },
  { title: 'Cartes scolaires', subtitle: 'QR, code-barres, NFC', href: '/app/cartes', icon: CreditCard, roles: ['admin', 'teacher'] },
  { title: 'Paiements', subtitle: 'Encaissements et relances', href: '/app/paiements', icon: Wallet, roles: ['admin', 'parent'] },
  { title: 'Paiements avancés', subtitle: 'Plans de frais, échéanciers, caisse, mobile money', href: '/app/paiements-avances', icon: ReceiptText, roles: ['admin'] },
  { title: 'Résultats', subtitle: 'Notes et bulletins', href: '/app/resultats', icon: GraduationCap, roles: ['admin', 'teacher', 'parent'] },
  { title: 'Examens nationaux', subtitle: 'Résultats par niveau et relevés PDF', href: '/app/examens-nationaux', icon: GraduationCap, roles: ['admin'] },
  { title: 'Filières', subtitle: 'Programmes, diplômes et parcours', href: '/app/filieres', icon: Layers, roles: ['admin', 'teacher'] },
  { title: 'Facultés', subtitle: 'Départements et organisation académique', href: '/app/facultes', icon: Building2, roles: ['admin', 'teacher'] },
  { title: 'Unités', subtitle: 'Cours, modules et crédits', href: '/app/unites', icon: Layers, roles: ['admin', 'teacher'] },
  { title: 'Emploi du temps', subtitle: 'Sessions, cours et salles', href: '/app/emploi-du-temps', icon: School, roles: ['admin', 'teacher'] },
  { title: 'Bibliothèque', subtitle: 'Ouvrages et emprunts', href: '/app/bibliotheque', icon: Layers, roles: ['admin'] },
  { title: 'Annonces', subtitle: 'Communication', href: '/app/annonces', icon: Megaphone, roles: ['admin', 'teacher', 'parent'] },
  { title: 'Équipe & accès', subtitle: 'Créer les accès, attribuer les rôles', href: '/app/equipe', icon: Users, roles: ['admin'] },
  { title: 'Établissements', subtitle: 'Ajouter un établissement, changer de point de vue', href: '/app/etablissements', icon: Building2, roles: ['admin'] },
  { title: 'Cantine', subtitle: 'Menus, abonnements et repas servis', href: '/app/cantine', icon: UtensilsCrossed, roles: ['admin', 'staff'], module: 'canteen' },
  { title: 'Assistance', subtitle: 'Ouvrir une demande, suivre les réponses', href: '/app/assistance', icon: LifeBuoy, roles: ['admin', 'parent'] },
  { title: 'Paramètres', subtitle: 'Établissement et préférences', href: '/app/parametres', icon: LayoutDashboard, roles: ['admin', 'teacher', 'parent', 'staff'] },
];

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [active, setActive] = useState(0);
  const role = user?.role ?? 'admin';
  const institutionMode = institutionDashboardMode(user?.tenant?.institutionType, user?.tenant?.kind);

  const pages = useMemo(
    () => PAGES
      .filter((page) => page.roles.includes(role))
      .filter((page) => institutionRouteVisible(institutionMode, page.href))
      .filter((page) => role !== 'staff' || !page.module || (user?.staffModules ?? []).includes(page.module))
      .map((page) => ({ ...page, title: institutionNavigationLabel(institutionMode, page.title) })),
    [institutionMode, role, user?.staffModules],
  );

  useEffect(() => {
    if (!open) {
      setQuery('');
      setResult(null);
      setActive(0);
      return;
    }
    const timer = setTimeout(() => inputRef.current?.focus(), 40);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const term = query.trim();
    if (term.length < 2) {
      setResult(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    const timer = setTimeout(() => {
      get<SearchResult>(`/search?q=${encodeURIComponent(term)}`)
        .then((data) => { if (!cancelled) setResult(data); })
        .catch(() => { if (!cancelled) setResult(null); })
        .finally(() => { if (!cancelled) setLoading(false); });
    }, 220);
    return () => { cancelled = true; clearTimeout(timer); setLoading(false); };
  }, [query, open]);

  const entries = useMemo<Entry[]>(() => {
    const term = query.trim().toLowerCase();
    const pageHits: Entry[] = pages
      .filter((page) => !term || `${page.title} ${page.subtitle}`.toLowerCase().includes(term))
      .slice(0, term ? 4 : 6)
      .map((page) => ({
        id: `page:${page.href}`,
        title: page.title,
        subtitle: page.subtitle,
        href: page.href,
        group: 'Pages',
        icon: page.icon,
      }));
    const remote: Entry[] = (result?.groups ?? []).flatMap((group) => group.items.map((item) => ({
      ...item,
      group: group.label,
      icon: ICONS[group.icon] ?? Search,
    })));
    return [...pageHits, ...remote];
  }, [pages, query, result]);

  useEffect(() => { setActive(0); }, [query, result]);

  const go = useCallback((entry?: Entry) => {
    if (!entry) return;
    onClose();
    navigate(entry.href);
  }, [navigate, onClose]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActive((index) => Math.min(entries.length - 1, index + 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      go(entries[active]);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  if (!open) return null;

  let lastGroup = '';

  return (
    <div className="palette-backdrop" role="dialog" aria-modal="true" aria-label="Recherche globale" data-sna-i18n-aria-label={"Recherche globale"} onMouseDown={onClose}>
      <div className="palette" onMouseDown={(event) => event.stopPropagation()}>
        <div className="palette-head">
          <Search size={17} />
          <input
            ref={inputRef}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Rechercher un élève, une classe, un paiement…" data-sna-i18n-placeholder={"Rechercher un élève, une classe, un paiement…"}
            aria-label="Rechercher" data-sna-i18n-aria-label={"Rechercher"}
          />
          {loading && <Loader2 size={16} className="spin" />}
          <button type="button" className="palette-esc" onClick={onClose} aria-label="Fermer" data-sna-i18n-aria-label={"Fermer"}>
            <X size={14} />
          </button>
        </div>

        <div className="palette-body">
          {entries.length === 0 && !loading && (
            <div className="palette-empty">
              <Search size={18} />
              <div>
                <div className="strong">{query.trim().length >= 2 ? 'Aucun résultat' : 'Que cherchez-vous ?'}</div>
                <div className="small muted">
                  {query.trim().length >= 2
                    ? 'Essayez un nom, un matricule, une référence de paiement ou une classe.'
                    : 'Tapez au moins deux lettres : nom d’élève, matricule, classe, référence de paiement.'}
                </div>
              </div>
            </div>
          )}

          {entries.map((entry, index) => {
            const showGroup = entry.group !== lastGroup;
            lastGroup = entry.group;
            const Icon = entry.icon;
            return (
              <div key={`${entry.group}-${entry.id}`}>
                {showGroup && <div className="palette-group">{entry.group}</div>}
                <button
                  type="button"
                  className={`palette-item ${index === active ? 'active' : ''}`}
                  onMouseEnter={() => setActive(index)}
                  onClick={() => go(entry)}
                >
                  <span className="palette-icon"><Icon size={15} /></span>
                  <span className="grow">
                    <span className="palette-title">{entry.title}</span>
                    {entry.subtitle && <span className="palette-sub">{entry.subtitle}</span>}
                  </span>
                  {index === active ? <CornerDownLeft size={13} className="muted" /> : <ArrowRight size={13} className="muted" />}
                </button>
              </div>
            );
          })}
        </div>

        <div className="palette-foot">
          <span><kbd>↑</kbd> <kbd>↓</kbd>{<StaticText source={" naviguer"} />}</span>
          <span><kbd>↵</kbd>{<StaticText source={" ouvrir"} />}</span>
          <span><kbd>{<StaticText source={"esc"} />}</kbd>{<StaticText source={" fermer"} />}</span>
          {result ? <span className="grow right small muted">{result.total}{<StaticText source={" résultat(s)"} />}</span> : null}
        </div>
      </div>
    </div>
  );
}
