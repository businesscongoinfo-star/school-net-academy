/**
 * Drapeaux d'environnement partagés (sans dépendance à la base).
 *
 * Ce module existe pour que `db.js`, `demo.js` et `app.js` répondent tous à la
 * même question sans créer de cycle d'imports : « ce processus peut-il créer des
 * données fictives ? ». Réponse : jamais en production, jamais sur une base
 * partagée, sauf demande explicite `SEED_DEMO=1`.
 */

/** Vrai uniquement en développement local (ou avec `SEED_DEMO=1`). */
export function demoSeedAllowed() {
  if (process.env.SEED_DEMO === '1') return true;
  if (process.env.SEED_DEMO === '0') return false;
  return !process.env.VERCEL && process.env.NODE_ENV !== 'production';
}
