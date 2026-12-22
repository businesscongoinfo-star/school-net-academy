import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  ArrowRight, BadgeCheck, CalendarClock, GraduationCap, IdCard, Lock, ShieldAlert, ShieldCheck, UserCheck,
} from 'lucide-react';
import { Logo } from '../components/logo';
import { useAuth } from '../lib/auth';
import { post } from '../lib/api';
import { useToast } from '../components/toast';
import { formatDate, formatDateTime } from '../lib/format';
import { StaticText } from '../components/static-text';
import { cardDocumentType, cardPersonLabel } from '../lib/card-vocabulary';
import type { CardDocumentType } from '../lib/types';


interface VerifyResponse {
  verified: boolean;
  reason: string;
  message?: string;
  card?: {
    code: string | null;
    name: string;
    firstName: string;
    lastNameInitial: string;
    photo: string | null;
    className: string | null;
    programName: string | null;
    academicLevel: string | null;
    studentType: 'eleve' | 'etudiant';
    cardType?: CardDocumentType;
    status: string;
    schoolYear: string;
    validFrom: string;
    validUntil: string;
    issuedAt: string | null;
  };
  school?: { name: string; short: string; city: string; logo?: string | null; signerTitle?: string | null };
  platform?: { name: string; short: string };
  checkedAt?: string;
  notice?: string;
}

/**
 * Page publique atteinte en scannant le QR code d'une carte scolaire.
 *
 * Elle n'affiche que le strict nécessaire pour reconnaître le titulaire et
 * contrôler la validité de la carte. Le personnel connecté peut enchaîner
 * directement sur la signature de présence.
 */
export function VerifyCard() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { code = '' } = useParams();
  const { user } = useAuth();
  const toast = useToast();
  const [state, setState] = useState<{ loading: boolean; data: VerifyResponse | null; error: string | null }>({
    loading: true, data: null, error: null,
  });
  const [signing, setSigning] = useState(false);

  useEffect(() => {
    setState({ loading: true, data: null, error: null });
    fetch(`/api/verify/${encodeURIComponent(code)}`, { credentials: 'same-origin' })
      .then(async (res) => ({ ok: res.ok, body: await res.json() as VerifyResponse }))
      .then(({ body }) => setState({ loading: false, data: body, error: null }))
      .catch(() => setState({ loading: false, data: null, error: 'Vérification momentanément indisponible.' }));
  }, [code]);

  // Une page de vérification n'a rien à faire dans un moteur de recherche.
  useEffect(() => {
    const meta = document.createElement('meta');
    meta.name = 'robots';
    meta.content = 'noindex, nofollow';
    document.head.appendChild(meta);
    document.title = 'Vérification de carte · School Net Academy';
    return () => { meta.remove(); };
  }, []);

  const card = state.data?.card;
  const valid = Boolean(state.data?.verified);
  const canSignAttendance = ['admin', 'teacher', 'staff'].includes(user?.role ?? '');

  async function signPresence() {
    setSigning(true);
    try {
      const result = await post<{ alreadyMarked: boolean; attendance?: { localTime?: string } | null }>(
        '/cards/scan', { code, status: 'present', source: 'qr' },
      );
      toast.success(
        result.alreadyMarked ? 'Présence déjà pointée aujourd’hui' : 'Présence enregistrée',
        result.alreadyMarked ? 'La présence a été mise à jour.' : `${card?.name ?? 'Élève'} · ${result.attendance?.localTime ?? 'heure locale'}`,
      );
    } catch (error) {
      toast.error('Pointage impossible', error instanceof Error ? error.message : undefined);
    } finally {
      setSigning(false);
    }
  }

  return (
    <div className="verify-page">
      <header className="verify-nav">
        <Link to="/" aria-label="Accueil School Net Academy"><Logo /></Link>
        <Link to={user ? '/app' : '/connexion'} className="verify-nav-link">
          {user ? 'Mon espace' : 'Se connecter'} <ArrowRight size={14} />
        </Link>
      </header>

      <main className="verify-main">
        <div className="verify-eyebrow"><ShieldCheck size={14} /> Contrôle d’authenticité</div>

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
              label={state.data.reason === 'throttled' ? 'Trop de tentatives' : 'Carte non reconnue'} />
            <p className="verify-message">
              {state.data.message ?? 'Aucune carte ne correspond à ce code.'}
            </p>
            <p className="verify-legal">
              <Lock size={13} aria-hidden />
              Aucune information n’est communiquée pour une carte inconnue.
            </p>
          </div>
        )}

        {!state.loading && card && (
          <div className={`verify-card${valid ? ' is-valid' : ' is-invalid'}`}>
            <StatusBadge
              tone={valid ? 'success' : 'danger'}
              icon={valid ? BadgeCheck : ShieldAlert}
              label={valid ? 'Carte valide'
                : state.data?.reason === 'expired' ? 'Carte expirée'
                  : state.data?.reason === 'not-yet-valid' ? 'Carte pas encore valide'
                    : card.status === 'suspendu' ? 'Carte suspendue' : 'Carte inactive'}
            />

            <div className="verify-identity">
              <div className="verify-photo">
                {card.photo ? <img src={card.photo} alt="" /> : <span>{initials(card.name)}</span>}
              </div>
              <div className="verify-ident-text">
                <h1>{card.name}</h1>
                <p>
                  <StaticText source={cardPersonLabel(cardDocumentType(card))} />
                  {' · '}
                  {card.className ?? (card.programName ? `${card.programName}${card.academicLevel ? ` · ${card.academicLevel}` : ''}` : 'Non affecté')}
                </p>
                {card.code && <span className="verify-code">{card.code}</span>}
              </div>
            </div>

            <dl className="verify-grid">
              <div>
                <dt><GraduationCap size={13} /> {__snaT("Établissement")}</dt>
                <dd className="verify-school">
                  {state.data?.school?.logo && <img src={state.data.school.logo} alt="" />}
                  <span>{state.data?.school?.name ?? 'School Net Academy'}</span>
                </dd>
              </div>
              <div>
                <dt><CalendarClock size={13} /> {__snaT("Année scolaire")}</dt>
                <dd>{card.schoolYear}</dd>
              </div>
              <div>
                <dt><IdCard size={13} /> Valide à partir du</dt>
                <dd>{formatDate(card.validFrom)}</dd>
              </div>
              <div>
                <dt><CalendarClock size={13} /> Expire le</dt>
                <dd>{formatDate(card.validUntil)}</dd>
              </div>
              <div>
                <dt><ShieldCheck size={13} /> Contrôlé le</dt>
                <dd>{state.data?.checkedAt ? formatDateTime(state.data.checkedAt) : '—'}</dd>
              </div>
            </dl>

            <p className="verify-legal">
              <Lock size={13} aria-hidden />
              {state.data?.notice ?? 'Vérification d’authenticité uniquement.'}
            </p>

            {canSignAttendance && valid && (
              <button type="button" className="btn btn-primary btn-block" onClick={signPresence} disabled={signing}>
                <UserCheck size={16} />
                {signing ? 'Pointage…' : 'Signer la présence'}
              </button>
            )}

            {!canSignAttendance && !user && (
              <Link to={`/connexion?next=${encodeURIComponent(`/verifier/${code}`)}`} className="btn btn-secondary btn-block">{<StaticText source={"Espace personnel"} />}<ArrowRight size={15} />
              </Link>
            )}
            {user && !canSignAttendance && (
              <p className="verify-legal">Le pointage est réservé au personnel autorisé de l’établissement.</p>
            )}
          </div>
        )}

        <p className="verify-foot">
          School Net Academy · Brazzaville — page de contrôle destinée au personnel des établissements.
        </p>
      </main>
    </div>
  );
}

function StatusBadge({ tone, icon: Icon, label }: { tone: 'success' | 'danger' | 'warning'; icon: typeof BadgeCheck; label: string }) {
  return (
    <span className={`verify-status is-${tone}`}>
      <Icon size={16} aria-hidden />
      {label}
    </span>
  );
}

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]?.toUpperCase() ?? '').join('');
}
