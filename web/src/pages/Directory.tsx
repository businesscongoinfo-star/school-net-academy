import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowLeft, ArrowRight, BookOpen, Building2, CalendarDays, Camera, Check, CheckCircle2,
  ClipboardList, CreditCard, FileText, GraduationCap, Image as ImageIcon, Mail, MapPin, Paperclip,
  Search, School, Send, ShieldCheck, Smartphone, Users, Wallet, X, Menu,
} from 'lucide-react';
import { ApiError, get, post, qs } from '../lib/api';
import { preserveAuthForNextNavigation } from '../lib/auth';
import { isOfflineQueued, publicAdmissionScope, publicDossierScope } from '../lib/offline';
import { OfflineStatus } from '../components/offline-status';
import { Logo } from '../components/logo';
import { MonerailsCoverage } from '../components/monerails-coverage';
import { Button, Field, Input, Select, Textarea } from '../components/ui';
import { formatNumber } from '../lib/format';
import { preparePhoto } from '../lib/image';
import { StaticText } from '../components/static-text';
import { INSTITUTION_TYPE_OPTIONS, institutionTypeLabel } from '../lib/institution-types';


/**
 * Vitrine publique : annuaire des établissements et demande d'inscription.
 *
 * Parcours d'une famille : elle arrive du site, cherche l'école de son enfant,
 * lit la fiche, dépose une demande. L'établissement la reçoit dans
 * « Inscriptions » et répond (acceptée / refusée) — la famille est prévenue par
 * e-mail et SMS.
 */

type PublicSchool = {
  id: string;
  name: string;
  kind: string;
  kindLabel: string;
  institutionType?: string;
  city: string | null;
  country: string;
  countryCode: string;
  currency: string;
  presentation: string | null;
  admissionsOpen: boolean;
  testFee: number;
  testFeeNote: string | null;
  testFeeRequired?: boolean;
  counts: { students: number; classes: number; teachers: number };
};

type DirectoryPayload = {
  items: PublicSchool[];
  total: number;
  countries: string[];
  kinds: { id: string; label: string }[];
  institutionTypes?: { id: string; label: string }[];
  open: number;
};

/** Une école toute neuve n’affiche pas « 0 élèves » : on reste discret. */
function hasCounts(school: { counts: { students: number; classes: number; teachers: number } }) {
  const { students, classes, teachers } = school.counts;
  return students + classes + teachers > 0;
}

function Shell({ children, offlineScope }: { children: React.ReactNode; offlineScope?: string | null }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const [menuOpen, setMenuOpen] = useState(false);
  return (
    <div className="pub">
      <header className="pub-nav">
        <Link to="/" className="row gap-10"><Logo /></Link>
        <nav className="pub-links">
          <Link to="/">{__snaT("Accueil")}</Link>
          <Link to="/ecoles" className="active">{<StaticText source={"Écoles & universités"} />}</Link>
          <Link to="/examens">{<StaticText source={"Examens nationaux"} />}</Link>
        </nav>
        <div className="pub-nav-actions">
          <Link to="/connexion" className="btn btn-ghost">{__snaT("Se connecter")}</Link>
          <Link to="/rejoindre" className="btn btn-secondary">{__snaT("Rejoindre un établissement")}</Link>
          <Link to="/inscription" className="btn btn-primary">{<StaticText source={"Inscrire mon établissement"} />}</Link>
        </div>
        <button className="pub-menu-toggle lp-menu-toggle" type="button" aria-expanded={menuOpen} aria-controls="pub-mobile-menu" aria-label={__snaT(menuOpen ? 'Fermer le menu' : 'Ouvrir le menu')} onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? <X size={22} /> : <Menu size={22} />}</button>
        {menuOpen && <nav id="pub-mobile-menu" className="lp-mobile-menu" aria-label={__snaT("Navigation mobile")} data-sna-i18n-aria-label={"Navigation mobile"} onKeyDown={(event) => { if (event.key === 'Escape') setMenuOpen(false); }}>
          <Link to="/" onClick={() => setMenuOpen(false)}>{__snaT("Accueil")}</Link>
          <Link to="/ecoles" onClick={() => setMenuOpen(false)}>{<StaticText source={"Écoles & universités"} />}</Link>
          <Link to="/examens" onClick={() => setMenuOpen(false)}>{<StaticText source={"Examens nationaux"} />}</Link>
          <Link to="/connexion" onClick={() => setMenuOpen(false)}>{__snaT("Se connecter")}</Link>
          <Link to="/rejoindre" onClick={() => setMenuOpen(false)}>{__snaT("Rejoindre un établissement")}</Link>
          <Link className="lp-mobile-cta" to="/inscription" onClick={() => setMenuOpen(false)}>{<StaticText source={"Inscrire mon établissement "} />}<ArrowRight size={16} /></Link>
        </nav>}
      </header>
      <OfflineStatus scopeKey={offlineScope} publicMode />
      {children}
      <footer className="pub-foot">
        <span>© {new Date().getFullYear()}{<StaticText source={" School Net Academy"} />}</span>
        <span className="row gap-14">
          <Link to="/conditions">{<StaticText source={"Conditions"} />}</Link>
          <Link to="/confidentialite">{<StaticText source={"Confidentialité"} />}</Link>
          <Link to="/connexion">{<StaticText source={"Connexion"} />}</Link>
        </span>
      </footer>
    </div>
  );
}

const kindIcon = (kind: string) => (kind === 'universite' ? GraduationCap : kind === 'mixte' ? Building2 : School);

/* ------------------------------- Annuaire -------------------------------- */

export function Directory() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');
  const [institutionType, setInstitutionType] = useState('');

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['public', 'schools'],
    queryFn: () => get<DirectoryPayload>('/public/schools'),
    staleTime: 0,
    refetchInterval: 15_000,
  });

  const items = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (isError ? [] : (data?.items ?? []))
      .filter((school) => (kind ? school.kind === kind : true))
      .filter((school) => (institutionType ? school.institutionType === institutionType : true))
      .filter((school) => {
        if (!term) return true;
        return `${school.name} ${school.city ?? ''} ${school.country} ${institutionTypeLabel(school.institutionType)}`
          .toLowerCase().includes(term);
      });
  }, [data, search, kind, institutionType, isError]);

  return (
    <Shell>
      <section className="pub-hero">
        <span className="pub-eyebrow"><ShieldCheck size={13} />{<StaticText source={" Inscription en ligne, décision de l’établissement"} />}</span>
        <h1>{<StaticText source={"L’école ou l’université de votre enfant, en quelques clics."} />}</h1>
        <p className="pub-lead">{<StaticText source={"Choisissez un établissement, déposez la demande d’inscription de votre enfant et suivez la décision : chaque école examine les dossiers et vous répond par e-mail ou téléphone."} />}</p>

        <div className="pub-search">
          <Search size={17} />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={__snaT("Nom de l’établissement, ville, pays…")} data-sna-i18n-placeholder={"Nom de l’établissement, ville, pays…"}
            aria-label={__snaT("Rechercher un établissement")} data-sna-i18n-aria-label={"Rechercher un établissement"}
          />
          {search && (
            <button type="button" className="input-reveal" onClick={() => setSearch('')} aria-label={__snaT("Effacer la recherche")} data-sna-i18n-aria-label={"Effacer la recherche"}>
              <X size={16} />
            </button>
          )}
        </div>

        <div className="pub-chips">
          <button type="button" className={kind === '' ? 'chip active' : 'chip'} onClick={() => setKind('')}>{<StaticText source={"Tout"} />}{data ? ` (${data.total})` : ''}
          </button>
          {(data?.kinds ?? []).map((option) => (
            <button
              key={option.id}
              type="button"
              className={kind === option.id ? 'chip active' : 'chip'}
              onClick={() => setKind(option.id)}
            >
              {__snaT(option.label)}
            </button>
          ))}
        </div>
        <Field htmlFor="public-institution-type" label={__snaT("Type précis d’établissement")}>
          <Select id="public-institution-type" value={institutionType} onChange={(event) => setInstitutionType(event.target.value)}>
            <option value="">{__snaT("Tous les types")}</option>
            {(data?.institutionTypes ?? INSTITUTION_TYPE_OPTIONS).map((option) => (
              <option key={option.id} value={option.id}>{__snaT(option.label)}</option>
            ))}
          </Select>
        </Field>
      </section>

      <section className="pub-body">
        <div className="pub-body-head">
          <h2>
            {isLoading
              ? __snaT('Chargement des établissements…')
              : isError
                ? __snaT('Annuaire momentanément indisponible')
                : translateStaticUI(__snaLanguage, 'Établissements disponibles : {count}', { count: items.length })}
          </h2>
          {!isLoading && !isError && (
            <span className="tiny muted">{data?.open ?? 0}{<StaticText source={" ouvert(s) aux demandes d’inscription"} />}</span>
          )}
        </div>

        {isLoading && <div className="pub-grid">{[0, 1, 2, 3].map((key) => <div key={key} className="pub-card skeleton" />)}</div>}

        {isError && (
          <div className="form-alert pub-retry">
            <span>{<StaticText source={"L’annuaire n’a pas pu être chargé. Vérifiez votre connexion puis réessayez."} />}</span>
            <Button variant="secondary" onClick={() => refetch()}>{__snaT("Réessayer")}</Button>
          </div>
        )}

        {!isLoading && !isError && !items.length && (
          <div className="pub-empty">
            <Building2 size={22} />
            <strong>{<StaticText source={"Aucun établissement ne correspond à cette recherche."} />}</strong>
            <p className="small muted">{<StaticText source={"Essayez un autre nom, une autre ville, ou créez l’espace de votre établissement."} />}</p>
            <Link to="/inscription" className="btn btn-primary">{<StaticText source={"Inscrire mon établissement "} />}<ArrowRight size={15} /></Link>
          </div>
        )}

        <div className="pub-grid">
          {items.map((school) => {
            const Icon = kindIcon(school.kind);
            return (
              <article key={school.id} className="pub-card">
                <div className="pub-card-top">
                  <span className={`pub-badge ${school.kind}`}><Icon size={15} /> {__snaT(school.kindLabel)}</span>
                  <span className="tiny muted">{translateStaticUI(__snaLanguage, institutionTypeLabel(school.institutionType))}</span>
                  <span className={school.admissionsOpen ? 'pub-status open' : 'pub-status closed'}>
                    {__snaT(school.admissionsOpen ? 'Inscriptions ouvertes' : 'Inscriptions fermées')}
                  </span>
                </div>
                <h3>{school.name}</h3>
                <p className="pub-place">
                  <MapPin size={14} /> {[school.city, school.country].filter(Boolean).join(' · ')}
                </p>
                <p className="pub-text">
                  {school.presentation
                    ?? translateStaticUI(__snaLanguage, 'Établissement référencé sur School Net Academy{city}.', {
                      city: school.city ? ` — ${school.city}` : '',
                    })}
                </p>
                {hasCounts(school) ? (
                  <div className="pub-stats">
                    <span><Users size={14} /> {formatNumber(school.counts.students)}{<StaticText source={" élèves"} />}</span>
                    <span><BookOpen size={14} /> {formatNumber(school.counts.classes)}{<StaticText source={" classes"} />}</span>
                    <span>{formatNumber(school.counts.teachers)}{<StaticText source={" enseignants"} />}</span>
                  </div>
                ) : (
                  <p className="pub-stats-empty">{<StaticText source={"Effectifs non encore publiés par l’établissement."} />}</p>
                )}
                <div className="pub-card-actions">
                  <Link to={`/ecoles/${school.id}`} className={school.admissionsOpen ? 'btn btn-primary' : 'btn btn-secondary'}>
                    {__snaT(school.admissionsOpen ? 'Inscrire mon enfant' : 'Voir la fiche')} <ArrowRight size={15} />
                  </Link>
                </div>
              </article>
            );
          })}
        </div>

        <div className="pub-note">
          <ShieldCheck size={16} />
          <div>
            <strong>{<StaticText source={"Vos données restent entre vous et l’établissement."} />}</strong>
            <p className="small">{<StaticText source={"La demande est transmise uniquement à l’école choisie ; aucune autre structure ne la voit. L’établissement peut la refuser, vous en êtes informé(e) par e-mail."} />}</p>
          </div>
        </div>
      </section>
    </Shell>
  );
}

/* --------------------------- Fiche + demande ----------------------------- */

type SchoolPayload = {
  school: PublicSchool;
  contact: { phone: string | null; email: string | null };
  levels: string[];
};

type Dossier = {
  reference: string;
  studentName: string;
  level: string;
  status: string;
  submittedAt: string;
  decisionAt: string | null;
  decisionNote: string | null;
  photoThumb: string | null;
  school: {
    name: string; city: string | null; phone: string | null; email: string | null;
    currency: string; testFeeNote: string | null;
  };
  testFee: number;
  testFeeStatus: string;
  testFeeMethod: string | null;
  onlinePayment?: {
    available: boolean; provider?: string; currency?: string; reason?: string;
    operators?: { code: string; label: string; collectionBps: number; payoutBps: number; source: string }[];
  };
  testDate: string | null;
  testTime: string | null;
  testPlace: string | null;
  testNote: string | null;
  documents: { id: string; kind: string; label: string; fileName: string; mime: string; size: number }[];
  payments: { amount: number; currency: string; method: string; provider: string | null; status: string; createdAt: string; confirmedAt: string | null }[];
};

/** Pièces acceptées par l'établissement (PDF, images) et taille maximale. */
const DOC_KINDS = [
  { id: 'bulletin', label: 'Bulletin / relevé de notes' },
  { id: 'acte', label: 'Acte de naissance' },
  { id: 'certificat', label: 'Certificat de scolarité' },
  { id: 'identite', label: 'Pièce d’identité' },
  { id: 'dossier', label: 'Dossier scolaire complet' },
  { id: 'autre', label: 'Autre document' },
];
const MAX_DOC_BYTES = 1024 * 1024;
const MAX_DOCS = 5;

type LocalDoc = { key: string; kind: string; label: string; fileName: string; mime: string; size: number; data: string };

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Ce fichier n’a pas pu être lu.'));
    reader.readAsDataURL(file);
  });
}

function humanSize(bytes: number) {
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

const FEE_LABELS: Record<string, string> = {
  non_requis: 'Aucun frais de test',
  a_payer: 'Frais de test à régler',
  en_attente: 'Paiement Mobile Money en attente de confirmation',
  paye: 'Frais de test réglés',
  exonere: 'Frais de test exonérés',
};

/** Paiement des frais de test en RDC : OPT Gateway (carte USD ou CDF, mobile money CDF). */
type OptgatewayOnline = {
  available: boolean; rdc?: boolean; reason?: string;
  optgateway?: { card: boolean; mobileMoney: boolean; prices: { CDF: number; USD: number | null };
    rate?: { cdfPerUsd: number; setAt: string | null } | null };
};

function OptgatewayFee({
  token, amount, status, note, online, onPaid,
}: {
  token: string; amount: number; status: string; note?: string | null;
  online: OptgatewayOnline; onPaid?: () => void;
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const og = online.optgateway;
  const usdAvailable = og?.prices.USD != null;
  const [chosen, setMethod] = useState<'card_usd' | 'card_cdf' | 'mobile_money'>(og?.card ? 'card_usd' : 'mobile_money');
  // Sans taux plateforme, le paiement USD n'existe pas : on bascule sur la carte en CDF.
  const method = chosen === 'card_usd' && !usdAvailable ? 'card_cdf' : chosen;
  const [phone, setPhone] = useState('');
  const [reference, setReference] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const usd = og?.prices.USD ?? 0;
  const cdf = og?.prices.CDF ?? amount;
  const shownAmount = method === 'card_usd' ? `${formatNumber(usd)} USD` : `${formatNumber(cdf)} CDF`;
  const rate = og?.rate ?? null;

  const pay = useMutation({
    mutationFn: () => post<{ ok: boolean; reference: string; url?: string | null; waiting?: boolean; message: string }>(
      `/public/admissions/${encodeURIComponent(token)}/pay-optgateway`,
      method === 'mobile_money'
        ? { method: 'mobile_money', phone: phone || null }
        : { method: 'card', currency: method === 'card_cdf' ? 'CDF' : 'USD' },
    ),
    onSuccess: (result) => {
      // Carte : page sécurisée OPT Gateway. Mobile money : validation sur le téléphone.
      if (result.url) {
        preserveAuthForNextNavigation();
        window.location.assign(result.url);
        return;
      }
      setReference(result.reference);
      setMessage(result.message);
      setError(null);
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Paiement impossible pour le moment.'),
  });

  const check = useMutation({
    mutationFn: () => post<{ status: string; feeStatus: string | null }>(
      `/public/admissions/${encodeURIComponent(token)}/optgateway-refresh`,
      { reference },
    ),
    onSuccess: (result) => {
      if (result.feeStatus === 'paye') {
        setReference(null);
        setError(null);
        setMessage('Paiement confirmé par OPT Gateway. Merci.');
        onPaid?.();
        return;
      }
      if (result.status === 'echec') {
        setReference(null);
        setMessage(null);
        setError('Le paiement a échoué ou a été annulé. Vous pouvez réessayer.');
        return;
      }
      setMessage('Paiement toujours en attente de confirmation. Vérifiez de nouveau dans un instant.');
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Vérification impossible pour le moment.'),
  });

  const noMethod = !og?.card && !og?.mobileMoney;
  const surPlace = useMutation({
    mutationFn: () => post<{ message: string }>(`/public/admissions/${encodeURIComponent(token)}/pay`, { method: 'sur_place' }),
    onSuccess: (result) => { setError(null); setMessage(result.message); onPaid?.(); },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Enregistrement impossible pour le moment.'),
  });
  const canPay = !noMethod && !pay.isPending && !reference
    && (method === 'mobile_money' ? Boolean(og?.mobileMoney && phone.trim()) : Boolean(og?.card));

  return (
    <div className="pub-fee">
      <div className="pub-fee-head">
        <Wallet size={16} />
        {usdAvailable
          ? <><strong>{formatNumber(usd)} USD</strong><span className="tiny muted">{`(${formatNumber(cdf)} CDF)`}</span></>
          : <strong>{formatNumber(cdf)} CDF</strong>}
        <span className={status === 'paye' ? 'pub-status open' : 'pub-status closed'}><StaticText source={FEE_LABELS[status] ?? status} /></span>
      </div>
      {note && <p className="small muted" style={{ margin: '2px 0 0' }}>{note}</p>}
      {noMethod ? (
        <p className="form-alert"><ShieldCheck size={14} /> <span>{online.reason ?? __snaT('Paiement en ligne indisponible pour le moment.')}</span></p>
      ) : (
        <>
          <p className="tiny muted">{<StaticText source={"Paiement sécurisé par OPT Gateway. Le dossier est marqué payé seulement après confirmation."} />}</p>
          {rate && <p className="tiny muted">{__snaT('Taux de la plateforme : 1 USD = {cdf} CDF', { cdf: formatNumber(rate.cdfPerUsd) })}</p>}
          <div className="pub-fee-grid">
            <Field label={<StaticText source={"Mode de paiement"} />}>
              <Select value={method} onChange={(event) => setMethod(event.target.value as typeof method)} disabled={Boolean(reference)}>
                {og?.card && usdAvailable && <option value="card_usd">{__snaT('Carte bancaire · USD')}</option>}
                {og?.card && <option value="card_cdf">{__snaT('Carte bancaire · CDF')}</option>}
                {og?.mobileMoney && <option value="mobile_money">{__snaT('Mobile Money · CDF')}</option>}
              </Select>
            </Field>
            {method === 'mobile_money' && (
              <Field label={<StaticText source={"Numéro Mobile Money"} />}>
                <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+243 97 000 00 00" disabled={Boolean(reference)} />
              </Field>
            )}
          </div>
          <p className="small" style={{ margin: '4px 0' }}>{<StaticText source={"Montant à payer : "} />}<strong>{shownAmount}</strong></p>
          {!reference && (
            <Button variant="primary" icon={CreditCard} loading={pay.isPending} disabled={!canPay} onClick={() => pay.mutate()}>
              {<StaticText source={"Payer avec OPT Gateway"} />}
            </Button>
          )}
          {reference && (
            <Button variant="secondary" loading={check.isPending} onClick={() => check.mutate()}>
              {<StaticText source={"Vérifier mon paiement"} />}
            </Button>
          )}
        </>
      )}
      {!reference && <Button variant="secondary" loading={surPlace.isPending} onClick={() => surPlace.mutate()}>{<StaticText source={"Je réglerai sur place"} />}</Button>}
      {message && <p className="small" style={{ color: 'var(--primary-700)', margin: 0 }}><CheckCircle2 size={13} /> {message}</p>}
      {error && <p className="form-alert"><ShieldCheck size={14} /> <span>{error}</span></p>}
    </div>
  );
}

/** Bloc « frais de test » : état + règlement Mobile Money ou sur place. */
function FeePanel({
  token, amount, currency, status, note, online, onPaid,
}: {
  token: string; amount: number; currency: string; status: string; note?: string | null;
  online?: {
    available: boolean; rdc?: boolean; provider?: string; reason?: string;
    optgateway?: { card: boolean; mobileMoney: boolean; prices: { CDF: number; USD: number | null };
      rate?: { cdfPerUsd: number; setAt: string | null } | null };
    operators?: { code: string; label: string; collectionBps: number; payoutBps: number; source: string }[];
  } | null;
  onPaid?: () => void;
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const operators = online?.operators ?? [];
  const [provider, setProvider] = useState<'mtn' | 'airtel' | 'orange'>('mtn');
  const [operator, setOperator] = useState('');
  const [phone, setPhone] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (operators.length && !operators.some((item) => item.code === operator)) setOperator(operators[0].code);
  }, [operators, operator]);
  const quote = useQuery({
    queryKey: ['admission-payment-quote', token, operator],
    queryFn: () => get<{ quote: { principalMinor: number; totalMinor: number; surchargeMinor: number;
      collectionFeeMinor: number; payoutFeeMinor: number; operatorLabel: string } }>(
      `/public/admissions/${encodeURIComponent(token)}/payment-quote?operator=${encodeURIComponent(operator)}`,
    ).then((result) => result.quote),
    enabled: Boolean(online?.available && operator),
    staleTime: 30_000,
  });

  const pay = useMutation({
    mutationFn: (method: 'momo' | 'sur_place' | 'en_ligne') => post<{
      message: string; status: string; checkoutUrl?: string | null;
    }>(
      `/public/admissions/${token}/pay`,
      method === 'momo' ? { method, provider, phone: phone || null }
        : method === 'en_ligne' ? { method, operator, phone: phone || null } : { method },
    ),
    onSuccess: (result) => {
      // Paiement réel : la page Monerails prend le relais (Mobile Money ou carte).
      if (result.checkoutUrl) {
        preserveAuthForNextNavigation();
        window.location.assign(result.checkoutUrl);
        return;
      }
      setMessage(result.message);
      setError(null);
      onPaid?.();
    },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Paiement impossible pour le moment.'),
  });

  if (!amount) return null;
  // RDC : tout règlement passe par OPT Gateway ; Monerails n'est pas proposé.
  if (online?.rdc && status !== 'paye' && status !== 'exonere') {
    return <OptgatewayFee token={token} amount={amount} status={status} note={note} online={online} onPaid={onPaid} />;
  }

  return (
    <div className="pub-fee">
      <div className="pub-fee-head">
        <Wallet size={16} />
        <strong>{amount.toLocaleString('fr-FR')} {currency}</strong>
        <span className={status === 'paye' ? 'pub-status open' : 'pub-status closed'}><StaticText source={FEE_LABELS[status] ?? status} /></span>
      </div>
      {note && <p className="small muted" style={{ margin: '2px 0 0' }}>{note}</p>}
      {status !== 'paye' && status !== 'exonere' && (
        <>
          {online?.available ? (
            <>
              <MonerailsCoverage />
              <Field label={<StaticText source={"Opérateur Mobile Money"} />}>
                <Select value={operator} disabled={!operators.length} onChange={(event) => setOperator(event.target.value)}>
                  {operators.map((item) => <option key={item.code} value={item.code}>{item.label}{<StaticText source={" · collecte "} />}{item.collectionBps / 100} %</option>)}
                </Select>
              </Field>
              {quote.isLoading && <p className="tiny muted">{<StaticText source={"Calcul du devis Monerails…"} />}</p>}
              {quote.isError && <p className="form-alert">{<StaticText source={"Aucun tarif public vérifié. Le paiement en ligne est bloqué."} />}</p>}
              {quote.data && <div className="callout info">
                <strong>{<StaticText source={"Devis avant paiement"} />}</strong>
                <p>{<StaticText source={"Frais scolaires : "} />}{formatNumber(quote.data.principalMinor)} {currency}</p>
                <p>{<StaticText source={"Collecte + retrait Monerails : "} />}{formatNumber(quote.data.surchargeMinor)} {currency}</p>
                <p className="strong">{<StaticText source={"Total à payer : "} />}{formatNumber(quote.data.totalMinor)} {currency}</p>
                <p className="tiny muted">{quote.data.operatorLabel}{<StaticText source={" · collecte "} />}{formatNumber(quote.data.collectionFeeMinor)}{<StaticText source={" · réserve retrait "} />}{formatNumber(quote.data.payoutFeeMinor)} {currency}{<StaticText source={". Le montant réel sera confirmé par Monerails."} />}</p>
              </div>}
            </>
          ) : (
            <>
              <p className="tiny muted">{<StaticText source={"Paiement Mobile Money déclaré à l’établissement ; il devra être confirmé par son équipe."} />}</p>
              <div className="pub-fee-grid">
                <Field label={<StaticText source={"Réseau Mobile Money"} />}>
                  <Select value={provider} onChange={(event) => setProvider(event.target.value as 'mtn' | 'airtel' | 'orange')}>
                    <option value="mtn">{<StaticText source={"MTN"} />}</option>
                    <option value="airtel">{<StaticText source={"Airtel"} />}</option>
                    <option value="orange">{<StaticText source={"Orange"} />}</option>
                  </Select>
                </Field>
                <Field label={<StaticText source={"Numéro de paiement"} />}>
                  <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+242 06 000 00 00" />
                </Field>
              </div>
            </>
          )}
          <div className="row gap-8 wrap">
            {online?.available ? (
              <Button variant="primary" icon={CreditCard} loading={pay.isPending}
                disabled={!quote.data || pay.isPending} onClick={() => pay.mutate('en_ligne')}>{<StaticText source={"Payer en ligne ("} />}{formatNumber(quote.data?.totalMinor ?? 0)} {currency})
              </Button>
            ) : online?.rdc ? null : (
              <Button variant="primary" icon={Wallet} loading={pay.isPending} onClick={() => pay.mutate('momo')}>{<StaticText source={"Payer par Mobile Money"} />}</Button>
            )}
            <Button variant="secondary" loading={pay.isPending} onClick={() => pay.mutate('sur_place')}>{<StaticText source={"Je réglerai sur place"} />}</Button>
          </div>
        </>
      )}
      {message && <p className="small" style={{ color: 'var(--primary-700)', margin: 0 }}><CheckCircle2 size={13} /> {message}</p>}
      {error && <p className="form-alert"><ShieldCheck size={14} /> <span>{error}</span></p>}
    </div>
  );
}

const emptyForm = {
  studentName: '', birthDate: '', gender: 'F', level: '', guardianName: '',
  guardianPhone: '', guardianEmail: '', previousSchool: '', notes: '',
};

type Created = {
  reference: string;
  token: string | null;
  offlineQueued?: boolean;
  offlineId?: string;
  message: string;
  duplicate?: boolean;
  testFee?: number;
  testFeeStatus?: string;
  testFeeNote?: string | null;
  onlinePayment?: OptgatewayOnline | null;
  documents?: { label: string }[];
};

export function SchoolProfile() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [form, setForm] = useState({ ...emptyForm });
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Created | null>(null);
  const [photo, setPhoto] = useState<{ photo: string; photoThumb: string } | null>(null);
  const [docs, setDocs] = useState<LocalDoc[]>([]);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['public', 'school', id],
    queryFn: () => get<SchoolPayload>(`/public/schools/${id}`),
    enabled: Boolean(id),
    staleTime: 0,
    refetchInterval: 15_000,
  });

  const submit = useMutation({
    mutationFn: () => post<Created>(
      `/public/schools/${id}/admissions`,
      {
        ...form,
        birthDate: form.birthDate || null,
        guardianPhone: form.guardianPhone || null,
        guardianEmail: form.guardianEmail || null,
        previousSchool: form.previousSchool || null,
        notes: form.notes || null,
        consent,
        photo: photo?.photo ?? null,
        photoThumb: photo?.photoThumb ?? null,
        documents: docs.map((doc) => ({ kind: doc.kind, label: doc.label, fileName: doc.fileName, data: doc.data })),
      },
    ),
    onSuccess: (result) => {
      if (isOfflineQueued(result)) {
        setDone({
          reference: result.localReference, token: null, offlineQueued: true, offlineId: result.offlineId,
          message: result.message, testFee: Number(data?.school?.testFee ?? 0), testFeeStatus: 'a_payer',
          documents: docs.map((doc) => ({ label: doc.label })),
        });
      } else setDone(result);
      setError(null);
      setUploadError(null);
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Envoi impossible. Réessayez dans un instant.'),
  });

  useEffect(() => {
    const onSynced = (event: Event) => {
      const detail = (event as CustomEvent<{ id?: string; path?: string; payload?: Created }>).detail;
      if (detail?.id !== done?.offlineId || !detail.payload?.reference) return;
      setDone(detail.payload);
    };
    window.addEventListener('sna:offline-synced', onSynced);
    return () => window.removeEventListener('sna:offline-synced', onSynced);
  }, [done?.offlineId]);

  const school = isError ? undefined : data?.school;

  // L’onglet du navigateur prend le nom de l’établissement (partage, historique).
  useEffect(() => {
    if (school?.name) {
      document.title = `${school.name} · School Net Academy`;
      return () => { document.title = 'Écoles & universités · School Net Academy'; };
    }
    return undefined;
  }, [school?.name]);

  async function onPhotoPicked(file: File | undefined) {
    if (!file) return;
    try {
      const prepared = await preparePhoto(file);
      setPhoto(prepared);
      setUploadError(null);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Photo illisible.');
    }
  }

  async function onDocsPicked(fileList: FileList | null) {
    if (!fileList?.length) return;
    const accepted = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
    const next: LocalDoc[] = [];
    for (const file of Array.from(fileList)) {
      if (docs.length + next.length >= MAX_DOCS) {
        setUploadError(`Vous pouvez joindre ${MAX_DOCS} documents au maximum.`);
        break;
      }
      if (!accepted.includes(file.type)) {
        setUploadError(`${file.name} : format non accepté (PDF, JPG, PNG ou WebP).`);
        continue;
      }
      if (file.size > MAX_DOC_BYTES) {
        setUploadError(`${file.name} est trop lourd : 1 Mo maximum par document.`);
        continue;
      }
      try {
        const data = await readAsDataUrl(file);
        next.push({
          key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 7)}`,
          kind: file.type === 'application/pdf' ? 'bulletin' : 'autre',
          label: file.name.replace(/\.[^.]+$/, ''),
          fileName: file.name,
          mime: file.type,
          size: file.size,
          data,
        });
      } catch {
        setUploadError(`${file.name} n’a pas pu être lu.`);
      }
    }
    if (next.length) {
      setDocs((current) => [...current, ...next]);
      setUploadError(null);
    }
  }

  const submitForm = (event: React.FormEvent) => {
    event.preventDefault();
    if (!form.guardianEmail.trim()) {
      setError('Indiquez l’adresse e-mail du parent : elle est nécessaire pour recevoir la décision et accéder à l’espace famille.');
      return;
    }
    if (!consent) {
      setError('Merci d’accepter la transmission de la demande à l’établissement.');
      return;
    }
    submit.mutate();
  };

  if (isLoading) {
    return (
      <Shell offlineScope={publicAdmissionScope(id)}>
        <div className="pub-body"><div className="pub-card skeleton" style={{ height: 180 }} /></div>
      </Shell>
    );
  }

  if (!school) {
    return (
      <Shell offlineScope={publicAdmissionScope(id)}>
        <div className="pub-body">
          <div className="pub-empty">
            <Building2 size={22} />
            <strong>{<StaticText source={"Cet établissement n’est pas disponible."} />}</strong>
            <p className="small muted">{<StaticText source={"Il a peut-être été retiré de l’annuaire."} />}</p>
            <Link to="/ecoles" className="btn btn-secondary"><ArrowLeft size={15} />{<StaticText source={" Revenir à l’annuaire"} />}</Link>
          </div>
        </div>
      </Shell>
    );
  }

  const Icon = kindIcon(school.kind);
  const fee = Number(school.testFee ?? 0);

  return (
    <Shell offlineScope={publicAdmissionScope(id)}>
      <div className="pub-body">
        <button type="button" className="link-btn" onClick={() => navigate('/ecoles')} style={{ marginBottom: 14 }}>
          <ArrowLeft size={14} />{<StaticText source={" Tous les établissements"} />}</button>

        <div className="pub-profile">
          <div className="grow">
            <span className={`pub-badge ${school.kind}`}><Icon size={15} /> {__snaT(school.kindLabel)}</span>
            <p className="tiny muted" style={{ marginTop: 6 }}>{translateStaticUI(__snaLanguage, institutionTypeLabel(school.institutionType))}</p>
            <h1>{school.name}</h1>
            <p className="pub-place"><MapPin size={14} /> {[school.city, school.country].filter(Boolean).join(' · ')}</p>
            <p className="pub-text" style={{ marginTop: 10 }}>
              {school.presentation ?? translateStaticUI(__snaLanguage,
                'Établissement utilisant School Net Academy pour la scolarité, les paiements et la communication avec les familles{city}.',
                { city: school.city ? ` (${school.city})` : '' })}
            </p>
            {hasCounts(school) && (
              <div className="pub-stats">
                <span><Users size={14} /> {formatNumber(school.counts.students)}{<StaticText source={" élèves"} />}</span>
                <span><BookOpen size={14} /> {formatNumber(school.counts.classes)}{<StaticText source={" classes"} />}</span>
                <span>{formatNumber(school.counts.teachers)}{<StaticText source={" enseignants"} />}</span>
              </div>
            )}
          </div>
          <aside className="pub-contact">
            <strong>{<StaticText source={"Contacter l’établissement"} />}</strong>
            {data?.contact.phone && <a href={`tel:${data.contact.phone}`}><Smartphone size={14} /> {data.contact.phone}</a>}
            {data?.contact.email && <a href={`mailto:${data.contact.email}`}><Mail size={14} /> {data.contact.email}</a>}
            {!data?.contact.phone && !data?.contact.email && <span className="tiny muted">{<StaticText source={"Coordonnées non publiées."} />}</span>}
            <span className={school.admissionsOpen ? 'pub-status open' : 'pub-status closed'}>
              {__snaT(school.admissionsOpen ? 'Demandes en ligne ouvertes' : 'Demandes en ligne fermées')}
            </span>
            {fee > 0 && (
              <span className="pub-fee-tag"><Wallet size={13} />{<StaticText source={" Frais de test "} />}{fee.toLocaleString('fr-FR')} {school.currency}</span>
            )}
          </aside>
        </div>

        {done ? (
          <div className="pub-done">
            <CheckCircle2 size={26} />
            <h2>{__snaT(done.offlineQueued
              ? 'Demande enregistrée sur cet appareil'
              : done.duplicate ? 'Demande déjà transmise' : 'Demande transmise !')}</h2>
            <p>{done.offlineQueued ? __snaT('Référence locale') : __snaT('Référence')} <strong>{done.reference}</strong> — {done.message}</p>
            <p className="small muted">
              {done.offlineQueued
                ? __snaT('Attention : l’établissement n’a pas encore reçu ce dossier. Gardez cet appareil et ne videz pas les données du navigateur; le formulaire, la photo et les pièces jointes seront envoyés automatiquement au retour du réseau.')
                : done.duplicate
                  ? __snaT('Aucune nouvelle demande n’a été créée : le dossier est déjà en cours d’examen.')
                  : translateStaticUI(__snaLanguage,
                    'L’établissement examine le dossier. La décision sera envoyée à {email}. Si l’inscription est finalisée et que cette même adresse est utilisée pour votre compte parent, l’enfant sera rattaché à votre espace.',
                    { email: form.guardianEmail })}
            </p>
            {(done.documents?.length ?? 0) > 0 && (
              <p className="small muted">
                {done.documents!.length}{<StaticText source={" pièce(s) jointe(s) : "} />}{done.documents!.map((doc) => doc.label).join(' · ')}
              </p>
            )}
            {done.token && Number(done.testFee ?? 0) > 0 && (
              <FeePanel
                token={done.token}
                amount={Number(done.testFee)}
                currency={school.currency}
                status={done.testFeeStatus ?? 'a_payer'}
                note={done.testFeeNote ?? null}
                online={done.onlinePayment ?? null}
              />
            )}
            <div className="row gap-10 wrap" style={{ justifyContent: 'center', marginTop: 6 }}>
              {done.token && (
                <Link to={`/dossier/${done.token}`} className="btn btn-secondary">
                  <ClipboardList size={15} />{<StaticText source={" Suivre mon dossier"} />}</Link>
              )}
              <Link to="/ecoles" className="btn btn-secondary">{<StaticText source={"Voir d’autres établissements"} />}</Link>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setDone(null); setForm({ ...emptyForm }); setConsent(false);
                  setPhoto(null); setDocs([]); setUploadError(null);
                }}
              >{<StaticText source={"Demander l’inscription d’un enfant"} />}</button>
            </div>
          </div>
        ) : (
          <>
            {!school.admissionsOpen && (
              <div className="callout warning" style={{ marginBottom: 16 }}>
                <ShieldCheck size={17} />
                <div>
                  <strong>{<StaticText source={"Les demandes en ligne sont fermées"} />}</strong>
                  <p className="small">{<StaticText source={"Cet établissement ne reçoit pas de demande par ce formulaire en ce moment. Contactez-le directement pour connaître la procédure."} />}</p>
                </div>
              </div>
            )}

            <form className="pub-form" onSubmit={submitForm}>
              <h2>{<StaticText source={"Demande d’inscription"} />}</h2>
              <p className="small muted" style={{ marginTop: -6, marginBottom: 6 }}>{<StaticText source={"L’établissement reçoit la demande, la photo et les pièces jointes dès que la connexion le permet."} />}</p>

              <div className="pub-photo-row">
                <label className="pub-photo-pick">
                  <input
                    type="file"
                    accept="image/*"
                    capture="user"
                    onChange={(event) => onPhotoPicked(event.target.files?.[0])}
                  />
                  {photo
                    ? <img src={photo.photoThumb} alt={__snaT("Photo de l’enfant")} data-sna-i18n-alt={"Photo de l’enfant"} />
                    : <span><Camera size={20} /><br />{<StaticText source={"Photo de l’enfant"} />}</span>}
                </label>
                <div className="grow">
                  <strong className="small">{<StaticText source={"Photo d’identité de l’enfant"} />}</strong>
                  <p className="tiny muted" style={{ margin: '4px 0 0' }}>{<StaticText source={"Facultative mais recommandée : elle apparaît sur le dossier et sur la carte scolaire après l’inscription. Prenez la photo avec votre téléphone."} />}</p>
                  {photo && (
                    <button type="button" className="link-btn tiny" onClick={() => setPhoto(null)}>
                      <X size={12} />{<StaticText source={" Retirer la photo"} />}</button>
                  )}
                </div>
              </div>

              <div className="grid grid-2" style={{ gap: 14 }}>
                <Field label={<StaticText source={"Nom complet de l’enfant"} />} hint={__snaT("Tel qu’il figurera sur le bulletin.")}>
                  <Input
                    required
                    value={form.studentName}
                    onChange={(event) => setForm({ ...form, studentName: event.target.value })}
                    placeholder={__snaT("Ex. Jean Mabiala")} data-sna-i18n-placeholder={"Ex. Jean Mabiala"}
                  />
                </Field>
                <Field label={__snaT("Date de naissance")}>
                  <Input
                    type="date"
                    value={form.birthDate}
                    onChange={(event) => setForm({ ...form, birthDate: event.target.value })}
                  />
                </Field>
                <Field label={__snaT("Sexe")}>
                  <Select value={form.gender} onChange={(event) => setForm({ ...form, gender: event.target.value })}>
                    <option value="F">{<StaticText source={"Fille"} />}</option>
                    <option value="M">{<StaticText source={"Garçon"} />}</option>
                  </Select>
                </Field>
                <Field label={__snaT("Niveau souhaité")}>
                  {data?.levels.length ? (
                    <Select value={form.level} onChange={(event) => setForm({ ...form, level: event.target.value })} required>
                      <option value="">{<StaticText source={"Choisir un niveau…"} />}</option>
                      {data.levels.map((level) => <option key={level} value={level}>{level}</option>)}
                      <option value="Autre">{<StaticText source={"Autre / à préciser"} />}</option>
                    </Select>
                  ) : (
                    <Input
                      required
                      value={form.level}
                      onChange={(event) => setForm({ ...form, level: event.target.value })}
                      placeholder={__snaT("Ex. 6ème, 1ère année, Licence 1")} data-sna-i18n-placeholder={"Ex. 6ème, 1ère année, Licence 1"}
                    />
                  )}
                </Field>
                <Field label={<StaticText source={"Votre nom (parent ou tuteur)"} />}>
                  <Input
                    required
                    value={form.guardianName}
                    onChange={(event) => setForm({ ...form, guardianName: event.target.value })}
                    placeholder={__snaT("Ex. Clarisse Mabiala")} data-sna-i18n-placeholder={"Ex. Clarisse Mabiala"}
                  />
                </Field>
                <Field label={__snaT("Téléphone")}>
                  <Input
                    value={form.guardianPhone}
                    onChange={(event) => setForm({ ...form, guardianPhone: event.target.value })}
                    placeholder="+242 06 000 00 00"
                  />
                </Field>
                <Field label={<StaticText source={"E-mail du parent / tuteur"} />} required hint={__snaT("Obligatoire : la décision et les accès parent provisoires seront envoyés ici si l’inscription est finalisée.")}>
                  <Input
                    type="email"
                    required
                    maxLength={160}
                    value={form.guardianEmail}
                    onChange={(event) => setForm({ ...form, guardianEmail: event.target.value })}
                    placeholder="vous@exemple.com"
                  />
                </Field>
                <Field label={<StaticText source={"École précédente (facultatif)"} />}>
                  <Input
                    value={form.previousSchool}
                    onChange={(event) => setForm({ ...form, previousSchool: event.target.value })}
                    placeholder={__snaT("Ex. École Saint-Joseph")} data-sna-i18n-placeholder={"Ex. École Saint-Joseph"}
                  />
                </Field>
              </div>

              {/* Pièces jointes : bulletins, acte de naissance, dossier complet… */}
              <div className="pub-docs">
                <div className="pub-docs-head">
                  <strong><Paperclip size={15} />{<StaticText source={" Documents de l’enfant"} />}</strong>
                  <span className="tiny muted">{<StaticText source={"PDF ou photo · 1 Mo par document · "} />}{MAX_DOCS}{<StaticText source={" documents maximum"} />}</span>
                </div>
                <p className="tiny muted" style={{ margin: 0 }}>{<StaticText source={"Joignez les bulletins des années précédentes, l’acte de naissance, le certificat de scolarité : l’établissement prépare le dossier avant votre passage."} />}</p>

                {docs.length > 0 && (
                  <ul className="pub-docs-list">
                    {docs.map((doc) => (
                      <li key={doc.key}>
                        {doc.mime === 'application/pdf' ? <FileText size={16} /> : <ImageIcon size={16} />}
                        <div className="grow">
                          <div className="small"><strong>{doc.fileName}</strong> <span className="muted">· {humanSize(doc.size)}</span></div>
                          <Select
                            value={doc.kind}
                            onChange={(event) => setDocs((current) => current.map((item) => (
                              item.key === doc.key
                                ? { ...item, kind: event.target.value, label: DOC_KINDS.find((k) => k.id === event.target.value)?.label ?? item.label }
                                : item
                            )))}
                          >
                            {DOC_KINDS.map((kind) => <option key={kind.id} value={kind.id}>{__snaT(kind.label)}</option>)}
                          </Select>
                        </div>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label={__snaT("Retirer ce document")} data-sna-i18n-aria-label={"Retirer ce document"}
                          onClick={() => setDocs((current) => current.filter((item) => item.key !== doc.key))}
                        >
                          <X size={15} />
                        </button>
                      </li>
                    ))}
                  </ul>
                )}

                <label className="btn btn-secondary pub-docs-add">
                  <input
                    type="file"
                    accept="application/pdf,image/jpeg,image/png,image/webp"
                    multiple
                    onChange={(event) => { void onDocsPicked(event.target.files); event.currentTarget.value = ''; }}
                  />
                  <Paperclip size={15} />{<StaticText source={" Ajouter un document"} />}</label>
                {uploadError && <p className="form-alert"><ShieldCheck size={14} /> <span>{uploadError}</span></p>}
              </div>

              {fee > 0 && (
                <div className="pub-fee-note">
                  <Wallet size={16} />
                  <div>
                    <strong>{<StaticText source={"Frais de test : "} />}{fee.toLocaleString('fr-FR')} {school.currency}</strong>
                    <p className="small muted" style={{ margin: '2px 0 0' }}>
                      {school.testFeeNote ?? 'À régler après l’envoi de la demande : Mobile Money ou sur place.'}
                    </p>
                  </div>
                </div>
              )}

              <Field label={<StaticText source={"Message à l’établissement (facultatif)"} />}>
                <Textarea
                  rows={3}
                  value={form.notes}
                  onChange={(event) => setForm({ ...form, notes: event.target.value })}
                  placeholder={__snaT("Frais de scolarité, transport, besoin particulier…")} data-sna-i18n-placeholder={"Frais de scolarité, transport, besoin particulier…"}
                />
              </Field>

              <label className="checkbox">
                <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
                <span>{<StaticText source={"J’accepte que ces informations, la photo et les documents soient transmis à"} />}<strong> {school.name}</strong>{<StaticText source={" pour l’examen de la demande d’inscription."} />}</span>
              </label>

              {error && <p className="form-alert"><ShieldCheck size={15} /> <span>{error}</span></p>}

              <div className="row gap-10 wrap" style={{ marginTop: 4 }}>
                <Button type="submit" variant="primary" icon={Send} loading={submit.isPending} disabled={!school.admissionsOpen}>{<StaticText source={"Envoyer la demande"} />}</Button>
                <Link to="/ecoles" className="btn btn-ghost">{__snaT("Annuler")}</Link>
              </div>
            </form>
          </>
        )}
      </div>
    </Shell>
  );
}

/* --------------------------- Suivi du dossier ---------------------------- */

const STEPS = [
  { id: 'envoye', label: 'Demande envoyée' },
  { id: 'examen', label: 'Examen par l’établissement' },
  { id: 'test', label: 'Test / entretien' },
  { id: 'decision', label: 'Décision' },
];

function stepIndex(dossier: Dossier) {
  if (['acceptee', 'refusee', 'inscrite'].includes(dossier.status)) return 3;
  if (dossier.testDate) return 2;
  if (dossier.status === 'en_revue') return 1;
  return 0;
}

export function AdmissionTracking() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { token = '' } = useParams();
  const dossierOfflineScope = publicDossierScope(token);
  const paymentReturnHandled = useRef(false);
  const [paymentNotice, setPaymentNotice] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<string | null>(null);

  const { data, isLoading, refetch } = useQuery({
    queryKey: ['public', 'dossier', token],
    queryFn: () => get<{ dossier: Dossier }>(`/public/admissions/${token}`),
    enabled: Boolean(token),
    staleTime: 15_000,
  });

  const addDocs = useMutation({
    mutationFn: (documents: { kind: string; label: string; fileName: string; data: string }[]) => (
      post(`/public/admissions/${token}/documents`, { documents })
    ),
    onSuccess: (result) => {
      setUploaded(isOfflineQueued(result)
        ? `${result.localReference} — document(s) conservé(s) sur cet appareil; l’établissement ne les a pas encore reçus.`
        : 'Document(s) ajouté(s) au dossier.');
      setUploadError(null);
      void refetch();
    },
    onError: (err) => { setUploaded(null); setUploadError(err instanceof ApiError ? err.message : 'Envoi impossible.'); },
  });

  useEffect(() => {
    document.title = 'Suivi de mon dossier · School Net Academy';
  }, []);

  useEffect(() => {
    const onSynced = (event: Event) => {
      const detail = (event as CustomEvent<{ scopeKey?: string; path?: string }>).detail;
      if (detail?.scopeKey !== dossierOfflineScope || detail.path !== `/public/admissions/${token}/documents`) return;
      setUploaded('Document(s) transmis à l’établissement.');
      setUploadError(null);
      void refetch();
    };
    window.addEventListener('sna:offline-synced', onSynced);
    return () => window.removeEventListener('sna:offline-synced', onSynced);
  }, [dossierOfflineScope, refetch, token]);

  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get('paiement');
    if (!token || !result || paymentReturnHandled.current) return;
    paymentReturnHandled.current = true;
    url.searchParams.delete('paiement');
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`);
    if (result === 'annule') {
      setPaymentNotice('Paiement annulé. Aucun règlement n’est confirmé; vous pouvez reprendre le paiement depuis ce dossier.');
      return;
    }
    if (result !== 'succes') return;
    void post<{ check: string }>(`/public/admissions/${encodeURIComponent(token)}/confirm`, {})
      .then(({ check }) => {
        setPaymentNotice(check === 'paye'
          ? 'Paiement confirmé par Monerails.'
          : check === 'incoherent'
            ? 'Le montant ou la devise confirmés par Monerails ne correspondent pas au devis. Contactez l’établissement avant de payer à nouveau.'
            : check === 'echec'
              ? 'Monerails a indiqué un échec. Vous pouvez relancer une nouvelle tentative.'
              : 'Monerails n’a pas encore confirmé le paiement. Le dossier reste en attente; vérifiez à nouveau avant de payer par un autre moyen.');
        void refetch();
      })
      .catch(() => setPaymentNotice('Vérification Monerails indisponible pour le moment. Votre dossier reste en attente; réessayez lorsque la connexion revient.'));
  }, [paymentReturnHandled, refetch, token]);

  async function onPick(fileList: FileList | null) {
    if (!fileList?.length) return;
    const accepted = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
    const documents: { kind: string; label: string; fileName: string; data: string }[] = [];
    for (const file of Array.from(fileList)) {
      if (!accepted.includes(file.type)) { setUploadError(`${file.name} : format non accepté (PDF, JPG, PNG ou WebP).`); continue; }
      if (file.size > MAX_DOC_BYTES) { setUploadError(`${file.name} est trop lourd : 1 Mo maximum.`); continue; }
      try {
        const data = await readAsDataUrl(file);
        documents.push({ kind: file.type === 'application/pdf' ? 'dossier' : 'autre', label: file.name.replace(/\.[^.]+$/, ''), fileName: file.name, data });
      } catch { setUploadError(`${file.name} n’a pas pu être lu.`); }
    }
    if (documents.length) addDocs.mutate(documents);
  }

  const dossier = data?.dossier;

  if (isLoading) {
    return <Shell offlineScope={dossierOfflineScope}><div className="pub-body"><div className="pub-card skeleton" style={{ height: 200 }} /></div></Shell>;
  }

  if (!dossier) {
    return (
      <Shell offlineScope={dossierOfflineScope}>
        <div className="pub-body">
          <div className="pub-empty">
            <ClipboardList size={22} />
            <strong>{<StaticText source={"Dossier introuvable"} />}</strong>
            <p className="small muted">{<StaticText source={"Vérifiez le lien reçu par e-mail après l’envoi de la demande."} />}</p>
            <Link to="/ecoles" className="btn btn-secondary"><ArrowLeft size={15} />{<StaticText source={" Revenir à l’annuaire"} />}</Link>
          </div>
        </div>
      </Shell>
    );
  }

  const current = stepIndex(dossier);
  const statusLabel = dossier.status === 'acceptee' ? 'Dossier accepté'
    : dossier.status === 'refusee' ? 'Dossier non retenu'
      : dossier.status === 'inscrite' ? 'Inscription confirmée'
        : dossier.status === 'en_revue' ? 'En cours d’examen'
          : 'En attente de traitement';

  return (
    <Shell offlineScope={dossierOfflineScope}>
      <div className="pub-body">
        <div className="pub-dossier">
          <div className="pub-dossier-head">
            {dossier.photoThumb
              ? <img src={dossier.photoThumb} alt="" className="pub-dossier-photo" />
              : <span className="pub-dossier-photo placeholder"><Users size={20} /></span>}
            <div className="grow">
              <span className="pub-eyebrow"><ClipboardList size={13} />{<StaticText source={" Dossier "} />}{dossier.reference}</span>
              <h1 style={{ fontSize: 24, margin: '6px 0 2px' }}>{dossier.studentName}</h1>
              <p className="small muted" style={{ margin: 0 }}>
                {dossier.level} · {dossier.school.name}
                {dossier.school.city ? ` (${dossier.school.city})` : ''}
              </p>
            </div>
            <span className="pub-status open">{__snaT(statusLabel)}</span>
          </div>

          <ol className="pub-steps">
            {STEPS.map((step, index) => (
              <li key={step.id} className={index <= current ? 'done' : ''}>
                <span className="dot">{index <= current ? <Check size={12} /> : index + 1}</span>
                {__snaT(step.label)}
              </li>
            ))}
          </ol>

          {(dossier.testDate || dossier.testPlace) && (
            <div className="callout note" style={{ marginBottom: 14 }}>
              <CalendarDays size={17} />
              <div>
                <strong>{<StaticText source={"Convocation au test"} />}</strong>
                <p className="small" style={{ margin: '2px 0 0' }}>
                  {dossier.testDate}{dossier.testTime ? ` ${__snaT('à')} ${dossier.testTime}` : ''}
                  {dossier.testPlace ? ` — ${dossier.testPlace}` : ''}
                  {dossier.testNote ? `. ${dossier.testNote}` : ''}
                </p>
              </div>
            </div>
          )}

          {dossier.status === 'refusee' && (
            <div className="callout warning" style={{ marginBottom: 14 }}>
              <ShieldCheck size={17} />
              <div>
                <strong>{<StaticText source={"Décision de l’établissement"} />}</strong>
                <p className="small" style={{ margin: '2px 0 0' }}>
                  {dossier.decisionNote ?? 'Le dossier n’a pas été retenu cette fois-ci.'}
                </p>
              </div>
            </div>
          )}

          <FeePanel
            token={token}
            amount={Number(dossier.testFee ?? 0)}
            currency={dossier.school.currency}
            status={dossier.testFeeStatus}
            online={dossier.onlinePayment ?? null}
            note={dossier.school.testFeeNote}
            onPaid={() => { void refetch(); }}
          />

          <div className="pub-docs" style={{ marginTop: 14 }}>
            <div className="pub-docs-head">
              <strong><Paperclip size={15} /> {__snaT("Pièces jointes")}</strong>
              <span className="tiny muted">{dossier.documents.length}{<StaticText source={" document(s)"} />}</span>
            </div>
            {dossier.documents.length ? (
              <ul className="pub-docs-list">
                {dossier.documents.map((doc) => (
                  <li key={doc.id}>
                    {doc.mime === 'application/pdf' ? <FileText size={16} /> : <ImageIcon size={16} />}
                    <div className="grow">
                      <div className="small"><strong>{doc.label}</strong></div>
                      <div className="tiny muted">{doc.fileName} · {humanSize(doc.size)}</div>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="small muted" style={{ margin: 0 }}>{<StaticText source={"Aucune pièce jointe pour l’instant."} />}</p>
            )}
            <label className="btn btn-secondary pub-docs-add">
              <input
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                multiple
                onChange={(event) => { void onPick(event.target.files); event.currentTarget.value = ''; }}
              />
              <Paperclip size={15} /> {__snaT(addDocs.isPending ? 'Envoi…' : 'Ajouter un document')}
            </label>
            {uploaded && <p className="small" style={{ color: 'var(--primary-700)', margin: 0 }}>{uploaded}</p>}
            {uploadError && <p className="form-alert"><ShieldCheck size={14} /> <span>{uploadError}</span></p>}
          </div>

          <div className="pub-note" style={{ marginTop: 16 }}>
            <ShieldCheck size={16} />
            <div>
              <strong>{<StaticText source={"L’établissement reste décisionnaire."} />}</strong>
              <p className="small">{<StaticText source={"Ce lien est personnel : conservez-le pour suivre le dossier. Les informations et les documents ne sont visibles que par "} />}{dossier.school.name}.
              </p>
            </div>
          </div>
        </div>
      </div>
    </Shell>
  );
}
