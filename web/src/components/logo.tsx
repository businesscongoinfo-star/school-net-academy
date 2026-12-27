import { useState } from 'react';
import { GraduationCap } from 'lucide-react';
import { mergeContent, useSiteContent } from '../lib/content';
import { StaticText } from './static-text';


/**
 * Logo de la plateforme. Avec un logo personnalisé, le nom « School Net Academy »
 * s'affiche à côté, avec le même style que le logo par défaut (pages publiques,
 * connexion, menu) ; le mode compact n'affiche que l'image.
 */
export function Logo({ compact = false }: { compact?: boolean }) {
  const site = useSiteContent();
  const logoUrl = mergeContent(site.data).branding.logoUrl;
  const [failedUrl, setFailedUrl] = useState('');
  if (logoUrl && failedUrl !== logoUrl) {
    const image = <img className={`brand-custom${compact ? ' brand-custom-compact' : ''}`} src={logoUrl} alt="School Net Academy" data-sna-i18n-alt={"School Net Academy"} onError={() => setFailedUrl(logoUrl)} />;
    if (compact) return image;
    return (
      <>
        {image}
        <span className="brand-text brand-text-full"><strong>{<StaticText source={"School Net Academy"} />}</strong></span>
      </>
    );
  }
  return (
    <>
      <span className="brand-mark"><GraduationCap size={20} /></span>
      {!compact && <span className="brand-text"><strong>{<StaticText source={"School Net"} />}</strong><span>{<StaticText source={"Academy"} />}</span></span>}
    </>
  );
}
