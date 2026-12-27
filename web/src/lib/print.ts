import { useCallback, useEffect, useState } from 'react';

/**
 * Attend le chargement des images d'un conteneur (photos, logos, signatures)
 * avant d'ouvrir le dialogue d'impression : sinon la photo sort vide.
 * Résolution au plus tard après `timeoutMs`, pour ne jamais bloquer l'impression.
 */
export function waitForPrintImages(root: ParentNode = document, timeoutMs = 4000): Promise<void> {
  const images = Array.from(root.querySelectorAll('img'));
  const pending = images.filter((img) => !img.complete);
  if (pending.length === 0) return Promise.resolve();
  const loaded = pending.map((img) => new Promise<void>((resolve) => {
    img.addEventListener('load', () => resolve(), { once: true });
    img.addEventListener('error', () => resolve(), { once: true });
  }));
  const timeout = new Promise<void>((resolve) => window.setTimeout(resolve, timeoutMs));
  return Promise.race([Promise.all(loaded).then(() => undefined), timeout]);
}

/**
 * Impression d'un document déjà affiché dans une fenêtre modale.
 *
 * Les modales sont rendues dans `document.body`, à côté de l'application :
 * en ajoutant `printing-document` sur `body`, la feuille ne contient que le
 * document ouvert (bulletin, reçu…) — jamais la page qui se trouve derrière.
 * Le rendu doit être appliqué **avant** `window.print()`, d'où le délai.
 */
export function useIsolatedPrint(delay = 150, bodyClass = 'printing-document'): () => void {
  const [printing, setPrinting] = useState(false);

  useEffect(() => {
    if (!printing) return;
    const body = document.body;
    body.classList.add(bodyClass);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      body.classList.remove(bodyClass);
      setPrinting(false);
    };
    window.addEventListener('afterprint', finish);
    let cancelled = false;
    const open = window.setTimeout(() => {
      void waitForPrintImages(document).then(() => { if (!cancelled) window.print(); });
    }, delay);
    // Certains navigateurs mobiles n'émettent jamais `afterprint`.
    const guard = window.setTimeout(finish, 120_000);
    return () => {
      cancelled = true;
      window.clearTimeout(open);
      window.clearTimeout(guard);
      window.removeEventListener('afterprint', finish);
      body.classList.remove(bodyClass);
    };
  }, [printing, delay, bodyClass]);

  return useCallback(() => setPrinting(true), []);
}
