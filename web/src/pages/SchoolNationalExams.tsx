import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, post, put } from '../lib/api';
import { Button, Field, Input } from '../components/ui';
import { translate as translateStaticUI, useLanguage as useLanguageForStaticUI } from '../lib/language';

type Session = {
  id: string;
  countryName: string;
  examName: string;
  examYear: number;
  status: 'inscriptions' | 'fermee' | 'publiee';
  candidateCount?: number;
};

type Candidate = {
  id: string;
  candidateCode: string;
  matricule: string;
  studentId: string;
  nationalMatricule: string | null;
  studentName: string;
  className: string | null;
  average: number | null;
  decision: 'admis' | 'ajourne' | null;
  mention: string | null;
};

/**
 * Inscription des élèves de l'établissement aux examens nationaux. Le code
 * candidat est attribué à l'inscription ; les résultats n'apparaissent qu'après
 * publication par la plateforme.
 */
/** Matricule national de l'élève : saisi par l'établissement, au format du pays. */
function NationalMatriculeInput({ studentId, value, onSaved }: { studentId: string; value: string | null; onSaved: () => void }) {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(language, text, values);
  const [draft, setDraft] = useState(value ?? '');
  const [error, setError] = useState('');
  const save = useMutation({
    mutationFn: () => put(`/national-exams/students/${studentId}/national-matricule`, { nationalMatricule: draft.trim() || null }),
    onSuccess: () => { setError(''); onSaved(); },
    onError: (failure) => setError(failure instanceof ApiError ? failure.message : __snaT('Enregistrement impossible.')),
  });
  return (
    <div className="stack gap-4" style={{ marginTop: 6 }}>
      <label className="small muted" htmlFor={`nat-${studentId}`}>{__snaT('Matricule national')}</label>
      <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
        <Input id={`nat-${studentId}`} value={draft} autoComplete="off" onChange={(event) => setDraft(event.target.value)} style={{ maxWidth: 220 }} />
        <Button size="sm" loading={save.isPending} disabled={draft.trim() === (value ?? '')} onClick={() => save.mutate()}>{__snaT('Enregistrer')}</Button>
      </div>
      {error && <span className="small" role="alert" style={{ color: 'var(--danger, #b91c1c)' }}>{error}</span>}
    </div>
  );
}

type SchoolResultItem = {
  candidateId: string;
  candidateCode: string;
  sessionId: string;
  examName: string;
  examYear: number;
  countryName: string;
  level: string | null;
  className: string | null;
  studentName: string;
  matricule: string;
  nationalMatricule: string | null;
  average: number;
  mention: string;
  decision: 'admis' | 'ajourne';
  hasPdf: boolean;
  pdfUrl: string | null;
  passage: { decision: string; status: string; reason: string | null; targetClassName: string | null } | null;
};

type ResultGroup = { key: string; sessionId: string; examName: string; examYear: number; level: string | null; items: SchoolResultItem[] };

/**
 * Résultats de l'établissement, classés par niveau d'examen. Les admis passent au
 * niveau suivant selon le parcours configuré ; les ajournés restent dans leur classe.
 * Chaque relevé se télécharge seul, ou tous ceux d'un niveau en une archive.
 */
function SchoolExamResults() {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(language, text, values);
  const results = useQuery({
    queryKey: ['school-national-exams', 'results'],
    queryFn: () => get<{ items: SchoolResultItem[] }>('/national-exams/school/results'),
  });

  const groups = useMemo<ResultGroup[]>(() => {
    const byKey = new Map<string, ResultGroup>();
    for (const item of results.data?.items ?? []) {
      const key = `${item.sessionId}|${item.level ?? ''}`;
      if (!byKey.has(key)) {
        byKey.set(key, { key, sessionId: item.sessionId, examName: item.examName, examYear: item.examYear, level: item.level, items: [] });
      }
      byKey.get(key)?.items.push(item);
    }
    return [...byKey.values()];
  }, [results.data]);

  const passageText = (item: SchoolResultItem) => {
    if (!item.passage) return __snaT('Non enregistré');
    if (item.passage.status === 'a_traiter') return `${__snaT('À traiter')} : ${item.passage.reason ?? ''}`;
    if (item.passage.decision === 'promu') return `${__snaT('Passé en')} ${item.passage.targetClassName ?? ''}`;
    return __snaT('Reste dans sa classe');
  };

  return (
    <section className="card" aria-labelledby="school-results-title">
      <h2 id="school-results-title">{__snaT('Résultats par niveau')}</h2>
      <p className="muted">{__snaT('Les résultats de vos élèves, classés par niveau d’examen. Les admis passent au niveau suivant selon le parcours de l’établissement ; les ajournés restent dans leur classe.')}</p>

      {!results.data?.items.length && !results.isLoading && (
        <p className="muted">{__snaT('Aucun résultat publié pour vos élèves.')}</p>
      )}

      {groups.map((group) => {
        const admis = group.items.filter((item) => item.decision === 'admis').length;
        const archiveUrl = group.level
          ? `/api/national-exams/school/results/archive?sessionId=${encodeURIComponent(group.sessionId)}&level=${encodeURIComponent(group.level)}`
          : null;
        return (
          <div key={group.key} className="stack-16" style={{ marginTop: 18 }}>
            <div className="ne-group-head">
              <h3>{group.examName} {group.examYear} · {group.level ?? __snaT('Sans niveau')}</h3>
              {archiveUrl && <a className="btn btn-secondary" href={archiveUrl} download>{__snaT('Télécharger les relevés du niveau')}</a>}
            </div>
            <p className="muted small" style={{ margin: 0 }}>
              {admis} {__snaT('admis')} · {group.items.length - admis} {__snaT('ajourné(s)')}
            </p>
            <div className="table-wrap">
              <table className="table ne-table">
                <thead>
                  <tr>
                    <th>{__snaT('Élève')}</th>
                    <th>{__snaT('Code candidat')}</th>
                    <th>{__snaT('Résultat')}</th>
                    <th>{__snaT('Passage')}</th>
                    <th>{__snaT('Relevé PDF')}</th>
                  </tr>
                </thead>
                <tbody>
                  {group.items.map((item) => (
                    <tr key={item.candidateId}>
                      <td data-label={__snaT('Élève')}>
                        {item.studentName}
                        <div className="muted small">{item.matricule}{item.className ? ` · ${item.className}` : ''}</div>
                      </td>
                      <td data-label={__snaT('Code candidat')}><code>{item.candidateCode}</code></td>
                      <td data-label={__snaT('Résultat')}>
                        {item.average.toFixed(2)} / 20 · {item.mention} · {item.decision === 'admis' ? __snaT('Admis') : __snaT('Ajourné')}
                      </td>
                      <td data-label={__snaT('Passage')}>{passageText(item)}</td>
                      <td data-label={__snaT('Relevé PDF')} className="ne-actions">
                        {item.pdfUrl
                          ? <a className="btn btn-ghost btn-sm" href={item.pdfUrl} download>{__snaT('Télécharger')}</a>
                          : <span className="muted small">{__snaT('Indisponible')}</span>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
    </section>
  );
}

export function SchoolNationalExams() {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(language, text);
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState('');
  const [matricule, setMatricule] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const sessions = useQuery({
    queryKey: ['school-national-exams', 'sessions'],
    queryFn: () => get<{ sessions: Session[] }>('/national-exams/sessions'),
  });
  const candidates = useQuery({
    queryKey: ['school-national-exams', 'candidates', selected],
    queryFn: () => get<{ session: Session; candidates: Candidate[] }>(`/national-exams/sessions/${selected}/candidates`),
    enabled: Boolean(selected),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['school-national-exams'] });
  const act = useMutation({
    mutationFn: async (work: () => Promise<unknown>) => {
      setError('');
      setNotice('');
      await work();
    },
    onSuccess: () => refresh(),
    onError: (failure) => setError(failure instanceof ApiError ? failure.message : __snaT('Action impossible. Réessayez.')),
  });

  const session = sessions.data?.sessions.find((item) => item.id === selected) ?? null;
  const rows = candidates.data?.candidates ?? [];
  const open = session?.status === 'inscriptions';

  const register = () => act.mutate(async () => {
    const result = await post<{ candidate: { candidateCode: string; studentName: string } }>(
      `/national-exams/sessions/${selected}/candidates`, { matricule: matricule.trim() },
    );
    setMatricule('');
    setNotice(`${result.candidate.studentName} — ${__snaT('code candidat')} ${result.candidate.candidateCode}`);
  });

  const withdraw = (candidateId: string) => act.mutate(async () => {
    await del(`/national-exams/sessions/${selected}/candidates/${candidateId}`);
  });

  return (
    <>
    <section className="card" aria-labelledby="school-exams-title">
      <h2 id="school-exams-title">{__snaT('Examens nationaux')}</h2>
      <p className="muted">{__snaT('Inscrivez vos élèves candidats par leur matricule. Chaque inscription reçoit un code candidat. Les résultats sont visibles ici après leur publication.')}</p>

      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {notice && <div className="alert alert-success" role="status">{notice}</div>}

      {!sessions.data?.sessions.length && !sessions.isLoading && (
        <p className="muted">{__snaT('Aucune session d’examen national n’est ouverte pour le moment.')}</p>
      )}

      <div className="table-wrap">
        <table className="table ne-table ne-sessions">
          <thead>
            <tr>
              <th>{__snaT('Pays')}</th>
              <th>{__snaT('Examen')}</th>
              <th>{__snaT('Année')}</th>
              <th>{__snaT('Statut')}</th>
              <th>{__snaT('Mes candidats')}</th>
            </tr>
          </thead>
          <tbody>
            {(sessions.data?.sessions ?? []).map((item) => (
              <tr key={item.id} className={item.id === selected ? 'is-selected' : undefined} onClick={() => setSelected(item.id)}>
                <td data-label={__snaT('Pays')}>{item.countryName}</td>
                <td data-label={__snaT('Examen')}>{item.examName}</td>
                <td data-label={__snaT('Année')}>{item.examYear}</td>
                <td data-label={__snaT('Statut')}>{item.status === 'inscriptions' ? __snaT('Inscriptions ouvertes') : item.status === 'fermee' ? __snaT('Inscriptions fermées') : __snaT('Résultats publiés')}</td>
                <td data-label={__snaT('Mes candidats')}>{item.candidateCount ?? 0}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {session && (
        <div className="stack-16">
          <h3>{session.examName} {session.examYear} · {session.countryName}</h3>
          {open ? (
            <div className="grid-form">
              <Field label={__snaT('Matricule de l’élève')} htmlFor="sne-matricule">
                <Input id="sne-matricule" value={matricule} onChange={(event) => setMatricule(event.target.value)} />
              </Field>
              <Button variant="primary" loading={act.isPending} disabled={!matricule.trim()} onClick={register}>{__snaT('Inscrire le candidat')}</Button>
            </div>
          ) : (
            <p className="muted">{__snaT('Les inscriptions sont closes pour cette session.')}</p>
          )}

          <div className="table-wrap">
            <table className="table ne-table">
              <thead>
                <tr>
                  <th>{__snaT('Code candidat')}</th>
                  <th>{__snaT('Élève')}</th>
                  <th>{__snaT('Classe')}</th>
                  <th>{__snaT('Résultat')}</th>
                  <th>{__snaT('Actions')}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td data-label={__snaT('Code candidat')}><code>{row.candidateCode}</code></td>
                    <td data-label={__snaT('Élève')}>
                      {row.studentName}
                      <div className="muted small">{row.matricule}</div>
                      <NationalMatriculeInput studentId={row.studentId} value={row.nationalMatricule} onSaved={() => candidates.refetch()} />
                    </td>
                    <td data-label={__snaT('Classe')}>{row.className ?? '—'}</td>
                    <td data-label={__snaT('Résultat')}>
                      {row.average !== null
                        ? `${row.average.toFixed(2)} / 20 · ${row.mention ?? ''} · ${row.decision === 'admis' ? __snaT('Admis') : __snaT('Ajourné')}`
                        : __snaT('Non publié')}
                    </td>
                    <td data-label={__snaT('Actions')} className="ne-actions">
                      {open && <Button size="sm" variant="danger" onClick={() => withdraw(row.id)}>{__snaT('Retirer')}</Button>}
                    </td>
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={5} className="muted">{__snaT('Aucun candidat inscrit pour le moment.')}</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
    <SchoolExamResults />
    </>
  );
}
