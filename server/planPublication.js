import { get, run, now } from './db.js';

/**
 * Publication des offres sur le site public, décidée par la super-administration.
 * - « auto » : l'offre est affichée sur le site public (comportement par défaut).
 * - « desactivee » : l'offre est retirée du site public. La vente aux
 *   établissements, le prix et les abonnements existants ne changent pas.
 * La liste est stockée dans site_content, une seule clé JSON { offre: état }.
 */
export const PUBLICATION_STATES = ['auto', 'desactivee'];
const KEY = 'plan_publication';

export function publicationMap() {
  const row = get('SELECT value FROM site_content WHERE key = ?', KEY);
  let parsed = {};
  try { parsed = JSON.parse(row?.value ?? '{}'); } catch { parsed = {}; }
  const map = {};
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [id, state] of Object.entries(parsed)) {
      if (PUBLICATION_STATES.includes(state)) map[id] = state;
    }
  }
  return map;
}

export const publicationOf = (planId, map = publicationMap()) => (map[planId] === 'desactivee' ? 'desactivee' : 'auto');

export const isPlanPublished = (planId, map = publicationMap()) => publicationOf(planId, map) !== 'desactivee';

/** Applique un état à une liste d'offres ; « auto » retire l'entrée. */
export function setPlanPublication(planIds, state, actorId = null) {
  if (!PUBLICATION_STATES.includes(state)) throw new Error('État de publication inconnu.');
  const map = publicationMap();
  for (const id of planIds) {
    if (state === 'auto') delete map[id];
    else map[id] = state;
  }
  const value = JSON.stringify(map);
  const timestamp = now();
  const existing = get('SELECT key FROM site_content WHERE key = ?', KEY);
  if (existing) {
    run('UPDATE site_content SET value = ?, updated_at = ?, updated_by = ? WHERE key = ?', value, timestamp, actorId, KEY);
  } else {
    run('INSERT INTO site_content (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)', KEY, value, timestamp, actorId);
  }
  return map;
}
