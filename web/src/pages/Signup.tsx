import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useLanguage, translate } from '../lib/language';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, Eye, EyeOff, Globe2,
  GraduationCap, Mail, Search, School, ShieldCheck, Sparkles, Wallet,
} from 'lucide-react';
import { useAuth } from '../lib/auth';
import { ApiError, get, post } from '../lib/api';
import { Logo } from '../components/logo';
import { MonerailsCoverage } from '../components/monerails-coverage';
import { Button, Field, Input } from '../components/ui';
import { useToast } from '../components/toast';
import { COUNTRIES, countryByCode, convertFromFcfa, formatCurrency } from '../lib/countries';
import type { CatalogResponse, Plan, User } from '../lib/types';

const STEPS = ['Établissement', 'Pays & devise', 'Offre', 'Votre compte'];

export function Signup() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const { user, setUser } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { success, info } = useToast();

  const [step, setStep] = useState(0);
  const [schoolName, setSchoolName] = useState('');
  const [kind, setKind] = useState<'ecole' | 'universite' | 'mixte'>('ecole');
  const [countryCode, setCountryCode] = useState('CG');
  const [search, setSearch] = useState('');
  const [planId, setPlanId] = useState(() => searchParams.get('plan') ?? 'pro');
  const [adminName, setAdminName] = useState('');
  const [email, setEmail] = useState(() => (searchParams.get('email') ?? '').slice(0, 160));
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [newsletter, setNewsletter] = useState(true);
  /*
   * « Payer maintenant » : le client choisit son offre et règle immédiatement
   * (Mobile Money ou carte, tous les pays couverts par Monerails). L'abonnement
   * s'active tout seul dès la confirmation du paiement ; sans paiement, l'essai
   * gratuit de 7 jours démarre normalement.
   */
  // Un lien « Payer et activer » arrive avec ?plan=pro&pay=1 : l'offre et le
  // paiement immédiat sont déjà choisis, le visiteur n'a plus qu'à saisir ses
  // informations.
  const [payNow, setPayNow] = useState(() => searchParams.get('pay') === '1');
  const [accepted, setAccepted] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [googleProfile, setGoogleProfile] = useState<{ email: string; name: string } | null>(null);
  const [googleLoading, setGoogleLoading] = useState(searchParams.get('social') === 'google');

  const country = countryByCode(countryCode);

  useEffect(() => {
    if (searchParams.get('social') !== 'google') return;
    get<{ profile: { email: string; name: string } | null }>('/auth/google-signup')
      .then(({ profile }) => {
        if (profile) { setGoogleProfile(profile); setEmail(profile.email); setAdminName(profile.name); }
        else setError('La vérification Google a expiré. Recommencez avec Google ou utilisez un mot de passe.');
      })
      .catch(() => setError('Vérification Google indisponible. Réessayez.'))
      .finally(() => setGoogleLoading(false));
  }, [searchParams]);

  async function startGoogle() {
    setError(null);
    try {
      const result = await post<{ url: string }>('/auth/oauth/google', {});
      window.location.assign(result.url);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Connexion Google indisponible.');
    }
  }

  useEffect(() => {
    if (user && !pending) navigate('/app', { replace: true });
  }, [user, pending, navigate]);

  useEffect(() => {
    get<CatalogResponse>(`/platform/catalog?currency=${encodeURIComponent(country.currency)}`)
      .then(setCatalog)
      .catch(() => setCatalog(null));
  }, [country.currency]);

  const filtered = useMemo(() => {
    const term = search.trim().toLowerCase();
    if (!term) return COUNTRIES;
    return COUNTRIES.filter((c) => c.name.toLowerCase().includes(term) || c.code.toLowerCase().includes(term));
  }, [search]);

  const plans: Plan[] = catalog?.plans ?? [];
  const selectedPlan = plans.find((plan) => plan.id === planId) ?? null;

  const canNext = step === 0
    ? schoolName.trim().length >= 3
    : step === 2
      ? Boolean(selectedPlan)
      : true;

  async function submit() {
    setError(null);
    if (googleLoading) return;
    if (password.length < 8) {
      setError('Le mot de passe doit contenir au moins 8 caractères.');
      setStep(3);
      return;
    }
    if (!accepted) {
      setError("Merci d'accepter les conditions d'utilisation et la politique de confidentialité.");
      setStep(3);
      return;
    }
    setPending(true);
    try {
      const data = await post<{
        user: User; emailDelivered?: boolean;
        checkoutUrl?: string | null; checkoutReference?: string | null; checkoutError?: string | null;
      }>('/platform/signup', {
        schoolName: schoolName.trim(),
        kind,
        country: country.name,
        countryCode: country.code,
        currency: country.currency,
        adminName: adminName.trim(),
        email: email.trim().toLowerCase(),
        password,
        googleSignup: Boolean(googleProfile),
        accepted,
        phone: phone.trim() || null,
        plan: planId,
        newsletter,
        payNow,
      });
      setUser(data.user);
      if (payNow && data.checkoutUrl) {
        // Navigation complète : la page de paiement Monerails prend le relais.
        window.location.assign(data.checkoutUrl);
        return;
      }
      if (payNow && data.checkoutError) {
        info('Paiement en ligne indisponible', `${data.checkoutError} Votre essai gratuit de 7 jours démarre quand même.`);
      }
      success(`Bienvenue ${adminName.split(' ')[0]} ! Votre essai gratuit de 7 jours démarre maintenant.`);
      // L'espace est créé dans tous les cas ; si l'e-mail de bienvenue n'a pas pu
      // partir, on le dit clairement plutôt que de laisser l'utilisateur attendre.
      if (data.emailDelivered === false) {
        info(
          'Espace créé — e-mail de bienvenue non envoyé',
          `Retrouvez votre établissement avec ${email.trim().toLowerCase()}. Notez votre mot de passe : la connexion reste possible même sans e-mail.`,
        );
      }
      navigate('/app', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Création impossible. Réessayez dans un instant.');
    } finally {
      setPending(false);
    }
  }

  const priceLabel = (plan: Plan) => formatCurrency(
    plan.localPrice ?? convertFromFcfa(plan.priceFcfa, country.currency, catalog?.rates),
    plan.localCurrency ?? country.currency,
  );

  return (
    <div className="signup">
      <aside className="signup-art">
        <Link to="/" className="row gap-10" style={{ marginBottom: 28 }}>
          <Logo />
        </Link>
        <h1>Ouvrez l'espace numérique de votre établissement en 3 minutes.</h1>
        <p className="lead">
          Écoles, collèges et universités : scolarité, paiements, présences, cartes à QR code,
          SMS aux parents et assistant IA. Essai gratuit de 7 jours, sans engagement.
        </p>
        <ul className="signup-points">
          <li><CheckCircle2 size={16} /> 7 jours d'essai gratuit, puis abonnement au mois</li>
          <li><CheckCircle2 size={16} /> Devise et prix adaptés à votre pays</li>
          <li><CheckCircle2 size={16} /> Paiement Mobile Money, carte bancaire ou virement</li>
          <li><CheckCircle2 size={16} /> Espace vierge et guidé : classe, équipe, élèves, frais</li>
          <li><CheckCircle2 size={16} /> Vos données restent cloisonnées à votre établissement</li>
        </ul>
        <div className="signup-badge">
          <div className="row gap-8"><Sparkles size={15} /> Espace <strong>prêt en 3 minutes</strong>, sans carte bancaire</div>
          <span>Brazzaville · Kinshasa · Abidjan · Dakar · Libreville</span>
        </div>
        <div className="signup-orbs" aria-hidden>
          <span /><span /><span />
        </div>
      </aside>

      <main className="signup-main">
        <div className="signup-card">
          <div className="row gap-8" style={{ marginBottom: 6 }}>
            <span className="pill-soft"><Globe2 size={13} /> {country.name}</span>
            <span className="pill-soft"><Wallet size={13} /> {country.currency}</span>
          </div>
          <h2>{__snaT("Créer mon établissement")}</h2>
          <p className="sub">Étape {step + 1} sur {STEPS.length} — {t(STEPS[step])}</p>
          {googleLoading ? <p className="small muted" role="status">Vérification du compte Google…</p> : googleProfile ? (
            <p className="pill-soft" role="status">Google vérifié : {googleProfile.email}</p>
          ) : (
            <button type="button" className="social-btn" style={{ width: '100%', marginTop: 16 }} onClick={startGoogle}>
              <span className="social-icon google">G</span> Créer avec Google
            </button>
          )}

          <div className="stepper">
            {STEPS.map((label, index) => (
              <button
                key={label}
                type="button"
                className={index === step ? 'active' : index < step ? 'done' : ''}
                onClick={() => index <= step && setStep(index)}
              >
                <span className="num">{index < step ? <Check size={12} /> : index + 1}</span>
                <span className="hide-sm">{t(label)}</span>
              </button>
            ))}
          </div>

          {step === 0 && (
            <div className="stack gap-16">
              <Field label="Nom de l'établissement" hint="Tel qu'il apparaîtra sur les bulletins et reçus.">
                <Input
                  autoFocus
                  value={schoolName}
                  onChange={(event) => setSchoolName(event.target.value)}
                  placeholder="Ex. Complexe scolaire La Grâce"
                />
              </Field>
              <div className="field">
                <span className="label">Type d'établissement</span>
                <div className="kind-grid">
                  {[
                    { id: 'ecole', label: 'École / collège / lycée', icon: School },
                    { id: 'universite', label: 'Université / institut', icon: GraduationCap },
                    { id: 'mixte', label: 'Les deux (groupe scolaire)', icon: Globe2 },
                  ].map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      className={`kind-card${kind === option.id ? ' active' : ''}`}
                      onClick={() => setKind(option.id as typeof kind)}
                    >
                      <option.icon size={18} />
                      <span>{option.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}

          {step === 1 && (
            <div className="stack gap-14">
              <div className="field">
                <span className="label">Pays de l'établissement</span>
                <div className="search" style={{ minWidth: 0 }}>
                  <Search size={15} />
                  <Input
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder="Rechercher un pays…"
                  />
                </div>
                <div className="country-list" role="listbox" aria-label={t("Pays")}>
                  {filtered.map((item) => (
                    <button
                      key={item.code}
                      type="button"
                      role="option"
                      aria-selected={item.code === countryCode}
                      className={`country-option${item.code === countryCode ? ' active' : ''}`}
                      onClick={() => setCountryCode(item.code)}
                    >
                      <span className="flag">{item.code}</span>
                      <span className="grow truncate">{item.name}</span>
                      <span className="tiny muted">{item.currency}</span>
                    </button>
                  ))}
                  {!filtered.length && <p className="small muted" style={{ padding: 12 }}>Aucun pays ne correspond.</p>}
                </div>
              </div>
              <div className="currency-note">
                <div>
                  <strong>Devise détectée : {country.currency}</strong>
                  <p className="small muted">
                    Les prix des abonnements et les montants de l'application s'afficheront en {country.currency}.
                    Indécis du pays ? Aucun souci, vous pourrez le modifier ensuite.
                  </p>
                </div>
                <span className="currency-chip">{country.currency}</span>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="stack gap-12">
              {plans.map((plan) => {
                const active = plan.id === planId;
                return (
                  <button
                    key={plan.id}
                    type="button"
                    className={`plan-card${active ? ' active' : ''}${plan.popular ? ' popular' : ''}`}
                    onClick={() => setPlanId(plan.id)}
                  >
                    <div className="row gap-10" style={{ alignItems: 'flex-start' }}>
                      <div className="grow">
                        <div className="row gap-8">
                          <strong>{plan.name}</strong>
                          {plan.popular && <span className="badge badge-primary">Populaire</span>}
                        </div>
                        <p className="small muted">{plan.tagline}</p>
                      </div>
                      <div className="right">
                        <div className="plan-price">{priceLabel(plan)}</div>
                        <div className="tiny muted">/ {plan.period}</div>
                      </div>
                    </div>
                    <p className="tiny muted" style={{ marginTop: 6 }}>
                      {plan.priceFcfa.toLocaleString('fr-FR')} FCFA · {plan.seats >= 999 ? 'utilisateurs illimités' : `${plan.seats} comptes`}
                    </p>
                  </button>
                );
              })}
              {payNow && <MonerailsCoverage schoolCountry={countryCode} />}
              <div className="stack gap-8">
                <button
                  type="button"
                  className={`plan-card${payNow ? ' active' : ''}`}
                  onClick={() => setPayNow(true)}
                >
                  <div className="row gap-10" style={{ alignItems: 'center' }}>
                    <Wallet size={18} />
                    <div className="grow">
                      <strong>Payer maintenant et activer immédiatement</strong>
                      <p className="tiny muted">
                        Mobile Money ou carte bancaire selon disponibilité du prestataire et du pays. Vous êtes redirigé vers la page de paiement sécurisée Monerails ;
                        l'abonnement s'active dès la confirmation, sans attendre.
                      </p>
                    </div>
                    <span className="badge badge-primary">Recommandé</span>
                  </div>
                </button>
                <button
                  type="button"
                  className={`plan-card${payNow ? '' : ' active'}`}
                  onClick={() => setPayNow(false)}
                >
                  <div className="row gap-10" style={{ alignItems: 'center' }}>
                    <Sparkles size={18} />
                    <div className="grow">
                      <strong>Essayer 7 jours gratuitement</strong>
                      <p className="tiny muted">
                        Aucun prélèvement aujourd'hui. Vous activerez l'abonnement à la fin de l'essai,
                        depuis votre espace ou par Mobile Money.
                      </p>
                    </div>
                  </div>
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="stack gap-14">
              <Field label="Votre nom complet">
                <Input autoFocus value={adminName} onChange={(event) => setAdminName(event.target.value)} placeholder="Ex. Chancelle Mabiala" />
              </Field>
              <Field label={t("Adresse e-mail")} hint={googleProfile ? 'Adresse vérifiée par Google.' : 'Elle servira d’identifiant de connexion ; une adresse Gmail convient.'}>
                <Input type="email" value={email} readOnly={Boolean(googleProfile)} onChange={(event) => setEmail(event.target.value)} placeholder="direction@mon-ecole.cg" />
              </Field>
              <div className="form-grid">
                <Field label="Téléphone (Mobile Money)">
                  <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder={`${country.dial} 06 000 00 00`} />
                </Field>
                <Field label={googleProfile ? "Mot de passe de secours" : "Mot de passe"} hint={googleProfile ? "8 caractères minimum. Il permet aussi la connexion si Google est indisponible ou si la double authentification est activée." : "8 caractères minimum."}>
                  <div className="input-with-icon plain">
                    <Input
                      type={showPassword ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={password}
                      onChange={(event) => setPassword(event.target.value)}
                      placeholder="••••••••"
                      style={{ paddingRight: 40 }}
                    />
                    <button
                      type="button"
                      className="input-reveal"
                      onClick={() => setShowPassword((value) => !value)}
                      aria-label={showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                  {password.length > 0 && (
                    <div className={`pwd-meter ${password.length >= 12 ? 'strong' : password.length >= 8 ? 'ok' : 'weak'}`}>
                      <span /><span /><span />
                    </div>
                  )}
                </Field>
              </div>
              <label className="checkbox">
                <input type="checkbox" checked={newsletter} onChange={(event) => setNewsletter(event.target.checked)} />
                <span>Recevoir la newsletter (nouveautés, guides, offres) — 1 e-mail par mois.</span>
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} />
                <span>
                  J'accepte les <Link className="link-inline" to="/conditions" target="_blank" onClick={(event) => event.stopPropagation()}>{__snaT("conditions d'utilisation")}</Link> et
                  la <Link className="link-inline" to="/confidentialite" target="_blank" onClick={(event) => event.stopPropagation()}>{__snaT("politique de confidentialité")}</Link>.
                </span>
              </label>
            </div>
          )}

          {error && (
            <p className="form-alert" style={{ marginTop: 14 }}>
              <AlertTriangle size={15} /> <span>{error}</span>
            </p>
          )}

          <div className="row gap-10" style={{ marginTop: 22 }}>
            {step > 0 && (
              <Button variant="ghost" icon={ArrowLeft} onClick={() => setStep((value) => value - 1)}>
                Retour
              </Button>
            )}
            <div className="grow" />
            {step < 3 ? (
              <Button variant="primary" icon={ArrowRight} disabled={!canNext} onClick={() => setStep((value) => value + 1)}>
                Continuer
              </Button>
            ) : (
              <Button variant="primary" icon={payNow ? Wallet : ShieldCheck} loading={pending} disabled={!accepted || googleLoading} onClick={submit}>
                {payNow ? 'Payer et activer mon espace' : 'Démarrer mon essai gratuit'}
              </Button>
            )}
          </div>

          <div className="auth-divider">déjà inscrit ?</div>
          <Link className="btn btn-secondary btn-block" to="/connexion">
            <Mail size={15} /> Se connecter à mon espace
          </Link>
        </div>
      </main>
    </div>
  );
}

export default Signup;
