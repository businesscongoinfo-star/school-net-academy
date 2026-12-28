import { Fragment, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, MailX } from 'lucide-react';
import { ApiError, post } from '../lib/api';
import { Logo } from '../components/logo';
import { Button, Field, Input } from '../components/ui';
import { StaticText } from '../components/static-text';
import { mergeContent, useSiteContent } from '../lib/content';
import type { SiteContent } from '../lib/content';
import { useLanguage } from '../lib/language';
import { legalTranslation } from '../lib/legal-translations';


/** Page publique de désabonnement (lien présent dans chaque campagne). */
export function Unsubscribe() {
  const [params] = useSearchParams();
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      await post('/newsletter/unsubscribe', { email: email.trim() });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Désabonnement impossible.');
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="auth">
      <aside className="auth-art">
        <Link to="/" className="row gap-10"><Logo /></Link>
        <h1>Vous restez maître de votre boîte mail.</h1>
        <p className="lead">
          Un seul clic suffit : votre adresse est retirée de nos campagnes immédiatement et
          définitivement. Aucune relance, aucune revente de données.
        </p>
      </aside>
      <main className="auth-form-side">
        <div className="auth-form">
          <Link to="/" className="row gap-6 small muted" style={{ marginBottom: 18 }}>
            <ArrowLeft size={14} />{<StaticText source={" Retour au site"} />}</Link>
          <h2>Se désabonner de la lettre</h2>
          <p className="sub">Plus de newsletters, plus d'annonces produit : votre choix est immédiat.</p>

          {done ? (
            <div className="callout success" style={{ marginTop: 22 }}>
              <CheckCircle2 size={17} />
              <div>
                <strong>Désabonnement confirmé</strong>
                <p className="small">{email} a été retiré de la liste.</p>
              </div>
            </div>
          ) : (
            <form onSubmit={submit} className="stack gap-16" style={{ marginTop: 22 }}>
              <Field label="Adresse e-mail concernée">
                <div className="input-with-icon">
                  <MailX size={16} />
                  <Input
                    type="email"
                    required
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    placeholder="vous@exemple.com"
                  />
                </div>
              </Field>
              {error && <p className="error-text">{error}</p>}
              <Button type="submit" variant="primary" block loading={pending}>
                Confirmer le désabonnement
              </Button>
            </form>
          )}
        </div>
      </main>
    </div>
  );
}

function LegalLayout({
  title, legal, children,
}: {
  title: string;
  legal: Pick<SiteContent['legal'], 'updatedAt' | 'contactEmail' | 'contactTitle' | 'contactText'>;
  children: ReactNode;
}) {
  const language = useLanguage();
  return (
    <div className="legal-page">
      <header className="legal-header"><Link to="/" className="row gap-8"><Logo /></Link><Link to="/" className="legal-back"><ArrowLeft size={15} /> Retour à l’accueil</Link></header>
      <main className="legal-main">
        <div className="legal-intro"><span className="legal-label">INFORMATIONS LÉGALES</span><h1>{legalTranslation(language, title)}</h1><p>Dernière mise à jour : {legalTranslation(language, legal.updatedAt)}</p></div>
        <article className="legal-content">{children}</article>
        <aside className="legal-contact"><strong>{legalTranslation(language, legal.contactTitle)}</strong><p>{legalTranslation(language, legal.contactText)}</p><a href={`mailto:${legal.contactEmail}`}>{legal.contactEmail}</a></aside>
        <nav className="legal-nav" aria-label="Autres informations légales"><Link to="/conditions">{<StaticText source={"Conditions d’utilisation"} />}</Link><Link to="/confidentialite">Politique de confidentialité</Link></nav>
      </main>
    </div>
  );
}

function LegalText({ text, contactEmail }: { text: string; contactEmail: string }) {
  const language = useLanguage();
  const parts = legalTranslation(language, text).split('{contactEmail}');
  return <>{parts.map((part, index) => <Fragment key={index}>{part}{index < parts.length - 1 && (contactEmail ? <a href={`mailto:${contactEmail}`}>{contactEmail}</a> : <StaticText source="le support" />)}</Fragment>)}</>;
}

function LegalSections({ document, contactEmail }: {
  document: SiteContent['legal']['terms']; contactEmail: string;
}) {
  const language = useLanguage();
  return (
    <>
      <p><LegalText text={document.intro} contactEmail={contactEmail} /></p>
      <nav className="legal-toc" aria-label="Sommaire" data-sna-i18n-aria-label="Sommaire">
        <h2 className="legal-toc-heading"><StaticText source="Sommaire" /></h2>
        <ol>
          {document.sections.map((section, index) => (
            <li key={`toc-${index}`}><a href={`#legal-section-${index + 1}`}>{legalTranslation(language, section.heading)}</a></li>
          ))}
        </ol>
      </nav>
      {document.sections.map((section, index) => (
        <section key={`${section.heading}-${index}`}>
          <h2 id={`legal-section-${index + 1}`} tabIndex={-1}>{legalTranslation(language, section.heading)}</h2>
          <p><LegalText text={section.body} contactEmail={contactEmail} /></p>
        </section>
      ))}
    </>
  );
}

export function Terms() {
  const { data } = useSiteContent();
  const legal = mergeContent(data).legal;
  return (
    <LegalLayout title="Conditions d'utilisation" legal={legal}>
      <LegalSections document={legal.terms} contactEmail={legal.contactEmail} />
    </LegalLayout>
  );
}

export function Privacy() {
  const { data } = useSiteContent();
  const legal = mergeContent(data).legal;
  return (
    <LegalLayout title="Politique de confidentialité" legal={legal}>
      <LegalSections document={legal.privacy} contactEmail={legal.contactEmail} />
    </LegalLayout>
  );
}
