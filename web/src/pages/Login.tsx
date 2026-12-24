import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ArrowRight, Crown, Eye, EyeOff, Lock, Mail, ShieldCheck, Smartphone, Sparkles } from 'lucide-react';
import { useAuth } from '../lib/auth';
import { ApiError, get, post } from '../lib/api';
import { Logo } from '../components/logo';
import { Button, Field, Input } from '../components/ui';
import { Avatar } from '../components/ui';
import { useLanguage, translate } from '../lib/language';
import { PUBLIC_COPY } from '../lib/public-languages';
import { LanguageSelector } from '../components/language-selector';
import { StaticText } from '../components/static-text';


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
function homeFor(user?: { role?: string; platformRole?: string | null; tenant?: unknown; ministryId?: string | null } | null) {
  if (user?.role === 'student') return '/espace-etudiant';
  if (user?.ministryId) return '/ministere';
  if (user?.platformRole && !user.tenant) return '/plateforme';
  return '/app';
}

export function Login() {
  const { user, login, loginEmailCode, loginMfa } = useAuth();
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  // Adresse mémorisée : préremplie après une déconnexion ou une expiration de
  // session, pour éviter de tout ressaisir.
  const [email, setEmail] = useState(() => {
    try { return localStorage.getItem('sna.lastEmail') ?? ''; } catch { return ''; }
  });
  // Message explicite quand la session a expiré (jamais une déconnexion muette).
  const [expired] = useState(() => {
    try {
      const sessionExpired = sessionStorage.getItem('sna.sessionExpired') === '1';
      const navigationType = (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type;
      const expectedNavigation = sessionStorage.getItem('sna.preserveAuthOnNextNavigation') === '1';
      const closedTabNeedsLogin = localStorage.getItem('sna.requireCredentialsOnNextVisit') === '1'
        && !expectedNavigation
        && !(navigationType === 'reload' && sessionStorage.getItem('sna.authenticatedTab') === '1');
      if (sessionExpired) sessionStorage.removeItem('sna.sessionExpired');
      return sessionExpired || closedTabNeedsLogin;
    } catch { return false; }
  });
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // `COMPTE_INCONNU` : l'adresse n'a jamais créé d'espace → on propose la création
  // au lieu de laisser l'école tourner en boucle sur « identifiants incorrects ».
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [joinPendingMessage, setJoinPendingMessage] = useState<string | null>(null);
  const [pending, setPending] = useState<string | null>(null);
  /** TOTP pour la connexion; l'étape e-mail reste limitée à une inscription en cours. */
  const [verification, setVerification] = useState<{
    stage: 'email' | 'totp'; ticket: string; emailHint: string; recipientChanged?: boolean;
  } | null>(null);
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

  useEffect(() => {
    const stage = searchParams.get('verification');
    if (stage !== 'email' && stage !== 'totp') return;
    let active = true;
    setPending(stage === 'email' ? 'email-pending' : 'totp-pending');
    const pendingStep = stage === 'totp'
      ? get<{ ticket: string; emailHint: string; expiresAt?: string; recipientChanged?: boolean }>('/auth/mfa/pending')
      : get<{ ticket: string; emailHint: string; expiresAt?: string; recipientChanged?: boolean }>('/auth/email-code/pending');
    pendingStep
      .then((result) => {
        if (!active) return;
        setVerification({
          stage,
          ticket: result.ticket,
          emailHint: result.emailHint,
          recipientChanged: stage === 'email' ? result.recipientChanged : undefined,
        });
        setCode('');
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : 'Vérification impossible. Recommencez la connexion.');
      })
      .finally(() => { if (active) setPending(null); });
    return () => { active = false; };
  }, [searchParams]);

  async function submit(nextEmail: string, nextPassword: string, key: string) {
    setError(null);
    setErrorCode(null);
    setJoinPendingMessage(null);
    setPending(key);
    try {
      const outcome = await login(nextEmail, nextPassword);
      if ('pendingApproval' in outcome) {
        setJoinPendingMessage(outcome.message);
        return;
      }
      if (outcome.mfaRequired) {
        setVerification({ stage: outcome.stage, ticket: outcome.ticket, emailHint: outcome.emailHint });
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
    if (!verification) return;
    setError(null);
    setPending(verification.stage);
    try {
      if (verification.stage === 'email') {
        const outcome = await loginEmailCode(verification.ticket, code.trim());
        if ('pendingApproval' in outcome) {
          setVerification(null);
          setCode('');
          setJoinPendingMessage(outcome.message);
          return;
        }
        if (outcome.mfaRequired) {
          setVerification({ stage: outcome.stage, ticket: outcome.ticket, emailHint: outcome.emailHint });
          setCode('');
          return;
        }
        navigate(nextPath && !outcome.user.platformRole ? nextPath : homeFor(outcome.user), { replace: true });
        return;
      }
      const account = await loginMfa(verification.ticket, code.trim());
      navigate(nextPath && !account.platformRole ? nextPath : homeFor(account), { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Vérification impossible. Réessayez.');
    } finally {
      setPending(null);
    }
  }

  async function resendEmailCode() {
    if (!verification || verification.stage !== 'email') return;
    setError(null);
    setPending('resend');
    try {
      const result = await post<{ ticket: string; emailHint: string; expiresAt: string }>(
        '/auth/email-code/resend', { ticket: verification.ticket },
      );
      setVerification({ stage: 'email', ticket: result.ticket, emailHint: result.emailHint });
      setCode('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Impossible de renvoyer le code. Réessayez.');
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
        <div className="auth-story">
          <span className="auth-story-tag"><Sparkles size={14} /> {t('L’éducation, ensemble')}</span>
          <h1 dir={language === 'ar' ? 'rtl' : 'ltr'}>{t('Chaque parcours mérite de belles réussites')}<span>.</span></h1>
          <p className="lead" dir={language === 'ar' ? 'rtl' : 'ltr'}>{t('Un espace pour réunir les écoles, les élèves et les familles, à chaque étape de la scolarité.')}</p>
          <div className="auth-illustration" role="img" aria-label="Photographies d’élèves apprenant ensemble" data-sna-i18n-aria-label={"Photographies d’élèves apprenant ensemble"}>
            <img src="/images/login-photo-classe.webp" alt="" />
            <img className="auth-illustration-next" src="/images/login-photo-etude.webp" alt="" />
          </div>
          <div className="auth-story-footer"><span className="auth-story-dots" aria-hidden="true"><i /><i /></span><span>{t('Ensemble, faisons grandir l’avenir.')}</span></div>
        </div>
      </div>

      <div className="auth-form-side">
        <div className="auth-form">
          <div className="auth-language"><LanguageSelector /></div>
          {language !== 'fr' && <p className="auth-language-notice" lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>{PUBLIC_COPY[language].notice}</p>}
          <Link to="/" className="auth-back row gap-6 small muted">
            <ArrowLeft size={14} /> {t('Retour au site')}
          </Link>
          <div className="auth-form-eyebrow"><ShieldCheck size={14} /> {t('Espace personnel')}</div>
          <h2 lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>{verification
            ? verification.stage === 'email' ? t('Vérification de votre adresse e-mail') : t('Vérification en deux étapes')
            : t('Connexion à votre espace')}</h2>
          <p className="sub">
            {verification?.stage === 'email'
              ? verification.recipientChanged
                ? <>{<StaticText source={"L’adresse de livraison a changé. Le code précédent n’est plus valable. Renvoyez-en un à "} />}<strong>{verification.emailHint}</strong>.</>
                : <>{<StaticText source={"Nous avons demandé l’envoi d’un code à "} />}<strong>{verification.emailHint}</strong>{<StaticText source={". Vérifiez aussi les courriers indésirables. Si le code n’arrive pas, demandez un renvoi."} />}</>
              : verification?.stage === 'totp'
                ? <>{<StaticText source={"Saisissez le code à 6 chiffres de votre application d'authentification pour "} />}<strong>{verification.emailHint}</strong>.</>
                : t('Heureux de vous retrouver ! Connectez-vous pour continuer.')}
          </p>

          {verification && (
            <form
              className="stack gap-16 mt-16"
              onSubmit={(event) => { event.preventDefault(); submitCode(); }}
            >
              {error && (
                <div className="form-alert" role="alert">
                  {error}
                </div>
              )}
              <Field label={verification.stage === 'email' ? t('Code reçu par e-mail') : t('Code de vérification')} htmlFor="otp">
                <div className="input-with-icon">
                  {verification.stage === 'email' ? <Mail size={15} /> : <Smartphone size={15} />}
                  <Input
                    id="otp"
                    inputMode={verification.stage === 'email' ? 'numeric' : 'text'}
                    autoComplete="one-time-code"
                    autoFocus
                    placeholder={verification.stage === 'email' ? '123456' : '123 456'}
                    value={code}
                    onChange={(event) => setCode(verification.stage === 'email'
                      ? event.target.value.replace(/\D/g, '').slice(0, 6) : event.target.value)}
                    maxLength={verification.stage === 'email' ? 6 : 14}
                    required
                  />
                </div>
              </Field>
              <Button type="submit" variant="primary" size="lg" block
                loading={pending === verification.stage}
                disabled={code.trim().length < 6 || pending !== null || (verification.stage === 'email' && verification.recipientChanged)}>
                {verification.stage === 'email' ? t('Vérifier le code') : t('Valider')} <ArrowRight size={16} />
              </Button>
              {verification.stage === 'email' && (
                <button type="button" className="link-btn" onClick={resendEmailCode} disabled={pending !== null}>
                  {pending === 'resend' ? t('Envoi en cours…') : t('Renvoyer le code par e-mail')}
                </button>
              )}
              <button
                type="button"
                className="link-btn"
                onClick={() => {
                  setVerification(null); setCode(''); setError(null);
                  navigate(`/connexion${nextPath ? `?next=${encodeURIComponent(nextPath)}` : ''}`, { replace: true });
                }}
                disabled={pending !== null}
              >
                {t('Revenir à la connexion')}
              </button>
              {verification.stage === 'totp' && (
                <p className="tiny muted" style={{ lineHeight: 1.6 }}>{<StaticText source={"Vous avez perdu votre téléphone ? Utilisez l'un de vos "} />}<strong>{<StaticText source={"codes de secours"} />}</strong>{<StaticText source={" à la place du code à 6 chiffres. Chaque code ne sert qu'une fois."} />}</p>
              )}
            </form>
          )}

          {!verification && (<>
          {expired && (
            <div className="form-alert" role="status" style={{ marginBottom: 14 }}>
              <ShieldCheck size={14} /> {t('Votre session a expiré et vous avez été déconnecté pour votre sécurité.')}{' '}
              {t('Votre compte, vos données et vos réglages sont conservés : reconnectez-vous pour reprendre.')}
            </div>
          )}
          {joinPendingMessage && (
            <div className="callout info" role="status" style={{ marginBottom: 14 }}>
              <ShieldCheck size={17} />
              <div className="grow">
                <strong>{t('Demande transmise à la direction')}</strong>
                <p className="small">{t(joinPendingMessage)}</p>
                <Link className="link-inline" to="/rejoindre">{t('Revenir au formulaire de rattachement')}</Link>
              </div>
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
              <div className="form-alert" role="alert">
                {error}
                {errorCode === 'COMPTE_INCONNU' && (
                  <div style={{ marginTop: 10 }}>
                    <Link to="/inscription" className="btn btn-primary btn-sm" style={{ display: 'inline-flex' }}>
                      {t('Créer mon établissement')} <ArrowRight size={14} />
                    </Link>
                  </div>
                )}
              </div>
            )}
            <Field label={t('Adresse e-mail ou identifiant élève')} htmlFor="email">
              <div className="input-with-icon">
                <Mail size={15} />
                <Input
                  id="email"
                  type="text"
                  autoComplete="username"
                  placeholder="prenom.nom@schoolnet.academy ou ELEVE-SNA-2026-001"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                />
              </div>
            </Field>
            <p className="tiny muted">{t('Pour un élève, utilisez l’identifiant fourni par le parent. En cas d’oubli du mot de passe, demandez au parent de le renouveler.')}</p>
            <Field label={t('Mot de passe')} htmlFor="password">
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
                  style={{ paddingRight: 48 }}
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((value) => !value)}
                  aria-label={t(showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe')}
                  className="auth-password-toggle"
                >
                  {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </Field>
            <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
              <Link to="/mot-de-passe-oublie" className="link-btn">{t('Mot de passe oublié ?')}</Link>
            </div>
            <Button type="submit" variant="primary" size="lg" block loading={pending === 'form'}>
              {t('Se connecter')} <ArrowRight size={16} />
            </Button>
          </form>

          {SHOW_DEMO_ACCOUNTS && <div className="demo-box">
            <div className="row gap-6">
              <ShieldCheck size={13} style={{ color: 'var(--primary)' }} />
              <span className="title">{<StaticText source={"Comptes de test (développement)"} />}</span>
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
            <div className="tiny muted mt-8" style={{ paddingLeft: 8 }}>{<StaticText source={"Mot de passe commun : "} />}<strong>{TEST_PASSWORD}</strong>
            </div>
          </div>}
          </>)}

          <div className="auth-signup-cta">
            <div className="grow">
              <strong>{t("Votre établissement n'a pas encore d'espace ?")}</strong>
              <span>{t('Créez-le en 3 minutes — 7 jours d’essai gratuit, sans carte bancaire.')}</span>
            </div>
            <Link to="/inscription" className="btn btn-secondary">
              {t('Créer mon établissement')} <ArrowRight size={15} />
            </Link>
          </div>

          <p className="tiny muted" style={{ marginTop: 14, lineHeight: 1.6 }}>
            {t('Parent, enseignant ou membre du personnel ?')}{' '}
            <Link className="link-inline" to="/rejoindre">{t('Créer un accès pour rejoindre mon établissement')}</Link>
          </p>
          <p className="tiny muted" style={{ marginTop: 14, lineHeight: 1.6 }}>
            {t('Vous cherchez un établissement pour votre enfant ?')}{' '}
            <Link className="link-inline" to="/ecoles">{t('Voir les écoles et universités')}</Link>{<StaticText source={" et déposez une demande d’inscription en ligne."} />}</p>

          <p className="tiny muted" style={{ marginTop: 18, lineHeight: 1.6 }}>{<StaticText source={"En vous connectant, vous acceptez les "} />}<Link className="link-inline" to="/conditions">{<StaticText source={"conditions d'utilisation"} />}</Link>{<StaticText source={" et la"} />}{' '}
            <Link className="link-inline" to="/confidentialite">{<StaticText source={"politique de confidentialité"} />}</Link>{<StaticText source={" de School Net Academy."} />}</p>
        </div>
      </div>
    </div>
  );
}
