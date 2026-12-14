import { useState } from 'react';
import { GraduationCap } from 'lucide-react';
import { mergeContent, useSiteContent } from '../lib/content';

export function Logo({ compact = false }: { compact?: boolean }) {
  const site = useSiteContent();
  const logoUrl = mergeContent(site.data).branding.logoUrl;
  const [failedUrl, setFailedUrl] = useState('');
  if (logoUrl && failedUrl !== logoUrl) return <img className={`brand-custom${compact ? ' brand-custom-compact' : ''}`} src={logoUrl} alt="School Net Academy" onError={() => setFailedUrl(logoUrl)} />;
  return (
    <>
      <span className="brand-mark"><GraduationCap size={20} /></span>
      {!compact && <span className="brand-text"><strong>School Net</strong><span>Academy</span></span>}
    </>
  );
}
