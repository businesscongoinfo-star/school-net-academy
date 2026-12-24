import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AlertTriangle, ArrowLeft, CheckCircle2, KeyRound, School, UserRound } from 'lucide-react';
import { ApiError, get, post } from '../lib/api';
import { Logo } from '../components/logo';
import { Button, Field, Input } from '../components/ui';
import { StaticText } from '../components/static-text';


/**
 * Lien d'accès remis par la direction (WhatsApp, SMS, e-mail).
 *
 * Le membre choisit lui-même son mot de passe : aucun secret ne circule en
 * clair, et la direction peut générer un nouveau lien à tout moment. C'est le
 * canal fiable quand l'e-mail de l'établissement n'est pas encore opérationnel.
 */
type Invitation = {
  valid: boolean;
  email?: string;
  loginId?: string | null;
  identifier?: string;
  name?: string;
  school?: string | null;
  expiresAt?: string;
  message?: string;
};

function AuthFrame({ title, subtitle, children }: { title: string; subtitle: string; children: React.ReactNode }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  return (
    <div className="auth">
      <aside className="auth-art">
        <Link to="/" className="row gap-10"><Logo /></Link>
        <h1>Votre accès, choisi par vous.</h1>
        <p className="lead">
          Vous définissez votre mot de passe en une minute. Le lien est personnel, valable 72 heures
          et ne peut servir qu'une seule fois.
        </p>
        <ul className="signup-points">
          <li><CheckCircle2 size={16} /> {__snaT("Mot de passe chiffré (scrypt)")}</li>
          <li><CheckCircle2 size={16} /> Aucun mot de passe transmis en clair</li>
          <li><CheckCircle2 size={16} /> Vos données restent celles de votre établissement</li>
        </ul>
      </aside>
      <main className="auth-form-side">
        <div className="auth-form">
          <Link to="/connexion" className="row gap-6 small muted" style={{ marginBottom: 18 }}>
            <ArrowLeft size={14} />{<StaticText source={" Retour à la connexion"} />}</Link>
          <h2>{title}</h2>
          <p className="sub">{subtitle}</p>
          <div style={{ marginTop: 22 }}>{children}</div>
        </div>
      </main>
    </div>
  );
}

export function Invitation() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') ?? '';
  const [state, setState] = useState<{ loading: boolean; data: Invitation | null; error: string | null }>({
    loading: true, data: null, error: null,
  });
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let alive = true;
    if (!token) {
      setState({ loading: false, data: { valid: false, message: "Lien incomplet : demandez-en un nouveau à la direction." }, error: null });
      return () => { alive = false; };
    }
    get<Invitation>(`/auth/invitation?token=${encodeURIComponent(token)}`)
      .then((data) => { if (alive) setState({ loading: false, data, error: null }); })
      .catch((err: ApiError) => {
        if (alive) setState({ loading: false, data: null, error: err.message || 'Vérification impossible.' });
      });
    return () => { alive = false; };
  }, [token]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (password.length < 8) { setError('Le mot de passe doit contenir au moins 8 caractères.'); return; }
    if (password !== confirm) { setError('Les deux saisies ne sont pas identiques.'); return; }
    setPending(true);
    try {
      await post('/auth/invitation', { token, password });
      setDone(true);
      setTimeout(() => navigate('/connexion', { replace: true }), 2500);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Enregistrement impossible. Réessayez.');
    } finally {
      setPending(false);
    }
  }

  if (state.loading) {
    return (
      <AuthFrame title="Vérification du lien" subtitle="Un instant…">
        <p className="small muted">Nous vérifions votre lien d'accès.</p>
      </AuthFrame>
    );
  }

  const data = state.data;
  if (!data?.valid) {
    return (
      <AuthFrame title="Lien inutilisable" subtitle="Ce lien n'ouvre plus d'accès.">
        <div className="callout warning">
          <AlertTriangle size={17} />
          <div>
            <strong>Lien invalide ou expiré</strong>
            <p className="small">
              {data?.message ?? state.error ?? "Demandez un nouveau lien à la direction de votre établissement : elle peut en générer un immédiatement depuis l'écran Équipe."}
            </p>
          </div>
        </div>
        <p className="small muted" style={{ marginTop: 14 }}>
          Vous avez déjà un mot de passe ? <Link to="/connexion">{__snaT("Se connecter")}</Link>.
          Sinon, utilisez <Link to="/mot-de-passe-oublie">mot de passe oublié</Link>.
        </p>
      </AuthFrame>
    );
  }

  if (done) {
    return (
      <AuthFrame title="Mot de passe créé" subtitle="Votre accès est prêt.">
        <div className="callout success">
          <CheckCircle2 size={17} />
          <div>
            <strong>C'est enregistré</strong>
            <p className="small">Vous allez être redirigé vers la page de connexion. Connectez-vous avec {data.identifier ?? data.email}.</p>
          </div>
        </div>
        <Link className="btn btn-primary btn-block" style={{ marginTop: 14 }} to="/connexion">
          <KeyRound size={15} /> Aller à la connexion
        </Link>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title="Créez votre mot de passe" subtitle="Choisissez un mot de passe personnel pour accéder à votre espace.">
      <div className="callout" style={{ marginBottom: 16 }}>
        <UserRound size={16} />
        <div>
          <strong>{data.name}</strong>
          <p className="small">{data.identifier ?? data.email}</p>
          {data.school && (
            <p className="tiny muted row gap-6" style={{ marginTop: 4 }}><School size={13} /> {data.school}</p>
          )}
        </div>
      </div>
      <form className="stack gap-14" onSubmit={submit}>
        <Field label={__snaT("Nouveau mot de passe")} hint={__snaT("8 caractères minimum.")}>
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="new-password"
            required
            minLength={8}
          />
        </Field>
        <Field label={__snaT("Confirmer le mot de passe")}>
          <Input
            type="password"
            value={confirm}
            onChange={(event) => setConfirm(event.target.value)}
            autoComplete="new-password"
            required
            minLength={8}
          />
        </Field>
        {error && <p className="small" style={{ color: 'var(--danger)' }}>{error}</p>}
        <Button type="submit" variant="primary" icon={KeyRound} loading={pending}>
          Enregistrer mon mot de passe
        </Button>
      </form>
      <p className="tiny muted" style={{ marginTop: 14 }}>
        Ce lien ne sert qu'une fois. Si vous revenez plus tard, demandez-en un nouveau à la direction.
      </p>
    </AuthFrame>
  );
}
