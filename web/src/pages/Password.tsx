import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, CheckCircle2, Clock3, Eye, EyeOff, KeyRound, LockKeyhole, Mail, MailCheck, ShieldCheck } from 'lucide-react';
import { ApiError, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Logo } from '../components/logo';
import { LanguageSelector } from '../components/language-selector';
import { PUBLIC_COPY } from '../lib/public-languages';
import { Button, Field, Input } from '../components/ui';
import { contactHref, mergeContent, useSiteContent } from '../lib/content';
import { readSupabaseRecoveryTokens } from '../lib/supabase-recovery.mjs';

function AuthFrame({ title, subtitle, children, eyebrow, showBackLink = true }: {
  title: string; subtitle: string; children: React.ReactNode; eyebrow?: string; showBackLink?: boolean;
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  return (
    <div className="auth password-auth">
      <aside className="auth-art">
        <Link to="/" className="row gap-10">
          <Logo />
        </Link>
        <div className="password-art-copy">
          <div className="password-art-badge"><ShieldCheck size={15} /> {__snaT('Récupération sécurisée')}</div>
          <h1>{__snaT('Retrouvez votre espace, en toute confiance.')}</h1>
          <p className="lead">
            {__snaT('Votre compte reste protégé : le lien reçu par e-mail est personnel, temporaire et utilisable une seule fois.')}
          </p>
          <div className="password-art-steps">
            <div className="password-art-step">
              <span>01</span>
              <div><strong>{__snaT('Vérifiez votre boîte e-mail')}</strong><p>{__snaT('Ouvrez le dernier message de School Net Academy.')}</p></div>
            </div>
            <div className="password-art-step">
              <span>02</span>
              <div><strong>{__snaT('Choisissez un nouveau mot de passe')}</strong><p>{__snaT('Gardez-le privé et différent de votre mot de passe actuel.')}</p></div>
            </div>
            <div className="password-art-step">
              <span>03</span>
              <div><strong>{__snaT('Connectez-vous à nouveau')}</strong><p>{__snaT('Toutes les anciennes sessions seront fermées.')}</p></div>
            </div>
          </div>
          <div className="password-art-footer"><LockKeyhole size={15} /> {__snaT('Nous ne vous demanderons jamais votre mot de passe par e-mail.')}</div>
        </div>
      </aside>
      <main className="auth-form-side" dir={__snaLanguage === 'ar' ? 'rtl' : 'ltr'}>
        <div className="auth-form">
          <LanguageSelector />
          {__snaLanguage !== 'fr' && <p className="app-language-notice" role="status" lang={__snaLanguage} dir={__snaLanguage === 'ar' ? 'rtl' : 'ltr'}>{PUBLIC_COPY[__snaLanguage].notice}</p>}
          {showBackLink && (
            <Link to="/connexion" className="auth-back row gap-6 small muted">
              <ArrowLeft size={14} /> {__snaT('Retour à la connexion')}
            </Link>
          )}
          {eyebrow && <div className="auth-form-eyebrow"><ShieldCheck size={14} /> {eyebrow}</div>}
          <h2>{title}</h2>
          <p className="sub">{subtitle}</p>
          <div className="password-auth-content">{children}</div>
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
    <AuthFrame
      title={__snaT('Mot de passe oublié')}
      subtitle={__snaT('Indiquez l’adresse e-mail de votre compte pour recevoir un lien sécurisé.')}
      eyebrow={__snaT('Récupération de compte')}
    >
      {sent ? (
        <div className="stack gap-14">
          <div className="password-inbox-hero">
            <div className="password-inbox-icon"><MailCheck size={23} /></div>
            <div>
              <span className="password-step-label">{__snaT('Étape 1 sur 2')}</span>
              <strong>{__snaT('Consultez vos e-mails')}</strong>
              <p>{__snaT('Si un compte correspond à cette adresse, suivez les étapes ci-dessous. Votre demande ne révèle pas si l’adresse est enregistrée.')}</p>
            </div>
          </div>
          <ol className="password-email-steps">
            <li><span>1</span><div><strong>{__snaT('Boîte de réception')}</strong><p>{__snaT('Recherchez un message de School Net Academy.')}</p></div></li>
            <li><span>2</span><div><strong>{__snaT('Gmail : Promotions et Spam')}</strong><p>{__snaT('Si le message n’apparaît pas, vérifiez aussi les onglets Promotions et le dossier Spam.')}</p></div></li>
            <li><span>3</span><div><strong>{__snaT('Ouvrez le lien le plus récent')}</strong><p>{__snaT('Chaque lien est temporaire et ne peut être utilisé qu’une seule fois.')}</p></div></li>
          </ol>
          {!sent.delivered && sent.delivered !== undefined && (
            <div className="callout warning" role="status">
              <Clock3 size={17} />
              <div><strong>{__snaT('Envoi non confirmé')}</strong><p className="small">{__snaT('Le service n’a pas confirmé la remise du message. Vérifiez les dossiers indiqués ci-dessus et contactez l’assistance si rien n’arrive.')}{supportHref && <> <a href={supportHref}>{supportLabel}</a></>}</p></div>
            </div>
          )}
          {sent.resetPath && (
            <Link className="btn btn-primary btn-block" to={sent.resetPath}>
              <KeyRound size={15} /> {__snaT('Ouvrir le lien de réinitialisation')}
            </Link>
          )}
          <button type="button" className="password-edit-address" onClick={() => setSent(null)}>
            {__snaT('Modifier l’adresse e-mail')}
          </button>
          <Link className="btn btn-secondary btn-block" to="/connexion">{__snaT('Retour à la connexion')}</Link>
        </div>
      ) : (
        <div className="stack gap-16">
          <div className="password-guidance-card">
            <div className="password-guidance-icon"><Mail size={18} /></div>
            <div>
              <strong>{__snaT('Où trouver le lien ?')}</strong>
              <p>{__snaT('Utilisez l’adresse e-mail associée à votre compte School Net Academy.')}</p>
            </div>
          </div>
          <div className="password-security-note"><Clock3 size={15} /> {__snaT('Lien personnel, temporaire et à usage unique.')}</div>
          <form onSubmit={submit} className="stack gap-16">
            <Field htmlFor="forgot-email" label={__snaT('Adresse e-mail du compte')}>
              <div className="input-with-icon">
                <Mail size={16} />
                <Input
                  id="forgot-email"
                  type="email"
                  autoComplete="email"
                  required
                  autoFocus
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="direction@mon-ecole.cg"
                />
              </div>
            </Field>
            <p className="password-gmail-tip"><MailCheck size={15} /> {__snaT('Si vous utilisez Gmail, vérifiez aussi les onglets Promotions et le dossier Spam.')}</p>
            {error && <p className="error-text" role="alert">{error}</p>}
            <Button type="submit" variant="primary" block icon={Mail} loading={pending}>
              {__snaT('Envoyer le lien de réinitialisation')}
            </Button>
            {supportHref && <p className="tiny muted center">
              {__snaT('Un problème persistant ?')}{' '}<a href={supportHref}>{__snaT('Contacter le support')}</a>
            </p>}
          </form>
        </div>
      )}
    </AuthFrame>
  );
}

export function ResetPassword() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [supabase] = useState(() => typeof window === 'undefined'
    ? { accessToken: '', type: '', error: '' }
    : readSupabaseRecoveryTokens(window.location));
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
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const passwordLengthOk = password.length >= 8 && password.length <= 120;
  const passwordsMatch = confirm.length > 0 && password === confirm;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (password.length < 8) return setError(__snaT('Le mot de passe doit contenir au moins 8 caractères.'));
    if (password.length > 120) return setError(__snaT('Le mot de passe ne peut pas dépasser 120 caractères.'));
    if (password !== confirm) return setError(__snaT('Les deux mots de passe ne correspondent pas.'));
    setPending(true);
    try {
      if (accessToken) await post('/auth/reset-supabase', { accessToken, type: supabase.type, password });
      else await post('/auth/reset', { token, password });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : __snaT('Réinitialisation impossible.'));
    } finally {
      setPending(false);
    }
  }

  if (supabase.error) {
    return (
      <AuthFrame
        title={__snaT('Lien expiré')}
        subtitle={supabase.error}
        eyebrow={__snaT('Lien à renouveler')}
      >
        <div className="stack gap-14">
          <div className="password-expired-card">
            <Clock3 size={20} />
            <p>{__snaT('Ouvrez le lien le plus récent de votre messagerie. Si le lien a expiré ou a déjà servi, demandez-en un nouveau.')}</p>
          </div>
          <Link className="btn btn-primary btn-block" to="/mot-de-passe-oublie">
            <Mail size={16} /> {__snaT('Demander un nouveau lien')}
          </Link>
          <Link className="btn btn-secondary btn-block" to="/connexion">{__snaT('Retour à la connexion')}</Link>
        </div>
      </AuthFrame>
    );
  }

  if (!token && (!accessToken || supabase.type !== 'recovery')) {
    return (
      <AuthFrame
        title={__snaT('Lien invalide')}
        subtitle={__snaT('Ce lien de réinitialisation est incomplet ou a déjà été utilisé.')}
        eyebrow={__snaT('Lien à renouveler')}
      >
        <div className="stack gap-14">
          <div className="password-expired-card">
            <ShieldCheck size={20} />
            <p>{__snaT('Pour protéger votre compte, chaque lien est personnel et ne fonctionne qu’une seule fois.')}</p>
          </div>
          <Link className="btn btn-primary btn-block" to="/mot-de-passe-oublie">
            <Mail size={16} /> {__snaT('Demander un nouveau lien')}
          </Link>
          <Link className="btn btn-secondary btn-block" to="/connexion">{__snaT('Retour à la connexion')}</Link>
        </div>
      </AuthFrame>
    );
  }

  return (
    <AuthFrame
      title={__snaT('Créer un nouveau mot de passe')}
      subtitle={__snaT('Choisissez un mot de passe différent de celui que vous utilisez actuellement.')}
      eyebrow={__snaT('Étape 2 sur 2 · Sécurisez votre compte')}
    >
      {done ? (
        <div className="password-complete-card">
          <div className="password-complete-icon"><CheckCircle2 size={28} /></div>
          <span className="password-step-label">{__snaT('Étape terminée')}</span>
          <h3>{__snaT('Mot de passe mis à jour')}</h3>
          <p>{__snaT('Votre nouveau mot de passe est actif. Par sécurité, les anciennes sessions ont été fermées.')}</p>
          <Link className="btn btn-primary btn-block" to="/connexion">
            {__snaT('Aller à la connexion')} <ArrowRight size={16} />
          </Link>
        </div>
      ) : (
        <div className="stack gap-16">
          <div className="password-guidance-card">
            <div className="password-guidance-icon"><LockKeyhole size={18} /></div>
            <div>
              <strong>{__snaT('Votre lien est prêt')}</strong>
              <p>{__snaT('Choisissez entre 8 et 120 caractères. Ne partagez pas ce lien reçu dans votre e-mail.')}</p>
            </div>
          </div>
          <form onSubmit={submit} className="stack gap-16 password-reset-form">
            <Field htmlFor="reset-password" label={__snaT('Nouveau mot de passe')}>
              <div className="password-input-wrap">
                <Input
                  id="reset-password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  autoFocus
                  minLength={8}
                  maxLength={120}
                  required
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder="••••••••"
                  style={{ paddingRight: 48 }}
                />
                <button
                  type="button"
                  className="auth-password-toggle"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={__snaT(showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe')}
                  aria-pressed={showPassword}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </Field>
            <Field htmlFor="reset-confirm" label={__snaT('Confirmer le mot de passe')}>
              <div className="password-input-wrap">
                <Input
                  id="reset-confirm"
                  type={showConfirm ? 'text' : 'password'}
                  autoComplete="new-password"
                  maxLength={120}
                  required
                  value={confirm}
                  onChange={(event) => setConfirm(event.target.value)}
                  placeholder="••••••••"
                  style={{ paddingRight: 48 }}
                />
                <button
                  type="button"
                  className="auth-password-toggle"
                  onClick={() => setShowConfirm((value) => !value)}
                  aria-label={__snaT(showConfirm ? 'Masquer la confirmation du mot de passe' : 'Afficher la confirmation du mot de passe')}
                  aria-pressed={showConfirm}
                >
                  {showConfirm ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </Field>
            <ul className="password-rules">
              <li className={passwordLengthOk ? 'is-met' : 'is-pending'}><CheckCircle2 size={15} /> {__snaT('Entre 8 et 120 caractères.')}</li>
              <li><ShieldCheck size={15} /> {__snaT('Choisissez un mot de passe différent de l’actuel.')}</li>
              <li><LockKeyhole size={15} /> {__snaT('Ne partagez jamais le lien de récupération.')}</li>
            </ul>
            {confirm && (
              <p className={`password-match ${passwordsMatch ? 'is-valid' : 'is-invalid'}`} role="status">
                {passwordsMatch ? <CheckCircle2 size={15} /> : <span className="password-match-mark" aria-hidden="true">×</span>}
                {__snaT(passwordsMatch ? 'Les deux mots de passe correspondent.' : 'Les mots de passe ne correspondent pas encore.')}
              </p>
            )}
            {error && <p className="error-text" role="alert">{error}</p>}
            <Button type="submit" variant="primary" block icon={ShieldCheck} loading={pending}>
              {__snaT('Enregistrer le mot de passe')}
            </Button>
          </form>
        </div>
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
