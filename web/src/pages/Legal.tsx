import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, MailX } from 'lucide-react';
import { ApiError, post } from '../lib/api';
import { Logo } from '../components/logo';
import { Button, Field, Input } from '../components/ui';
import { StaticText } from '../components/static-text';


/** Page publique de désabonnement (lien présent dans chaque campagne). */
export function Unsubscribe() {
  const [params] = useSearchParams();
  const [email, setEmail] = useState(params.get('email') ?? '');
  const [pending, setPending] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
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

function LegalLayout({ title, updated, children }: { title: string; updated: string; children: React.ReactNode }) {
  return (
    <div className="legal-page">
      <header className="legal-header"><Link to="/" className="row gap-8"><Logo /></Link><Link to="/" className="legal-back"><ArrowLeft size={15} /> Retour à l’accueil</Link></header>
      <main className="legal-main">
        <div className="legal-intro"><span className="legal-label">INFORMATIONS LÉGALES</span><h1>{title}</h1><p>Dernière mise à jour : {updated}</p></div>
        <article className="legal-content">{children}</article>
        <aside className="legal-contact"><strong>Une question ?</strong><p>Notre équipe est à votre écoute pour toute demande relative à ces informations.</p><a href="mailto:businesscongo.inf@gmail.com">businesscongo.inf@gmail.com</a></aside>
        <nav className="legal-nav" aria-label="Autres informations légales"><Link to="/conditions">{<StaticText source={"Conditions d’utilisation"} />}</Link><Link to="/confidentialite">Politique de confidentialité</Link></nav>
      </main>
    </div>
  );
}

export function Terms() {
  return (
    <LegalLayout title="Conditions d'utilisation" updated="1 novembre 2026">
      <p>
        School Net Academy est une plateforme de gestion scolaire et universitaire éditée à Brazzaville
        (République du Congo). En créant un compte, vous acceptez les présentes conditions.
      </p>
      <h3>1. Compte et accès</h3>
      <p>
        Chaque établissement dispose d'un espace propre. Le responsable du compte est chargé de créer les
        accès de son personnel et de ses enseignants, et de veiller à la confidentialité des mots de passe.
      </p>
      <h3>2. Essai gratuit et abonnement</h3>
      <p>
        Tout nouvel établissement bénéficie de 7 jours d'essai gratuit, sans engagement. À l'issue de
        l'essai, l'accès aux modules est suspendu jusqu'au règlement d'un abonnement (mobile money, carte
        bancaire, virement ou espèces). Les données restent conservées pendant la suspension.
      </p>
      <h3>3. Utilisation acceptable</h3>
      <p>
        Vous vous engagez à ne saisir que des données dont vous êtes responsable (élèves, familles,
        notes, paiements) et à respecter la réglementation applicable en matière de protection des
        données personnelles, notamment le consentement des tuteurs pour les mineurs.
      </p>
      <h3>4. Disponibilité</h3>
      <p>
        Nous visons une disponibilité continue. Des interruptions planifiées peuvent survenir pour
        maintenance ; elles sont annoncées dans l'application lorsque c'est possible.
      </p>
      <h3>5. Résiliation</h3>
      <p>
        Vous pouvez cesser d'utiliser le service à tout moment. Sur demande écrite, contactez-nous pour organiser l’export ou la suppression des données, sous réserve des obligations légales de conservation.
      </p>
      <h3>6. Contact</h3>
      <p>Support : <a href="mailto:businesscongo.inf@gmail.com">businesscongo.inf@gmail.com</a> — du lundi au samedi.</p>
    </LegalLayout>
  );
}

export function Privacy() {
  return (
    <LegalLayout title="Politique de confidentialité" updated="1 novembre 2026">
      <p>
        Cette politique explique quelles données sont traitées par School Net Academy, pourquoi et comment
        elles sont protégées.
      </p>
      <h3>1. Données traitées</h3>
      <p>
        Données de compte (nom, adresse e-mail, téléphone, rôle), données scolaires (élèves, classes, notes,
        présences, paiements) et données de contact des tuteurs. Les mots de passe sont stockés sous forme
        d'empreinte scrypt ; ils ne sont jamais lisibles par nos équipes.
      </p>
      <h3>2. Finalités</h3>
      <p>
        Fournir le service de gestion scolaire, éditer les reçus et bulletins, prévenir les tuteurs en cas
        d'inscription ou de paiement, assurer le support et — uniquement si vous y avez consenti — vous
        envoyer notre lettre d'information.
      </p>
      <h3>3. Hébergement et sous-traitants</h3>
      <p>
        L’application est hébergée sur Render. Selon la configuration du service, Supabase peut être utilisé pour la persistance des données ; des prestataires distincts peuvent intervenir pour les e-mails, SMS ou paiements. Leurs services et lieux de traitement dépendent de la configuration effective. Aucune donnée personnelle n’est vendue.
      </p>
      <h3>4. Durée de conservation</h3>
      <p>
        Les données sont conservées pendant l’utilisation du service et selon les besoins de sauvegarde, de sécurité et les obligations légales applicables. Contactez-nous pour connaître les modalités d’export ou de suppression et les délais applicables à votre demande.
      </p>
      <h3>5. Vos droits</h3>
      <p>
        Vous pouvez demander l'accès, la rectification, l'export ou la suppression des données de votre
        établissement en écrivant à <a href="mailto:businesscongo.inf@gmail.com">businesscongo.inf@gmail.com</a>.
        Chaque e-mail de newsletter contient un lien de désabonnement immédiat.
      </p>
      <h3>6. Sécurité</h3>
      <p>
        Sessions signées (HMAC), mots de passe hachés, accès aux modules contrôlés par rôle, journal des
        connexions et sauvegardes chiffrées en transit (TLS).
      </p>
    </LegalLayout>
  );
}
