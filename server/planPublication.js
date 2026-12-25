import { get, run, now } from './db.js';

/**
 * Réglages par offre pour le site public, décidés par la super-administration.
 * Stockés dans site_content sous forme de deux cartes JSON { offre: état }.
 *
 * Publication :
 * - « auto » : l'offre est affichée sur le site public (comportement par défaut).
 * - « desactivee » : l'offre est retirée du site public. La vente, le prix et
 *   les abonnements existants ne changent pas.
 *
 * Prix :
 * - « affiche » / « masque » : le prix de l'offre est (ou n'est pas) publié.
 * - absent : l'offre suit l'interrupteur global « Afficher les prix sur le site public ».
 */
export const PUBLICATION_STATES = ['auto', 'desactivee'];
export const PRICE_STATES = ['affiche', 'masque'];
const PUBLICATION_KEY = 'plan_publication';
const PRICE_KEY = 'plan_price_display';

function readStateMap(key, allowed) {
  const row = get('SELECT value FROM site_content WHERE key = ?', key);
  let parsed = {};
  try { parsed = JSON.parse(row?.value ?? '{}'); } catch { parsed = {}; }
  const map = {};
  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    for (const [id, state] of Object.entries(parsed)) {
      if (allowed.includes(state)) map[id] = state;
    }
  }
  return map;
}

function writeStateMap(key, map, actorId) {
  const value = JSON.stringify(map);
  const timestamp = now();
  const existing = get('SELECT key FROM site_content WHERE key = ?', key);
  if (existing) {
    run('UPDATE site_content SET value = ?, updated_at = ?, updated_by = ? WHERE key = ?', value, timestamp, actorId, key);
  } else {
    run('INSERT INTO site_content (key, value, updated_at, updated_by) VALUES (?, ?, ?, ?)', key, value, timestamp, actorId);
  }
}

export function publicationMap() {
  return readStateMap(PUBLICATION_KEY, PUBLICATION_STATES);
}

export const publicationOf = (planId, map = publicationMap()) => (map[planId] === 'desactivee' ? 'desactivee' : 'auto');

export const isPlanPublished = (planId, map = publicationMap()) => publicationOf(planId, map) !== 'desactivee';

/** Applique un état de publication ; « auto » retire l'entrée. */
export function setPlanPublication(planIds, state, actorId = null) {
  if (!PUBLICATION_STATES.includes(state)) throw new Error('État de publication inconnu.');
  const map = publicationMap();
  for (const id of planIds) {
    if (state === 'auto') delete map[id];
    else map[id] = state;
  }
  writeStateMap(PUBLICATION_KEY, map, actorId);
  return map;
}

export function priceDisplayMap() {
  return readStateMap(PRICE_KEY, PRICE_STATES);
}

/** Réglage propre à l'offre, sinon l'interrupteur global de l'éditeur Tarifs. */
export const priceDisplayOf = (planId, map = priceDisplayMap()) => map[planId] ?? 'global';

export const priceVisibleOn = (planId, globalShow, map = priceDisplayMap()) => (
  map[planId] ? map[planId] === 'affiche' : globalShow === true
);

/** État « affiche », « masque » ou « global » ; « global » retire l'entrée. */
export function setPlanPriceDisplay(planIds, state, actorId = null) {
  if (![...PRICE_STATES, 'global'].includes(state)) throw new Error('État d’affichage du prix inconnu.');
  const map = priceDisplayMap();
  for (const id of planIds) {
    if (state === 'global') delete map[id];
    else map[id] = state;
  }
  writeStateMap(PRICE_KEY, map, actorId);
  return map;
}
