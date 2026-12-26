import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, patch, post, put } from '../../lib/api';
import { Button, Field, Input, Select } from '../../components/ui';
import { COUNTRIES } from '../../lib/countries';
import { translate as translateStaticUI, useLanguage as useLanguageForStaticUI } from '../../lib/language';
import type { TenantSummary } from '../../lib/types';

type SessionStatus = 'inscriptions' | 'fermee' | 'publiee';

type Session = {
  id: string;
  countryCode: string;
  countryName: string;
  examName: string;
  examYear: number;
  passingAverage: number;
  status: SessionStatus;
  publishedAt: string | null;
  candidateCount?: number;
};

type Candidate = {
  id: string;
  candidateCode: string;
  schoolId: string;
  schoolName: string | null;
  matricule: string;
  studentName: string;
  className: string | null;
  average: number | null;
  decision: 'admis' | 'ajourne' | null;
  mention: string | null;
};

/**
 * Examens nationaux : ouverture des sessions, inscriptions des candidats par
 * matricule, saisie des moyennes et publication. Réservé au propriétaire et au
 * gestionnaire de la plateforme.
 */
export function NationalExamsPanel({ canWrite, canGrade = canWrite }: { canWrite: boolean; canGrade?: boolean }) {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(language, text);
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [draft, setDraft] = useState({ countryCode: 'CG', examName: '', examYear: String(new Date().getFullYear() + 1), passingAverage: '10' });
  const [scores, setScores] = useState<Record<string, string>>({});
  const [matricule, setMatricule] = useState('');
  const [schoolId, setSchoolId] = useState('');

  const sessions = useQuery({
    queryKey: ['national-exams', 'sessions'],
    queryFn: () => get<{ sessions: Session[] }>('/national-exams/sessions'),
  });
  const candidates = useQuery({
    queryKey: ['national-exams', 'candidates', selected],
    queryFn: () => get<{ session: Session; candidates: Candidate[] }>(`/national-exams/sessions/${selected}/candidates`),
    enabled: Boolean(selected),
  });
  const tenants = useQuery({
    queryKey: ['national-exams', 'tenants'],
    queryFn: () => get<{ items: TenantSummary[] }>('/platform/tenants'),
    enabled: canWrite,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['national-exams'] });
  const act = useMutation({
    mutationFn: async (work: () => Promise<unknown>) => {
      setError('');
      await work();
    },
    onSuccess: () => refresh(),
    onError: (failure) => setError(failure instanceof ApiError ? failure.message : __snaT('Action impossible. Réessayez.')),
  });

  const session = sessions.data?.sessions.find((item) => item.id === selected) ?? null;
  const rows = candidates.data?.candidates ?? [];
  const locked = session?.status === 'publiee';

  const createSession = () => act.mutate(async () => {
    await post('/national-exams/sessions', {
      countryCode: draft.countryCode,
      examName: draft.examName,
      examYear: Number(draft.examYear),
      passingAverage: Number(draft.passingAverage),
    });
    setDraft((current) => ({ ...current, examName: '' }));
  });

  const setStatus = (id: string, status: SessionStatus) => act.mutate(async () => {
    await patch(`/national-exams/sessions/${id}/status`, { status });
  });

  const addCandidate = () => act.mutate(async () => {
    if (!selected) return;
    await post(`/national-exams/sessions/${selected}/candidates`, { matricule: matricule.trim(), schoolId });
    setMatricule('');
  });

  const removeCandidate = (candidateId: string) => act.mutate(async () => {
    await del(`/national-exams/sessions/${selected}/candidates/${candidateId}`);
  });

  const saveResults = () => act.mutate(async () => {
    const results = rows
      .filter((row) => (scores[row.id] ?? '') !== '')
      .map((row) => ({ candidateCode: row.candidateCode, average: Number(scores[row.id]) }));
    if (!results.length) throw new ApiError(__snaT('Saisissez au moins une moyenne.'), 400);
    await put(`/national-exams/sessions/${selected}/results`, { results });
    setScores({});
  });

  const statusLabel: Record<SessionStatus, string> = {
    inscriptions: __snaT('Inscriptions ouvertes'),
    fermee: __snaT('Inscriptions fermées'),
    publiee: __snaT('Résultats publiés'),
  };

  return (
    <section className="card" aria-labelledby="national-exams-title">
      <h2 id="national-exams-title">{__snaT('Examens nationaux')}</h2>
      <p className="muted">{__snaT('Ouvrez une session par pays et par examen, inscrivez les candidats par matricule, saisissez les moyennes puis publiez. Tant que la publication n’est pas faite, les résultats restent indisponibles pour le public.')}</p>

      {error && <div className="alert alert-error" role="alert">{error}</div>}

      {canWrite && (
        <div className="grid-form">
          <Field label={__snaT('Pays')} htmlFor="ne-country">
            <Select id="ne-country" value={draft.countryCode} onChange={(event) => setDraft({ ...draft, countryCode: event.target.value })}>
              {COUNTRIES.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}
            </Select>
          </Field>
          <Field label={__snaT('Examen')} htmlFor="ne-exam">
            <Input id="ne-exam" value={draft.examName} placeholder={__snaT('Ex. Baccalauréat, BEPC, CEP')} onChange={(event) => setDraft({ ...draft, examName: event.target.value })} />
          </Field>
          <Field label={__snaT('Année')} htmlFor="ne-year">
            <Input id="ne-year" type="number" min={2000} max={2100} value={draft.examYear} onChange={(event) => setDraft({ ...draft, examYear: event.target.value })} />
          </Field>
          <Field label={__snaT('Moyenne de réussite')} htmlFor="ne-pass">
            <Input id="ne-pass" type="number" min={0} max={20} step={0.5} value={draft.passingAverage} onChange={(event) => setDraft({ ...draft, passingAverage: event.target.value })} />
          </Field>
          <Button variant="primary" loading={act.isPending} disabled={!draft.examName.trim()} onClick={createSession}>{__snaT('Créer la session')}</Button>
        </div>
      )}

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>{__snaT('Pays')}</th>
              <th>{__snaT('Examen')}</th>
              <th>{__snaT('Année')}</th>
              <th>{__snaT('Statut')}</th>
              <th>{__snaT('Candidats')}</th>
              <th>{__snaT('Actions')}</th>
            </tr>
          </thead>
          <tbody>
            {(sessions.data?.sessions ?? []).map((item) => (
              <tr key={item.id} className={item.id === selected ? 'is-selected' : undefined} onClick={() => { setSelected(item.id); setScores({}); }}>
                <td>{item.countryName}</td>
                <td>{item.examName}</td>
                <td>{item.examYear}</td>
                <td>{statusLabel[item.status]}</td>
                <td>{item.candidateCount ?? 0}</td>
                <td onClick={(event) => event.stopPropagation()}>
                  {canWrite && item.status === 'inscriptions' && (
                    <Button size="sm" onClick={() => setStatus(item.id, 'fermee')}>{__snaT('Fermer les inscriptions')}</Button>
                  )}
                  {canWrite && item.status === 'fermee' && (
                    <>
                      <Button size="sm" onClick={() => setStatus(item.id, 'inscriptions')}>{__snaT('Rouvrir les inscriptions')}</Button>
                      <Button size="sm" variant="primary" onClick={() => setStatus(item.id, 'publiee')}>{__snaT('Publier les résultats')}</Button>
                    </>
                  )}
                  {canWrite && item.status === 'publiee' && (
                    <Button size="sm" variant="danger" onClick={() => setStatus(item.id, 'fermee')}>{__snaT('Retirer la publication')}</Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {session && (
        <div className="stack-16">
          <h3>{session.examName} {session.examYear} · {session.countryName}</h3>

          {canWrite && session.status === 'inscriptions' && (
            <div className="grid-form">
              <Field label={__snaT('Établissement')} htmlFor="ne-school">
                <Select id="ne-school" value={schoolId} onChange={(event) => setSchoolId(event.target.value)}>
                  <option value="">{__snaT('Choisir un établissement')}</option>
                  {(tenants.data?.items ?? []).map((tenant) => <option key={tenant.id} value={tenant.id}>{tenant.name}</option>)}
                </Select>
              </Field>
              <Field label={__snaT('Matricule de l’élève')} htmlFor="ne-matricule">
                <Input id="ne-matricule" value={matricule} onChange={(event) => setMatricule(event.target.value)} />
              </Field>
              <Button loading={act.isPending} disabled={!schoolId || !matricule.trim()} onClick={addCandidate}>{__snaT('Inscrire le candidat')}</Button>
            </div>
          )}

          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT('Code candidat')}</th>
                  <th>{__snaT('Élève')}</th>
                  <th>{__snaT('Établissement')}</th>
                  <th>{__snaT('Moyenne sur 20')}</th>
                  <th>{__snaT('Décision')}</th>
                  <th>{__snaT('Actions')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td><code>{row.candidateCode}</code></td>
                    <td>{row.studentName}<div className="muted small">{row.matricule}{row.className ? ` · ${row.className}` : ''}</div></td>
                    <td>{row.schoolName ?? '—'}</td>
                    <td>
                      <Input
                        type="number" min={0} max={20} step={0.01} disabled={!canGrade || locked}
                        aria-label={__snaT('Moyenne de l’élève')}
                        value={scores[row.id] ?? (row.average !== null ? String(row.average) : '')}
                        onChange={(event) => setScores({ ...scores, [row.id]: event.target.value })}
                      />
                    </td>
                    <td>{row.decision === 'admis' ? __snaT('Admis') : row.decision === 'ajourne' ? __snaT('Ajourné') : '—'}</td>
                    <td>
                      {canWrite && session.status === 'inscriptions' && (
                        <Button size="sm" variant="danger" onClick={() => removeCandidate(row.id)}>{__snaT('Retirer')}</Button>
                      )}
                    </td>
                  </tr>
                ))}
                {!rows.length && (
                  <tr><td colSpan={6} className="muted">{__snaT('Aucun candidat inscrit pour le moment.')}</td></tr>
                )}
              </tbody>
            </table>
          </div>

          {canGrade && !locked && rows.length > 0 && (
            <Button variant="primary" loading={act.isPending} onClick={saveResults}>{__snaT('Enregistrer les moyennes')}</Button>
          )}
          {locked && <p className="muted">{__snaT('Les résultats sont publiés. Retirez la publication pour les modifier.')}</p>}
        </div>
      )}
    </section>
  );
}
