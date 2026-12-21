import { useLanguage, translate } from '../lib/language';
import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  AlertTriangle, ArrowLeft, ArrowRight, Check, CheckCircle2, Eye, EyeOff, Globe2,
  GraduationCap, Mail, Search, School, ShieldCheck, Sparkles, Wallet,
} from 'lucide-react';
import { beginExternalAuthentication, preserveAuthForNextNavigation, useAuth } from '../lib/auth';
import { ApiError, get, post } from '../lib/api';
import { Logo } from '../components/logo';
import { LanguageSelector } from '../components/language-selector';
import { PUBLIC_COPY } from '../lib/public-languages';
import { contactHref, mergeContent, useSiteContent } from '../lib/content';
import { MonerailsCoverage } from '../components/monerails-coverage';
import { Button, Field, Input, Select } from '../components/ui';
import { useToast } from '../components/toast';
import { COUNTRIES, countryByCode, convertFromFcfa, formatCurrency } from '../lib/countries';
import type { CatalogResponse, Plan, User } from '../lib/types';
import {
  INSTITUTION_TYPE_OPTIONS, isHigherEducationInstitutionType, type InstitutionType,
} from '../lib/institution-types';
import { StaticText } from '../components/static-text';


const STEPS = ['Établissement', 'Pays & devise', 'Offre', 'Votre compte'];

export function Signup() {
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const { user, setUser, loginEmailCode } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const { success, info } = useToast();
  const siteContent = useSiteContent();
  const publicContact = mergeContent(siteContent.data).contact;
  const supportHref = contactHref(publicContact, 'Ouverture de compte universitaire — School Net Academy');

  const [step, setStep] = useState(0);
  const [schoolName, setSchoolName] = useState('');
  const [kind, setKind] = useState<'ecole' | 'universite' | 'mixte'>('ecole');
  const [institutionType, setInstitutionType] = useState<InstitutionType>('ecole');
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
  const [emailVerification, setEmailVerification] = useState<{
    ticket: string; emailHint: string; checkoutUrl?: string | null; checkoutError?: string | null;
    contactRequired?: boolean; emailDelivered?: boolean;
  } | null>(null);
  const [emailCode, setEmailCode] = useState('');
  const [googleProfile, setGoogleProfile] = useState<{ email: string; name: string } | null>(null);
  const [googleLoading, setGoogleLoading] = useState(searchParams.get('social') === 'google');

  const country = countryByCode(countryCode);
  const countryNames = useMemo(() => {
    try { return new Intl.DisplayNames([language], { type: 'region' }); }
    catch { return null; }
  }, [language]);
  const countryLabel = (item: { code: string; name: string }) => {
    const translated = countryNames?.of(item.code);
    return translated && translated !== item.code ? translated : item.name;
  };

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
      beginExternalAuthentication();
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
    return COUNTRIES.filter((c) => c.name.toLowerCase().includes(term) || countryLabel(c).toLowerCase().includes(term) || c.code.toLowerCase().includes(term));
  }, [search, countryNames]);

  const plans: Plan[] = (catalog?.plans ?? []).filter((plan) =>
    ['essentiel', 'pro'].includes(plan.id) && !plan.manualOnly);
  const selectedPlan = plans.find((plan) => plan.id === planId) ?? null;
  const higherEducationSignup = kind === 'universite' || isHigherEducationInstitutionType(institutionType);

  useEffect(() => {
    if (!catalog) return;
    if (selectedPlan) return;
    const preferred = plans.find((plan) => plan.popular) ?? plans[0];
    if (preferred) setPlanId(preferred.id);
    // Ne jamais transformer un lien de paiement Université (ou inconnu) en
    // paiement automatique Essentiel/Pro après filtrage du catalogue public.
    if (searchParams.get('pay') === '1') setPayNow(false);
  }, [catalog, plans, searchParams, selectedPlan]);

  const canNext = step === 0
    ? schoolName.trim().length >= 3 && !higherEducationSignup
    : step === 2
      ? Boolean(selectedPlan)
      : true;

  async function submit() {
    setError(null);
    if (googleLoading) return;
    if (higherEducationSignup) {
      setError(t('Les établissements d’enseignement supérieur (universités, instituts et centres de formation) sont ouverts par le support. Contactez notre équipe pour démarrer la procédure.'));
      setStep(0);
      return;
    }
    if (password.length < 8) {
      setError(t('Le mot de passe doit contenir au moins 8 caractères.'));
      setStep(3);
      return;
    }
    if (!accepted) {
      setError(t("Merci d'accepter les conditions d'utilisation et la politique de confidentialité."));
      setStep(3);
      return;
    }
    setPending(true);
    try {
      const data = await post<{
        user?: User; emailCodeRequired?: boolean; ticket?: string; emailHint?: string;
        emailDelivered?: boolean; checkoutUrl?: string | null; checkoutReference?: string | null;
        checkoutError?: string | null; contactRequired?: boolean;
      }>('/platform/signup', {
        schoolName: schoolName.trim(),
        kind,
        institutionType,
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
      if (data.emailCodeRequired && data.ticket) {
        setEmailVerification({
          ticket: data.ticket, emailHint: data.emailHint ?? email.trim().toLowerCase(),
          checkoutUrl: data.checkoutUrl, checkoutError: data.checkoutError,
          contactRequired: data.contactRequired, emailDelivered: data.emailDelivered,
        });
        setEmailCode('');
        setPassword('');
        return;
      }
      if (!data.user) throw new Error('Réponse d’inscription inattendue.');
      setUser(data.user);
      if (payNow && data.checkoutUrl) {
        // Navigation complète : la page de paiement Monerails prend le relais.
        preserveAuthForNextNavigation();
        window.location.assign(data.checkoutUrl);
        return;
      }
      if (data.contactRequired) {
        info('Offre Université — activation manuelle', 'Votre établissement est créé en essai. Contactez notre service pour convenir de l’offre et faire enregistrer l’abonnement par notre équipe.');
      } else if (payNow && data.checkoutError) {
        info('Paiement en ligne indisponible', `${data.checkoutError} Votre essai gratuit de 7 jours démarre quand même.`);
      }
      success(`Bienvenue ${adminName.split(' ')[0]} ! Votre essai gratuit de 7 jours démarre maintenant.`);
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

  async function confirmSignupEmailCode() {
    if (!emailVerification) return;
    setPending(true);
    setError(null);
    try {
      const outcome = await loginEmailCode(emailVerification.ticket, emailCode.trim());
      if (outcome.mfaRequired) {
        navigate(`/connexion?verification=email`, { replace: true });
        return;
      }
      if (payNow && emailVerification.checkoutUrl) {
        preserveAuthForNextNavigation();
        window.location.assign(emailVerification.checkoutUrl);
        return;
      }
      if (emailVerification.checkoutError && payNow) {
        info('Paiement en ligne indisponible', `${emailVerification.checkoutError} Votre essai gratuit de 7 jours démarre quand même.`);
      }
      if (emailVerification.emailDelivered === false) {
        info('E-mail de bienvenue indisponible', 'Votre adresse a été confirmée et votre session est ouverte. Les informations de l’établissement sont accessibles dans votre espace.');
      }
      success(`Bienvenue ${adminName.split(' ')[0]} ! Votre adresse e-mail est confirmée.`);
      navigate('/app', { replace: true });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Code invalide ou expiré. Réessayez.');
    } finally {
      setPending(false);
    }
  }

  async function resendSignupEmailCode() {
    if (!emailVerification) return;
    setPending(true);
    setError(null);
    try {
      const result = await post<{ ticket: string; emailHint: string }>('/auth/email-code/resend', {
        ticket: emailVerification.ticket,
      });
      setEmailVerification((current) => current ? { ...current, ticket: result.ticket, emailHint: result.emailHint } : current);
      setEmailCode('');
      info('Code renvoyé', `Un nouveau code a été envoyé à ${result.emailHint}.`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Impossible de renvoyer le code. Réessayez.');
    } finally {
      setPending(false);
    }
  }

  const priceLabel = (plan: Plan) => formatCurrency(
    plan.localPrice ?? convertFromFcfa(plan.priceFcfa ?? 0, country.currency, catalog?.rates),
    plan.localCurrency ?? country.currency,
  );

  return (
    <div className="signup">
      <aside className="signup-art">
        <Link to="/" className="row gap-10" style={{ marginBottom: 28 }}>
          <Logo />
        </Link>
        <h1>{t("Ouvrez l'espace numérique de votre établissement en 3 minutes.")}</h1>
        <p className="lead">
          {t("Écoles, collèges et universités : scolarité, paiements, présences, cartes à QR code, SMS aux parents et assistant IA. Essai gratuit de 7 jours, sans engagement.")}
        </p>
        <ul className="signup-points">
          <li><CheckCircle2 size={16} /> {t("7 jours d'essai gratuit, puis abonnement au mois")}</li>
          <li><CheckCircle2 size={16} /> {t('Devise et prix adaptés à votre pays')}</li>
          <li><CheckCircle2 size={16} /> {t('Paiement Mobile Money, carte bancaire ou virement')}</li>
          <li><CheckCircle2 size={16} /> {t('Espace vierge et guidé : classe, équipe, élèves, frais')}</li>
          <li><CheckCircle2 size={16} /> {t('Vos données restent cloisonnées à votre établissement')}</li>
        </ul>
        <div className="signup-badge">
          <div className="row gap-8"><Sparkles size={15} /> {t("Espace prêt en 3 minutes, sans carte bancaire")}</div>
        </div>
        <div className="signup-orbs" aria-hidden>
          <span /><span /><span />
        </div>
      </aside>

      <main className="signup-main" dir={language === 'ar' ? 'rtl' : 'ltr'}>
        <div className="signup-card">
          <LanguageSelector />
          {language !== 'fr' && <p className="app-language-notice" role="status" lang={language} dir={language === 'ar' ? 'rtl' : 'ltr'}>{PUBLIC_COPY[language].notice}</p>}
          <div className="row gap-8" style={{ marginBottom: 6 }}>
            <span className="pill-soft"><Globe2 size={13} /> {countryLabel(country)}</span>
            <span className="pill-soft"><Wallet size={13} /> {country.currency}</span>
          </div>
          <h2>{t("Créer mon établissement")}</h2>
          <p className="sub">{emailVerification
            ? t('Vérifiez l’adresse e-mail pour ouvrir votre session.')
            : <>{t("Étape")} {step + 1} {t("sur")} {STEPS.length} — {t(STEPS[step])}</>}</p>
          {emailVerification ? (
            <div className="stack gap-16 mt-16">
              <div className="callout info">
                <Mail size={17} />
                <div className="grow">
                  <strong>{t('Un code de sécurité a été envoyé')}</strong>
                  <p className="small">{t('Saisissez le code reçu à')} <strong>{emailVerification.emailHint}</strong> {t('pour confirmer votre adresse et ouvrir votre session.')}</p>
                </div>
              </div>
              <form className="stack gap-14" onSubmit={(event) => { event.preventDefault(); confirmSignupEmailCode(); }}>
                <Field htmlFor="signup-email-code" label={t('Code reçu par e-mail')}>
                  <Input
                    id="signup-email-code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    placeholder="123456"
                    value={emailCode}
                    onChange={(event) => setEmailCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                    maxLength={6}
                    required
                  />
                </Field>
                {error && <p className="form-alert" role="alert"><AlertTriangle size={15} /> <span>{error}</span></p>}
                <Button type="submit" variant="primary" block loading={pending} disabled={emailCode.length !== 6 || pending}>
                  {t('Confirmer l’adresse e-mail')} <ArrowRight size={16} />
                </Button>
              </form>
              <div className="row gap-10 wrap">
                <Button variant="ghost" loading={pending} disabled={pending} onClick={resendSignupEmailCode}>
                  {t('Renvoyer le code')}
                </Button>
                <Link className="link-btn" to="/connexion?verification=email">
                  {t('Continuer la vérification depuis la connexion')}
                </Link>
              </div>
            </div>
          ) : <>
          {googleLoading ? <p className="small muted" role="status">{t("Vérification du compte Google…")}</p> : googleProfile ? (
            <p className="pill-soft" role="status">{t("Google vérifié")} : {googleProfile.email}</p>
          ) : (
            <button type="button" className="social-btn" style={{ width: '100%', marginTop: 16 }} onClick={startGoogle}>
              <Globe2 size={15} aria-hidden="true" /> {t("Créer avec Google")}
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
              <Field htmlFor="signup-school" label={t("Nom de l'établissement")} hint={t("Tel qu'il apparaîtra sur les bulletins et reçus.")}>
                <Input
                  id="signup-school"
                  autoFocus
                  value={schoolName}
                  onChange={(event) => setSchoolName(event.target.value)}
                  placeholder="Ex. Complexe scolaire La Grâce"
                />
              </Field>
              <Field
                htmlFor="signup-institution-type"
                label={t("Type précis d’établissement")}
                hint={t("Catégorie descriptive affichée dans l’annuaire public.")}
              >
                <Select
                  id="signup-institution-type"
                  value={institutionType}
                  onChange={(event) => setInstitutionType(event.target.value as InstitutionType)}
                >
                  {INSTITUTION_TYPE_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>{t(option.label)}</option>
                  ))}
                </Select>
              </Field>
              <div className="field">
                <span className="label">{t("Périmètre pédagogique")}</span>
                <p className="small muted">{t("Configuration technique des modules scolaires ou universitaires.")}</p>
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
                      <span>{t(option.label)}</span>
                    </button>
                  ))}
                </div>
              </div>
              {higherEducationSignup && (
                <div className="callout">
                  <GraduationCap size={17} />
                  <div className="grow">
                    <strong>{t('Établissement d’enseignement supérieur ?')}</strong>
                    <p className="small">{t('Les comptes d’universités, d’instituts et de centres de formation sont ouverts par le support et activés manuellement. Aucun tarif ni paiement public n’est proposé.')}</p>
                    {supportHref && <a className="link-inline" href={supportHref}>
                      {t('Contacter le support')}
                    </a>}
                  </div>
                </div>
              )}
            </div>
          )}

          {step === 1 && (
            <div className="stack gap-14">
              <div className="field">
                <span className="label">{t("Pays de l'établissement")}</span>
                <div className="search" style={{ minWidth: 0 }}>
                  <Search size={15} />
                  <Input
                    aria-label={t("Rechercher un pays…")}
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    placeholder={t("Rechercher un pays…")}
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
                      <span className="grow truncate">{countryLabel(item)}</span>
                      <span className="tiny muted">{item.currency}</span>
                    </button>
                  ))}
                  {!filtered.length && <p className="small muted" style={{ padding: 12 }}>{t("Aucun pays ne correspond.")}</p>}
                </div>
              </div>
              <div className="currency-note">
                <div>
                  <strong>{t("Devise détectée")} : {country.currency}</strong>
                  <p className="small muted">
                    {t("Les prix des abonnements et les montants de l’application s’afficheront en")} {country.currency}. {t("Vous pourrez modifier le pays ensuite.")}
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
                          {plan.popular && <span className="badge badge-primary">{<StaticText source={"Populaire"} />}</span>}
                        </div>
                        <p className="small muted">{plan.tagline}</p>
                      </div>
                      <div className="right">
                        <div className="plan-price">{priceLabel(plan)}</div>
                        <div className="tiny muted">{t(plan.period === 'an' ? '/an' : '/mois')}</div>
                      </div>
                    </div>
                    <p className="tiny muted" style={{ marginTop: 6 }}>
                      {formatCurrency(plan.priceFcfa ?? 0, 'XAF')} · {plan.seats >= 999 ? t('utilisateurs illimités') : `${plan.seats} ${t('comptes')}`}
                    </p>
                  </button>
                );
              })}
              <div className="callout">
                <GraduationCap size={17} />
                <div className="grow">
                  <strong>{t('Université ou institut ?')}</strong>
                  <p className="small">{t('Contactez le support pour ouvrir votre compte. Les comptes universitaires sont activés manuellement et ne sont pas proposés au paiement public.')}</p>
                  {supportHref && <a className="link-inline" href={supportHref}>
                    {t('Contacter le support')}
                  </a>}
                </div>
              </div>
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
                      <strong>{t("Payer maintenant et activer immédiatement")}</strong>
                      <p className="tiny muted">
                        {t("Mobile Money ou carte bancaire selon disponibilité du prestataire et du pays. Vous êtes redirigé vers la page de paiement sécurisée Monerails ; l'abonnement s'active dès la confirmation, sans attendre.")}
                      </p>
                    </div>
                    <span className="badge badge-primary">{t("Recommandé")}</span>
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
                      <strong>{t("Essayer 7 jours gratuitement")}</strong>
                      <p className="tiny muted">
                        {t("Aucun prélèvement aujourd'hui. Vous activerez l'abonnement à la fin de l'essai, depuis votre espace ou par Mobile Money.")}
                      </p>
                    </div>
                  </div>
                </button>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="stack gap-14">
              <Field htmlFor="signup-name" label={t("Votre nom complet")}>
                <Input id="signup-name" autoFocus value={adminName} onChange={(event) => setAdminName(event.target.value)} placeholder="Ex. Chancelle Mabiala" data-sna-i18n-placeholder={"Ex. Chancelle Mabiala"} />
              </Field>
              <Field htmlFor="signup-email" label={t("Adresse e-mail")} hint={t(googleProfile ? 'Adresse vérifiée par Google.' : 'Elle servira d’identifiant de connexion ; une adresse Gmail convient.')}>
                <Input id="signup-email" type="email" value={email} readOnly={Boolean(googleProfile)} onChange={(event) => setEmail(event.target.value)} placeholder="direction@mon-ecole.cg" />
              </Field>
              <div className="form-grid">
                <Field htmlFor="signup-phone" label={t("Téléphone (Mobile Money)")}>
                  <Input id="signup-phone" value={phone} onChange={(event) => setPhone(event.target.value)} placeholder={`${country.dial} 06 000 00 00`} />
                </Field>
                <Field htmlFor="signup-password" label={t(googleProfile ? "Mot de passe de secours" : "Mot de passe")} hint={t(googleProfile ? "8 caractères minimum. Il permet aussi la connexion si Google est indisponible ou si la double authentification est activée." : "8 caractères minimum.")}>
                  <div className="input-with-icon plain">
                    <Input
                      id="signup-password"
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
                      aria-label={t(showPassword ? 'Masquer le mot de passe' : 'Afficher le mot de passe')}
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
                <span>{t("Recevoir la newsletter (nouveautés, guides, offres) — 1 e-mail par mois.")}</span>
              </label>
              <label className="checkbox">
                <input type="checkbox" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} />
                <span>
                  {t("J'accepte les")} <Link className="link-inline" to="/conditions" target="_blank" onClick={(event) => event.stopPropagation()}>{t("conditions d'utilisation")}</Link> {t("et la")} <Link className="link-inline" to="/confidentialite" target="_blank" onClick={(event) => event.stopPropagation()}>{t("politique de confidentialité")}</Link>.
                </span>
              </label>
            </div>
          )}

          {error && (
            <p className="form-alert" style={{ marginTop: 14 }}>
              <AlertTriangle size={15} /> <span>{error}</span>
            </p>
          )}

          <div className="row gap-10 signup-navigation" style={{ marginTop: 22 }}>
            {step > 0 && (
              <Button variant="ghost" icon={ArrowLeft} onClick={() => setStep((value) => value - 1)}>
                {t("Retour")}
              </Button>
            )}
            <div className="grow" />
            {step < 3 ? (
              <Button variant="primary" icon={ArrowRight} disabled={!canNext} onClick={() => setStep((value) => value + 1)}>
                {t("Continuer")}
              </Button>
            ) : (
              <Button variant="primary" icon={payNow ? Wallet : ShieldCheck} loading={pending} disabled={!accepted || googleLoading} onClick={submit}>
                {t(payNow ? 'Payer et activer mon espace' : 'Démarrer mon essai gratuit')}
              </Button>
            )}
          </div>

          <div className="auth-divider">{t("déjà inscrit ?")}</div>
          <Link className="btn btn-secondary btn-block" to="/connexion">
            <Mail size={15} /> {t("Se connecter à mon espace")}
          </Link>
          </>}
        </div>
      </main>
    </div>
  );
}

export default Signup;
