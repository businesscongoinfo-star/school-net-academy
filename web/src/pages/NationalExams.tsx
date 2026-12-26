import { useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ApiError, get, post } from '../lib/api';
import { COUNTRIES } from '../lib/countries';
import { Button, Field, Input, Select } from '../components/ui';
import { Logo } from '../components/logo';
import { translate as translateStaticUI, useLanguage as useLanguageForStaticUI } from '../lib/language';

type Session = { id: string; examName: string; examYear: number };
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
 * Page publique des résultats d'examens nationaux : on choisit son pays, son
 * examen, puis on consulte son résultat avec son code candidat et son matricule.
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
  const canSubmit = Boolean(sessionId && code.trim() && matricule.trim());

  return (
    <main className="public-page" style={{ maxWidth: 720, margin: '0 auto', padding: '24px 16px' }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
        <Link to="/" aria-label={__snaT('Accueil')}><Logo /></Link>
        <Link to="/ecoles">{__snaT('Établissements')}</Link>
      </header>
      <h1 style={{ marginTop: 24 }}>{__snaT('Résultats des examens nationaux')}</h1>
      <p className="muted">{__snaT('Choisissez votre pays et l’examen, puis saisissez votre code candidat et le matricule de l’élève.')}</p>

      <div className="grid-form">
        <Field label={__snaT('Pays')} htmlFor="ene-country">
          <Select id="ene-country" value={country} onChange={(event) => { setCountry(event.target.value); setSessionId(''); lookup.reset(); }}>
            {COUNTRIES.map((item) => <option key={item.code} value={item.code}>{item.name}</option>)}
          </Select>
        </Field>
        <Field label={__snaT('Examen')} htmlFor="ene-session">
          <Select id="ene-session" value={sessionId} onChange={(event) => { setSessionId(event.target.value); lookup.reset(); }} disabled={!found.length}>
            <option value="">{found.length ? __snaT('Choisir un examen') : __snaT('Aucun examen publié pour ce pays')}</option>
            {found.map((item) => <option key={item.id} value={item.id}>{item.examName} {item.examYear}</option>)}
          </Select>
        </Field>
        <Field label={__snaT('Code candidat')} htmlFor="ene-code">
          <Input id="ene-code" value={code} autoComplete="off" onChange={(event) => setCode(event.target.value)} />
        </Field>
        <Field label={__snaT('Matricule de l’élève')} htmlFor="ene-matricule">
          <Input id="ene-matricule" value={matricule} autoComplete="off" onChange={(event) => setMatricule(event.target.value)} />
        </Field>
        <Button variant="primary" loading={lookup.isPending} disabled={!canSubmit} onClick={() => lookup.mutate()}>{__snaT('Consulter mon résultat')}</Button>
      </div>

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
