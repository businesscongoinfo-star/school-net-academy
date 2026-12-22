import { useRef } from 'react';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { Button, Card, SectionHead } from '../../components/ui';
import { StaticText } from '../../components/static-text';

/** Preview the public landing page from the superadmin workspace. */
export function PublicSitePreviewTab() {
  const frame = useRef<HTMLIFrameElement | null>(null);

  return (
    <div className="stack gap-16">
      <div className="row gap-10 wrap" style={{ justifyContent: 'flex-end' }}>
        <Button variant="secondary" size="sm" onClick={() => frame.current?.contentWindow?.location.reload()}>
          <RefreshCw size={14} /> <StaticText source="Actualiser l’aperçu" />
        </Button>
        <a className="btn btn-secondary btn-sm" href="/" target="_blank" rel="noopener noreferrer">
          <ExternalLink size={14} /> <StaticText source="Ouvrir le site public" />
        </a>
      </div>
      <Card className="card-pad stack gap-12" style={{ overflow: 'hidden' }}>
        <SectionHead title="Aperçu du site public" />
        <iframe
          ref={frame}
          src="/"
          title="Aperçu du site public School Net Academy"
          loading="lazy"
          referrerPolicy="no-referrer"
          style={{ width: '100%', minHeight: 520, height: '72vh', border: 0, borderRadius: 10, background: 'var(--canvas)' }}
        />
      </Card>
    </div>
  );
}
