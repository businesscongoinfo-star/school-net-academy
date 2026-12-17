import { useState } from 'react';
import { GraduationCap } from 'lucide-react';
import { mergeContent, useSiteContent } from '../lib/content';
import { StaticText } from './static-text';


export function Logo({ compact = false }: { compact?: boolean }) {
  const site = useSiteContent();
  const logoUrl = mergeContent(site.data).branding.logoUrl;
  const [failedUrl, setFailedUrl] = useState('');
  if (logoUrl && failedUrl !== logoUrl) return <img className={`brand-custom${compact ? ' brand-custom-compact' : ''}`} src={logoUrl} alt="School Net Academy" data-sna-i18n-alt={"School Net Academy"} onError={() => setFailedUrl(logoUrl)} />;
  return (
    <>
      <span className="brand-mark"><GraduationCap size={20} /></span>
      {!compact && <span className="brand-text"><strong>{<StaticText source={"School Net"} />}</strong><span>{<StaticText source={"Academy"} />}</span></span>}
    </>
  );
}
