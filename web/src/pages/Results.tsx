import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useLanguage, translate } from '../lib/language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Award, Users, TrendingUp, Plus, Trash2, SearchX, AlertTriangle, Pencil, Download, FileText, Printer,
  BookOpen, Layers, ClipboardCheck, Info, BookMarked, Megaphone, CheckCircle2,
} from 'lucide-react';
import { del, get, patch, post, put, qs, ApiError } from '../lib/api';
import type { Meta } from '../lib/types';
import { useAuth } from '../lib/auth';
import { hasStaffPermission } from '../lib/staff-permissions';
import { colorFor, formatAverage, formatDate, formatMoney } from '../lib/format';
import { appreciationOf } from '../lib/labels';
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
import { BulletinSignaturePanel, BulletinSignedMarks, useBulletinSignatures } from '../components/bulletin-signatures';
import { useLocation } from 'react-router-dom';


/* --------------------------------- Types --------------------------------- */

type Evaluation = {
  id: string | null; score: number; coefficient: number; kind: string; kindLabel: string;
  evaluatedAt: string | null; academicYear?: string | null; comment: string | null;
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
  academicYear: string;
  academicYears: string[];
  items: ResultRow[];
  subjects: string[];
  profile: {
    country: string; scale: number; passing: number; periodLabel: string;
    mentions: { min: number; label: string }[];
  };
  kinds: { id: string; label: string }[];
  subjectStats: Record<string, { average: number | null; best: number | null; worst: number | null; evaluated: number; successRate: number }>;
  stats: {
    eleves: number; moyenne: number | null; reussite: number; meilleure: number | null;
    evaluations?: number; bulletinsBloques?: number; blocageActif?: boolean;
  };
};

type PromotionDecision = 'promoted' | 'repeat' | 'graduated';
type PromotionItem = {
  studentId: string; studentName: string; matricule: string; studentType: string;
  classId: string | null; className: string | null; sourceLevel: string | null;
  programId: string | null; academicLevel: string | null; programDegree: string | null;
  average: number | null; averageOnScale: number | null; scale: number; threshold: number;
  periods: { present: number[]; missing: number[]; unmapped: string[]; required: number[] };
  suggestedDecision: PromotionDecision | 'pending'; decision: PromotionDecision | null;
  state: 'ready' | 'blocked' | 'pending' | 'finalized';
  targetClassId: string | null; targetClassName: string | null; targetLevel: string | null;
  targetAcademicLevel: string | null; canDecide: boolean; canPromoteAutomatically: boolean;
  reason: string | null; method: 'automatic' | 'manual' | null; decidedAt: string | null;
};
type PromotionData = {
  academicYear: string; settings: { mode: 'automatic' | 'manual'; updatedAt: string | null };
  closure: { academicYear: string; mode: 'automatic' | 'manual'; studentCount: number; closedAt: string } | null;
  years: string[]; periods: number; termLabels: string[];
  profile: { country: string; scale: number; passing: number; periodLabel: string };
  classes: { id: string; name: string; level: string; capacity: number; activeStudents: number }[];
  classLevels: string[];
  paths: { sourceLevel: string; targetLevel: string | null; graduates: boolean }[];
  items: PromotionItem[];
  stats: { total: number; ready: number; promoted: number; repeat: number; graduated: number; pending: number; blocked: number; finalized: number };
};
type PromotionChoice = {
  decision: PromotionDecision | '';
  targetClassId: string;
  targetAcademicLevel: string;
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
  mentions: { min: number; label: string }[];
  usesGenericBase: boolean;
  validation?: 'valide' | 'en_attente';
  emblem?: string | null;
  blocks?: { photo?: boolean; qr?: boolean };
};

type Report = {
  term: string;
  period: { term: string; year: string };
  profile: ReportProfile;
  school: {
    name: string; city: string; country: string; address: string; motto: string;
    ministry?: string; division?: string; countryCode?: string | null;
    email?: string | null; phone?: string | null;
    signature?: string | null; signerName?: string | null; signerTitle?: string | null; stamp?: string | null;
  };
  student: {
    id: string; name: string; matricule: string; className: string | null; level: string | null;
    birthDate?: string | null; gender?: string | null; photo?: string | null; cardCode?: string | null; address?: string | null;
  };
  lines: ReportLine[];
  general: {
    average: number | null; classAverage: number | null; rank: number | null; classSize: number;
    totalPoints: number | null; totalCoefficients: number; mention: string; decision: string;
    successRate: number; credits: number; creditsValidated: number; university: boolean;
    scale?: number; passing?: number; averageOnScale?: number | null; classAverageOnScale?: number | null;
  };
  attendance: { absences: number; retards: number; excuses: number } | null;
  finance: {
    balanceMinor: number; dueDate?: string | null; blocked: boolean; blockActive: boolean;
    balance?: number; currency?: string;
  } | null;
  generatedAt: string;
};

type Subject = {
  id: string; name: string; code: string | null; coefficient: number; credits: number;
  level: string | null; active: boolean;
};

type GradeForm = {
  id: string | null; studentId: string; subject: string; term: string; academicYear: string;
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

const PROMOTION_GRADUATION = '__graduates__';

const currentSchoolYear = () => {
  const date = new Date();
  const start = date.getMonth() >= 8 ? date.getFullYear() : date.getFullYear() - 1;
  return `${start}-${start + 1}`;
};
const previousSchoolYear = (year: string) => {
  const start = Number(year.slice(0, 4));
  return Number.isInteger(start) ? `${start - 1}-${start}` : '';
};
const yearLabel = (year: string) => year.replace('-', '–');
const decisionLabel = (decision: PromotionDecision | 'pending' | null) => ({
  promoted: 'Passage en classe supérieure', repeat: 'Redoublement', graduated: 'Diplômé(e)', pending: 'En attente',
}[decision ?? 'pending']);

const KIND_TONE: Record<string, 'primary' | 'info' | 'violet' | 'warning' | 'neutral' | 'success'> = {
  devoir: 'primary', composition: 'info', examen: 'violet', oral: 'warning', tp: 'success', participation: 'neutral',
};

const fmt = (value: number | null | undefined, digits = 2) => (
  value === null || value === undefined ? '—' : value.toFixed(digits).replace('.', ',')
);

/** Ramène une note stockée sur 20 vers l’échelle personnalisée du bulletin. */
const scaleFactor = (scale: number) => Number.isFinite(scale) && scale > 0 ? scale / 20 : 1;

const scaleValue = (value: number | null | undefined, scale: number) => {
  if (value === null || value === undefined) return null;
  return Math.round(value * scaleFactor(scale) * 100) / 100;
};

function mentionOnProfile(average20: number | null | undefined, profile: ResultsResponse['profile']) {
  if (average20 === null || average20 === undefined) return 'Non évalué';
  const scaled = scaleValue(average20, profile.scale);
  return profile.mentions.find((entry) => scaled !== null && scaled >= entry.min)?.label
    ?? profile.mentions[profile.mentions.length - 1]?.label ?? 'Insuffisant';
}

function resultToneOnProfile(
  average20: number | null | undefined,
  profile: ResultsResponse['profile'] | undefined,
): 'neutral' | 'success' | 'warning' | 'danger' {
  if (average20 === null || average20 === undefined || !profile) return 'neutral';
  const scaled = scaleValue(average20, profile.scale);
  if (scaled === null) return 'neutral';
  if (scaled >= profile.passing) return 'success';
  return scaled >= profile.passing * 0.85 ? 'warning' : 'danger';
}

function scoreToneOnTwenty(score: number, passing: number): 'good' | 'mid' | 'low' {
  const threshold = Number.isFinite(passing) ? Math.max(0, Math.min(20, passing)) : 10;
  const goodAt = threshold + (20 - threshold) * 0.4;
  return score >= goodAt ? 'good' : score >= threshold ? 'mid' : 'low';
}

export function Results() {
  const location = useLocation();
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
  const [selectedAcademicYear, setSelectedAcademicYear] = useState('');
  const [promotionYear, setPromotionYear] = useState('');
  const [promotionChoices, setPromotionChoices] = useState<Record<string, PromotionChoice>>({});
  const [promotionPathDrafts, setPromotionPathDrafts] = useState<Record<string, string>>({});
  const [confirmPromotionClose, setConfirmPromotionClose] = useState(false);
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
  const [newSubject, setNewSubject] = useState({ name: '', level: '', coefficient: '1', credits: '0' });

  const meta = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });
  const activeTerm = term || meta.data?.currentTerm || '';
  const activeAcademicYear = selectedAcademicYear || meta.data?.currentAcademicYear || currentSchoolYear();
  const activePromotionYear = promotionYear || activeAcademicYear;

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['results', { term: activeTerm, academicYear: activeAcademicYear, classFilter }],
    queryFn: () => get<ResultsResponse>(`/grades/results${qs({ term: activeTerm, academicYear: activeAcademicYear, classId: classFilter })}`),
    enabled: Boolean(activeTerm && activeAcademicYear),
  });

  const report = useQuery({
    queryKey: ['report', bulletin?.studentId, activeTerm, activeAcademicYear],
    queryFn: () => get<Report>(`/grades/report/${bulletin?.studentId}${qs({ term: activeTerm, academicYear: activeAcademicYear })}`),
    enabled: Boolean(bulletin?.studentId),
  });

  const bulletinSignatures = useBulletinSignatures(bulletin?.studentId, activeTerm, activeAcademicYear);

  const promotions = useQuery({
    queryKey: ['promotions', activePromotionYear],
    queryFn: () => get<PromotionData>(`/grades/promotions${qs({ academicYear: activePromotionYear })}`),
    enabled: canPublishGrades && Boolean(activePromotionYear),
  });
  const academicYearOptions = [...new Set([
    activeAcademicYear, previousSchoolYear(activeAcademicYear),
    ...(data?.academicYears ?? []),
  ].filter(Boolean))].sort((left, right) => right.localeCompare(left));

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
  const subjectOptions = [...new Set([...(meta.data?.subjects ?? []), ...subjects, form?.subject ?? ''])]
    .filter(Boolean).sort((left, right) => left.localeCompare(right, 'fr', { sensitivity: 'base' }));
  const academicLevelOptions = [...new Set([
    ...(meta.data?.academicLevels ?? []), ...(meta.data?.levels ?? []), newSubject.level,
  ].filter(Boolean))];
  const stats = data?.stats;
  const resultProfile = data?.profile;
  const resultThresholdOn20 = resultProfile?.scale
    ? resultProfile.passing * 20 / resultProfile.scale : 10;
  const resultThresholdLabel = resultProfile
    ? resultProfile.scale === 20
      ? `${formatAverage(resultProfile.passing)}/20`
      : `${formatAverage(resultThresholdOn20)}/20 (${formatAverage(resultProfile.passing)}/${resultProfile.scale})`
    : `${formatAverage(10)}/20`;
  const resultAverageMention = stats?.moyenne === null || stats?.moyenne === undefined || !data
    ? 'Non évalué'
    : resultProfile
      ? mentionOnProfile(stats.moyenne, resultProfile)
      : appreciationOf(stats.moyenne).label;
  const choiceFor = (item: PromotionItem): PromotionChoice => promotionChoices[item.studentId] ?? ({
    decision: item.suggestedDecision === 'pending' ? '' : item.suggestedDecision,
    targetClassId: item.suggestedDecision === 'promoted' ? item.targetClassId ?? '' : '',
    targetAcademicLevel: item.suggestedDecision === 'promoted' && item.targetAcademicLevel !== item.academicLevel
      ? item.targetAcademicLevel ?? '' : '',
  });
  const promotionPathValueFor = (sourceLevel: string) => {
    if (Object.prototype.hasOwnProperty.call(promotionPathDrafts, sourceLevel)) return promotionPathDrafts[sourceLevel];
    const path = promotions.data?.paths.find((item) => item.sourceLevel === sourceLevel);
    return path ? path.graduates ? PROMOTION_GRADUATION : path.targetLevel ?? '' : '';
  };
  const promotionPathsToSave = (promotions.data?.classLevels ?? []).flatMap((sourceLevel) => {
    const target = promotionPathValueFor(sourceLevel);
    if (!target) return [];
    return [{
      sourceLevel,
      targetLevel: target === PROMOTION_GRADUATION ? null : target,
      graduates: target === PROMOTION_GRADUATION,
    }];
  });
  const canClosePromotion = Boolean(promotions.data?.items.length)
    && !promotions.data?.closure
    && (promotions.data?.settings.mode === 'automatic'
      ? promotions.data.items.every((item) => item.canPromoteAutomatically)
      : promotions.data?.items.every((item) => {
        const choice = choiceFor(item);
        return item.canDecide && Boolean(choice.decision)
          && (choice.decision !== 'promoted' || (item.studentType === 'etudiant'
            ? Boolean(choice.targetAcademicLevel.trim()) && choice.targetAcademicLevel !== item.academicLevel
            : Boolean(choice.targetClassId) && choice.targetClassId !== item.classId));
      }));
  const kinds = data?.kinds ?? [
    { id: 'devoir', label: 'Devoir' }, { id: 'composition', label: 'Composition' },
    { id: 'examen', label: 'Examen' }, { id: 'oral', label: 'Oral' }, { id: 'tp', label: 'Travaux pratiques' },
    { id: 'participation', label: 'Participation' },
  ];
  const pageSize = 15;
  const visibleRows = rows.slice((page - 1) * pageSize, page * pageSize);

  useEffect(() => { setPage(1); }, [activeTerm, activeAcademicYear, classFilter, search]);
  useEffect(() => { setPromotionChoices({}); }, [activePromotionYear]);
  useEffect(() => {
    if (location.hash !== '#promotion-deliberation' || !canPublishGrades) return undefined;
    const frame = window.requestAnimationFrame(() => {
      document.getElementById('promotion-deliberation')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [location.hash, canPublishGrades]);

  const invalidateAll = () => {
    queryClient.invalidateQueries({ queryKey: ['results'] });
    queryClient.invalidateQueries({ queryKey: ['report'] });
    queryClient.invalidateQueries({ queryKey: ['student'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    queryClient.invalidateQueries({ queryKey: ['students'] });
    queryClient.invalidateQueries({ queryKey: ['subjects'] });
    queryClient.invalidateQueries({ queryKey: ['meta'] });
    queryClient.invalidateQueries({ queryKey: ['promotions'] });
  };

  const gradePayload = (payload: GradeForm) => ({
    studentId: payload.studentId, subject: payload.subject, term: payload.term,
    academicYear: payload.academicYear, score: payload.score,
    coefficient: payload.coefficient, kind: payload.kind, comment: payload.comment,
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
      academicYear: activeAcademicYear, score: payload.score, coefficient: payload.coefficient,
      kind: payload.kind, comment: payload.comment,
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
      name: newSubject.name, level: newSubject.level.trim() || null,
      coefficient: Number(newSubject.coefficient || 1), credits: Number(newSubject.credits || 0),
    }),
    onSuccess: () => {
      invalidateAll();
      toast.success('Matière ajoutée', newSubject.name);
      setNewSubject({ name: '', level: '', coefficient: '1', credits: '0' });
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
    const initialSubject = subject || (meta.data?.higherEducation
      ? subjectOptions[0] ?? ''
      : subjectOptions.includes('Mathématiques') ? 'Mathématiques' : subjectOptions[0] ?? '');
    setForm({
      id: null, studentId, subject: initialSubject,
      term: activeTerm, academicYear: activeAcademicYear,
      score: '', coefficient: '1', kind: 'devoir', comment: '',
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
    if (form.subject.trim().length < 2) { setFormError('Indiquez une matière ou un domaine d’enseignement.'); return; }
    const score = Number(form.score);
    if (Number.isNaN(score) || score < 0 || score > 20) { setFormError('La note doit être comprise entre 0 et 20.'); return; }
    saveMutation.mutate(form);
  }

  const studentName = (studentId: string) => meta.data?.students.find((student) => student.id === studentId)?.name ?? '';
  const school = meta.data?.school?.name ?? 'School Net Academy';
  const periodLabel = `Année scolaire ${yearLabel(activeAcademicYear)}`;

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
      items: { id: string; term: string; academicYear: string | null; className: string | null; title: string; recipients: number; publishedAt: string }[];
      children: { studentId: string; name: string; term: string; average: number | null; rank: number | null; classSize: number }[];
    }>('/grades/publications'),
    staleTime: 60_000,
  });

  const publish = useMutation({
    mutationFn: () => post<{ notified: number; skipped: number; total: number; publication: { term: string; academicYear: string } }>(
      '/grades/publish',
      { term: activeTerm, academicYear: activeAcademicYear, classId: classFilter || null },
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

  const promotionSettingsMutation = useMutation({
    mutationFn: (mode: 'automatic' | 'manual') => patch('/grades/promotions/settings', { mode }),
    onSuccess: () => {
      toast.success('Mode de passage mis à jour');
      queryClient.invalidateQueries({ queryKey: ['promotions'] });
    },
    onError: (error) => toast.error('Modification impossible', error instanceof ApiError ? error.message : 'Réessayez.'),
  });

  const promotionPathsMutation = useMutation({
    mutationFn: (paths: { sourceLevel: string; targetLevel: string | null; graduates: boolean }[]) => (
      put<{ paths: { sourceLevel: string; targetLevel: string | null; graduates: boolean }[] }>(
        '/grades/promotions/paths', { paths },
      )
    ),
    onSuccess: () => {
      setPromotionPathDrafts({});
      toast.success('Parcours de l’établissement enregistrés');
      queryClient.invalidateQueries({ queryKey: ['promotions'] });
    },
    onError: (error) => toast.error('Enregistrement impossible', error instanceof ApiError ? error.message : 'Réessayez.'),
  });

  const closePromotionMutation = useMutation({
    mutationFn: () => {
      const data = promotions.data;
      if (!data) throw new Error('Les résultats annuels ne sont pas chargés.');
      const payload = data.settings.mode === 'manual'
        ? {
          academicYear: activePromotionYear,
          decisions: data.items.map((item) => {
            const choice = choiceFor(item);
            return {
              studentId: item.studentId,
              decision: choice.decision,
              targetClassId: choice.targetClassId || null,
              targetAcademicLevel: choice.targetAcademicLevel || null,
            };
          }),
        }
        : { academicYear: activePromotionYear };
      return post<{ closure: { academicYear: string; mode: 'automatic' | 'manual'; studentCount: number; closedAt: string } }>(
        '/grades/promotions/close', payload,
      );
    },
    onSuccess: (result) => {
      setConfirmPromotionClose(false);
      toast.success('Année scolaire clôturée', `${result.closure.studentCount} décision(s) enregistrée(s).`);
      queryClient.invalidateQueries({ queryKey: ['promotions'] });
      queryClient.invalidateQueries({ queryKey: ['results'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
    },
    onError: (error) => toast.error('Clôture impossible', error instanceof Error ? error.message : 'Réessayez.'),
  });

  const lastPublication = (publications.data?.items ?? []).find((item) => item.term === activeTerm
    && item.academicYear === activeAcademicYear) ?? null;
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
        <StatCard label={t("Moyenne générale")} value={`${formatAverage(stats?.moyenne ?? null)}/20`} icon={Award} tone="violet" loading={isLoading} foot={<Badge tone={resultToneOnProfile(stats?.moyenne, data?.profile)}>{t(resultAverageMention)}</Badge>} />
        <StatCard label={t("Taux de réussite")} value={`${stats?.reussite ?? 0}%`} icon={TrendingUp} tone="info" loading={isLoading} foot={<span>{t("Seuil de réussite")} : {resultThresholdLabel}</span>} />
        <StatCard label={t("Évaluations saisies")} value={stats?.evaluations ?? 0} icon={ClipboardCheck} tone="amber" loading={isLoading} foot={<span>{subjects.length} matière(s) notée(s)</span>} />
      </div>

      {canPublishGrades && (
        <Card id="promotion-deliberation" className="mt-16 card-pad" style={{ scrollMarginTop: 96 }}>
          <div className="row gap-12 wrap" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 18 }}>Passage de classe & délibération annuelle</h2>
              <div className="small muted mt-4">
                Les moyennes finales sont calculées à partir de toutes les périodes de l’année scolaire sélectionnée.
                Une clôture explicite est requise avant toute promotion.
              </div>
            </div>
            <div className="row gap-8 wrap" style={{ alignItems: 'center' }}>
              <Select value={activePromotionYear} onChange={(event) => setPromotionYear(event.target.value)} aria-label="Année à délibérer">
                {(promotions.data?.years ?? [activePromotionYear]).map((item) => (
                  <option key={item} value={item}>{yearLabel(item)}</option>
                ))}
              </Select>
              <Select
                value={promotions.data?.settings.mode ?? 'manual'}
                disabled={!promotions.data || promotionSettingsMutation.isPending}
                onChange={(event) => promotionSettingsMutation.mutate(event.target.value as 'automatic' | 'manual')}
                aria-label="Mode de passage"
              >
                <option value="manual">Décisions manuelles</option>
                <option value="automatic">Automatique à la clôture</option>
              </Select>
              <Button
                variant="primary"
                icon={CheckCircle2}
                loading={closePromotionMutation.isPending}
                disabled={!canClosePromotion || closePromotionMutation.isPending}
                onClick={() => setConfirmPromotionClose(true)}
              >
                Clôturer et enregistrer
              </Button>
            </div>
          </div>

          {promotions.data && promotions.data.classLevels.length > 0 && (
            <div className="mt-16" style={{ borderTop: '1px solid var(--line)', paddingTop: 16 }}>
              <div className="row gap-12 wrap" style={{ alignItems: 'flex-start', justifyContent: 'space-between' }}>
                <div className="grow">
                  <h3 style={{ margin: 0, fontSize: 16 }}>{t('Parcours automatiques par niveau')}</h3>
                  <p className="small muted mt-4">{t('Configurez les transitions utilisées par le calcul automatique. Sans règle, une promotion automatique est bloquée pour ce niveau; les décisions manuelles restent possibles.')}</p>
                </div>
                <Button
                  icon={CheckCircle2}
                  loading={promotionPathsMutation.isPending}
                  disabled={!Object.keys(promotionPathDrafts).length || promotionPathsMutation.isPending}
                  onClick={() => promotionPathsMutation.mutate(promotionPathsToSave)}
                >
                  {t('Enregistrer le parcours')}
                </Button>
              </div>
              <div className="grid grid-2 mt-12">
                {promotions.data.classLevels.map((sourceLevel, index) => {
                  const fieldId = `promotion-path-${index}`;
                  return (
                    <Field key={sourceLevel} htmlFor={fieldId} label={<span>{sourceLevel} → {t('Destination')}</span>}>
                      <Select
                        id={fieldId}
                        value={promotionPathValueFor(sourceLevel)}
                        onChange={(event) => setPromotionPathDrafts((current) => ({
                          ...current, [sourceLevel]: event.target.value,
                        }))}
                        aria-label={`${sourceLevel} → ${t('Destination')}`}
                      >
                        <option value="">{t('Non configuré')}</option>
                        {promotions.data.classLevels.filter((level) => level !== sourceLevel).map((targetLevel) => (
                          <option key={targetLevel} value={targetLevel}>{targetLevel}</option>
                        ))}
                        <option value={PROMOTION_GRADUATION}>{t('Diplômer à ce niveau')}</option>
                      </Select>
                    </Field>
                  );
                })}
              </div>
            </div>
          )}

          {promotions.isLoading && <div className="mt-16"><TableSkeleton rows={4} cols={5} /></div>}
          {promotions.isError && (
            <div className="form-alert mt-16">Impossible de charger les décisions de passage. Vérifiez les permissions puis réessayez.</div>
          )}
          {promotions.data && (
            <>
              <div className="grid grid-4 mt-16">
                <StatCard label="Élèves concernés" value={promotions.data.stats.total} icon={Users} />
                <StatCard label="Prêts à délibérer" value={promotions.data.stats.ready} icon={CheckCircle2} tone="info" />
                <StatCard label="À vérifier" value={promotions.data.stats.blocked + promotions.data.stats.pending} icon={AlertTriangle} tone="amber" />
                <StatCard label="Décisions enregistrées" value={promotions.data.stats.finalized} icon={Award} tone="violet" />
              </div>
              <div className="small muted mt-12">
                Mode actuel : <strong>{promotions.data.settings.mode === 'automatic' ? 'automatique à la clôture' : 'manuel par la direction'}</strong>
                {' · '}Seuil de réussite : <strong>{promotions.data.profile.passing}/{promotions.data.profile.scale}</strong>
                {' · '}{promotions.data.periods} période(s) attendue(s)
                {promotions.data.termLabels.length ? ` · Notes trouvées : ${promotions.data.termLabels.join(', ')}` : ' · Aucune note annuelle'}
              </div>
              {promotions.data.closure && (
                <div className="form-alert ok mt-12">
                  Année {yearLabel(promotions.data.closure.academicYear)} clôturée le {formatDate(promotions.data.closure.closedAt)}
                  {' · '}{promotions.data.closure.studentCount} décision(s), mode {promotions.data.closure.mode === 'automatic' ? 'automatique' : 'manuel'}.
                  {' '}Les décisions sont définitives et les notes de cette année sont verrouillées.
                </div>
              )}
              {promotions.data.items.length === 0 ? (
                <EmptyState icon={Users} title="Aucun élève actif" description="Aucun élève n’est actuellement concerné par cette année scolaire." />
              ) : (
                <div className="table-wrap mt-12">
                  <table className="table">
                    <thead>
                      <tr>
                        <th>Élève</th>
                        <th>Classe actuelle</th>
                        <th>Moyenne annuelle</th>
                        <th>Résultat proposé</th>
                        <th>Décision / destination</th>
                      </tr>
                    </thead>
                    <tbody>
                      {promotions.data.items.map((item) => {
                        const choice = choiceFor(item);
                        const isClosed = Boolean(promotions.data?.closure);
                        return (
                          <tr key={item.studentId}>
                            <td>
                              <div className="strong">{item.studentName}</div>
                              <div className="tiny muted">{item.matricule}</div>
                            </td>
                            <td>
                              <div>{item.className ?? item.sourceLevel ?? 'Sans classe'}</div>
                              <div className="tiny muted">{item.sourceLevel ?? item.academicLevel ?? 'Niveau non défini'}</div>
                            </td>
                            <td>
                              <div>{fmt(item.average)}/20</div>
                              <div className="tiny muted">{fmt(item.averageOnScale)}/{item.scale} · seuil {item.threshold}</div>
                              <div className="tiny muted">
                                Périodes : {item.periods.present.join(', ') || '—'}/{item.periods.required.join(', ')}
                              </div>
                            </td>
                            <td>
                              <Badge tone={item.state === 'finalized' ? 'success' : item.state === 'ready' ? 'info' : item.state === 'pending' ? 'neutral' : 'warning'}>
                                {item.state === 'finalized' ? decisionLabel(item.decision) : decisionLabel(item.suggestedDecision)}
                              </Badge>
                              <div className="tiny muted mt-4">
                                {item.state === 'finalized'
                                  ? `${item.method === 'automatic' ? 'Automatique' : 'Manuelle'} · ${item.decidedAt ? formatDate(item.decidedAt) : ''}`
                                  : item.reason ?? (item.suggestedDecision === 'promoted'
                                    ? `Destination suggérée : ${item.targetClassName ?? item.targetAcademicLevel ?? item.targetLevel ?? 'à choisir'}`
                                    : 'Résultats annuels complets.')}
                              </div>
                            </td>
                            <td>
                              {promotions.data.settings.mode === 'manual' && !isClosed ? (
                                <div className="stack gap-6" style={{ minWidth: 190 }}>
                                  <Select
                                    value={choice.decision}
                                    disabled={!item.canDecide || closePromotionMutation.isPending}
                                    onChange={(event) => setPromotionChoices((current) => ({
                                      ...current,
                                      [item.studentId]: { ...choice, decision: event.target.value as PromotionChoice['decision'] },
                                    }))}
                                    aria-label={`Décision pour ${item.studentName}`}
                                  >
                                    <option value="">Choisir une décision</option>
                                    <option value="promoted">Passer / promouvoir</option>
                                    <option value="repeat">Redoubler</option>
                                    <option value="graduated">Diplômer</option>
                                  </Select>
                                  {choice.decision === 'promoted' && item.studentType === 'etudiant' && (
                                    <>
                                      <Input
                                        list={`promotion-level-options-${item.studentId}`}
                                        value={choice.targetAcademicLevel}
                                        maxLength={30}
                                        disabled={!item.canDecide || closePromotionMutation.isPending}
                                        onChange={(event) => setPromotionChoices((current) => ({
                                          ...current,
                                          [item.studentId]: { ...choice, targetAcademicLevel: event.target.value },
                                        }))}
                                        aria-label={`Niveau suivant pour ${item.studentName}`}
                                        placeholder="Saisir le niveau suivant"
                                      />
                                      <datalist id={`promotion-level-options-${item.studentId}`}>
                                        {[...new Set([...academicLevelOptions, item.targetAcademicLevel ?? '', choice.targetAcademicLevel].filter(Boolean))].map((level) => (
                                          <option key={level} value={level} />
                                        ))}
                                      </datalist>
                                    </>
                                  )}
                                  {choice.decision === 'promoted' && item.studentType !== 'etudiant' && (
                                    <Select
                                      value={choice.targetClassId}
                                      disabled={!item.canDecide || closePromotionMutation.isPending}
                                      onChange={(event) => setPromotionChoices((current) => ({
                                        ...current,
                                        [item.studentId]: { ...choice, targetClassId: event.target.value },
                                      }))}
                                      aria-label={`Classe de destination pour ${item.studentName}`}
                                    >
                                      <option value="">Choisir la classe suivante</option>
                                      {promotions.data.classes.filter((room) => room.id !== item.classId).map((room) => (
                                        <option key={room.id} value={room.id}>{room.name} · {room.level}</option>
                                      ))}
                                    </Select>
                                  )}
                                </div>
                              ) : isClosed ? (
                                <div>
                                  <div className="strong">{decisionLabel(item.decision)}</div>
                                  <div className="tiny muted">{item.targetClassName ?? item.targetAcademicLevel ?? item.targetLevel ?? '—'}</div>
                                </div>
                              ) : (
                                <div>
                                  <div className="strong">{decisionLabel(item.suggestedDecision)}</div>
                                  <div className="tiny muted">{item.targetClassName ?? item.targetAcademicLevel ?? item.targetLevel ?? '—'}</div>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </Card>
      )}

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
            translateLabels={false}
          />
          <div className="filter-bar" style={{ marginLeft: 'auto' }}>
            <Select value={activeAcademicYear} onChange={(event) => setSelectedAcademicYear(event.target.value)} aria-label="Année scolaire">
              {academicYearOptions.map((item) => <option key={item} value={item}>{yearLabel(item)}</option>)}
            </Select>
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
                              className={`score ${scoreToneOnTwenty(grade.score, resultThresholdOn20)}`}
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
                    <td><ScorePill value={row.average} passing={resultThresholdOn20} /></td>
                    <td><Badge tone={resultToneOnProfile(row.average, data?.profile)}>{row.mention ?? row.appreciation}</Badge></td>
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
                        <td><ScorePill value={evaluation.score} passing={resultThresholdOn20} /></td>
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
                                  term: activeTerm, academicYear: evaluation.academicYear ?? activeAcademicYear,
                                  score: String(evaluation.score),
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
              <Input id="gSubject" list="grade-subject-options" value={form.subject}
                onChange={(event) => setForm({ ...form, subject: event.target.value })}
                placeholder={meta.data?.higherEducation ? 'Saisir une matière ou un domaine' : 'Matière'} />
              <datalist id="grade-subject-options">
                {subjectOptions.map((subject) => <option key={subject} value={subject} />)}
              </datalist>
            </Field>
            <Field label={t("Période")} htmlFor="gTerm">
              <Select id="gTerm" value={form.term} onChange={(event) => setForm({ ...form, term: event.target.value })}>
                {(meta.data?.terms ?? []).map((item) => <option key={item} value={item}>{item}</option>)}
              </Select>
            </Field>
            <Field label="Année scolaire" htmlFor="gAcademicYear">
              <Select id="gAcademicYear" value={form.academicYear} onChange={(event) => setForm({ ...form, academicYear: event.target.value })}>
                {academicYearOptions.map((item) => <option key={item} value={item}>{yearLabel(item)}</option>)}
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
            <Input id="newSubject" value={newSubject.name} onChange={(event) => setNewSubject({ ...newSubject, name: event.target.value })} placeholder={meta.data?.higherEducation ? 'Matière ou domaine' : 'Sciences économiques'} />
          </Field>
          <Field label="Niveau (facultatif)" htmlFor="newSubjectLevel">
            <Input id="newSubjectLevel" list="subject-level-options" maxLength={30} value={newSubject.level}
              onChange={(event) => setNewSubject({ ...newSubject, level: event.target.value })}
              placeholder={meta.data?.higherEducation ? 'Niveau ou parcours' : 'Tous niveaux'} />
            <datalist id="subject-level-options">
              {academicLevelOptions.map((level) => <option key={level} value={level} />)}
            </datalist>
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
            return profile.mentions.find((entry) => scaled >= entry.min)?.label
              ?? profile.mentions[profile.mentions.length - 1]?.label
              ?? (scaled >= passing ? 'Passable' : 'Insuffisant');
          };
          return (
          <div className="bulletin" id="bulletin">
            {report.data.finance?.blocked && (
              <div className="form-alert" style={{ marginBottom: 14 }}>
                <AlertTriangle size={14} /> Bulletin bloqué : solde impayé de{' '}
                {formatMoney(report.data.finance.balance ?? report.data.finance.balanceMinor)}.
                Le document reste consultable mais ne doit pas être remis à la famille avant régularisation.
              </div>
            )}

            <div className="bulletin-official">
              {report.data.profile.emblem
                ? <img className="bulletin-emblem" src={report.data.profile.emblem} alt="" />
                : <div className="bulletin-emblem" aria-hidden="true">{report.data.profile.code}</div>}
              <div className="bulletin-official-text">
                <div className="bulletin-country">{report.data.profile.country}</div>
                <div className="bulletin-ministry">{report.data.profile.ministry || report.data.school.ministry}</div>
                {report.data.profile.division ? <div className="bulletin-division">{report.data.profile.division}</div> : null}
              </div>
              <div className="bulletin-emblem ghost" aria-hidden="true" />
            </div>
            {report.data.profile.validation === 'en_attente' && (
              <div className="bulletin-profile-note">
                <StaticText source={"Modèle en attente de validation par la super-administration : ce bulletin utilise le modèle générique."} />
              </div>
            )}
            {report.data.profile.usesGenericBase && report.data.profile.validation !== 'en_attente' && (
              <div className="bulletin-profile-note">
                Modèle de base personnalisable : la conformité aux consignes locales n’est pas vérifiée. Confirmez-les auprès de l’autorité compétente.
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
                <div>{periodLabel} · année {report.data.period.year}</div>
                <div>Édité le {formatDate(report.data.generatedAt)}</div>
              </div>
            </div>

            <div className="bulletin-title">
              {report.data.profile.documentTitle}
              <span className="bulletin-title-period">{periodLabel}</span>
            </div>

            <div className="bulletin-identity">
              {report.data.profile.blocks?.photo !== false && (
                <div className="bulletin-photo" aria-hidden={report.data.student.photo ? undefined : true}>
                  {report.data.student.photo
                    ? <img src={report.data.student.photo} alt={`Photo de ${report.data.student.name}`} />
                    : <span>{report.data.student.name.split(' ').map((part) => part[0]).slice(0, 2).join('').toUpperCase()}</span>}
                </div>
              )}
              <div className="bulletin-info">
                <div><span>{report.data.profile.headings.student}</span> <strong>{report.data.student.name}</strong></div>
                <div><span>{report.data.profile.headings.matricule}</span> <strong>{report.data.student.matricule}</strong></div>
                <div><span>{report.data.profile.headings.class}</span> <strong>{report.data.student.className ?? '—'}</strong></div>
                <div><span>{report.data.student.level ? 'Niveau' : report.data.profile.headings.section}</span> <strong>{report.data.student.level ?? '—'}</strong></div>
                {report.data.student.birthDate && (
                  <div><span>Né(e) le</span> <strong>{formatDate(report.data.student.birthDate)}</strong></div>
                )}
              </div>
              {report.data.profile.blocks?.qr !== false && (
                <VerifyMark url={verifyUrl} code={report.data.student.cardCode ?? report.data.student.matricule ?? ''} />
              )}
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
              {report.data.attendance && <>
                <div>Absences <b>{report.data.attendance.absences}</b></div>
                <div>{<StaticText source={"Retards "} />}<b>{report.data.attendance.retards}</b></div>
                <div>Absences excusées <b>{report.data.attendance.excuses}</b></div>
              </>}
              <div>Taux de réussite de la classe <b>{report.data.general.successRate} %</b></div>
            </div>

            <div className="bulletin-sign">
              {report.data.profile.signatures.map((role, index) => (
                <div className="bulletin-signature" key={role}>
                  {/* La signature est posée dans sa propre zone, au-dessus de la ligne ; le nom suit la ligne. */}
                  <div className="bulletin-signature-space">
                    {index === 0 && report.data.school.signature && (
                      <img className="bulletin-signature-image" src={report.data.school.signature} alt="Signature de la direction" />
                    )}
                  </div>
                  <div className="bulletin-signature-line">
                    <span className="bulletin-sign-role">{role}</span>
                    {index === 0 && report.data.school.signerName && (
                      <strong className="bulletin-sign-name">{report.data.school.signerName}</strong>
                    )}
                    {index === 0 && report.data.school.signerTitle && (
                      <span className="bulletin-sign-title">{report.data.school.signerTitle}</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
            <BulletinSignedMarks signatures={bulletinSignatures.data?.signatures ?? []} />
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
        {bulletin && report.data && (
          <div className="no-print">
            <BulletinSignaturePanel
              studentId={bulletin.studentId}
              studentName={bulletin.studentName}
              term={activeTerm}
              academicYear={activeAcademicYear}
            />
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
      <ConfirmDialog
        open={confirmPromotionClose}
        onClose={() => setConfirmPromotionClose(false)}
        onConfirm={() => closePromotionMutation.mutate()}
        loading={closePromotionMutation.isPending}
        title="Clôturer l’année scolaire ?"
        description={promotions.data?.settings.mode === 'automatic'
          ? `Les ${promotions.data?.items.length ?? 0} décisions seront calculées avec les moyennes annuelles, puis les classes des élèves admis seront mises à jour. Cette clôture est définitive.`
          : `Les décisions manuelles préparées pour ${yearLabel(activePromotionYear)} seront enregistrées et les affectations appliquées. Cette clôture est définitive.`}
        confirmLabel="Confirmer la clôture"
      />
    </>
  );
}
