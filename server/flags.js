/**
 * Drapeaux d'environnement partagés (sans dépendance à la base).
 *
 * Ce module existe pour que `db.js`, `demo.js` et `app.js` répondent tous à la
 * même question sans créer de cycle d'imports : « ce processus peut-il créer des
 * données fictives ? ». Réponse : jamais en production, jamais sur une base
 * partagée, sauf demande explicite `SEED_DEMO=1`.
 */

/**
 * Activation progressive du portail étudiant. En production, l'option explicite
 * exige Render et une persistance Supabase configurée : aucun compte étudiant
 * n'est créé sur un disque éphémère ou sur un déploiement non prévu.
 */
export function studentPortalEnabled() {
  const requested = process.env.STUDENT_PORTAL_ENABLED === '1'
    || (process.env.STUDENT_PORTAL_PILOT === '1' && process.env.NODE_ENV !== 'production');
  if (!requested || process.env.VERCEL) return false;
  if (process.env.RENDER || process.env.NODE_ENV === 'production') {
    return Boolean(process.env.RENDER && process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
  }
  return true;
}

// Compatibilité des scripts et de la version pilote locale.
export const studentPilotEnabled = studentPortalEnabled;

/** Vrai uniquement en développement local (ou avec `SEED_DEMO=1`). */
export function demoSeedAllowed() {
  if (process.env.SEED_DEMO === '1') return true;
  if (process.env.SEED_DEMO === '0') return false;
  return !process.env.VERCEL && process.env.NODE_ENV !== 'production';
}
