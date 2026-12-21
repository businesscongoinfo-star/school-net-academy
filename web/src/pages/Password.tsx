import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, CheckCircle2, KeyRound, Mail, ShieldCheck } from 'lucide-react';
import { ApiError, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Logo } from '../components/logo';
import { LanguageSelector } from '../components/language-selector';
import { PUBLIC_COPY } from '../lib/public-languages';
import { Button, Field, Input } from '../components/ui';
import { contactHref, mergeContent, useSiteContent } from '../lib/content';

function AuthFrame({ title, subtitle, children, showBackLink = true }: { title: string; subtitle: string; children: React.ReactNode; showBackLink?: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  return (
    <div className="auth">
      <aside className="auth-art">
        <Link to="/" className="row gap-10">
          <Logo />
        </Link>
        <h1>{__snaT("Un accès simple, sécurisé et sans paperasse.")}</h1>
        <p className="lead">
          {__snaT("School Net Academy protège les données de votre établissement. En cas d'oubli, un lien de réinitialisation valable 30 minutes vous est envoyé.")}
        </p>
        <ul className="signup-points">
          <li><CheckCircle2 size={16} /> {__snaT("Mot de passe chiffré (scrypt)")}</li>
          <li><CheckCircle2 size={16} /> {__snaT("Sessions signées, déconnexion immédiate")}</li>
          <li><CheckCircle2 size={16} /> {__snaT("Support joignable 7j/7 par e-mail")}</li>
        </ul>
      </aside>
      <main className="auth-form-side" dir={__snaLanguage === 'ar' ? 'rtl' : 'ltr'}>
        <div className="auth-form">
          <LanguageSelector />
          {__snaLanguage !== 'fr' && <p className="app-language-notice" role="status" lang={__snaLanguage} dir={__snaLanguage === 'ar' ? 'rtl' : 'ltr'}>{PUBLIC_COPY[__snaLanguage].notice}</p>}
          {showBackLink && (
            <Link to="/connexion" className="row gap-6 small muted" style={{ marginBottom: 18 }}>
              <ArrowLeft size={14} /> {__snaT("Retour à la connexion")}
            </Link>
          )}
          <h2>{title}</h2>
          <p className="sub">{subtitle}</p>
          <div style={{ marginTop: 22 }}>{children}</div>
        </div>
      </main>
    </div>
  );
}

export function ForgotPassword() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { data: siteContentData } = useSiteContent();
  const supportContact = mergeContent(siteContentData).secretariat;
  const supportHref = contactHref(supportContact);
  const supportLabel = supportContact.email || supportContact.phone;
  const [email, setEmail] = useState('');
  const [pending, setPending] = useState(false);
  const [sent, setSent] = useState<{
    message: string; resetPath?: string; delivered?: boolean; supportEmail?: string;
    requestId?: string | null;
    deliveryIssue?: 'mail-indisponible' | 'mail-refuse' | null;
    channels?: { mail: boolean; supabase: boolean };
  } | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setPending(true);
    try {
      const data = await post<{
        message: string; resetPath?: string; delivered?: boolean; supportEmail?: string;
        requestId?: string | null;
        deliveryIssue?: 'mail-indisponible' | 'mail-refuse' | null;
        channels?: { mail: boolean; supabase: boolean };
      }>('/auth/forgot', { email: email.trim() });
      setSent(data);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : __snaT('Demande impossible. Réessayez.'));
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthFrame title={__snaT("Mot de passe oublié")} subtitle={__snaT("Indiquez l'adresse e-mail de votre compte : nous vous envoyons un lien de réinitialisation.")}>
      {sent ? (
        <div className="stack gap-14">
          <div className="callout success">
            <CheckCircle2 size={17} />
            <div>
              <strong>{__snaT("Demande reçue")}</strong>
              <p className="small">{__snaT("Si un compte correspond à cette adresse, consultez votre boîte de réception et vos indésirables. Si vous ne recevez rien, contactez la direction de votre établissement ou notre assistance.")}{supportHref && <> <a href={supportHref}>{supportLabel}</a></>}</p>
            </div>
          </div>
          {sent.resetPath && (
            <Link className="btn btn-primary btn-block" to={sent.resetPath}>
              <KeyRound size={15} /> {__snaT("Ouvrir le lien de réinitialisation")}
            </Link>
          )}
          <Link className="btn btn-secondary btn-block" to="/connexion">{__snaT("Retour à la connexion")}</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="stack gap-16">
          <div className="input-with-icon">
            <Mail size={16} />
            <Input
              type="email"
              aria-label={__snaT("Adresse e-mail")}
              required
              autoFocus
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="direction@mon-ecole.cg"
            />
          </div>
          {error && <p className="error-text">{error}</p>}
          <Button type="submit" variant="primary" block icon={Mail} loading={pending}>
            {__snaT("Envoyer le lien de réinitialisation")}
          </Button>
          {supportHref && <p className="tiny muted center">
            {__snaT('Un problème persistant ?')}{' '}<a href={supportHref}>{__snaT('Contacter le support')}</a>
          </p>}
        </form>
      )}
    </AuthFrame>
  );
}

/** Supabase renvoie les jetons dans le fragment (#access_token=…) après le clic. */
function readSupabaseTokens() {
  if (typeof window === 'undefined') return { accessToken: '', type: '', error: '' };
  const raw = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
  const hash = new URLSearchParams(raw);
  const query = new URLSearchParams(window.location.search);
  const accessToken = hash.get('access_token') ?? '';
  const type = hash.get('type') ?? '';
  const error = hash.get('error_description') ?? query.get('error_description') ?? '';
  return { accessToken, type, error };
}

export function ResetPassword() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const token = params.get('token') ?? '';
  const [supabase] = useState(readSupabaseTokens);
  const accessToken = supabase.accessToken;
  useEffect(() => {
    if (accessToken || supabase.type || supabase.error) {
      // Retirer le fragment après l'avoir capturé dans l'état. Le parseur doit
      // rester pur, car React StrictMode peut l'appeler deux fois au montage.
      window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
    }
  }, [accessToken, supabase.type, supabase.error]);
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (password.length < 8) return setError(__snaT('Le mot de passe doit contenir au moins 8 caractères.'));
    if (password !== confirm) return setError(__snaT('Les deux mots de passe ne correspondent pas.'));
    setPending(true);
    try {
      if (accessToken) await post('/auth/reset-supabase', { accessToken, type: supabase.type, password });
      else await post('/auth/reset', { token, password });
      setDone(true);
      window.setTimeout(() => navigate('/connexion', { replace: true }), 1600);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : __snaT('Réinitialisation impossible.'));
    } finally {
      setPending(false);
    }
  }

  if (supabase.error) {
    return (
      <AuthFrame title={__snaT("Lien expiré")} subtitle={supabase.error}>
        <Link className="btn btn-primary btn-block" to="/mot-de-passe-oublie">{__snaT("Demander un nouveau lien")}</Link>
      </AuthFrame>
    );
  }

  if (!token && (!accessToken || supabase.type !== 'recovery')) {
    return (
      <AuthFrame title={__snaT("Lien invalide")} subtitle={__snaT("Ce lien de réinitialisation est incomplet ou a déjà été utilisé.")}>
        <Link className="btn btn-primary btn-block" to="/mot-de-passe-oublie">{__snaT("Demander un nouveau lien")}</Link>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame title={__snaT("Nouveau mot de passe")} subtitle={__snaT("Choisissez un mot de passe d'au moins 8 caractères, différent des précédents.")}>
      {done ? (
        <div className="callout success">
          <CheckCircle2 size={17} />
          <div>
            <strong>{__snaT("Mot de passe mis à jour")}</strong>
            <p className="small">{__snaT("Redirection vers la page de connexion…")}</p>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="stack gap-16">
          <Field htmlFor="reset-password" label={__snaT("Nouveau mot de passe")}>
            <Input id="reset-password" type="password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} placeholder="••••••••" />
          </Field>
          <Field htmlFor="reset-confirm" label={__snaT("Confirmer le mot de passe")}>
            <Input id="reset-confirm" type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} placeholder="••••••••" />
          </Field>
          {error && <p className="error-text">{error}</p>}
          <Button type="submit" variant="primary" block icon={ShieldCheck} loading={pending}>
            {__snaT("Enregistrer le mot de passe")}
          </Button>
        </form>
      )}
    </AuthFrame>
  );
}

/** Première connexion d'un compte dont l'accès provisoire doit être remplacé. */
export function ForcedPasswordChange() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const navigate = useNavigate();
  const { refresh, setUser } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (newPassword.length < 8) return setError(__snaT('Le nouveau mot de passe doit contenir au moins 8 caractères.'));
    if (newPassword === currentPassword) return setError(__snaT('Le nouveau mot de passe doit être différent du mot de passe actuel.'));
    if (newPassword !== confirm) return setError(__snaT('Les deux mots de passe ne correspondent pas.'));
    setPending(true);
    try {
      await post('/auth/password', { currentPassword, newPassword });
      const updatedUser = await refresh();
      if (updatedUser?.mustChangePassword) {
        throw new Error(__snaT('Le mot de passe provisoire n’a pas été remplacé. Actualisez la page et réessayez.'));
      }
      if (!updatedUser) setUser((user) => user ? { ...user, mustChangePassword: false } : user);
      navigate('/app', { replace: true });
    } catch (submitError) {
      setError(submitError instanceof ApiError ? submitError.message : __snaT('Mise à jour impossible. Réessayez.'));
    } finally {
      setPending(false);
    }
  }

  return (
    <AuthFrame
      title={__snaT('Nouveau mot de passe')}
      subtitle={__snaT('Avant d’accéder à votre espace, choisissez un mot de passe personnel.')}
      showBackLink={false}
    >
      <div className="stack gap-16">
        <div className="callout info">
          <ShieldCheck size={17} />
          <p className="small">{__snaT('Votre mot de passe provisoire doit être remplacé avant l’accès à votre espace.')}</p>
        </div>
        <form onSubmit={submit} className="stack gap-16">
          <Field htmlFor="temporary-password-current" label={__snaT('Mot de passe actuel')}>
            <Input
              id="temporary-password-current"
              type="password"
              autoComplete="current-password"
              required
              autoFocus
              value={currentPassword}
              onChange={(event) => setCurrentPassword(event.target.value)}
            />
          </Field>
          <Field htmlFor="temporary-password-new" label={__snaT('Nouveau mot de passe')}>
            <Input
              id="temporary-password-new"
              type="password"
              autoComplete="new-password"
              minLength={8}
              maxLength={120}
              required
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </Field>
          <Field htmlFor="temporary-password-confirm" label={__snaT('Confirmer le mot de passe')}>
            <Input
              id="temporary-password-confirm"
              type="password"
              autoComplete="new-password"
              required
              value={confirm}
              onChange={(event) => setConfirm(event.target.value)}
            />
          </Field>
          {error && <p className="error-text" role="alert">{error}</p>}
          <Button type="submit" variant="primary" block icon={KeyRound} loading={pending}>
            {__snaT('Enregistrer le mot de passe')}
          </Button>
        </form>
      </div>
    </AuthFrame>
  );
}
