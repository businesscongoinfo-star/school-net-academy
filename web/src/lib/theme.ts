/**
 * Thème clair / sombre / automatique.
 * Le choix est mémorisé par navigateur et appliqué via l'attribut
 * `data-theme` sur <html> (voir styles.css).
 */
export type Theme = 'light' | 'dark' | 'system';

const KEY = 'sna-theme';
const listeners = new Set<(theme: Theme) => void>();

export function readTheme(): Theme {
  try {
    const stored = localStorage.getItem(KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  } catch { /* stockage indisponible (navigation privée) */ }
  return 'system';
}

const prefersDark = () =>
  typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches;

export function applyTheme(theme: Theme = readTheme()) {
  const resolved = theme === 'system' ? (prefersDark() ? 'dark' : 'light') : theme;
  document.documentElement.dataset.theme = resolved;
  document.documentElement.dataset.themeChoice = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', resolved === 'dark' ? '#08110f' : '#0b2b26');
  return resolved;
}

export function setTheme(theme: Theme) {
  try { localStorage.setItem(KEY, theme); } catch { /* ignore */ }
  applyTheme(theme);
  listeners.forEach((listener) => listener(theme));
}

export function onThemeChange(listener: (theme: Theme) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Cycle clair → sombre → automatique. */
export function nextTheme(theme: Theme): Theme {
  if (theme === 'light') return 'dark';
  if (theme === 'dark') return 'system';
  return 'light';
}

// Suit le système quand le mode automatique est actif.
if (typeof window !== 'undefined' && window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (readTheme() === 'system') applyTheme('system');
  });
  applyTheme();
}
