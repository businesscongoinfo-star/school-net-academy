import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useLanguage, translate } from '../lib/language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Award, Users, TrendingUp, Plus, Trash2, SearchX, AlertTriangle, Pencil, Download, FileText, Printer,
  BookOpen, Layers, ClipboardCheck, Info, BookMarked, Megaphone, CheckCircle2,
} from 'lucide-react';
import { del, get, patch, post, qs, ApiError } from '../lib/api';
import type { Meta } from '../lib/types';
import { useAuth } from '../lib/auth';
import { hasStaffPermission } from '../lib/staff-permissions';
import { appreciationOf } from '../lib/labels';
import { colorFor, formatAverage, formatDate, formatMoney } from '../lib/format';
import { datedFilename, downloadCsv } from '../lib/csv';
import {
  Avatar, Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, Pagination, ScorePill,
  SearchInput, Select, StatCard, TableSkeleton, Tabs,
} from '../components/ui';
import { ConfirmDialog, Modal } from '../components/overlays';
import { QRCodeSVG } from 'qrcode.react';
import JsBarcode from 'jsbarcode';
import { useToast } from '../components/toast';
import { useIsolatedPrint } from '../lib/print';
import { StaticText } from '../components/static-text';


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

type ReportProfile = {
  code: string; country: string; ministry: string; division: string;
  scale: number; passing: number; periodLabel: string; periods: number;
  documentTitle: string;
  headings: {
    student: string; class: string; section: string; subject: string; matricule: string;
    coefficient: string; credits: string; rank: string; classAverage: string; appreciation: string;
  };
  signatures: string[];
};

type Report = {
  term: string;
  period: { term: string; year: string };
  profile: ReportProfile;
  school: {
    name: string; city: string; country: string; address: string; motto: string;
    ministry?: string; division?: string; countryCode?: string | null;
    email?: string | null; phone?: string | null;
  };
  student: {
    id: string; name: string; matricule: string; className: string | null; level: string | null;
    birthDate?: string | null; photo?: string | null; cardCode?: string | null; address?: string | null;
  };
  lines: ReportLine[];
  general: {
    average: number | null; classAverage: number | null; rank: number | null; classSize: number;
    totalPoints: number | null; totalCoefficients: number; mention: string; decision: string;
    successRate: number; credits: number; creditsValidated: number; university: boolean;
    scale?: number; passing?: number; averageOnScale?: number | null; classAverageOnScale?: number | null;
  };
  attendance: { absences: number; retards: number; excuses: number };
  finance: {
    balanceMinor: number; dueDate?: string | null; blocked: boolean; blockActive: boolean;
    balance?: number; currency?: string;
  };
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

/** QR de vérification + code-barres du matricule, comme sur un bulletin officiel. */
function VerifyMark({ url, code }: { url: string; code: string }) {
  const barcodeRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (!barcodeRef.current || !code) return;
    try {
      JsBarcode(barcodeRef.current, code, {
        format: 'CODE128', displayValue: false, height: 30, width: 1.5, margin: 0,
        background: 'transparent', lineColor: '#14211f',
      });
    } catch {
      /* code non encodable : le QR code reste lisible */
    }
  }, [code]);
  return (
    <div className="bulletin-verify">
      <QRCodeSVG value={url} size={76} level="M" bgColor="#ffffff" fgColor="#14211f" />
      <svg ref={barcodeRef} className="bulletin-barcode" />
      <span className="bulletin-verify-code">{code}</span>
      <span className="bulletin-verify-hint">Vérification en ligne</span>
    </div>
  );
}

const KIND_TONE: Record<string, 'primary' | 'info' | 'violet' | 'warning' | 'neutral' | 'success'> = {
  devoir: 'primary', composition: 'info', examen: 'violet', oral: 'warning', tp: 'success', participation: 'neutral',
};

const fmt = (value: number | null | undefined, digits = 2) => (
  value === null || value === undefined ? '—' : value.toFixed(digits).replace('.', ',')
);

/** Ramène une note stockée sur 20 vers l'échelle du bulletin (10, 20 ou 100). */
const scaleFactor = (scale: number) => (scale === 10 ? 0.5 : scale === 100 ? 5 : 1);

const scaleValue = (value: number | null | undefined, scale: number) => {
  if (value === null || value === undefined) return null;
  return Math.round(value * scaleFactor(scale) * 100) / 100;
};

export function Results() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  /** Impression isolée : seul le bulletin sort, pas l'écran Notes. */
  const printBulletin = useIsolatedPrint();
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canEdit = user?.role === 'teacher' || hasStaffPermission(user, 'grades.manage');
  const canPublishGrades = hasStaffPermission(user, 'grades.publish');
  // Les routes /subjects restent limitées au rôle admin côté API.
  const canManageSubjects = user?.role === 'admin';
  const isParent = user?.role === 'parent';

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

  const publications = useQuery({
    queryKey: ['publications'],
    queryFn: () => get<{
      items: { id: string; term: string; className: string | null; title: string; recipients: number; publishedAt: string }[];
      children: { studentId: string; name: string; term: string; average: number | null; rank: number | null; classSize: number }[];
    }>('/grades/publications'),
    staleTime: 60_000,
  });

  const publish = useMutation({
    mutationFn: () => post<{ notified: number; skipped: number; total: number; publication: { term: string } }>(
      '/grades/publish',
      { term: activeTerm, classId: classFilter || null },
    ),
    onSuccess: (result) => {
      toast.success(
        'Résultats publiés',
        `${result.notified} famille(s) prévenue(s) par e-mail et SMS${result.skipped ? ` · ${result.skipped} sans note` : ''}.`,
      );
      queryClient.invalidateQueries({ queryKey: ['publications'] });
    },
    onError: (error) => toast.error('Publication impossible', error instanceof ApiError ? error.message : 'Réessayez.'),
  });

  const lastPublication = (publications.data?.items ?? []).find((item) => item.term === activeTerm) ?? null;
  const myChildren = publications.data?.children ?? [];

  const detailRow = detail?.row ?? null;
  const detailEntry = detailRow && detail ? detailRow.subjects[detail.subject] : null;

  return (
    <>
      <PageHeader
        title={t("Notes & bulletins")}
        subtitle={t("Évaluations pondérées par matière, moyennes, rangs et bulletins officiels.")}
        actions={(
          <>
            {canPublishGrades && (
              <Button
                icon={Megaphone}
                loading={publish.isPending}
                disabled={!rows.length}
                onClick={() => publish.mutate()}
              >
                Publier aux familles
              </Button>
            )}
            {canManageSubjects && <Button icon={BookMarked} onClick={() => setCatalogueOpen(true)}>Matières</Button>}
            <Button icon={Download} onClick={exportCsv} disabled={!rows.length}>{__snaT("Exporter")}</Button>
            {canEdit && <Button variant="primary" icon={Plus} onClick={() => openCreate()}>{__snaT("Saisir une note")}</Button>}
          </>
        )}
      />

      <div className="grid grid-4">
        <StatCard label={t("Élèves évalués")} value={stats?.eleves ?? 0} icon={Users} loading={isLoading} foot={<span>{data?.term}</span>} />
        <StatCard label={t("Moyenne générale")} value={`${formatAverage(stats?.moyenne ?? null)}/20`} icon={Award} tone="violet" loading={isLoading} foot={<Badge tone={appreciationOf(stats?.moyenne ?? null).tone}>{appreciationOf(stats?.moyenne ?? null).label}</Badge>} />
        <StatCard label={t("Taux de réussite")} value={`${stats?.reussite ?? 0}%`} icon={TrendingUp} tone="info" loading={isLoading} foot={<span>Moyenne ≥ 10/20</span>} />
        <StatCard label={t("Évaluations saisies")} value={stats?.evaluations ?? 0} icon={ClipboardCheck} tone="amber" loading={isLoading} foot={<span>{subjects.length} matière(s) notée(s)</span>} />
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

      <Card className="mt-16 card-pad">
        <div className="row gap-10" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div className="row gap-10" style={{ alignItems: 'center' }}>
            <span
              className="pub-state"
              style={{ color: lastPublication ? 'var(--success)' : 'var(--warning)' }}
            >
              {lastPublication ? <CheckCircle2 size={22} /> : <Megaphone size={22} />}
            </span>
            <div>
              <strong>
                {lastPublication
                  ? `Résultats ${activeTerm} publiés le ${formatDate(lastPublication.publishedAt)}`
                  : `Résultats ${activeTerm} non publiés`}
              </strong>
              <div className="small muted">
                {lastPublication
                  ? `${lastPublication.recipients} famille(s) prévenue(s) par notification, e-mail et SMS.`
                  : isParent
                    ? 'Vous recevrez un e-mail et un SMS dès la publication par l’école.'
                    : 'Publiez pour prévenir chaque famille : moyenne, rang et bulletin.'}
              </div>
            </div>
          </div>
          {canPublishGrades && (
            <Button variant="primary" icon={Megaphone} loading={publish.isPending} disabled={!rows.length} onClick={() => publish.mutate()}>{<StaticText source={"Publier "} />}{classFilter ? 'cette classe' : 'tous les résultats'}
            </Button>
          )}
        </div>
        {isParent && myChildren.length > 0 && (
          <div className="grid grid-3 mt-16">
            {myChildren.map((child) => (
              <div key={child.studentId} className="row gap-10" style={{ alignItems: 'center' }}>
                <Avatar name={child.name} size="sm" />
                <div>
                  <div className="strong" style={{ fontSize: 13 }}>{child.name}</div>
                  <div className="muted-xs">
                    {child.average === null
                      ? 'Pas encore de note'
                      : `Moyenne ${child.average.toFixed(2)}/20${child.rank ? ` · rang ${child.rank}/${child.classSize}` : ''}`}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card className="mt-16">
        <div className="table-toolbar">
          <Tabs
            value={activeTerm}
            onChange={(value) => setTerm(value)}
            options={(meta.data?.terms ?? ['Trimestre 1', 'Trimestre 2', 'Trimestre 3']).map((item) => ({ value: item, label: item }))}
          />
          <div className="filter-bar" style={{ marginLeft: 'auto' }}>
            <Select value={classFilter} onChange={(event) => setClassFilter(event.target.value)} aria-label={t("Classe")}>
              <option value="">{<StaticText source={"Toutes les classes"} />}</option>
              {(meta.data?.classes ?? []).map((cls) => <option key={cls.id} value={cls.id}>{cls.name}</option>)}
            </Select>
            <SearchInput value={search} onChange={setSearch} placeholder={t("Rechercher un élève…")} />
          </div>
        </div>

        {isLoading && <TableSkeleton rows={7} cols={6} />}

        {isError && <EmptyState icon={AlertTriangle} title={t("Chargement impossible")} action={<Button onClick={() => refetch()}>{t("Réessayer")}</Button>} />}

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
                  <th style={{ width: 48 }}>{<StaticText source={"Rang"} />}</th>
                  <th>{t("Élève")}</th>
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
                  <th>{__snaT("Moyenne")}</th>
                  <th>Mention</th>
                  <th aria-label={t("Actions")} />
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
                        <Button size="sm" variant="ghost" icon={FileText} onClick={() => setBulletin(row)}>{<StaticText source={"Bulletin"} />}</Button>
                        {canEdit && <IconButton icon={Pencil} label={t("Ajouter une note")} onClick={() => openCreate(row.studentId, '')} />}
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
        footer={<Button variant="ghost" onClick={() => setDetail(null)}>{t("Fermer")}</Button>}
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
                      <th>{t("Type")}</th>
                      <th>{t("Date")}</th>
                      <th>{t("Note")}</th>
                      <th>Poids</th>
                      <th>{t("Commentaire")}</th>
                      <th aria-label={t("Actions")} />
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
                              label={t("Modifier")}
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
                              label={t("Supprimer")}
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
                <Field label={t("Type")} htmlFor="evKind">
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
                <Field label={t("Commentaire")} htmlFor="evComment">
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
              >{<StaticText source={"Supprimer"} />}</Button>
            )}
            <Button variant="ghost" onClick={() => setForm(null)}>{t("Annuler")}</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>
              {form?.id ? 'Enregistrer' : 'Ajouter la note'}
            </Button>
          </>
        )}
      >
        {form && (
          <div className="form-grid">
            {formError && <div className="form-alert span-2">{formError}</div>}
            <Field label={t("Élève")} htmlFor="gStudent" className="span-2">
              <Select id="gStudent" value={form.studentId} onChange={(event) => setForm({ ...form, studentId: event.target.value })}>
                <option value="">{<StaticText source={"Sélectionner un élève…"} />}</option>
                {(meta.data?.students ?? []).map((student) => (
                  <option key={student.id} value={student.id}>{student.name} · {student.className ?? 'Non affecté'}</option>
                ))}
              </Select>
            </Field>
            <Field label={t("Matière")} htmlFor="gSubject">
              <Select id="gSubject" value={form.subject} onChange={(event) => setForm({ ...form, subject: event.target.value })}>
                {(meta.data?.subjects ?? subjects).map((subject) => <option key={subject} value={subject}>{subject}</option>)}
              </Select>
            </Field>
            <Field label={t("Période")} htmlFor="gTerm">
              <Select id="gTerm" value={form.term} onChange={(event) => setForm({ ...form, term: event.target.value })}>
                {(meta.data?.terms ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
              </Select>
            </Field>
            <Field label={t("Type d’évaluation")} htmlFor="gKind">
              <Select id="gKind" value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value })}>
                {kinds.map((kind) => <option key={kind.id} value={kind.id}>{kind.label}</option>)}
              </Select>
            </Field>
            <Field label={t("Note sur 20")} htmlFor="gScore">
              <Input id="gScore" type="number" min={0} max={20} step={0.25} value={form.score} onChange={(event) => setForm({ ...form, score: event.target.value })} placeholder="14.5" />
            </Field>
            <Field label={t("Poids de l’évaluation")} htmlFor="gCoef">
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
              <Button variant="soft" icon={Layers} className="left" loading={importSubjects.isPending} onClick={() => importSubjects.mutate()}>{<StaticText source={"Importer "} />}{catalogue.data.missing.length} matière(s) notée(s)
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => setCatalogueOpen(false)}>{t("Fermer")}</Button>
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
                  <th>{t("Matière")}</th>
                  <th style={{ width: 120 }}>Coefficient</th>
                  <th style={{ width: 110 }}>{__snaT("Crédits")}</th>
                  <th aria-label={t("Actions")} />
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
          <Field label={__snaT("Crédits")} htmlFor="newCredits">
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
        description={[
          activeTerm,
          school,
          report.data ? `${report.data.profile.country} · /${report.data.profile.scale}` : null,
        ].filter(Boolean).join(' · ')}
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={() => setBulletin(null)}>{t("Fermer")}</Button>
            <Button variant="primary" icon={Printer} onClick={printBulletin} disabled={report.isLoading || !report.data}>{<StaticText source={"Imprimer / PDF"} />}</Button>
          </>
        )}
      >
        {report.isLoading && <TableSkeleton rows={8} cols={5} />}
        {report.isError && (
          <EmptyState icon={AlertTriangle} title="Bulletin indisponible" description="Impossible de charger les moyennes de cet élève." action={<Button onClick={() => report.refetch()}>{t("Réessayer")}</Button>} />
        )}
        {report.data && (() => {
          // Le bulletin suit le modèle du pays : échelle, seuil de réussite et
          // libellés proviennent du profil renvoyé par le serveur.
          const profile = report.data.profile;
          const origin = typeof window !== 'undefined' ? window.location.origin : '';
          const verifyUrl = `${origin}/verifier/${encodeURIComponent(report.data.student.cardCode ?? report.data.student.matricule ?? '')}`;
          const scale = profile.scale;
          const passing = profile.passing;
          const convert = (value: number | null | undefined) => scaleValue(value, scale);
          const appreciationOfScale = (value: number | null | undefined) => {
            const scaled = convert(value);
            if (scaled === null) return 'Non évalué';
            const ratio = (scaled / scale) * 100;
            const passRatio = (passing / scale) * 100;
            if (ratio >= passRatio + 35) return 'Excellent';
            if (ratio >= passRatio + 20) return 'Très bien';
            if (ratio >= passRatio + 10) return 'Bien';
            if (ratio >= passRatio) return 'Passable';
            return 'Insuffisant';
          };
          return (
          <div className="bulletin" id="bulletin">
            {report.data.finance.blocked && (
              <div className="form-alert" style={{ marginBottom: 14 }}>
                <AlertTriangle size={14} /> Bulletin bloqué : solde impayé de{' '}
                {formatMoney(report.data.finance.balance ?? report.data.finance.balanceMinor)}.
                Le document reste consultable mais ne doit pas être remis à la famille avant régularisation.
              </div>
            )}

            <div className="bulletin-official">
              <div className="bulletin-emblem" aria-hidden="true">{report.data.profile.code}</div>
              <div className="bulletin-official-text">
                <div className="bulletin-country">{report.data.profile.country}</div>
                <div className="bulletin-ministry">{report.data.profile.ministry || report.data.school.ministry}</div>
                {report.data.profile.division ? <div className="bulletin-division">{report.data.profile.division}</div> : null}
              </div>
              <div className="bulletin-emblem ghost" aria-hidden="true" />
            </div>

            <div className="bulletin-head">
              <div>
                <div className="bulletin-school">{report.data.school.name}</div>
                <div className="bulletin-sub">
                  {[report.data.school.address, report.data.school.city, report.data.school.country].filter(Boolean).join(' · ') || 'Établissement scolaire'}
                </div>
              </div>
              <div className="bulletin-meta">
                <div><strong>{report.data.term}</strong></div>
                <div>{periodLabel} · année {report.data.period.year}</div>
                <div>Édité le {formatDate(report.data.generatedAt)}</div>
              </div>
            </div>

            <div className="bulletin-title">
              {report.data.profile.documentTitle}
              <span className="bulletin-title-period">{periodLabel}</span>
            </div>

            <div className="bulletin-identity">
              <div className="bulletin-photo" aria-hidden={report.data.student.photo ? undefined : true}>
                {report.data.student.photo
                  ? <img src={report.data.student.photo} alt={`Photo de ${report.data.student.name}`} />
                  : <span>{report.data.student.name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase()}</span>}
              </div>
              <div className="bulletin-info">
                <div><span>{report.data.profile.headings.student}</span> <strong>{report.data.student.name}</strong></div>
                <div><span>{report.data.profile.headings.matricule}</span> <strong>{report.data.student.matricule}</strong></div>
                <div><span>{report.data.profile.headings.class}</span> <strong>{report.data.student.className ?? '—'}</strong></div>
                <div><span>{report.data.student.level ? 'Niveau' : report.data.profile.headings.section}</span> <strong>{report.data.student.level ?? '—'}</strong></div>
                {report.data.student.birthDate && (
                  <div><span>Né(e) le</span> <strong>{formatDate(report.data.student.birthDate)}</strong></div>
                )}
              </div>
              <VerifyMark url={verifyUrl} code={report.data.student.cardCode ?? report.data.student.matricule ?? ''} />
            </div>

            <table className="bulletin-table">
              <thead>
                <tr>
                  <th>{report.data.profile.headings.subject}</th>
                  <th className="num">Note /{scale}</th>
                  <th className="num">{report.data.profile.headings.coefficient}</th>
                  <th className="num">Points</th>
                  <th className="num">{report.data.profile.headings.classAverage}</th>
                  <th className="num">{report.data.profile.headings.rank}</th>
                  <th>{report.data.profile.headings.appreciation}</th>
                </tr>
              </thead>
              <tbody>
                {report.data.lines.map((line) => (
                  <tr key={line.subject}>
                    <td>
                      {line.subject}
                      {line.evaluations.length > 1 && (
                        <div className="section-note" style={{ fontSize: 9.5 }}>
                          {line.evaluations.map((evaluation) => `${evaluation.kindLabel} ${fmt(convert(evaluation.score), 1)}/${evaluation.coefficient}`).join(' · ')}
                        </div>
                      )}
                    </td>
                    <td className="num">{fmt(convert(line.average))}</td>
                    <td className="num">{line.coefficient}</td>
                    <td className="num">{fmt(convert(line.points))}</td>
                    <td className="num">{fmt(convert(line.classAverage))}</td>
                    <td className="num">{line.rank ? `${line.rank}/${line.classSize}` : '—'}</td>
                    <td>{appreciationOfScale(line.average)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td><strong>{<StaticText source={"Total"} />}</strong></td>
                  <td className="num">—</td>
                  <td className="num"><strong>{report.data.general.totalCoefficients}</strong></td>
                  <td className="num"><strong>{fmt(convert(report.data.general.totalPoints))}</strong></td>
                  <td className="num">{fmt(convert(report.data.general.classAverage))}</td>
                  <td className="num">—</td>
                  <td>{report.data.general.mention}</td>
                </tr>
              </tfoot>
            </table>

            <div className="bulletin-summary">
              <div>{<StaticText source={"Moyenne générale "} />}<b>{fmt(convert(report.data.general.average))}/{scale}</b></div>
              <div>Moyenne de classe <b>{fmt(convert(report.data.general.classAverage))}/{scale}</b></div>
              <div>{<StaticText source={"Rang "} />}<b>{report.data.general.rank ?? '—'}{report.data.general.rank ? ` / ${report.data.general.classSize}` : ''}</b></div>
              <div>Mention <b>{report.data.general.mention}</b></div>
              <div>{<StaticText source={"Décision "} />}<b>{report.data.general.decision}</b></div>
              <div>Seuil de réussite <b>{passing}/{scale}</b></div>
              {report.data.general.university && (
                <div>{<StaticText source={"Crédits "} />}<b>{report.data.general.creditsValidated}/{report.data.general.credits}</b></div>
              )}
            </div>

            <div className="bulletin-summary">
              <div>Absences <b>{report.data.attendance.absences}</b></div>
              <div>{<StaticText source={"Retards "} />}<b>{report.data.attendance.retards}</b></div>
              <div>Absences excusées <b>{report.data.attendance.excuses}</b></div>
              <div>Taux de réussite de la classe <b>{report.data.general.successRate} %</b></div>
            </div>

            <div className="bulletin-sign">
              {report.data.profile.signatures.map((role) => (
                <div key={role}>{role}</div>
              ))}
            </div>
            <div className="bulletin-foot">
              {report.data.school.name}
              {report.data.school.phone ? ` · ${report.data.school.phone}` : ''}
              {report.data.school.email ? ` · ${report.data.school.email}` : ''}
              {' '}· {report.data.student.matricule} · {report.data.term} · modèle {profile.country} ·
              notation sur {scale} · document généré par School Net Academy
            </div>
          </div>
          );
        })()}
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
