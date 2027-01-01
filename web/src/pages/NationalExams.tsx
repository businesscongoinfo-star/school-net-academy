import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { CalendarClock, CheckCircle2, Clock, Download, Landmark, ShieldCheck } from 'lucide-react';
import { ApiError, get, post } from '../lib/api';
import { COUNTRIES } from '../lib/countries';
import { Button, Field, Input, Select } from '../components/ui';
import { Logo } from '../components/logo';
import { ExamCountdown, brazzavilleDate } from '../components/exam-countdown';
import { translate as translateStaticUI, useLanguage as useLanguageForStaticUI } from '../lib/language';

type Session = {
  id: string;
  examName: string;
  examYear: number;
  availability: 'active' | 'attente' | 'desactivee';
  published: boolean;
  consultable: boolean;
  publishAt: string | null;
  endAt: string | null;
};
type MatriculeRule = { countryCode: string | null; digits: number | null; strict: boolean };
type SessionsResponse = { serverNow: string; matriculeRule: MatriculeRule; sessions: Session[] };
type Student = {
  candidateCode: string;
  candidateName: string;
  schoolName: string | null;
  className: string | null;
  examName: string;
  examYear: number;
  countryName: string;
};
type Result = Student & {
  average: number;
  decision: 'admis' | 'ajourne';
  mention: string;
};
type LookupResponse = { student: Student; published: boolean; reason: 'saisie' | 'publication' | null; result: Result | null };

/**
 * Page publique des résultats d'examens nationaux : pays, examen, identifiants, puis résultat.
 * Le résultat n'apparaît qu'après publication ; les échéances sont affichées en compte à rebours.
 */
export function NationalExams() {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(language, text, values);
  const [country, setCountry] = useState('CG');
  const [sessionId, setSessionId] = useState('');
  const [code, setCode] = useState('');
  const [matricule, setMatricule] = useState('');

  const sessions = useQuery({
    queryKey: ['public-national-exams', 'sessions', country],
    queryFn: () => get<SessionsResponse>(`/public/national-exams/sessions?country=${country}`),
    // Tant qu'une échéance existe, on relit l'état : la publication et la fermeture se font à la lecture.
    refetchInterval: (query) => (query.state.data?.sessions.some((item) => item.publishAt || item.endAt) ? 15_000 : false),
  });
  // Écart entre l'horloge du serveur et celle du navigateur, mesuré à chaque réponse.
  const clockOffset = useMemo(
    () => (sessions.data ? Date.parse(sessions.data.serverNow) - sessions.dataUpdatedAt : 0),
    [sessions.data, sessions.dataUpdatedAt],
  );
  const lookup = useMutation({
    mutationFn: () => post<LookupResponse>('/public/national-exams/lookup', { sessionId, candidateCode: code.trim(), matricule: matricule.trim() }),
  });

  const found = sessions.data?.sessions ?? [];
  const rule = sessions.data?.matriculeRule ?? null;
  const current = found.find((item) => item.id === sessionId) ?? null;
  const canSubmit = Boolean(current && code.trim() && matricule.trim());
  const refreshSessions = () => { void sessions.refetch(); };

  // Présélection : l'examen dont les résultats sont publiés, sinon le plus récent du pays.
  useEffect(() => {
    if (sessionId && found.some((item) => item.id === sessionId)) return;
    const pick = found.find((item) => item.consultable) ?? found[0] ?? null;
    if (pick) setSessionId(pick.id);
  }, [found, sessionId]);

  const availabilityText = (item: Session) => {
    if (item.consultable) return __snaT('résultats disponibles');
    if (item.availability === 'active' && item.endAt) return `${__snaT('consultable jusqu’au')} ${brazzavilleDate(item.endAt)}`;
    if (item.availability === 'active' && item.publishAt) return `${__snaT('publication prévue le')} ${brazzavilleDate(item.publishAt)}`;
    if (item.availability === 'active') return __snaT('résultats bientôt publiés');
    return __snaT('en attente');
  };

  const steps = [
    { id: 1, label: __snaT('Examen'), done: Boolean(current) },
    { id: 2, label: __snaT('Identifiants'), done: Boolean(current && code.trim() && matricule.trim()) },
    { id: 3, label: __snaT('Résultat'), done: Boolean(lookup.data) },
  ];

  return (
    <main className="public-page nx-page">
      <header className="nx-hero">
        <div className="nx-hero-top">
          <Link to="/" aria-label={__snaT('Accueil')} className="nx-brand"><Logo /></Link>
          <nav className="nx-nav" aria-label={__snaT('Navigation')}>
            <Link to="/ecoles">{__snaT('Écoles & universités')}</Link>
            <Link to="/examens" aria-current="page">{__snaT('Examens nationaux')}</Link>
          </nav>
        </div>
        <p className="nx-eyebrow nx-eyebrow-light">{__snaT('Résultats officiels')}</p>
        <h1>{__snaT('Résultats des examens nationaux')}</h1>
        <p className="nx-lead">{__snaT('Choisissez votre pays et l’examen, puis saisissez votre code candidat et le matricule de l’élève.')}</p>
        <ol className="nx-steps" aria-label={__snaT('Étapes')}>
          {steps.map((step) => (
            <li key={step.id} className={`nx-step${step.done ? ' is-done' : ''}`}>
              <span className="nx-step-num">{step.done ? '✓' : step.id}</span>{step.label}
            </li>
          ))}
        </ol>
      </header>

      <section className="nx-card nx-form" aria-label={__snaT('Recherche de résultat')}>
        <div className="grid-form">
          <Field label={__snaT('Pays')} htmlFor="ene-country">
            <Select id="ene-country" value={country} onChange={(event) => { setCountry(event.target.value); setSessionId(''); lookup.reset(); }}>
              {COUNTRIES.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
            </Select>
          </Field>
          <Field label={__snaT('Examen')} htmlFor="ene-session" hint={current && !current.consultable ? availabilityText(current) : undefined}>
            <Select id="ene-session" value={sessionId} onChange={(event) => { setSessionId(event.target.value); lookup.reset(); }} disabled={!found.length}>
              <option value="">{found.length ? __snaT('Choisir un examen') : __snaT('Aucun examen disponible pour ce pays')}</option>
              {found.map((item) => (
                <option key={item.id} value={item.id}>{item.examName} {item.examYear} — {availabilityText(item)}</option>
              ))}
            </Select>
          </Field>
          {current && (
            <>
              <Field label={__snaT('Code candidat')} htmlFor="ene-code">
                <Input id="ene-code" value={code} autoComplete="off" onChange={(event) => { setCode(event.target.value); lookup.reset(); }} />
              </Field>
              <Field
                label={rule?.strict ? __snaT('Matricule national de l’élève') : __snaT('Matricule de l’élève')}
                htmlFor="ene-matricule"
                hint={rule?.strict && rule.digits ? __snaT('{count} chiffres, tels qu’ils figurent sur les documents officiels.', { count: rule.digits }) : __snaT('Matricule de l’élève ou matricule national.')}
              >
                <Input id="ene-matricule" value={matricule} autoComplete="off" onChange={(event) => { setMatricule(event.target.value); lookup.reset(); }} />
              </Field>
              <Button variant="primary" loading={lookup.isPending} disabled={!canSubmit} onClick={() => lookup.mutate()}>{__snaT('Rechercher mon résultat')}</Button>
            </>
          )}
        </div>
      </section>

      {current && current.publishAt && !current.published && (
        <section className="nx-card nx-card-center nx-timer">
          <ExamCountdown
            label={__snaT('Publication automatique dans')}
            target={current.publishAt}
            offsetMs={clockOffset}
            elapsedText={__snaT('L’heure de publication est passée : les résultats apparaîtront dès leur saisie.')}
            onElapsed={refreshSessions}
          />
        </section>
      )}
      {current && current.consultable && current.endAt && (
        <section className="nx-card nx-card-center nx-timer">
          <ExamCountdown
            label={__snaT('Fermeture de la consultation dans')}
            target={current.endAt}
            offsetMs={clockOffset}
            elapsedText={__snaT('La consultation est fermée.')}
            onElapsed={refreshSessions}
          />
        </section>
      )}

      {!found.length && sessions.isSuccess && (
        <section className="nx-card nx-empty" role="status">
          <span className="nx-empty-icon" aria-hidden="true"><CalendarClock size={26} /></span>
          <h2>{__snaT('Aucune consultation ouverte pour l’instant')}</h2>
          <p className="muted">{__snaT('Aucun examen n’est ouvert au public pour ce pays pour le moment.')}</p>
          <p className="small muted">{__snaT('Cette page se met à jour automatiquement dès qu’un examen est ouvert.')}</p>
        </section>
      )}

      {lookup.isError && (
        <div className="alert alert-error nx-alert" role="alert">
          {lookup.error instanceof ApiError ? lookup.error.message : __snaT('Résultats indisponibles pour le moment.')}
        </div>
      )}

      {lookup.data && (
        <section className="nx-card nx-card-center nx-outcome" aria-live="polite">
          <p className="nx-eyebrow">{lookup.data.student.examName} {lookup.data.student.examYear} · {lookup.data.student.countryName}</p>
          <h2>{lookup.data.student.candidateName}</h2>
          <p className="muted small">
            {[lookup.data.student.schoolName, lookup.data.student.className].filter(Boolean).join(' · ')}
          </p>
          <p className="small muted">{__snaT('Code candidat')} : <code>{lookup.data.student.candidateCode}</code></p>
          {lookup.data.published && lookup.data.result ? (
            <>
              <div className="nx-average" aria-label={`${__snaT('Moyenne')} ${lookup.data.result.average.toFixed(2)} / 20`}>
                {lookup.data.result.average.toFixed(2).replace('.', ',')}<span> / 20</span>
              </div>
              <p className="nx-mention">{__snaT('Mention')} : {lookup.data.result.mention}</p>
              <span className={`nx-decision ${lookup.data.result.decision === 'admis' ? 'is-admis' : 'is-ajourne'}`}>
                {lookup.data.result.decision === 'admis' ? __snaT('Admis') : __snaT('Ajourné')}
              </span>
              <p className="small muted nx-outcome-note">
                <Download size={14} aria-hidden="true" /> {__snaT('Connectez-vous à votre espace élève pour télécharger votre relevé PDF.')}
              </p>
            </>
          ) : (
            <p className="muted" role="status">
              {lookup.data.reason === 'saisie'
                ? __snaT('Le résultat de cet élève n’est pas encore saisi. Revenez après la publication par l’administration.')
                : __snaT('Les résultats de cet examen ne sont pas encore disponibles. Ils seront publiés par l’administration.')}
            </p>
          )}
        </section>
      )}

      <section className="nx-services" aria-labelledby="nx-services-title">
        <h2 id="nx-services-title">{__snaT('Ce qu’il faut savoir')}</h2>
        <div className="nx-services-grid">
          <article className="nx-service">
            <div className="nx-service-head"><ShieldCheck size={18} aria-hidden="true" /><h3>{__snaT('Résultats officiels')}</h3></div>
            <p className="muted small">{__snaT('Les notes apparaissent seulement après leur publication par l’administration de l’examen. Avant cela, la page indique la date prévue ou que les résultats ne sont pas encore disponibles.')}</p>
          </article>
          <article className="nx-service">
            <div className="nx-service-head"><CheckCircle2 size={18} aria-hidden="true" /><h3>{__snaT('Identifiants')}</h3></div>
            <p className="muted small">{__snaT('Le code candidat et le matricule vous sont donnés par votre établissement. Selon le pays, le matricule demandé peut être le matricule national.')}</p>
          </article>
          <article className="nx-service">
            <div className="nx-service-head"><Download size={18} aria-hidden="true" /><h3>{__snaT('Relevé PDF')}</h3></div>
            <p className="muted small">{__snaT('Dès la publication, votre relevé est créé automatiquement dans votre espace élève, et reste téléchargeable tant que la consultation est ouverte.')}</p>
          </article>
          <article className="nx-service">
            <div className="nx-service-head"><Clock size={18} aria-hidden="true" /><h3>{__snaT('Date de fermeture')}</h3></div>
            <p className="muted small">{__snaT('Certaines consultations ont une date de fin. Après cette heure, le résultat n’est plus accessible en ligne ; le compte à rebours indique le temps restant.')}</p>
          </article>
        </div>
        <p className="small muted nx-help">{__snaT('Besoin d’aide ? Adressez-vous à votre établissement, qui gère les inscriptions de ses élèves à School Net Academy.')}</p>
        <p className="nx-official"><Landmark size={14} aria-hidden="true" /> {__snaT('Portail officiel de consultation des résultats des examens nationaux.')}</p>
      </section>
    </main>
  );
}
