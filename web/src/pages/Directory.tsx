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
import { isOfflineQueued, publicAdmissionScope, publicDossierScope } from '../lib/offline';
import { OfflineStatus } from '../components/offline-status';
import { Logo } from '../components/logo';
import { MonerailsCoverage } from '../components/monerails-coverage';
import { Button, Field, Input, Select, Textarea } from '../components/ui';
import { formatNumber } from '../lib/format';
import { preparePhoto } from '../lib/image';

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
          <Link to="/ecoles" className="active">Écoles &amp; universités</Link>
        </nav>
        <div className="pub-nav-actions">
          <Link to="/connexion" className="btn btn-ghost">{__snaT("Se connecter")}</Link>
          <Link to="/inscription" className="btn btn-primary">Inscrire mon établissement</Link>
        </div>
        <button className="pub-menu-toggle lp-menu-toggle" type="button" aria-expanded={menuOpen} aria-controls="pub-mobile-menu" aria-label={menuOpen ? 'Fermer le menu' : 'Ouvrir le menu'} onClick={() => setMenuOpen(!menuOpen)}>{menuOpen ? <X size={22} /> : <Menu size={22} />}</button>
        {menuOpen && <nav id="pub-mobile-menu" className="lp-mobile-menu" aria-label="Navigation mobile" onKeyDown={(event) => { if (event.key === 'Escape') setMenuOpen(false); }}>
          <Link to="/" onClick={() => setMenuOpen(false)}>{__snaT("Accueil")}</Link>
          <Link to="/ecoles" onClick={() => setMenuOpen(false)}>Écoles & universités</Link>
          <Link to="/connexion" onClick={() => setMenuOpen(false)}>{__snaT("Se connecter")}</Link>
          <Link className="lp-mobile-cta" to="/inscription" onClick={() => setMenuOpen(false)}>Inscrire mon établissement <ArrowRight size={16} /></Link>
        </nav>}
      </header>
      <OfflineStatus scopeKey={offlineScope} publicMode />
      {children}
      <footer className="pub-foot">
        <span>© {new Date().getFullYear()} School Net Academy</span>
        <span className="row gap-14">
          <Link to="/conditions">Conditions</Link>
          <Link to="/confidentialite">Confidentialité</Link>
          <Link to="/connexion">Connexion</Link>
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
      .filter((school) => {
        if (!term) return true;
        return `${school.name} ${school.city ?? ''} ${school.country}`.toLowerCase().includes(term);
      });
  }, [data, search, kind, isError]);

  return (
    <Shell>
      <section className="pub-hero">
        <span className="pub-eyebrow"><ShieldCheck size={13} /> Inscription en ligne, décision de l’établissement</span>
        <h1>L’école ou l’université de votre enfant, en quelques clics.</h1>
        <p className="pub-lead">
          Choisissez un établissement, déposez la demande d’inscription de votre enfant et suivez la
          décision : chaque école examine les dossiers et vous répond par e-mail ou téléphone.
        </p>

        <div className="pub-search">
          <Search size={17} />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Nom de l’établissement, ville, pays…"
            aria-label="Rechercher un établissement"
          />
          {search && (
            <button type="button" className="input-reveal" onClick={() => setSearch('')} aria-label="Effacer la recherche">
              <X size={16} />
            </button>
          )}
        </div>

        <div className="pub-chips">
          <button type="button" className={kind === '' ? 'chip active' : 'chip'} onClick={() => setKind('')}>
            Tout{data ? ` (${data.total})` : ''}
          </button>
          {(data?.kinds ?? []).map((option) => (
            <button
              key={option.id}
              type="button"
              className={kind === option.id ? 'chip active' : 'chip'}
              onClick={() => setKind(option.id)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </section>

      <section className="pub-body">
        <div className="pub-body-head">
          <h2>
            {isLoading
              ? 'Chargement des établissements…'
              : isError
                ? 'Annuaire momentanément indisponible'
                : `${items.length} établissement${items.length > 1 ? 's' : ''} disponible${items.length > 1 ? 's' : ''}`}
          </h2>
          {!isLoading && !isError && (
            <span className="tiny muted">{data?.open ?? 0} ouvert(s) aux demandes d’inscription</span>
          )}
        </div>

        {isLoading && <div className="pub-grid">{[0, 1, 2, 3].map((key) => <div key={key} className="pub-card skeleton" />)}</div>}

        {isError && (
          <div className="form-alert pub-retry">
            <span>L’annuaire n’a pas pu être chargé. Vérifiez votre connexion puis réessayez.</span>
            <Button variant="secondary" onClick={() => refetch()}>{__snaT("Réessayer")}</Button>
          </div>
        )}

        {!isLoading && !isError && !items.length && (
          <div className="pub-empty">
            <Building2 size={22} />
            <strong>Aucun établissement ne correspond à cette recherche.</strong>
            <p className="small muted">Essayez un autre nom, une autre ville, ou créez l’espace de votre établissement.</p>
            <Link to="/inscription" className="btn btn-primary">Inscrire mon établissement <ArrowRight size={15} /></Link>
          </div>
        )}

        <div className="pub-grid">
          {items.map((school) => {
            const Icon = kindIcon(school.kind);
            return (
              <article key={school.id} className="pub-card">
                <div className="pub-card-top">
                  <span className={`pub-badge ${school.kind}`}><Icon size={15} /> {school.kindLabel}</span>
                  <span className={school.admissionsOpen ? 'pub-status open' : 'pub-status closed'}>
                    {school.admissionsOpen ? 'Inscriptions ouvertes' : 'Inscriptions fermées'}
                  </span>
                </div>
                <h3>{school.name}</h3>
                <p className="pub-place">
                  <MapPin size={14} /> {[school.city, school.country].filter(Boolean).join(' · ')}
                </p>
                <p className="pub-text">
                  {school.presentation
                    ?? `Établissement référencé sur School Net Academy${school.city ? ` — ${school.city}` : ''}.`}
                </p>
                {hasCounts(school) ? (
                  <div className="pub-stats">
                    <span><Users size={14} /> {formatNumber(school.counts.students)} élèves</span>
                    <span><BookOpen size={14} /> {formatNumber(school.counts.classes)} classes</span>
                    <span>{formatNumber(school.counts.teachers)} enseignants</span>
                  </div>
                ) : (
                  <p className="pub-stats-empty">Effectifs non encore publiés par l’établissement.</p>
                )}
                <div className="pub-card-actions">
                  <Link to={`/ecoles/${school.id}`} className={school.admissionsOpen ? 'btn btn-primary' : 'btn btn-secondary'}>
                    {school.admissionsOpen ? 'Inscrire mon enfant' : 'Voir la fiche'} <ArrowRight size={15} />
                  </Link>
                </div>
              </article>
            );
          })}
        </div>

        <div className="pub-note">
          <ShieldCheck size={16} />
          <div>
            <strong>Vos données restent entre vous et l’établissement.</strong>
            <p className="small">
              La demande est transmise uniquement à l’école choisie ; aucune autre structure ne la voit.
              L’établissement peut la refuser, vous en êtes informé(e) par e-mail.
            </p>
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

/** Bloc « frais de test » : état + règlement Mobile Money ou sur place. */
function FeePanel({
  token, amount, currency, status, note, online, onPaid,
}: {
  token: string; amount: number; currency: string; status: string; note?: string | null;
  online?: {
    available: boolean; provider?: string; reason?: string;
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

  return (
    <div className="pub-fee">
      <div className="pub-fee-head">
        <Wallet size={16} />
        <strong>{amount.toLocaleString('fr-FR')} {currency}</strong>
        <span className={status === 'paye' ? 'pub-status open' : 'pub-status closed'}>{FEE_LABELS[status] ?? status}</span>
      </div>
      {note && <p className="small muted" style={{ margin: '2px 0 0' }}>{note}</p>}
      {status !== 'paye' && status !== 'exonere' && (
        <>
          {online?.available ? (
            <>
              <MonerailsCoverage />
              <Field label="Opérateur Mobile Money">
                <Select value={operator} disabled={!operators.length} onChange={(event) => setOperator(event.target.value)}>
                  {operators.map((item) => <option key={item.code} value={item.code}>{item.label} · collecte {item.collectionBps / 100} %</option>)}
                </Select>
              </Field>
              {quote.isLoading && <p className="tiny muted">Calcul du devis Monerails…</p>}
              {quote.isError && <p className="form-alert">Aucun tarif public vérifié. Le paiement en ligne est bloqué.</p>}
              {quote.data && <div className="callout info">
                <strong>Devis avant paiement</strong>
                <p>Frais scolaires : {formatNumber(quote.data.principalMinor)} {currency}</p>
                <p>Collecte + retrait Monerails : {formatNumber(quote.data.surchargeMinor)} {currency}</p>
                <p className="strong">Total à payer : {formatNumber(quote.data.totalMinor)} {currency}</p>
                <p className="tiny muted">{quote.data.operatorLabel} · collecte {formatNumber(quote.data.collectionFeeMinor)} · réserve retrait {formatNumber(quote.data.payoutFeeMinor)} {currency}. Le montant réel sera confirmé par Monerails.</p>
              </div>}
            </>
          ) : (
            <>
              <p className="tiny muted">Paiement Mobile Money déclaré à l’établissement ; il devra être confirmé par son équipe.</p>
              <div className="pub-fee-grid">
                <Field label="Réseau Mobile Money">
                  <Select value={provider} onChange={(event) => setProvider(event.target.value as 'mtn' | 'airtel' | 'orange')}>
                    <option value="mtn">MTN</option>
                    <option value="airtel">Airtel</option>
                    <option value="orange">Orange</option>
                  </Select>
                </Field>
                <Field label="Numéro de paiement">
                  <Input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="+242 06 000 00 00" />
                </Field>
              </div>
            </>
          )}
          <div className="row gap-8 wrap">
            {online?.available ? (
              <Button variant="primary" icon={CreditCard} loading={pay.isPending}
                disabled={!quote.data || pay.isPending} onClick={() => pay.mutate('en_ligne')}>
                Payer en ligne ({formatNumber(quote.data?.totalMinor ?? 0)} {currency})
              </Button>
            ) : (
              <Button variant="primary" icon={Wallet} loading={pay.isPending} onClick={() => pay.mutate('momo')}>
                Payer par Mobile Money
              </Button>
            )}
            <Button variant="secondary" loading={pay.isPending} onClick={() => pay.mutate('sur_place')}>
              Je réglerai sur place
            </Button>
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
            <strong>Cet établissement n’est pas disponible.</strong>
            <p className="small muted">Il a peut-être été retiré de l’annuaire.</p>
            <Link to="/ecoles" className="btn btn-secondary"><ArrowLeft size={15} /> Revenir à l’annuaire</Link>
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
          <ArrowLeft size={14} /> Tous les établissements
        </button>

        <div className="pub-profile">
          <div className="grow">
            <span className={`pub-badge ${school.kind}`}><Icon size={15} /> {school.kindLabel}</span>
            <h1>{school.name}</h1>
            <p className="pub-place"><MapPin size={14} /> {[school.city, school.country].filter(Boolean).join(' · ')}</p>
            <p className="pub-text" style={{ marginTop: 10 }}>
              {school.presentation ?? `Établissement utilisant School Net Academy pour la scolarité, les paiements et la communication avec les familles${school.city ? ` (${school.city})` : ''}.`}
            </p>
            {hasCounts(school) && (
              <div className="pub-stats">
                <span><Users size={14} /> {formatNumber(school.counts.students)} élèves</span>
                <span><BookOpen size={14} /> {formatNumber(school.counts.classes)} classes</span>
                <span>{formatNumber(school.counts.teachers)} enseignants</span>
              </div>
            )}
          </div>
          <aside className="pub-contact">
            <strong>Contacter l’établissement</strong>
            {data?.contact.phone && <a href={`tel:${data.contact.phone}`}><Smartphone size={14} /> {data.contact.phone}</a>}
            {data?.contact.email && <a href={`mailto:${data.contact.email}`}><Mail size={14} /> {data.contact.email}</a>}
            {!data?.contact.phone && !data?.contact.email && <span className="tiny muted">Coordonnées non publiées.</span>}
            <span className={school.admissionsOpen ? 'pub-status open' : 'pub-status closed'}>
              {school.admissionsOpen ? 'Demandes en ligne ouvertes' : 'Demandes en ligne fermées'}
            </span>
            {fee > 0 && (
              <span className="pub-fee-tag"><Wallet size={13} /> Frais de test {fee.toLocaleString('fr-FR')} {school.currency}</span>
            )}
          </aside>
        </div>

        {done ? (
          <div className="pub-done">
            <CheckCircle2 size={26} />
            <h2>{done.offlineQueued
              ? 'Demande enregistrée sur cet appareil'
              : done.duplicate ? 'Demande déjà transmise' : 'Demande transmise !'}</h2>
            <p>{done.offlineQueued ? 'Référence locale' : __snaT('Référence')} <strong>{done.reference}</strong> — {done.message}</p>
            <p className="small muted">
              {done.offlineQueued
                ? 'Attention : l’établissement n’a pas encore reçu ce dossier. Gardez cet appareil et ne videz pas les données du navigateur; le formulaire, la photo et les pièces jointes seront envoyés automatiquement au retour du réseau.'
                : done.duplicate
                  ? 'Aucune nouvelle demande n’a été créée : le dossier est déjà en cours d’examen.'
                  : `L’établissement examine le dossier. La réponse et, si l’inscription est finalisée, vos accès parent seront envoyés à ${form.guardianEmail}.`}
            </p>
            {(done.documents?.length ?? 0) > 0 && (
              <p className="small muted">
                {done.documents!.length} pièce(s) jointe(s) : {done.documents!.map((doc) => doc.label).join(' · ')}
              </p>
            )}
            {done.token && Number(done.testFee ?? 0) > 0 && (
              <FeePanel
                token={done.token}
                amount={Number(done.testFee)}
                currency={school.currency}
                status={done.testFeeStatus ?? 'a_payer'}
                note={done.testFeeNote ?? null}
              />
            )}
            <div className="row gap-10 wrap" style={{ justifyContent: 'center', marginTop: 6 }}>
              {done.token && (
                <Link to={`/dossier/${done.token}`} className="btn btn-secondary">
                  <ClipboardList size={15} /> Suivre mon dossier
                </Link>
              )}
              <Link to="/ecoles" className="btn btn-secondary">Voir d’autres établissements</Link>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  setDone(null); setForm({ ...emptyForm }); setConsent(false);
                  setPhoto(null); setDocs([]); setUploadError(null);
                }}
              >
                Inscrire un autre enfant
              </button>
            </div>
          </div>
        ) : (
          <>
            {!school.admissionsOpen && (
              <div className="callout warning" style={{ marginBottom: 16 }}>
                <ShieldCheck size={17} />
                <div>
                  <strong>Les demandes en ligne sont fermées</strong>
                  <p className="small">
                    Cet établissement ne reçoit pas de demande par ce formulaire en ce moment.
                    Contactez-le directement pour connaître la procédure.
                  </p>
                </div>
              </div>
            )}

            <form className="pub-form" onSubmit={submitForm}>
              <h2>Demande d’inscription</h2>
              <p className="small muted" style={{ marginTop: -6, marginBottom: 6 }}>
                L’établissement reçoit la demande, la photo et les pièces jointes dès que la connexion le permet.
              </p>

              <div className="pub-photo-row">
                <label className="pub-photo-pick">
                  <input
                    type="file"
                    accept="image/*"
                    capture="user"
                    onChange={(event) => onPhotoPicked(event.target.files?.[0])}
                  />
                  {photo
                    ? <img src={photo.photoThumb} alt="Photo de l’enfant" />
                    : <span><Camera size={20} /><br />Photo de l’enfant</span>}
                </label>
                <div className="grow">
                  <strong className="small">Photo d’identité de l’enfant</strong>
                  <p className="tiny muted" style={{ margin: '4px 0 0' }}>
                    Facultative mais recommandée : elle apparaît sur le dossier et sur la carte scolaire
                    après l’inscription. Prenez la photo avec votre téléphone.
                  </p>
                  {photo && (
                    <button type="button" className="link-btn tiny" onClick={() => setPhoto(null)}>
                      <X size={12} /> Retirer la photo
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-2" style={{ gap: 14 }}>
                <Field label="Nom complet de l’enfant" hint="Tel qu’il figurera sur le bulletin.">
                  <Input
                    required
                    value={form.studentName}
                    onChange={(event) => setForm({ ...form, studentName: event.target.value })}
                    placeholder="Ex. Jean Mabiala"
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
                    <option value="F">Fille</option>
                    <option value="M">Garçon</option>
                  </Select>
                </Field>
                <Field label={__snaT("Niveau souhaité")}>
                  {data?.levels.length ? (
                    <Select value={form.level} onChange={(event) => setForm({ ...form, level: event.target.value })} required>
                      <option value="">Choisir un niveau…</option>
                      {data.levels.map((level) => <option key={level} value={level}>{level}</option>)}
                      <option value="Autre">Autre / à préciser</option>
                    </Select>
                  ) : (
                    <Input
                      required
                      value={form.level}
                      onChange={(event) => setForm({ ...form, level: event.target.value })}
                      placeholder="Ex. 6ème, 1ère année, Licence 1"
                    />
                  )}
                </Field>
                <Field label="Votre nom (parent ou tuteur)">
                  <Input
                    required
                    value={form.guardianName}
                    onChange={(event) => setForm({ ...form, guardianName: event.target.value })}
                    placeholder="Ex. Clarisse Mabiala"
                  />
                </Field>
                <Field label={__snaT("Téléphone")}>
                  <Input
                    value={form.guardianPhone}
                    onChange={(event) => setForm({ ...form, guardianPhone: event.target.value })}
                    placeholder="+242 06 000 00 00"
                  />
                </Field>
                <Field label="E-mail du parent / tuteur" required hint="Obligatoire : la décision et les accès parent provisoires seront envoyés ici si l’inscription est finalisée.">
                  <Input
                    type="email"
                    required
                    maxLength={160}
                    value={form.guardianEmail}
                    onChange={(event) => setForm({ ...form, guardianEmail: event.target.value })}
                    placeholder="vous@exemple.com"
                  />
                </Field>
                <Field label="École précédente (facultatif)">
                  <Input
                    value={form.previousSchool}
                    onChange={(event) => setForm({ ...form, previousSchool: event.target.value })}
                    placeholder="Ex. École Saint-Joseph"
                  />
                </Field>
              </div>

              {/* Pièces jointes : bulletins, acte de naissance, dossier complet… */}
              <div className="pub-docs">
                <div className="pub-docs-head">
                  <strong><Paperclip size={15} /> Documents de l’enfant</strong>
                  <span className="tiny muted">PDF ou photo · 1 Mo par document · {MAX_DOCS} documents maximum</span>
                </div>
                <p className="tiny muted" style={{ margin: 0 }}>
                  Joignez les bulletins des années précédentes, l’acte de naissance, le certificat de
                  scolarité : l’établissement prépare le dossier avant votre passage.
                </p>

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
                            {DOC_KINDS.map((kind) => <option key={kind.id} value={kind.id}>{kind.label}</option>)}
                          </Select>
                        </div>
                        <button
                          type="button"
                          className="icon-btn"
                          aria-label="Retirer ce document"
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
                  <Paperclip size={15} /> Ajouter un document
                </label>
                {uploadError && <p className="form-alert"><ShieldCheck size={14} /> <span>{uploadError}</span></p>}
              </div>

              {fee > 0 && (
                <div className="pub-fee-note">
                  <Wallet size={16} />
                  <div>
                    <strong>Frais de test : {fee.toLocaleString('fr-FR')} {school.currency}</strong>
                    <p className="small muted" style={{ margin: '2px 0 0' }}>
                      {school.testFeeNote ?? 'À régler après l’envoi de la demande : Mobile Money ou sur place.'}
                    </p>
                  </div>
                </div>
              )}

              <Field label="Message à l’établissement (facultatif)">
                <Textarea
                  rows={3}
                  value={form.notes}
                  onChange={(event) => setForm({ ...form, notes: event.target.value })}
                  placeholder="Frais de scolarité, transport, besoin particulier…"
                />
              </Field>

              <label className="checkbox">
                <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
                <span>
                  J’accepte que ces informations, la photo et les documents soient transmis à
                  <strong> {school.name}</strong> pour l’examen de la demande d’inscription.
                </span>
              </label>

              {error && <p className="form-alert"><ShieldCheck size={15} /> <span>{error}</span></p>}

              <div className="row gap-10 wrap" style={{ marginTop: 4 }}>
                <Button type="submit" variant="primary" icon={Send} loading={submit.isPending} disabled={!school.admissionsOpen}>
                  Envoyer la demande
                </Button>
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
            <strong>Dossier introuvable</strong>
            <p className="small muted">Vérifiez le lien reçu par e-mail après l’envoi de la demande.</p>
            <Link to="/ecoles" className="btn btn-secondary"><ArrowLeft size={15} /> Revenir à l’annuaire</Link>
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
              <span className="pub-eyebrow"><ClipboardList size={13} /> Dossier {dossier.reference}</span>
              <h1 style={{ fontSize: 24, margin: '6px 0 2px' }}>{dossier.studentName}</h1>
              <p className="small muted" style={{ margin: 0 }}>
                {dossier.level} · {dossier.school.name}
                {dossier.school.city ? ` (${dossier.school.city})` : ''}
              </p>
            </div>
            <span className="pub-status open">{statusLabel}</span>
          </div>

          <ol className="pub-steps">
            {STEPS.map((step, index) => (
              <li key={step.id} className={index <= current ? 'done' : ''}>
                <span className="dot">{index <= current ? <Check size={12} /> : index + 1}</span>
                {step.label}
              </li>
            ))}
          </ol>

          {(dossier.testDate || dossier.testPlace) && (
            <div className="callout note" style={{ marginBottom: 14 }}>
              <CalendarDays size={17} />
              <div>
                <strong>Convocation au test</strong>
                <p className="small" style={{ margin: '2px 0 0' }}>
                  {dossier.testDate}{dossier.testTime ? ` à ${dossier.testTime}` : ''}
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
                <strong>Décision de l’établissement</strong>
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
              <span className="tiny muted">{dossier.documents.length} document(s)</span>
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
              <p className="small muted" style={{ margin: 0 }}>Aucune pièce jointe pour l’instant.</p>
            )}
            <label className="btn btn-secondary pub-docs-add">
              <input
                type="file"
                accept="application/pdf,image/jpeg,image/png,image/webp"
                multiple
                onChange={(event) => { void onPick(event.target.files); event.currentTarget.value = ''; }}
              />
              <Paperclip size={15} /> {addDocs.isPending ? 'Envoi…' : 'Ajouter un document'}
            </label>
            {uploaded && <p className="small" style={{ color: 'var(--primary-700)', margin: 0 }}>{uploaded}</p>}
            {uploadError && <p className="form-alert"><ShieldCheck size={14} /> <span>{uploadError}</span></p>}
          </div>

          <div className="pub-note" style={{ marginTop: 16 }}>
            <ShieldCheck size={16} />
            <div>
              <strong>L’établissement reste décisionnaire.</strong>
              <p className="small">
                Ce lien est personnel : conservez-le pour suivre le dossier. Les informations et les
                documents ne sont visibles que par {dossier.school.name}.
              </p>
            </div>
          </div>
        </div>
      </div>
    </Shell>
  );
}
