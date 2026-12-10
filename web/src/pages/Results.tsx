import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Award, Users, TrendingUp, Plus, Trash2, SearchX, AlertTriangle, Pencil, Download, FileText, Printer,
  BookOpen, Layers, ClipboardCheck, Info, BookMarked,
} from 'lucide-react';
import { del, get, patch, post, qs, ApiError } from '../lib/api';
import type { Meta } from '../lib/types';
import { useAuth } from '../lib/auth';
import { appreciationOf } from '../lib/labels';
import { colorFor, formatAverage, formatDate } from '../lib/format';
import { datedFilename, downloadCsv } from '../lib/csv';
import {
  Avatar, Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, Pagination, ScorePill,
  SearchInput, Select, StatCard, TableSkeleton, Tabs,
} from '../components/ui';
import { ConfirmDialog, Modal } from '../components/overlays';
import { useToast } from '../components/toast';

/* --------------------------------- Types --------------------------------- */

type Evaluation = {
  id: string | null; score: number; coefficient: number; kind: string; kindLabel: string;
  evaluatedAt: string | null; comment: string | null;
};

type SubjectEntry = {
  id: string | null; score: number | null; coefficient: number; credits: number;
  comment: string | null; count: number; evaluations: Evaluation[];
};

type ResultRow = {
  studentId: string; studentName: string; matricule: string;
  className?: string | null; level?: string | null;
  subjects: Record<string, SubjectEntry>;
  average: number | null; appreciation: string; mention?: string;
  rank?: number | null; classSize?: number; credits?: number; creditsValidated?: number;
  evaluations?: number; reportBlocked?: boolean; debtMinor?: number;
};

type ResultsResponse = {
  term: string;
  items: ResultRow[];
  subjects: string[];
  kinds: { id: string; label: string }[];
  subjectStats: Record<string, { average: number | null; best: number | null; worst: number | null; evaluated: number; successRate: number }>;
  stats: {
    eleves: number; moyenne: number | null; reussite: number; meilleure: number | null;
    evaluations?: number; bulletinsBloques?: number; blocageActif?: boolean;
  };
};

type ReportLine = {
  subject: string; coefficient: number; credits: number; average: number | null; points: number | null;
  comment: string | null; classAverage: number | null; best: number | null; worst: number | null;
  rank: number | null; classSize: number; evaluations: Evaluation[]; validated: boolean;
};

type Report = {
  term: string;
  period: { term: string; year: string };
  school: { name: string; city: string; country: string; address: string; motto: string };
  student: { id: string; name: string; matricule: string; className: string | null; level: string | null; birthDate?: string | null };
  lines: ReportLine[];
  general: {
    average: number | null; classAverage: number | null; rank: number | null; classSize: number;
    totalPoints: number | null; totalCoefficients: number; mention: string; decision: string;
    successRate: number; credits: number; creditsValidated: number; university: boolean;
  };
  attendance: { absences: number; retards: number; excuses: number };
  finance: { balanceMinor: number; dueDate?: string | null; blocked: boolean; blockActive: boolean };
  generatedAt: string;
};

type Subject = {
  id: string; name: string; code: string | null; coefficient: number; credits: number;
  level: string | null; active: boolean;
};

type GradeForm = {
  id: string | null; studentId: string; subject: string; term: string;
  score: string; coefficient: string; kind: string; comment: string;
};

const KIND_TONE: Record<string, 'primary' | 'info' | 'violet' | 'warning' | 'neutral' | 'success'> = {
  devoir: 'primary', composition: 'info', examen: 'violet', oral: 'warning', tp: 'success', participation: 'neutral',
};

const fmt = (value: number | null | undefined, digits = 2) => (
  value === null || value === undefined ? '—' : value.toFixed(digits).replace('.', ',')
);

export function Results() {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canEdit = user?.role === 'admin' || user?.role === 'teacher';
  const isAdmin = user?.role === 'admin';

  const [term, setTerm] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [form, setForm] = useState<GradeForm | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<{ id: string; label: string } | null>(null);
  const [detail, setDetail] = useState<{ row: ResultRow; subject: string } | null>(null);
  const [evaluationDraft, setEvaluationDraft] = useState({ score: '', coefficient: '1', kind: 'devoir', comment: '' });
  const [detailError, setDetailError] = useState<string | null>(null);
  const [bulletin, setBulletin] = useState<ResultRow | null>(null);
  const [catalogueOpen, setCatalogueOpen] = useState(false);
  const [newSubject, setNewSubject] = useState({ name: '', coefficient: '1', credits: '0' });

  const meta = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });
  const activeTerm = term || meta.data?.currentTerm || '';

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['results', { term: activeTerm, classFilter }],
    queryFn: () => get<ResultsResponse>(`/grades/results${qs({ term: activeTerm, classId: classFilter })}`),
    enabled: Boolean(activeTerm),
  });

  const report = useQuery({
    queryKey: ['report', bulletin?.studentId, activeTerm],
    queryFn: () => get<Report>(`/grades/report/${bulletin?.studentId}${qs({ term: activeTerm })}`),
    enabled: Boolean(bulletin?.studentId),
  });

  const catalogue = useQuery({
    queryKey: ['subjects'],
    queryFn: () => get<{ items: Subject[]; missing: { name: string; count: number }[]; totalCredits: number }>('/subjects'),
    enabled: catalogueOpen,
  });

  const rows = useMemo(() => {
    const list = data?.items ?? [];
    return search
      ? list.filter((row) => row.studentName.toLowerCase().includes(search.toLowerCase()) || row.matricule.includes(search))
      : list;
  }, [data, search]);

  const subjects = data?.subjects ?? [];
  const stats = data?.stats;
  const kinds = data?.kinds ?? [
    { id: 'devoir', label: 'Devoir' }, { id: 'composition', label: 'Composition' },
    { id: 'examen', label: 'Examen' }, { id: 'oral', label: 'Oral' }, { id: 'tp', label: 'Travaux pratiques' },
    { id: 'participation', label: 'Participation' },
  ];
  const pageSize = 15;
  const visibleRows = rows.slice((page - 1) * pageSize, page * pageSize);

  useEffect(() => { setPage(1); }, [activeTerm, classFilter, search]);

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['results'] });
    queryClient.invalidateQueries({ queryKey: ['report'] });
    queryClient.invalidateQueries({ queryKey: ['student'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    queryClient.invalidateQueries({ queryKey: ['students'] });
    queryClient.invalidateQueries({ queryKey: ['subjects'] });
  };

  const gradePayload = (payload: GradeForm) => ({
    studentId: payload.studentId, subject: payload.subject, term: payload.term,
    score: payload.score, coefficient: payload.coefficient, kind: payload.kind, comment: payload.comment,
  });

  const saveMutation = useMutation({
    mutationFn: (payload: GradeForm) => (payload.id
      ? patch(`/grades/${payload.id}`, gradePayload(payload))
      : post('/grades', gradePayload(payload))),
    onSuccess: () => {
      invalidateAll();
      toast.success(form?.id ? 'Note mise à jour' : 'Note enregistrée', `${form?.subject} · ${form?.term}`);
      setForm(null);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const quickAdd = useMutation({
    mutationFn: (payload: { studentId: string; subject: string; score: string; coefficient: string; kind: string; comment: string }) => post('/grades', {
      studentId: payload.studentId, subject: payload.subject, term: activeTerm,
      score: payload.score, coefficient: payload.coefficient, kind: payload.kind, comment: payload.comment,
    }),
    onSuccess: () => {
      invalidateAll();
      toast.success('Évaluation ajoutée', 'La moyenne de la matière est recalculée.');
      setEvaluationDraft({ score: '', coefficient: '1', kind: 'devoir', comment: '' });
    },
    onError: (error: ApiError) => setDetailError(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => del(`/grades/${id}`),
    onSuccess: () => {
      invalidateAll();
      toast.success('Note supprimée');
      setToDelete(null);
      setForm(null);
    },
    onError: (error: ApiError) => toast.error('Suppression impossible', error.message),
  });

  const subjectMutation = useMutation({
    mutationFn: (payload: { id: string; coefficient?: number; credits?: number; name?: string }) => patch(`/subjects/${payload.id}`, payload),
    onSuccess: () => {
      invalidateAll();
      toast.success('Matière mise à jour');
    },
    onError: (error: ApiError) => toast.error('Modification impossible', error.message),
  });

  const createSubject = useMutation({
    mutationFn: () => post('/subjects', {
      name: newSubject.name, coefficient: Number(newSubject.coefficient || 1), credits: Number(newSubject.credits || 0),
    }),
    onSuccess: () => {
      invalidateAll();
      toast.success('Matière ajoutée', newSubject.name);
      setNewSubject({ name: '', coefficient: '1', credits: '0' });
    },
    onError: (error: ApiError) => toast.error('Ajout impossible', error.message),
  });

  const deleteSubject = useMutation({
    mutationFn: (id: string) => del(`/subjects/${id}`),
    onSuccess: () => { invalidateAll(); toast.success('Matière retirée du catalogue'); },
    onError: (error: ApiError) => toast.error('Suppression impossible', error.message),
  });

  const importSubjects = useMutation({
    mutationFn: () => post<{ created: number }>('/subjects/import', {}),
    onSuccess: (result) => {
      invalidateAll();
      toast.success('Catalogue complété', `${result.created} matière(s) importée(s).`);
    },
    onError: (error: ApiError) => toast.error('Import impossible', error.message),
  });

  function openCreate(studentId = '', subject = '') {
    setForm({
      id: null, studentId, subject: subject || subjects[0] || 'Mathématiques',
      term: activeTerm, score: '', coefficient: '1', kind: 'devoir', comment: '',
    });
    setFormError(null);
  }

  function openDetailed(row: ResultRow, subject: string) {
    if (!canEdit) return;
    setDetail({ row, subject });
    setDetailError(null);
    setEvaluationDraft({ score: '', coefficient: '1', kind: 'devoir', comment: '' });
  }

  function submit() {
    if (!form) return;
    if (!form.studentId) { setFormError('Sélectionnez un élève.'); return; }
    const score = Number(form.score);
    if (Number.isNaN(score) || score < 0 || score > 20) { setFormError('La note doit être comprise entre 0 et 20.'); return; }
    saveMutation.mutate(form);
  }

  const studentName = (studentId: string) => meta.data?.students.find((student) => student.id === studentId)?.name ?? '';
  const school = meta.data?.school?.name ?? 'School Net Academy';
  const periodLabel = `Année scolaire ${new Date().getMonth() >= 8 ? new Date().getFullYear() : new Date().getFullYear() - 1}–${new Date().getMonth() >= 8 ? new Date().getFullYear() + 1 : new Date().getFullYear()}`;

  function exportCsv() {
    const columns = [
      { header: 'Rang', value: (row: ResultRow) => row.rank ?? '' },
      { header: 'Élève', value: (row: ResultRow) => row.studentName },
      { header: 'Matricule', value: (row: ResultRow) => row.matricule },
      { header: 'Classe', value: (row: ResultRow) => row.className ?? '' },
      ...subjects.map((subject) => ({
        header: subject,
        value: (row: ResultRow) => row.subjects[subject]?.score ?? '',
      })),
      { header: 'Moyenne /20', value: (row: ResultRow) => (row.average === null || row.average === undefined ? '' : row.average) },
      { header: 'Mention', value: (row: ResultRow) => row.mention ?? row.appreciation },
      { header: 'Évaluations', value: (row: ResultRow) => row.evaluations ?? 0 },
    ];
    const count = downloadCsv(datedFilename(`resultats-${activeTerm.replace(/\s+/g, '-').toLowerCase()}`), rows, columns);
    toast.success('Export CSV prêt', `${count} ligne(s) — ${activeTerm}.`);
  }

  const detailRow = detail?.row ?? null;
  const detailEntry = detailRow && detail ? detailRow.subjects[detail.subject] : null;

  return (
    <>
      <PageHeader
        title="Notes & bulletins"
        subtitle="Évaluations pondérées par matière, moyennes, rangs et bulletins officiels."
        actions={(
          <>
            {isAdmin && <Button icon={BookMarked} onClick={() => setCatalogueOpen(true)}>Matières</Button>}
            <Button icon={Download} onClick={exportCsv} disabled={!rows.length}>Exporter</Button>
            {canEdit && <Button variant="primary" icon={Plus} onClick={() => openCreate()}>Saisir une note</Button>}
          </>
        )}
      />

      <div className="grid grid-4">
        <StatCard label="Élèves évalués" value={stats?.eleves ?? 0} icon={Users} loading={isLoading} foot={<span>{data?.term}</span>} />
        <StatCard label="Moyenne générale" value={`${formatAverage(stats?.moyenne ?? null)}/20`} icon={Award} tone="violet" loading={isLoading} foot={<Badge tone={appreciationOf(stats?.moyenne ?? null).tone}>{appreciationOf(stats?.moyenne ?? null).label}</Badge>} />
        <StatCard label="Taux de réussite" value={`${stats?.reussite ?? 0}%`} icon={TrendingUp} tone="info" loading={isLoading} foot={<span>Moyenne ≥ 10/20</span>} />
        <StatCard label="Évaluations saisies" value={stats?.evaluations ?? 0} icon={ClipboardCheck} tone="amber" loading={isLoading} foot={<span>{subjects.length} matière(s) notée(s)</span>} />
      </div>

      {(stats?.bulletinsBloques ?? 0) > 0 && (
        <Card className="mt-16 card-pad" style={{ borderColor: 'var(--warning)', background: 'var(--warning-soft, #fff8e6)' }}>
          <div className="row gap-10">
            <AlertTriangle size={18} />
            <div>
              <strong>{stats?.bulletinsBloques} bulletin(s) bloqué(s) pour impayé</strong>
              <div className="small muted">Le blocage est une règle de l’établissement ; il est signalé dans le bulletin concerné.</div>
            </div>
          </div>
        </Card>
      )}

      <Card className="mt-16">
        <div className="table-toolbar">
          <Tabs
            value={activeTerm}
            onChange={(value) => setTerm(value)}
            options={(meta.data?.terms ?? ['Trimestre 1', 'Trimestre 2', 'Trimestre 3']).map((item) => ({ value: item, label: item }))}
          />
          <div className="filter-bar" style={{ marginLeft: 'auto' }}>
            <Select value={classFilter} onChange={(event) => setClassFilter(event.target.value)} aria-label="Classe">
              <option value="">Toutes les classes</option>
              {(meta.data?.classes ?? []).map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
            </Select>
            <SearchInput value={search} onChange={setSearch} placeholder="Rechercher un élève…" />
          </div>
        </div>

        {isLoading && <TableSkeleton rows={7} cols={6} />}

        {isError && <EmptyState icon={AlertTriangle} title="Chargement impossible" action={<Button onClick={() => refetch()}>Réessayer</Button>} />}

        {!isLoading && !isError && rows.length === 0 && (
          <EmptyState
            icon={search ? SearchX : Award}
            title={search ? 'Aucun élève trouvé' : 'Aucune note pour ce trimestre'}
            description={search ? 'Essayez un autre nom ou réinitialisez la recherche.' : canEdit ? 'Saisissez les évaluations (devoir, composition, examen) : les moyennes et les rangs sont calculés automatiquement.' : 'Les résultats seront publiés par les enseignants.'}
            action={canEdit && !search ? <Button variant="primary" icon={Plus} onClick={() => openCreate()}>Saisir une première note</Button> : undefined}
          />
        )}

        {!isLoading && !isError && rows.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th style={{ width: 48 }}>Rang</th>
                  <th>Élève</th>
                  {subjects.map((subject) => {
                    const stat = data?.subjectStats?.[subject];
                    return (
                      <th key={subject} title={stat ? `Moyenne de classe : ${fmt(stat.average)}/20 · réussite ${stat.successRate}%` : undefined}>
                        {subject}
                        {stat?.average !== null && stat?.average !== undefined && (
                          <div className="tiny muted" style={{ fontWeight: 400 }}>classe {fmt(stat.average, 1)}</div>
                        )}
                      </th>
                    );
                  })}
                  <th>Moyenne</th>
                  <th>Mention</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {visibleRows.map((row) => (
                  <tr key={row.studentId}>
                    <td>
                      <span className="tiny muted strong">
                        {row.rank ? `${row.rank}${row.classSize ? `/${row.classSize}` : ''}` : '—'}
                      </span>
                    </td>
                    <td>
                      <div className="row-avatar">
                        <Avatar name={row.studentName} size="sm" color={colorFor(row.studentId)} />
                        <div>
                          <div className="cell-main">{row.studentName}</div>
                          <div className="cell-sub">{row.className ?? '—'} · {row.matricule}</div>
                        </div>
                      </div>
                    </td>
                    {subjects.map((subject) => {
                      const grade = row.subjects[subject];
                      return (
                        <td key={subject}>
                          {grade && grade.score !== null ? (
                            <button
                              className={`score ${grade.score >= 14 ? 'good' : grade.score >= 10 ? 'mid' : 'low'}`}
                              style={{ border: 'none', cursor: canEdit ? 'pointer' : 'default' }}
                              title={canEdit
                                ? `${grade.count} évaluation(s) · cliquer pour détailler`
                                : grade.comment ?? ''}
                              onClick={() => openDetailed(row, subject)}
                            >
                              {grade.score.toFixed(1).replace('.', ',')}
                              {grade.count > 1 && <span className="tiny muted" style={{ marginLeft: 3 }}>({grade.count})</span>}
                            </button>
                          ) : (
                            <button
                              className="score na"
                              style={{ border: 'none' }}
                              onClick={() => openDetailed(row, subject)}
                              aria-label={`Saisir une note en ${subject}`}
                            >
                              —
                            </button>
                          )}
                        </td>
                      );
                    })}
                    <td><ScorePill value={row.average} /></td>
                    <td><Badge tone={appreciationOf(row.average).tone}>{row.mention ?? row.appreciation}</Badge></td>
                    <td>
                      <div className="actions">
                        <Button size="sm" variant="ghost" icon={FileText} onClick={() => setBulletin(row)}>Bulletin</Button>
                        {canEdit && <IconButton icon={Pencil} label="Ajouter une note" onClick={() => openCreate(row.studentId, '')} />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!isLoading && !isError && rows.length > pageSize && (
          <Pagination page={page} pageSize={pageSize} total={rows.length} onPage={setPage} />
        )}
      </Card>

      <div className="tiny muted mt-16">
        Moyenne d’une matière = moyenne pondérée des évaluations · Moyenne générale = matières pondérées par leur coefficient officiel ·
        Notes plafonnées à 20/20 · Mise à jour {formatDate(new Date().toISOString())}
      </div>

      {/* ------------------------- Notes détaillées ------------------------- */}
      <Modal
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={detail ? `${detail.subject} · ${detailRow?.studentName}` : 'Notes détaillées'}
        description={detail && detailRow
          ? `${detailRow.className ?? 'Sans classe'} · ${activeTerm} · moyenne de la matière ${fmt(detailEntry?.score)}/20`
          : undefined}
        wide
        footer={<Button variant="ghost" onClick={() => setDetail(null)}>Fermer</Button>}
      >
        {detailRow && detail && (
          <div className="stack gap-12">
            {detailError && <div className="form-alert">{detailError}</div>}

            {(!detailEntry || detailEntry.evaluations.length === 0) && (
              <EmptyState icon={ClipboardCheck} title="Aucune évaluation" description="Ajoutez un devoir, une composition ou un examen pour cette matière." />
            )}

            {detailEntry && detailEntry.evaluations.length > 0 && (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Type</th>
                      <th>Date</th>
                      <th>Note</th>
                      <th>Poids</th>
                      <th>Commentaire</th>
                      <th aria-label="Actions" />
                    </tr>
                  </thead>
                  <tbody>
                    {detailEntry.evaluations.map((evaluation, index) => (
                      <tr key={evaluation.id ?? index}>
                        <td><Badge tone={KIND_TONE[evaluation.kind] ?? 'neutral'}>{evaluation.kindLabel}</Badge></td>
                        <td className="small muted">{evaluation.evaluatedAt ? formatDate(evaluation.evaluatedAt) : '—'}</td>
                        <td><ScorePill value={evaluation.score} /></td>
                        <td>{evaluation.coefficient}</td>
                        <td className="small">{evaluation.comment ?? '—'}</td>
                        <td>
                          <div className="actions">
                            <IconButton
                              icon={Pencil}
                              label="Modifier"
                              onClick={() => {
                                setForm({
                                  id: evaluation.id, studentId: detail.row.studentId, subject: detail.subject,
                                  term: activeTerm, score: String(evaluation.score),
                                  coefficient: String(evaluation.coefficient), kind: evaluation.kind,
                                  comment: evaluation.comment ?? '',
                                });
                                setFormError(null);
                              }}
                            />
                            <IconButton
                              icon={Trash2}
                              label="Supprimer"
                              tone="danger"
                              onClick={() => evaluation.id && setToDelete({ id: evaluation.id, label: `${detail.subject} · ${detailRow.studentName}` })}
                            />
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {detailEntry && detailEntry.count > 1 && (
              <div className="small muted">
                Moyenne pondérée : {detailEntry.evaluations
                  .map((evaluation) => `${fmt(evaluation.score, 2)}×${evaluation.coefficient}`)
                  .join(' + ')} ÷ {detailEntry.evaluations.reduce((sum, evaluation) => sum + evaluation.coefficient, 0)} = {fmt(detailEntry.score)}/20
              </div>
            )}

            <Card className="card-pad">
              <div className="row gap-8 wrap" style={{ alignItems: 'flex-end' }}>
                <Field label="Type" htmlFor="evKind">
                  <Select id="evKind" value={evaluationDraft.kind} onChange={(event) => setEvaluationDraft({ ...evaluationDraft, kind: event.target.value })}>
                    {kinds.map((kind) => <option key={kind.id} value={kind.id}>{kind.label}</option>)}
                  </Select>
                </Field>
                <Field label="Note /20" htmlFor="evScore">
                  <Input id="evScore" type="number" min={0} max={20} step={0.25} value={evaluationDraft.score} onChange={(event) => setEvaluationDraft({ ...evaluationDraft, score: event.target.value })} placeholder="14,5" />
                </Field>
                <Field label="Poids" htmlFor="evCoef">
                  <Input id="evCoef" type="number" min={1} max={10} value={evaluationDraft.coefficient} onChange={(event) => setEvaluationDraft({ ...evaluationDraft, coefficient: event.target.value })} />
                </Field>
                <Field label="Commentaire" htmlFor="evComment">
                  <Input id="evComment" value={evaluationDraft.comment} onChange={(event) => setEvaluationDraft({ ...evaluationDraft, comment: event.target.value })} placeholder="Bon travail…" />
                </Field>
                <Button
                  variant="primary"
                  icon={Plus}
                  loading={quickAdd.isPending}
                  onClick={() => {
                    const score = Number(evaluationDraft.score);
                    if (evaluationDraft.score === '' || Number.isNaN(score) || score < 0 || score > 20) {
                      setDetailError('La note doit être comprise entre 0 et 20.');
                      return;
                    }
                    setDetailError(null);
                    quickAdd.mutate({ ...evaluationDraft, studentId: detail.row.studentId, subject: detail.subject });
                  }}
                >
                  Ajouter
                </Button>
              </div>
            </Card>
          </div>
        )}
      </Modal>

      {/* ---------------------------- Saisie ------------------------------- */}
      <Modal
        open={Boolean(form)}
        onClose={() => setForm(null)}
        title={form?.id ? 'Modifier l’évaluation' : 'Saisir une évaluation'}
        description={canEdit ? 'Une matière peut comporter plusieurs évaluations : elles sont moyennées selon leur poids.' : undefined}
        footer={(
          <>
            {form?.id && (
              <Button
                variant="soft-danger"
                icon={Trash2}
                className="left"
                onClick={() => setToDelete({ id: form.id!, label: `${form.subject} · ${studentName(form.studentId)}` })}
              >
                Supprimer
              </Button>
            )}
            <Button variant="ghost" onClick={() => setForm(null)}>Annuler</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>
              {form?.id ? 'Enregistrer' : 'Ajouter la note'}
            </Button>
          </>
        )}
      >
        {form && (
          <div className="form-grid">
            {formError && <div className="form-alert span-2">{formError}</div>}
            <Field label="Élève" htmlFor="gStudent" className="span-2">
              <Select id="gStudent" value={form.studentId} onChange={(event) => setForm({ ...form, studentId: event.target.value })}>
                <option value="">Sélectionner un élève…</option>
                {(meta.data?.students ?? []).map((student) => (
                  <option key={student.id} value={student.id}>{student.name} · {student.className ?? 'Non affecté'}</option>
                ))}
              </Select>
            </Field>
            <Field label="Matière" htmlFor="gSubject">
              <Select id="gSubject" value={form.subject} onChange={(event) => setForm({ ...form, subject: event.target.value })}>
                {(meta.data?.subjects ?? subjects).map((subject) => <option key={subject} value={subject}>{subject}</option>)}
              </Select>
            </Field>
            <Field label="Période" htmlFor="gTerm">
              <Select id="gTerm" value={form.term} onChange={(event) => setForm({ ...form, term: event.target.value })}>
                {(meta.data?.terms ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
              </Select>
            </Field>
            <Field label="Type d’évaluation" htmlFor="gKind">
              <Select id="gKind" value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value })}>
                {kinds.map((kind) => <option key={kind.id} value={kind.id}>{kind.label}</option>)}
              </Select>
            </Field>
            <Field label="Note sur 20" htmlFor="gScore">
              <Input id="gScore" type="number" min={0} max={20} step={0.25} value={form.score} onChange={(event) => setForm({ ...form, score: event.target.value })} placeholder="14.5" />
            </Field>
            <Field label="Poids de l’évaluation" htmlFor="gCoef">
              <Input id="gCoef" type="number" min={1} max={10} value={form.coefficient} onChange={(event) => setForm({ ...form, coefficient: event.target.value })} />
            </Field>
            <Field label="Appréciation de l'enseignant" htmlFor="gComment" className="span-2">
              <Input id="gComment" value={form.comment} onChange={(event) => setForm({ ...form, comment: event.target.value })} placeholder="Bon travail, participation régulière…" />
            </Field>
          </div>
        )}
      </Modal>

      {/* --------------------------- Catalogue ----------------------------- */}
      <Modal
        open={catalogueOpen}
        onClose={() => setCatalogueOpen(false)}
        title="Matières & coefficients"
        description="Le coefficient officiel pèse la matière dans la moyenne générale ; les crédits servent au volet universitaire (ECTS)."
        wide
        footer={(
          <>
            {catalogue.data?.missing.length ? (
              <Button variant="soft" icon={Layers} className="left" loading={importSubjects.isPending} onClick={() => importSubjects.mutate()}>
                Importer {catalogue.data.missing.length} matière(s) notée(s)
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => setCatalogueOpen(false)}>Fermer</Button>
          </>
        )}
      >
        {catalogue.isLoading && <TableSkeleton rows={5} cols={3} />}
        {!catalogue.isLoading && (catalogue.data?.items.length ?? 0) === 0 && (
          <EmptyState
            icon={BookOpen}
            title="Catalogue vide"
            description="Ajoutez vos matières avec leur coefficient : la moyenne générale en dépend."
            action={<Button variant="primary" icon={Layers} loading={importSubjects.isPending} onClick={() => importSubjects.mutate()}>Importer les matières notées</Button>}
          />
        )}
        {!catalogue.isLoading && (catalogue.data?.items.length ?? 0) > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Matière</th>
                  <th style={{ width: 120 }}>Coefficient</th>
                  <th style={{ width: 110 }}>Crédits</th>
                  <th aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {(catalogue.data?.items ?? []).map((subject) => (
                  <tr key={subject.id}>
                    <td>
                      <div className="cell-main">{subject.name}</div>
                      <div className="cell-sub">{subject.level ?? 'Tous niveaux'}{subject.code ? ` · ${subject.code}` : ''}</div>
                    </td>
                    <td>
                      <Input
                        type="number" min={1} max={10} value={subject.coefficient} style={{ width: 80 }}
                        aria-label={`Coefficient de ${subject.name}`}
                        onChange={(event) => subjectMutation.mutate({ id: subject.id, coefficient: Number(event.target.value || 1) })}
                      />
                    </td>
                    <td>
                      <Input
                        type="number" min={0} max={60} value={subject.credits} style={{ width: 80 }}
                        aria-label={`Crédits de ${subject.name}`}
                        onChange={(event) => subjectMutation.mutate({ id: subject.id, credits: Number(event.target.value || 0) })}
                      />
                    </td>
                    <td>
                      <IconButton icon={Trash2} label="Retirer la matière" tone="danger" onClick={() => deleteSubject.mutate(subject.id)} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="row gap-8 wrap mt-16" style={{ alignItems: 'flex-end' }}>
          <Field label="Nouvelle matière" htmlFor="newSubject">
            <Input id="newSubject" value={newSubject.name} onChange={(event) => setNewSubject({ ...newSubject, name: event.target.value })} placeholder="Sciences économiques" />
          </Field>
          <Field label="Coefficient" htmlFor="newCoef">
            <Input id="newCoef" type="number" min={1} max={10} value={newSubject.coefficient} onChange={(event) => setNewSubject({ ...newSubject, coefficient: event.target.value })} />
          </Field>
          <Field label="Crédits" htmlFor="newCredits">
            <Input id="newCredits" type="number" min={0} max={60} value={newSubject.credits} onChange={(event) => setNewSubject({ ...newSubject, credits: event.target.value })} />
          </Field>
          <Button
            variant="primary"
            icon={Plus}
            loading={createSubject.isPending}
            onClick={() => {
              if (newSubject.name.trim().length < 2) { toast.error('Nom trop court', 'Indiquez au moins deux caractères.'); return; }
              createSubject.mutate();
            }}
          >
            Ajouter la matière
          </Button>
        </div>

        {(catalogue.data?.missing.length ?? 0) > 0 && (
          <div className="small muted mt-10">
            <Info size={13} /> Matières déjà notées mais absentes du catalogue (coefficient 1 par défaut) : {catalogue.data?.missing.map((item) => item.name).join(', ')}
          </div>
        )}
      </Modal>

      {/* ---------------------------- Bulletin ----------------------------- */}
      <Modal
        open={Boolean(bulletin)}
        onClose={() => setBulletin(null)}
        title="Bulletin de notes"
        description={`${activeTerm} · ${school}`}
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={() => setBulletin(null)}>Fermer</Button>
            <Button variant="primary" icon={Printer} onClick={() => window.print()} disabled={report.isLoading || !report.data}>
              Imprimer / PDF
            </Button>
          </>
        )}
      >
        {report.isLoading && <TableSkeleton rows={8} cols={5} />}
        {report.isError && (
          <EmptyState icon={AlertTriangle} title="Bulletin indisponible" description="Impossible de charger les moyennes de cet élève." action={<Button onClick={() => report.refetch()}>Réessayer</Button>} />
        )}
        {report.data && (
          <div className="bulletin" id="bulletin">
            {report.data.finance.blocked && (
              <div className="form-alert" style={{ marginBottom: 14 }}>
                <AlertTriangle size={14} /> Bulletin bloqué : solde impayé de{' '}
                {Math.round(report.data.finance.balanceMinor / 100).toLocaleString('fr-FR')} FCFA.
                Le document reste consultable mais ne doit pas être remis à la famille avant régularisation.
              </div>
            )}

            <div className="bulletin-head">
              <div>
                <div className="bulletin-school">{report.data.school.name}</div>
                <div className="bulletin-sub">
                  {[report.data.school.address, report.data.school.city, report.data.school.country].filter(Boolean).join(' · ') || 'Établissement scolaire'}
                </div>
              </div>
              <div className="bulletin-meta">
                <div><strong>{report.data.term}</strong></div>
                <div>{periodLabel}</div>
                <div>Édité le {formatDate(report.data.generatedAt)}</div>
              </div>
            </div>

            <div className="bulletin-title">Bulletin de notes</div>

            <div className="bulletin-info">
              <div><span>Élève</span> <strong>{report.data.student.name}</strong></div>
              <div><span>Matricule</span> <strong>{report.data.student.matricule}</strong></div>
              <div><span>Classe</span> <strong>{report.data.student.className ?? '—'}</strong></div>
              <div><span>Niveau</span> <strong>{report.data.student.level ?? '—'}</strong></div>
            </div>

            <table className="bulletin-table">
              <thead>
                <tr>
                  <th>Matière</th>
                  <th className="num">Note /20</th>
                  <th className="num">Coef.</th>
                  <th className="num">Points</th>
                  <th className="num">Moy. classe</th>
                  <th className="num">Rang</th>
                  <th>Appréciation</th>
                </tr>
              </thead>
              <tbody>
                {report.data.lines.map((line) => (
                  <tr key={line.subject}>
                    <td>
                      {line.subject}
                      {line.evaluations.length > 1 && (
                        <div className="section-note" style={{ fontSize: 9.5 }}>
                          {line.evaluations.map((evaluation) => `${evaluation.kindLabel} ${fmt(evaluation.score, 1)}/${evaluation.coefficient}`).join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="num">{fmt(line.average)}</td>
                    <td className="num">{line.coefficient}</td>
                    <td className="num">{fmt(line.points)}</td>
                    <td className="num">{fmt(line.classAverage)}</td>
                    <td className="num">{line.rank ? `${line.rank}/${line.classSize}` : '—'}</td>
                    <td>{appreciationOf(line.average).label}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td><strong>Total</strong></td>
                  <td className="num">—</td>
                  <td className="num"><strong>{report.data.general.totalCoefficients}</strong></td>
                  <td className="num"><strong>{fmt(report.data.general.totalPoints)}</strong></td>
                  <td className="num">{fmt(report.data.general.classAverage)}</td>
                  <td className="num">—</td>
                  <td>{report.data.general.mention}</td>
                </tr>
              </tfoot>
            </table>

            <div className="bulletin-summary">
              <div>Moyenne générale <b>{formatAverage(report.data.general.average)}/20</b></div>
              <div>Moyenne de classe <b>{formatAverage(report.data.general.classAverage)}/20</b></div>
              <div>Rang <b>{report.data.general.rank ?? '—'}{report.data.general.rank ? ` / ${report.data.general.classSize}` : ''}</b></div>
              <div>Mention <b>{report.data.general.mention}</b></div>
              <div>Décision <b>{report.data.general.decision}</b></div>
              {report.data.general.university && (
                <div>Crédits <b>{report.data.general.creditsValidated}/{report.data.general.credits}</b></div>
              )}
            </div>

            <div className="bulletin-summary">
              <div>Absences <b>{report.data.attendance.absences}</b></div>
              <div>Retards <b>{report.data.attendance.retards}</b></div>
              <div>Absences excusées <b>{report.data.attendance.excuses}</b></div>
              <div>Taux de réussite de la classe <b>{report.data.general.successRate} %</b></div>
            </div>

            <div className="bulletin-sign">
              <div>Le professeur titulaire</div>
              <div>La direction</div>
            </div>
            <div className="bulletin-foot">
              Document généré par School Net Academy · {report.data.student.matricule} · {report.data.term} ·
              Moyennes pondérées, notes plafonnées à 20/20
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        loading={deleteMutation.isPending}
        title="Supprimer la note"
        description={toDelete ? `${toDelete.label} sera retirée du bulletin.` : ''}
        confirmLabel="Supprimer"
      />
    </>
  );
}
