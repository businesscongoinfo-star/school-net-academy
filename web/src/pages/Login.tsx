import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Crown, Eye, EyeOff, Lock, Mail, ShieldCheck, Smartphone, Sparkles } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { ApiError, post } from '../lib/api';
import { useToast } from '../components/toast';
import { Logo } from '../components/logo';
import { Button, Field, Input } from '../components/ui';
import { Avatar } from '../components/ui';

/**
 * Comptes de test : ils n'apparaissent **jamais** en production, uniquement
 * pendant le développement local (`npm run dev:web`). La plateforme réelle ne
 * propose que la saisie des identifiants de l'établissement.
 */
const SHOW_DEMO_ACCOUNTS = import.meta.env.DEV;

const DEMO_ACCOUNTS = [
  { email: 'direction@schoolnet.academy', name: 'Chancelle Mabiala', role: 'Direction', color: '#0f766e' },
  { email: 'prof.mbemba@schoolnet.academy', name: 'Prosper Mbemba', role: 'Enseignant', color: '#b45309' },
  { email: 'parent.ondongo@schoolnet.academy', name: 'Nadège Ondongo', role: 'Parent', color: '#7c3aed' },
  { email: 'superadmin@schoolnet.academy', name: 'Ariane Okemba', role: 'Super admin', color: '#0e7490' },
  { email: 'essai@schoolnet.academy', name: 'Patrick Loemba', role: 'Essai expiré', color: '#b45309' },
];

// Mot de passe des comptes de test créés par `server/seed.js`.
const TEST_PASSWORD = 'demo1234';

/** Espace d'arrivée : la super administration pour un agent plateforme, sinon l'école. */
function homeFor(user?: { platformRole?: string | null; tenant?: unknown } | null) {
  if (user?.platformRole && !user.tenant) return '/plateforme';
  return '/app';
}

export function Login() {
  const { user, login, loginMfa } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { info } = useToast();
  // Adresse mémorisée : préremplie après une déconnexion ou une expiration de
  // session, pour éviter de tout ressaisir.
  const [email, setEmail] = useState(() => {
    try { return localStorage.getItem('sna.lastEmail') ?? ''; } catch { return ''; }
  });
  // Message explicite quand la session a expiré (jamais une déconnexion muette).
  const [expired] = useState(() => {
    try {
      const flag = sessionStorage.getItem('sna.sessionExpired') === '1';
      if (flag) sessionStorage.removeItem('sna.sessionExpired');
      return flag;
    } catch { return false; }
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `COMPTE_INCONNU` : l'adresse n'a jamais créé d'espace → on propose la création
  // au lieu de laisser l'école tourner en boucle sur « identifiants incorrects ».
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  /** Étape 2 : le compte est protégé par la double authentification. */
  const [mfa, setMfa] = useState<{ ticket: string; email: string } | null>(null);
  const [code, setCode] = useState('');

  /** Destination demandée (lien de vérification de carte, invitation…) : on
   *  n'accepte qu'un chemin interne pour éviter toute redirection ouverte. */
  const nextPath = (() => {
    const raw = searchParams.get('next') ?? '';
    return raw.startsWith('/') && !raw.startsWith('//') ? raw : null;
  })();

  useEffect(() => {
    if (user) navigate(nextPath && !user.platformRole ? nextPath : homeFor(user), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, navigate]);

  async function social(provider: 'google' | 'facebook') {
    setError(null);
    try {
      const data = await post<{ error?: string; hint?: string; url?: string }>(`/auth/oauth/${provider}`, {});
      if (data.url) {
        window.location.href = data.url;
        return;
      }
      info(data.error ?? 'Connexion sociale indisponible.', data.hint);
    } catch (err) {
      const detail = (err as ApiError & { details?: { hint?: string } }).details;
      info(
        err instanceof ApiError ? err.message : 'Connexion sociale indisponible.',
        detail?.hint ?? "Configurez GOOGLE_CLIENT_ID / FACEBOOK_APP_ID sur le serveur pour activer la connexion sociale.",
      );
    }
  }

  async function submit(nextEmail: string, nextPassword: string, key: string) {
    setError(null);
    setErrorCode(null);
    setPending(key);
    try {
      const outcome = await login(nextEmail, nextPassword);
      if (outcome.mfaRequired) {
        setMfa({ ticket: outcome.ticket, email: outcome.email });
        setCode('');
        setError(null);
        return;
      }
      navigate(nextPath && !outcome.user.platformRole ? nextPath : homeFor(outcome.user), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Connexion impossible. Vérifiez votre réseau.');
      setErrorCode(err instanceof ApiError ? err.code ?? null : null);
    } finally {
      setPending(null);
    }
  }

  async function submitCode() {
    if (!mfa) return;
    setError(null);
    setPending('mfa');
    try {
      const account = await loginMfa(mfa.ticket, code.trim());
      navigate(nextPath && !account.platformRole ? nextPath : homeFor(account), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Vérification impossible. Réessayez.');
    } finally {
      setPending(null);
    }
  }

  return (
    <div className="auth">
      <div className="auth-art">
        <Link to="/" className="row gap-10" style={{ position: 'relative', zIndex: 1 }}>
          <Logo />
        </Link>
        <div style={{ position: 'relative', zIndex: 1, marginTop: 64 }}>
          <span className="lp-eyebrow" style={{ background: 'rgba(255,255,255,0.1)', borderColor: 'rgba(255,255,255,0.18)', color: '#cfeae4' }}>
            <Sparkles size={13} /> Espace école
          </span>
          <h1 style={{ marginTop: 22 }}>La scolarité de vos élèves, sans aucune friction.</h1>
          <p className="lead">
            Inscriptions, paiements, notes et cours en ligne : tout est centralisé, à jour et
            accessible selon votre rôle.
          </p>
        </div>
        <div className="auth-quote">
          <p>
            « Nous avons abandonné les cahiers de suivi. Les relances d'impayés et les bulletins se
            font désormais en quelques minutes, et les parents voient les mêmes informations que nous. »
          </p>
          <div className="who">
            <Avatar name="Chancelle Mabiala" color="#2dd4bf" size="sm" />
            <div>
              <strong>Chancelle Mabiala</strong>
              <span>Directrice générale, School Net Academy</span>
            </div>
          </div>
        </div>
      </div>

      <div className="auth-form-side">
        <div className="auth-form">
          <Link to="/" className="row gap-6 small muted" style={{ marginBottom: 22 }}>
            <ArrowLeft size={14} /> Retour au site
          </Link>
          <h2>{mfa ? 'Vérification en deux étapes' : 'Connexion à votre espace'}</h2>
          <p className="sub">
            {mfa
              ? <>Saisissez le code à 6 chiffres de votre application d'authentification pour <strong>{mfa.email}</strong>.</>
              : 'Adresse e-mail ou compte social — un seul espace pour tout gérer.'}
          </p>

          {mfa && (
            <form
              className="stack gap-16 mt-16"
              onSubmit={(event) => { event.preventDefault(); submitCode(); }}
            >
              {error && (
                <div className="form-alert">
                  {error}
                </div>
              )}
              <Field label="Code de vérification" htmlFor="otp">
                <div className="input-with-icon">
                  <Smartphone size={15} />
                  <Input
                    id="otp"
                    inputMode="text"
                    autoComplete="one-time-code"
                    autoFocus
                    placeholder="123 456"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                    maxLength={14}
                    required
                  />
                </div>
              </Field>
              <Button type="submit" variant="primary" size="lg" block loading={pending === 'mfa'} disabled={code.trim().length < 6}>
                Valider <ArrowRight size={16} />
              </Button>
              <button
                type="button"
                className="link-btn"
                onClick={() => { setMfa(null); setCode(''); setError(null); }}
              >
                Revenir à la connexion
              </button>
              <p className="tiny muted" style={{ lineHeight: 1.6 }}>
                Vous avez perdu votre téléphone ? Utilisez l'un de vos <strong>codes de secours</strong> à la place
                du code à 6 chiffres. Chaque code ne sert qu'une fois.
              </p>
            </form>
          )}

          {!mfa && (<>
          <div className="social-row">
            <button type="button" className="social-btn" onClick={() => social('google')}>
              <span className="social-icon google">G</span> Google
            </button>
            <button type="button" className="social-btn" onClick={() => social('facebook')}>
              <span className="social-icon facebook">f</span> Facebook
            </button>
          </div>
          <div className="auth-divider">ou avec votre e-mail</div>

          {expired && (
            <div className="form-alert" role="status" style={{ marginBottom: 14 }}>
              <ShieldCheck size={14} /> Votre session a expiré et vous avez été déconnecté pour votre sécurité.
              Votre compte, vos données et vos réglages sont conservés : reconnectez-vous pour reprendre.
            </div>
          )}

          <form
            className="stack gap-16 mt-16"
            onSubmit={(event) => {
              event.preventDefault();
              submit(email, password, 'form');
            }}
          >
            {error && (
              <div className="form-alert">
                {error}
                {errorCode === 'COMPTE_INCONNU' && (
                  <div style={{ marginTop: 10 }}>
                    <Link to="/inscription" className="btn btn-primary btn-sm" style={{ display: 'inline-flex' }}>
                      Créer mon établissement <ArrowRight size={14} />
                    </Link>
                  </div>
                )}
              </div>
            )}
            <Field label="Adresse e-mail" htmlFor="email">
              <div className="input-with-icon">
                <Mail size={15} />
                <Input
                  id="email"
                  type="email"
                  autoComplete="email"
                  placeholder="prenom.nom@schoolnet.academy"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </div>
            </Field>
            <Field label="Mot de passe" htmlFor="password">
              <div className="input-with-icon">
                <Lock size={15} />
                <Input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="current-password"
                  placeholder="••••••••"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  required
                  style={{ paddingRight: 40 }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                  style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', color: 'var(--ink-400)', padding: 4, display: 'grid', placeItems: 'center' }}
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </Field>
            <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
              <Link to="/mot-de-passe-oublie" className="link-btn">Mot de passe oublié ?</Link>
            </div>
            <Button type="submit" variant="primary" size="lg" block loading={pending === 'form'}>
              Se connecter <ArrowRight size={16} />
            </Button>
          </form>

          {SHOW_DEMO_ACCOUNTS && <div className="demo-box">
            <div className="row gap-6">
              <ShieldCheck size={13} style={{ color: 'var(--primary)' }} />
              <span className="title">Comptes de test (développement)</span>
            </div>
            {DEMO_ACCOUNTS.map((account) => (
              <button
                key={account.email}
                className="demo-account"
                disabled={pending !== null}
                onClick={() => {
                  setEmail(account.email);
                  setPassword(TEST_PASSWORD);
                  submit(account.email, TEST_PASSWORD, account.role);
                }}
              >
                <Avatar name={account.name} color={account.color} size="sm" />
                <span className="grow">
                  <span className="name" style={{ display: 'block' }}>{account.name} · {account.role}</span>
                  <span className="mail">{account.email}</span>
                </span>
                {pending === account.role ? <span className="spinner" style={{ color: 'var(--primary)' }} /> : <ArrowRight size={14} style={{ color: 'var(--ink-300)' }} />}
              </button>
            ))}
            <div className="tiny muted mt-8" style={{ paddingLeft: 8 }}>
              Mot de passe commun : <strong>{TEST_PASSWORD}</strong>
            </div>
          </div>}
          </>)}

          <div className="auth-signup-cta">
            <div className="grow">
              <strong>Votre établissement n'a pas encore d'espace ?</strong>
              <span>Créez-le en 3 minutes — 7 jours d'essai gratuit, sans carte bancaire.</span>
            </div>
            <Link to="/inscription" className="btn btn-secondary">
              Créer mon établissement <ArrowRight size={15} />
            </Link>
          </div>

          <p className="tiny muted" style={{ marginTop: 14, lineHeight: 1.6 }}>
            Vous cherchez un établissement pour votre enfant ?{' '}
            <Link className="link-inline" to="/ecoles">Voir les écoles et universités</Link> et déposez
            une demande d’inscription en ligne.
          </p>

          <p className="tiny muted" style={{ marginTop: 18, lineHeight: 1.6 }}>
            En vous connectant, vous acceptez les <Link className="link-inline" to="/conditions">conditions d'utilisation</Link> et la{' '}
            <Link className="link-inline" to="/confidentialite">politique de confidentialité</Link> de School Net Academy.
          </p>
        </div>
      </div>
    </div>
  );
}
