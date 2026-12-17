import { useState } from 'react';
import { Info } from 'lucide-react';
import type { SchoolCard } from '../lib/types';
import { StudentIdCard } from './student-card';
import { usePermissions } from '../lib/permissions';
import { ScopeNotice } from './restricted';
import { StaticText } from './static-text';


/**
 * Aperçu complet de la carte : recto, verso et rappel du cloisonnement des
 * données. Les deux faces sont présentes dans le DOM pour que l'impression
 * (Ctrl/⌘ + P) sorte le recto puis le verso sur une même page.
 */
export function CardPreview({ card, hint }: { card: SchoolCard; hint?: string }) {
  const [side, setSide] = useState<'front' | 'back'>('front');
  const { can, isTeacher } = usePermissions();

  return (
    <div className="card-preview">
      <div className="card-preview-stage">
        <div className={`card-preview-side idc-side-front${side === 'front' ? '' : ' is-side-hidden'}`}>
          <StudentIdCard card={card} side="front" />
        </div>
        <div className={`card-preview-side idc-side-back${side === 'back' ? '' : ' is-side-hidden'}`}>
          <StudentIdCard card={card} side="back" />
        </div>
      </div>

      <div className="card-preview-bar">
        <div className="seg-inline" role="group" aria-label="Face de la carte" data-sna-i18n-aria-label={"Face de la carte"}>
          <button type="button" className={side === 'front' ? 'active' : ''} onClick={() => setSide('front')} aria-pressed={side === 'front'}>{<StaticText source={"Recto"} />}</button>
          <button type="button" className={side === 'back' ? 'active' : ''} onClick={() => setSide('back')} aria-pressed={side === 'back'}>{<StaticText source={"Verso"} />}</button>
        </div>
        <span className="tiny muted">{<StaticText source={"Format 85,6 × 54 mm · impression recto/verso"} />}</span>
      </div>

      <p className="tiny muted card-preview-hint">
        <Info size={12} aria-hidden />
        <span>
          {hint ?? 'Le QR code ouvre la page publique de vérification ; le Code 128 et le badge NFC servent au pointage des présences.'}
        </span>
      </p>

      {isTeacher && (
        <ScopeNotice>{<StaticText source={"Vue enseignant : l’état civil, les coordonnées de la famille et les informations financières de cette carte sont masqués."} />}</ScopeNotice>
      )}
      {!can('badge') && !isTeacher && (
        <ScopeNotice>{<StaticText source={"Le code de la carte est réservé aux profils habilités au pointage."} />}</ScopeNotice>
      )}
    </div>
  );
}
