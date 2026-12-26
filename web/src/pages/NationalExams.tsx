import { useEffect, useState } from 'react';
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
};
type Result = {
  candidateCode: string;
  candidateName: string;
  schoolName: string | null;
  examName: string;
  examYear: number;
  countryName: string;
  average: number;
  decision: 'admis' | 'ajourne';
  mention: string;
};

/**
 * Page publique des examens nationaux : choix du pays, puis de l'examen. Seuls
 * les examens activés et publiés permettent la consultation, avec le code
 * candidat et le matricule de l'élève.
 */
export function NationalExams() {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(language, text);
  const [country, setCountry] = useState('CG');
  const [sessionId, setSessionId] = useState('');
  const [code, setCode] = useState('');
  const [matricule, setMatricule] = useState('');

  const sessions = useQuery({
    queryKey: ['public-national-exams', 'sessions', country],
    queryFn: () => get<{ sessions: Session[] }>(`/public/national-exams/sessions?country=${country}`),
  });
  const lookup = useMutation({
    mutationFn: () => post<{ result: Result }>('/public/national-exams/results', { sessionId, candidateCode: code.trim(), matricule: matricule.trim() }),
  });

  const found = sessions.data?.sessions ?? [];
  const current = found.find((item) => item.id === sessionId) ?? null;
  const canSubmit = Boolean(current?.consultable && code.trim() && matricule.trim());

  // Présélection : l'examen dont les résultats sont publiés (ou le seul examen du pays) s'ouvre tout de suite.
  useEffect(() => {
    if (sessionId && found.some((item) => item.id === sessionId)) return;
    const pick = found.find((item) => item.consultable) ?? (found.length === 1 ? found[0] : null);
    if (pick) setSessionId(pick.id);
  }, [found, sessionId]);
  const availabilityText = (item: Session) => {
    if (item.consultable) return __snaT('résultats disponibles');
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
              <Input id="ene-code" value={code} autoComplete="off" disabled={!current.consultable} onChange={(event) => setCode(event.target.value)} />
            </Field>
            <Field label={__snaT('Matricule de l’élève')} htmlFor="ene-matricule">
              <Input id="ene-matricule" value={matricule} autoComplete="off" disabled={!current.consultable} onChange={(event) => setMatricule(event.target.value)} />
            </Field>
            <Button variant="primary" loading={lookup.isPending} disabled={!canSubmit} onClick={() => lookup.mutate()}>{__snaT('Rechercher mon résultat')}</Button>
          </>
        )}
      </div>

      {!found.length && sessions.isSuccess && (
        <p className="muted" role="status" style={{ marginTop: 16 }}>
          {__snaT('Aucun examen n’est ouvert au public pour ce pays pour le moment.')}
        </p>
      )}

      {current && !current.consultable && (
        <p className="muted" role="status" style={{ marginTop: 16 }}>
          {__snaT('Les résultats de cet examen ne sont pas encore disponibles. Ils seront publiés par l’administration.')}
        </p>
      )}

      {lookup.isError && (
        <div className="alert alert-error" role="alert" style={{ marginTop: 16 }}>
          {lookup.error instanceof ApiError ? lookup.error.message : __snaT('Résultats indisponibles pour le moment.')}
        </div>
      )}

      {lookup.data && (
        <section className="card" style={{ marginTop: 20 }} aria-live="polite">
          <h2>{lookup.data.result.candidateName}</h2>
          <p className="muted">{lookup.data.result.schoolName ?? ''} · {lookup.data.result.examName} {lookup.data.result.examYear} · {lookup.data.result.countryName}</p>
          <p><strong>{__snaT('Moyenne')} : {lookup.data.result.average.toFixed(2)} / 20</strong></p>
          <p>{__snaT('Mention')} : {lookup.data.result.mention}</p>
          <p><strong>{lookup.data.result.decision === 'admis' ? __snaT('Admis') : __snaT('Ajourné')}</strong></p>
          <p className="small muted">{__snaT('Code candidat')} : {lookup.data.result.candidateCode}</p>
        </section>
      )}
    </main>
  );
}
