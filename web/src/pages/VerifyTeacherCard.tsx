import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowRight, BadgeCheck, BriefcaseBusiness, CalendarClock, IdCard, Lock, ShieldAlert, ShieldCheck,
} from 'lucide-react';
import { Logo } from '../components/logo';
import { useAuth } from '../lib/auth';
import { formatDate, formatDateTime } from '../lib/format';

interface VerifyTeacherResponse {
  verified: boolean;
  reason: string;
  kind?: 'staff' | string;
  message?: string;
  card?: {
    code: string;
    name: string;
    firstName: string;
    lastNameInitial: string;
    employeeNumber: string | null;
    subject: string;
    photo: string | null;
    status: 'actif' | 'conge' | 'parti' | string;
    issuedAt: string | null;
  };
  school?: { name: string; short: string; city: string; logo?: string | null };
  checkedAt?: string;
  notice?: string;
}

/** Vérification publique d'un badge enseignant à partir de son QR. */
export function VerifyTeacherCard() {
  const { code = '' } = useParams();
  const { user } = useAuth();
  const [state, setState] = useState<{
    loading: boolean; data: VerifyTeacherResponse | null; error: string | null;
  }>({ loading: true, data: null, error: null });

  useEffect(() => {
    setState({ loading: true, data: null, error: null });
    fetch(`/api/verify/teacher/${encodeURIComponent(code)}`, { credentials: 'same-origin' })
      .then(async (response) => ({ body: await response.json() as VerifyTeacherResponse }))
      .then(({ body }) => setState({ loading: false, data: body, error: null }))
      .catch(() => setState({ loading: false, data: null, error: 'Vérification momentanément indisponible.' }));
  }, [code]);

  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    document.title = 'Vérification de carte enseignant · School Net Academy';
    return () => { meta.remove(); };
  }, []);

  const card = state.data?.card;
  const valid = Boolean(state.data?.verified);
  const statusLabel = state.data?.reason === 'on_leave'
    ? 'Personnel en congé'
    : state.data?.reason === 'throttled' ? 'Trop de tentatives'
      : valid ? 'Carte valide' : 'Carte inactive';
  const statusTone = state.data?.reason === 'on_leave' || state.data?.reason === 'throttled'
    ? 'warning' as const : valid ? 'success' as const : 'danger' as const;

  return (
    <div className="verify-page">
      <header className="verify-nav">
        <Link to="/" aria-label="Accueil School Net Academy"><Logo /></Link>
        <Link to={user ? '/app' : '/connexion'} className="verify-nav-link">
          {user ? 'Mon espace' : 'Se connecter'} <ArrowRight size={14} />
        </Link>
      </header>

      <main className="verify-main">
        <div className="verify-eyebrow"><ShieldCheck size={14} /> Contrôle d’authenticité du personnel</div>

        {state.loading && (
          <div className="verify-card is-loading" aria-busy="true">
            <div className="skeleton" style={{ height: 18, width: '40%' }} />
            <div className="skeleton" style={{ height: 64, width: '100%', marginTop: 16 }} />
            <div className="skeleton" style={{ height: 14, width: '70%', marginTop: 16 }} />
          </div>
        )}

        {!state.loading && state.error && (
          <div className="verify-card">
            <StatusBadge tone="warning" icon={ShieldAlert} label="Service indisponible" />
            <p className="verify-message">{state.error}</p>
          </div>
        )}

        {!state.loading && state.data && !card && (
          <div className="verify-card">
            <StatusBadge tone={state.data.reason === 'throttled' ? 'warning' : 'danger'} icon={ShieldAlert}
              label={statusLabel} />
            <p className="verify-message">
              {state.data.message ?? 'Aucune carte enseignant ne correspond à ce code.'}
            </p>
            <p className="verify-legal"><Lock size={13} aria-hidden />Aucune information n’est communiquée pour une carte inconnue.</p>
          </div>
        )}

        {!state.loading && card && (
          <div className={`verify-card${valid ? ' is-valid' : ' is-invalid'}`}>
            <StatusBadge tone={statusTone} icon={valid ? BadgeCheck : ShieldAlert} label={statusLabel} />

            <div className="verify-identity">
              <div className="verify-photo">
                {card.photo ? <img src={card.photo} alt="" /> : <span>{initials(card.name)}</span>}
              </div>
              <div className="verify-ident-text">
                <h1>{card.name}</h1>
                <p>{state.data?.kind === 'staff' ? 'Personnel de l’établissement' : 'Personnel enseignant'} · {card.subject}</p>
                {card.code && <span className="verify-code">{card.code}</span>}
              </div>
            </div>

            <dl className="verify-grid">
              <div>
                <dt><BriefcaseBusiness size={13} /> Établissement</dt>
                <dd className="verify-school">
                  {state.data?.school?.logo && <img src={state.data.school.logo} alt="" />}
                  <span>{state.data?.school?.name ?? 'School Net Academy'}</span>
                </dd>
              </div>
              <div>
                <dt><IdCard size={13} /> Matricule professionnel</dt>
                <dd>{card.employeeNumber ?? '—'}</dd>
              </div>
              <div>
                <dt><CalendarClock size={13} /> Carte émise le</dt>
                <dd>{card.issuedAt ? formatDate(card.issuedAt, true) : '—'}</dd>
              </div>
              <div>
                <dt><ShieldCheck size={13} /> Contrôlé le</dt>
                <dd>{state.data?.checkedAt ? formatDateTime(state.data.checkedAt) : '—'}</dd>
              </div>
            </dl>

            {!valid && state.data?.reason === 'on_leave' && (
              <p className="verify-message">La carte correspond à un membre du personnel actuellement en congé; le pointage professionnel est suspendu.</p>
            )}
            {!valid && state.data?.reason === 'inactive' && (
              <p className="verify-message">Cette carte appartient à un membre du personnel qui n’est plus en poste.</p>
            )}
            <p className="verify-legal">
              <Lock size={13} aria-hidden />
              {state.data?.notice ?? 'Vérification d’authenticité uniquement — aucune coordonnée privée n’est communiquée.'}
            </p>
          </div>
        )}

        <p className="verify-foot">
          School Net Academy · Brazzaville — vérification publique des cartes professionnelles émises par les établissements.
        </p>
      </main>
    </div>
  );
}

function StatusBadge({ tone, icon: Icon, label }: {
  tone: 'success' | 'danger' | 'warning'; icon: typeof BadgeCheck; label: string;
}) {
  return <span className={`verify-status is-${tone}`}><Icon size={16} aria-hidden />{label}</span>;
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('');
}
