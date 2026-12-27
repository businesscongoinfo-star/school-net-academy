import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import type { SchoolCard } from '../lib/types';
import { StudentIdCard } from './student-card';
import { StaticText } from './static-text';
import { waitForPrintImages } from '../lib/print';


/**
 * Planche d'impression des cartes, au **format réel** 85,6 × 54 mm.
 *
 * Rendue dans `document.body` : l'impression n'emporte que la planche. C'est ce
 * qui rend l'impression fiable sur téléphone — une carte positionnée en
 * `position: fixed` sort souvent blanche, coupée, ou répétée sur chaque page.
 * Rectos d'abord, versos ensuite, prêts à découper.
 */
export function CardPrintSheet({
  cards, title, onDone, mode = 'sheet',
}: {
  cards: SchoolCard[];
  title?: string;
  onDone: () => void;
  /**
   * `sheet` : planche A4 (plusieurs cartes, rectos puis versos).
   * `card`  : une seule carte — la feuille prend **exactement** ses dimensions,
   *           une page pour le recto, une pour le verso. Rien d'autre n'est
   *           imprimé, et « Enregistrer au format PDF » produit un fichier au
   *           format de la carte, prêt pour l'imprimeur.
   */
  mode?: 'sheet' | 'card';
}) {
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    const body = document.body;
    body.classList.add('printing-sheet');
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      body.classList.remove('printing-sheet');
      done.current();
    };
    // `afterprint` est émis aussi en cas d'annulation du dialogue.
    window.addEventListener('afterprint', finish);
    let cancelled = false;
    // Photos, logos et signatures doivent être chargés : sinon la carte sort sans photo.
    const open = window.setTimeout(() => {
      void waitForPrintImages(document.querySelector('.print-sheet') ?? document).then(() => {
        if (!cancelled) window.print();
      });
    }, 350);
    // Filet de sécurité : certains navigateurs mobiles n'émettent jamais
    // `afterprint`. La planche reste alors cachée à l'écran (aucune gêne).
    const fallback = window.setTimeout(finish, 120_000);
    return () => {
      cancelled = true;
      window.clearTimeout(open);
      window.clearTimeout(fallback);
      window.removeEventListener('afterprint', finish);
      body.classList.remove('printing-sheet');
    };
  }, []);

  const heading = title ?? `${cards.length} carte(s) scolaire(s)`;

  if (mode === 'card') {
    const card = cards[0];
    if (!card) return null;
    return createPortal(
      <>
        {/* Feuille au format de la carte : le dialogue d'impression n'a plus
            rien d'autre à proposer que le recto et le verso. */}
        <style>{'@media print { @page { size: 85.6mm 54mm; margin: 0 !important; } }'}</style>
        <div className="print-sheet print-sheet-card" role="document">
          <div className="print-card-slot print-card-slot-full">
            <StudentIdCard card={card} side="front" />
          </div>
          <div className="print-card-slot print-card-slot-full print-section-break">
            <StudentIdCard card={card} side="back" />
          </div>
        </div>
      </>,
      document.body,
    );
  }

  return createPortal(
    <div className="print-sheet" role="document">
      <section className="print-section">
        <h1 className="print-sheet-title">{heading}{<StaticText source={" — rectos"} />}</h1>
        <p className="print-sheet-note">{<StaticText source={"Format réel 85,6 × 54 mm (carte bancaire) · impression à 100 %, sans ajustement ni marge ajoutée. Découpez le long des traits : les deux faces se collent dos à dos."} />}</p>
        <div className="print-grid">
          {cards.map((card) => (
            <div className="print-card-slot" key={`front-${card.studentId}`}>
              <StudentIdCard card={card} side="front" />
            </div>
          ))}
        </div>
      </section>

      <section className="print-section print-section-break">
        <h1 className="print-sheet-title">{heading}{<StaticText source={" — versos"} />}</h1>
        <p className="print-sheet-note">{<StaticText source={"Versos : règles d’usage, vérification par QR code et zones de signature."} />}</p>
        <div className="print-grid">
          {cards.map((card) => (
            <div className="print-card-slot" key={`back-${card.studentId}`}>
              <StudentIdCard card={card} side="back" />
            </div>
          ))}
        </div>
      </section>
    </div>,
    document.body,
  );
}
