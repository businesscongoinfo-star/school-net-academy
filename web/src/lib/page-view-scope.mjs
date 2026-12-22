// Public content routes only. Account, payment, verification and connected-space
// routes are intentionally excluded from audience totals.
const PUBLIC_CONTENT_PATHS = new Set([
  '/',
  '/inscription',
  '/ecoles',
  '/conditions',
  '/confidentialite',
]);

export function isPublicContentPage(pathname) {
  return PUBLIC_CONTENT_PATHS.has(pathname) || /^\/ecoles\/[^/]+$/.test(pathname);
}

/** Platform staff are filtered in memory; no role or identity is sent/stored. */
export function shouldCountPublicView(pathname, user, authLoading) {
  return !authLoading && !user?.platformRole && isPublicContentPage(pathname);
}
