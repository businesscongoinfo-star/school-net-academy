import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ApiError, get, post } from '../lib/api';
import { COUNTRIES } from '../lib/countries';
import { Button, Field, Input, Select } from '../components/ui';
import { Logo } from '../components/logo';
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
/** Compte à rebours jusqu'à une échéance, calé sur l'heure du serveur. */
const brazzaville = (iso: string) => new Date(Date.parse(iso)).toLocaleString('fr-FR', {
  timeZone: 'Africa/Brazzaville', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit',
});
const pad = (value: number) => String(value).padStart(2, '0');

function Countdown({ label, target, offsetMs, elapsedText, onElapsed }: {
  label: string; target: string; offsetMs: number; elapsedText: string; onElapsed: () => void;
}) {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(language, text);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  const remaining = Date.parse(target) - (now + offsetMs);
  const elapsed = remaining <= 0;
  useEffect(() => {
    if (elapsed) onElapsed();
  }, [elapsed]);
  const total = Math.max(0, Math.floor(remaining / 1000));
  const days = Math.floor(total / 86_400);
  const dayLabel = days > 0 ? translateStaticUI(language, '{count} j', { count: days }) : '';
  const clock = `${pad(Math.floor((total % 86_400) / 3600))}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
  return (
    <div className="ne-countdown" role="timer" aria-label={label}>
      <span>{label}</span>
      {elapsed ? (
        <strong>{elapsedText}</strong>
      ) : (
        <strong className="ne-countdown-value">{dayLabel ? `${dayLabel} ` : ''}{clock}</strong>
      )}
      <span className="small muted">{brazzaville(target)} ({__snaT('heure de Brazzaville')})</span>
    </div>
  );
}

type LookupResponse = { student: Student; published: boolean; reason: 'saisie' | 'publication' | null; result: Result | null };

/**
 * Page publique des examens nationaux : choix du pays, puis de l'examen. Seuls
 * les examens activés et publiés permettent la consultation, avec le code
 * candidat et le matricule de l'élève.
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
    // Tant qu'une échéance est programmée, on relit l'état : la publication se fait à la lecture.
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

  // Présélection automatique : l'examen dont les résultats sont publiés, sinon le plus récent du pays.
  useEffect(() => {
    if (sessionId && found.some((item) => item.id === sessionId)) return;
    const pick = found.find((item) => item.consultable) ?? found[0] ?? null;
    if (pick) setSessionId(pick.id);
  }, [found, sessionId]);
  const availabilityText = (item: Session) => {
    if (item.consultable) return __snaT('résultats disponibles');
    if (item.availability === 'active' && item.endAt) return `${__snaT('consultable jusqu’au')} ${new Date(item.endAt).toLocaleString('fr-FR', { timeZone: 'Africa/Brazzaville', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
    if (item.availability === 'active' && item.publishAt) return `${__snaT('publication prévue le')} ${new Date(item.publishAt).toLocaleString('fr-FR', { timeZone: 'Africa/Brazzaville', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
    if (item.availability === 'active') return __snaT('résultats bientôt publiés');
    return __snaT('en attente');
  };

  return (
    <main className="public-page" style={{ maxWidth: 720, margin: '0 auto', padding: '24px 16px' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
        <Link to="/" aria-label={__snaT('Accueil')}><Logo /></Link>
        <nav className="row gap-10" aria-label={__snaT('Navigation')} style={{ flexWrap: 'wrap' }}>
          <Link to="/ecoles">{__snaT('Écoles & universités')}</Link>
          <Link to="/examens" aria-current="page">{__snaT('Examens nationaux')}</Link>
        </nav>
      </header>
      <h1 style={{ marginTop: 24 }}>{__snaT('Résultats des examens nationaux')}</h1>
      <p className="muted">{__snaT('Choisissez votre pays et l’examen, puis saisissez votre code candidat et le matricule de l’élève.')}</p>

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

      {current && current.publishAt && !current.published && (
        <div className="ne-schedule" style={{ marginTop: 16 }}>
          <Countdown
            label={__snaT('Publication automatique dans')}
            target={current.publishAt}
            offsetMs={clockOffset}
            elapsedText={__snaT('L’heure de publication est passée : les résultats apparaîtront dès leur saisie.')}
            onElapsed={refreshSessions}
          />
        </div>
      )}
      {current && current.consultable && current.endAt && (
        <div className="ne-schedule" style={{ marginTop: 16 }}>
          <Countdown
            label={__snaT('Fermeture de la consultation dans')}
            target={current.endAt}
            offsetMs={clockOffset}
            elapsedText={__snaT('La consultation est fermée.')}
            onElapsed={refreshSessions}
          />
        </div>
      )}

      {!found.length && sessions.isSuccess && (
        <p className="muted" role="status" style={{ marginTop: 16 }}>
          {__snaT('Aucun examen n’est ouvert au public pour ce pays pour le moment.')}
        </p>
      )}

      {lookup.isError && (
        <div className="alert alert-error" role="alert" style={{ marginTop: 16 }}>
          {lookup.error instanceof ApiError ? lookup.error.message : __snaT('Résultats indisponibles pour le moment.')}
        </div>
      )}

      {lookup.data && (
        <section className="card" style={{ marginTop: 20 }} aria-live="polite">
          <h2>{lookup.data.student.candidateName}</h2>
          <p className="muted">
            {[lookup.data.student.schoolName, lookup.data.student.className].filter(Boolean).join(' · ')}
            {(lookup.data.student.schoolName || lookup.data.student.className) ? ' · ' : ''}
            {lookup.data.student.examName} {lookup.data.student.examYear} · {lookup.data.student.countryName}
          </p>
          <p className="small muted">{__snaT('Code candidat')} : {lookup.data.student.candidateCode}</p>
          {lookup.data.published && lookup.data.result ? (
            <>
              <p><strong>{__snaT('Moyenne')} : {lookup.data.result.average.toFixed(2)} / 20</strong></p>
              <p>{__snaT('Mention')} : {lookup.data.result.mention}</p>
              <p><strong>{lookup.data.result.decision === 'admis' ? __snaT('Admis') : __snaT('Ajourné')}</strong></p>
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
    </main>
  );
}
