import { useCallback, useEffect, useState } from 'react';

/**
 * Impression d'un document déjà affiché dans une fenêtre modale.
 *
 * Les modales sont rendues dans `document.body`, à côté de l'application :
 * en ajoutant `printing-document` sur `body`, la feuille ne contient que le
 * document ouvert (bulletin, reçu…) — jamais la page qui se trouve derrière.
 * Le rendu doit être appliqué **avant** `window.print()`, d'où le délai.
 */
export function useIsolatedPrint(delay = 150): () => void {
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    if (!printing) return;
    const body = document.body;
    body.classList.add('printing-document');
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      body.classList.remove('printing-document');
      setPrinting(false);
    };
    window.addEventListener('afterprint', finish);
    const open = window.setTimeout(() => window.print(), delay);
    // Certains navigateurs mobiles n'émettent jamais `afterprint`.
    const guard = window.setTimeout(finish, 120_000);
    return () => {
      window.clearTimeout(open);
      window.clearTimeout(guard);
      window.removeEventListener('afterprint', finish);
      body.classList.remove('printing-document');
    };
  }, [printing, delay]);

  return useCallback(() => setPrinting(true), []);
}
