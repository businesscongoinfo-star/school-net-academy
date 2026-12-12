import { useEffect, useState } from 'react';

/**
 * Retarde la propagation d'une valeur (recherche).
 *
 * Sans cela, chaque frappe déclenche une requête : sur un téléphone en 3G, la
 * liste clignote et les résultats arrivent dans le désordre. 250 ms suffisent
 * pour que la recherche reste instantanée à l'écran.
 */
export function useDebounced<T>(value: T, delay = 250): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delay);
    return () => clearTimeout(timer);
  }, [value, delay]);
  return debounced;
}
