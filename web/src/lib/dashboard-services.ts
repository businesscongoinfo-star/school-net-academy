/**
 * Contrôle des services d'un établissement dans les tableaux de bord.
 * L'API reste l'autorité; l'interface masque les liens et blocs indisponibles.
 * Une réponse historique sans `enabledServices` conserve le comportement souple.
 */
export function dashboardServiceEnabled(
  enabledServices: readonly string[] | null | undefined,
  service: string,
): boolean {
  return enabledServices == null || enabledServices.includes(service);
}

const ROUTE_SERVICES: Record<string, string> = {
  '/app/paiements': 'paiements',
  '/app/paiements-avances': 'paiements',
  '/app/presences': 'presences',
  '/app/cartes': 'presences',
  '/app/resultats': 'notes',
  '/app/cours': 'cours_en_ligne',
  '/app/apprendre': 'cours_en_ligne',
  '/app/tuteur': 'assistant_pedagogique',
  '/app/ressources': 'boutique_ressources',
  '/app/emploi-du-temps': 'emploi_du_temps',
  '/app/messages': 'communication',
  '/app/annonces': 'communication',
  '/app/rapports': 'analytique',
  '/app/facultes': 'universite',
  '/app/filieres': 'universite',
  '/app/unites': 'universite',
  '/app/bibliotheque': 'bibliotheque',
  '/app/cantine': 'cantine',
  '/app/residences': 'residences',
};

/** Le chemin peut inclure une query string ou un identifiant de ressource. */
export function dashboardRouteEnabled(
  enabledServices: readonly string[] | null | undefined,
  route: string,
): boolean {
  const pathname = route.split(/[?#]/, 1)[0].replace(/\/$/, '') || '/';
  const match = Object.entries(ROUTE_SERVICES).find(([prefix]) => (
    pathname === prefix || pathname.startsWith(`${prefix}/`)
  ));
  return !match || dashboardServiceEnabled(enabledServices, match[1]);
}
