import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp } from 'lucide-react';
import { useLanguage, translate } from '../lib/language';

/** Distance en bas de page (px) à partir de laquelle la flèche remonte en haut. */
const BOTTOM_TOLERANCE = 96;
/** Page assez longue pour que la flèche soit utile. */
const MIN_SCROLLABLE = 400;

/**
 * Flèche flottante de l'accueil public : elle descend en bas de page, puis remonte
 * en haut d'un seul clic quand on est déjà en bas. Masquée si la page tient à l'écran.
 */
export function ScrollJump() {
  const language = useLanguage();
  const t = (text: string) => translate(language, text);
  const [mode, setMode] = useState<'down' | 'up' | null>(null);

  useEffect(() => {
    const update = () => {
      const scrollable = document.documentElement.scrollHeight - window.innerHeight;
      if (scrollable < MIN_SCROLLABLE) {
        setMode(null);
        return;
      }
      const atBottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - BOTTOM_TOLERANCE;
      setMode(atBottom ? 'up' : 'down');
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    observer?.observe(document.body);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      observer?.disconnect();
    };
  }, []);

  if (!mode) return null;

  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const behavior: ScrollBehavior = reduceMotion ? 'auto' : 'smooth';
  const label = mode === 'up' ? t('Revenir en haut de la page') : t('Aller en bas de la page');

  const onClick = () => {
    window.scrollTo({ top: mode === 'up' ? 0 : document.documentElement.scrollHeight, behavior });
  };

  return (
    <button
      type="button"
      className={`scroll-jump scroll-jump-${mode}`}
      onClick={onClick}
      aria-label={label}
      title={label}
    >
      {mode === 'up' ? <ArrowUp size={20} aria-hidden="true" /> : <ArrowDown size={20} aria-hidden="true" />}
    </button>
  );
}
