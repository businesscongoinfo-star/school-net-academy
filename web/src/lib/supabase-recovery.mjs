/**
 * @typedef {{ pathname: string, search: string, hash: string }} RecoveryLocation
 */

/** @param {Pick<RecoveryLocation, 'search' | 'hash'>} location */
function callbackParams(location) {
  const fragment = location.hash.startsWith('#') ? location.hash.slice(1) : location.hash;
  return [new URLSearchParams(location.search), new URLSearchParams(fragment)];
}

/**
 * Supabase's default recovery email can return to the configured site root
 * instead of the requested /reinitialiser path. Keep the recovery fragment or
 * error query intact while routing that callback to the password form.
 *
 * @param {RecoveryLocation} location
 * @returns {string | null}
 */
export function supabaseRecoveryRedirect(location) {
  if (location.pathname === '/reinitialiser') return null;

  // Ne jamais transformer une confirmation d'inscription expirée en parcours
  // de mot de passe : seul le type explicite « recovery » ouvre ce formulaire.
  const isRecoveryCallback = callbackParams(location)
    .some((params) => params.get('type') === 'recovery');

  return isRecoveryCallback
    ? `/reinitialiser${location.search}${location.hash}`
    : null;
}

/**
 * Read Supabase's fragment/query before the reset page removes the secret URL.
 * @param {Pick<RecoveryLocation, 'search' | 'hash'>} location
 */
export function readSupabaseRecoveryTokens(location) {
  const [query, hash] = callbackParams(location);
  const accessToken = hash.get('access_token') ?? query.get('access_token') ?? '';
  const type = hash.get('type') ?? query.get('type') ?? '';
  const description = hash.get('error_description') ?? query.get('error_description') ?? '';
  const errorCode = hash.get('error_code') ?? query.get('error_code') ?? '';
  const error = errorCode === 'otp_expired' || errorCode === 'flow_state_expired'
    ? 'Ce lien de réinitialisation est invalide ou expiré. Demandez-en un nouveau.'
    : description;

  return { accessToken, type, error };
}
