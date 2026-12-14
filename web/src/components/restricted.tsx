import { Lock } from 'lucide-react';
import { useLanguage, translate } from '../lib/language';

/**
 * Marqueur d'information cloisonnée.
 *
 * On préfère afficher un cadenas explicite plutôt que de faire disparaître la
 * ligne : l'utilisateur comprend que la donnée existe mais qu'elle ne lui est
 * pas accessible, et sait à qui s'adresser.
 */
export function Restricted({
  label,
  hint,
  compact = false,
}: {
  label?: string;
  hint?: string;
  compact?: boolean;
}) {
  const language = useLanguage();
  return (
    <span className={`restricted${compact ? ' is-compact' : ''}`} title={hint ?? translate(language, 'Votre profil ne permet pas de consulter cette information.')}>
      <Lock size={compact ? 10 : 11} aria-hidden />
      <span>{label ?? translate(language, 'Réservé à la direction')}</span>
    </span>
  );
}

/** Bandeau discret expliquant ce qui est masqué pour le profil courant. */
export function ScopeNotice({ children }: { children: React.ReactNode }) {
  return (
    <div className="scope-notice">
      <Lock size={13} aria-hidden />
      <span>{children}</span>
    </div>
  );
}
