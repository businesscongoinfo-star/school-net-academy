import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  ArrowLeft, ArrowRight, BookOpen, Building2, CheckCircle2, GraduationCap, Mail, MapPin,
  Search, School, Send, ShieldCheck, Smartphone, Users, X,
} from 'lucide-react';
import { ApiError, get, post, qs } from '../lib/api';
import { Logo } from '../components/logo';
import { Button, Field, Input, Select, Textarea } from '../components/ui';
import { formatNumber } from '../lib/format';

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

function Shell({ children }: { children: React.ReactNode }) {
  return (
    <div className="pub">
      <header className="pub-nav">
        <Link to="/" className="row gap-10"><Logo /></Link>
        <nav className="pub-links">
          <Link to="/">Accueil</Link>
          <Link to="/ecoles" className="active">Écoles &amp; universités</Link>
        </nav>
        <div className="pub-nav-actions">
          <Link to="/connexion" className="btn btn-ghost">Se connecter</Link>
          <Link to="/inscription" className="btn btn-primary">Inscrire mon établissement</Link>
        </div>
      </header>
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
  const [search, setSearch] = useState('');
  const [kind, setKind] = useState('');

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['public', 'schools'],
    queryFn: () => get<DirectoryPayload>('/public/schools'),
    staleTime: 60_000,
  });

  const items = useMemo(() => {
    const term = search.trim().toLowerCase();
    return (data?.items ?? [])
      .filter((school) => (kind ? school.kind === kind : true))
      .filter((school) => {
        if (!term) return true;
        return `${school.name} ${school.city ?? ''} ${school.country}`.toLowerCase().includes(term);
      });
  }, [data, search, kind]);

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
            <Button variant="secondary" onClick={() => refetch()}>Réessayer</Button>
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

const emptyForm = {
  studentName: '', birthDate: '', gender: 'F', level: '', guardianName: '',
  guardianPhone: '', guardianEmail: '', previousSchool: '', notes: '',
};

export function SchoolProfile() {
  const { id = '' } = useParams();
  const navigate = useNavigate();
  const [form, setForm] = useState({ ...emptyForm });
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ reference: string; message: string; duplicate?: boolean } | null>(null);

  const { data, isLoading, isError } = useQuery({
    queryKey: ['public', 'school', id],
    queryFn: () => get<SchoolPayload>(`/public/schools/${id}`),
    enabled: Boolean(id),
  });

  const submit = useMutation({
    mutationFn: () => post<{ reference: string; message: string; duplicate?: boolean }>(
      `/public/schools/${id}/admissions`,
      {
        ...form,
        birthDate: form.birthDate || null,
        guardianPhone: form.guardianPhone || null,
        guardianEmail: form.guardianEmail || null,
        previousSchool: form.previousSchool || null,
        notes: form.notes || null,
        consent,
      },
    ),
    onSuccess: (result) => { setDone(result); setError(null); },
    onError: (err) => setError(err instanceof ApiError ? err.message : 'Envoi impossible. Réessayez dans un instant.'),
  });

  const school = data?.school;

  // L’onglet du navigateur prend le nom de l’établissement (partage, historique).
  useEffect(() => {
    if (school?.name) {
      document.title = `${school.name} · School Net Academy`;
      return () => { document.title = 'Écoles & universités · School Net Academy'; };
    }
    return undefined;
  }, [school?.name]);

  const submitForm = (event: React.FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!form.studentName.trim() || form.studentName.trim().length < 3) { setError("Indiquez le nom complet de l'enfant."); return; }
    if (!form.level.trim()) { setError('Choisissez le niveau souhaité.'); return; }
    if (!form.guardianName.trim()) { setError('Indiquez votre nom.'); return; }
    if (!form.guardianEmail.trim() && !form.guardianPhone.trim()) {
      setError('Indiquez un e-mail ou un téléphone : c’est par là que l’établissement vous répond.');
      return;
    }
    if (!consent) { setError('Merci d’accepter la transmission de la demande à l’établissement.'); return; }
    submit.mutate();
  };

  if (isLoading) {
    return <Shell><div className="pub-body"><div className="pub-card skeleton" style={{ minHeight: 220 }} /></div></Shell>;
  }

  if (isError || !school) {
    return (
      <Shell>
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

  return (
    <Shell>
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
          </aside>
        </div>

        {done ? (
          <div className="pub-done">
            <CheckCircle2 size={26} />
            <h2>{done.duplicate ? 'Demande déjà transmise' : 'Demande transmise !'}</h2>
            <p>
              Référence <strong>{done.reference}</strong> — {done.message}
            </p>
            <p className="small muted">
              {done.duplicate
                ? 'Aucune nouvelle demande n’a été créée : le dossier est déjà en cours d’examen.'
                : `L’établissement examine le dossier. La réponse vous sera envoyée${form.guardianEmail ? ` à ${form.guardianEmail}` : ' par téléphone'}.`}
            </p>
            <div className="row gap-10 wrap" style={{ justifyContent: 'center', marginTop: 6 }}>
              <Link to="/ecoles" className="btn btn-secondary">Voir d’autres établissements</Link>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => { setDone(null); setForm({ ...emptyForm }); setConsent(false); }}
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
                L’établissement reçoit la demande immédiatement et décide de l’accepter ou non.
              </p>

              <div className="grid grid-2" style={{ gap: 14 }}>
                <Field label="Nom complet de l’enfant" hint="Tel qu’il figurera sur le bulletin.">
                  <Input
                    required
                    value={form.studentName}
                    onChange={(event) => setForm({ ...form, studentName: event.target.value })}
                    placeholder="Ex. Jean Mabiala"
                  />
                </Field>
                <Field label="Date de naissance">
                  <Input
                    type="date"
                    value={form.birthDate}
                    onChange={(event) => setForm({ ...form, birthDate: event.target.value })}
                  />
                </Field>
                <Field label="Sexe">
                  <Select value={form.gender} onChange={(event) => setForm({ ...form, gender: event.target.value })}>
                    <option value="F">Fille</option>
                    <option value="M">Garçon</option>
                  </Select>
                </Field>
                <Field label="Niveau souhaité">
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
                <Field label="Téléphone">
                  <Input
                    value={form.guardianPhone}
                    onChange={(event) => setForm({ ...form, guardianPhone: event.target.value })}
                    placeholder="+242 06 000 00 00"
                  />
                </Field>
                <Field label="E-mail" hint="La décision de l’établissement arrive ici.">
                  <Input
                    type="email"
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
                  J’accepte que ces informations soient transmises à <strong>{school.name}</strong> pour
                  l’examen de la demande d’inscription.
                </span>
              </label>

              {error && <p className="form-alert"><ShieldCheck size={15} /> <span>{error}</span></p>}

              <div className="row gap-10 wrap" style={{ marginTop: 4 }}>
                <Button type="submit" variant="primary" icon={Send} loading={submit.isPending} disabled={!school.admissionsOpen}>
                  Envoyer la demande
                </Button>
                <Link to="/ecoles" className="btn btn-ghost">Annuler</Link>
              </div>
            </form>
          </>
        )}
      </div>
    </Shell>
  );
}
