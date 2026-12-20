/**
 * Origine publique canonique. Sur Render, `APP_URL` doit pointer vers le
 * domaine personnalisé validé; `RENDER_EXTERNAL_URL` n'est qu'un secours si
 * aucune origine n'a été configurée explicitement.
 */
export const DEFAULT_PUBLIC_APP_URL = 'https://www.schoolnetacademy.com';

const external = (process.env.RENDER_EXTERNAL_URL || '').trim();
if (external && !(process.env.APP_URL || '').trim()) {
  process.env.APP_URL = external.replace(/\/+$/, '');
}

export function publicAppUrl() {
  const configured = String(process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || DEFAULT_PUBLIC_APP_URL).trim();
  return (configured || DEFAULT_PUBLIC_APP_URL).replace(/\/+$/, '');
}
