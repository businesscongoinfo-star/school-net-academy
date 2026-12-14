import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus, Pencil, Trash2, BookOpen, Users, Clock, PlayCircle, SearchX,
  Layers, Eye, EyeOff, AlertTriangle, ListChecks, FilePlus2, CheckCircle2, Circle,
  ExternalLink, X,
} from 'lucide-react';
import { del, get, patch, post, qs, ApiError } from '../lib/api';
import { useDebounced } from '../lib/use-debounced';
import type { Course, CourseLesson, Meta } from '../lib/types';
import { COURSE_STATUS, labelOf, toneOf } from '../lib/labels';
import { formatNumber } from '../lib/format';
import {
  Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, SearchInput, Select,
  StatCard, TableSkeleton, Textarea,
} from '../components/ui';
import { ConfirmDialog, Modal } from '../components/overlays';
import { useToast } from '../components/toast';

const PALETTE = ['#0f766e', '#1d4ed8', '#b45309', '#6d28d9', '#15803d', '#0e7490', '#be123c', '#a16207'];

type FormState = {
  title: string; subject: string; level: string; teacherId: string; status: string;
  lessonsCount: string; durationHours: string; description: string; color: string;
};

const emptyForm: FormState = {
  title: '', subject: 'Mathématiques', level: '6ème', teacherId: '', status: 'brouillon',
  lessonsCount: '0', durationHours: '0', description: '', color: PALETTE[0],
};

const LESSON_KINDS: { value: CourseLesson['kind']; label: string; tone: string }[] = [
  { value: 'chapitre', label: 'Chapitre', tone: 'var(--primary-700)' },
  { value: 'lecon', label: 'Leçon', tone: '#1d4ed8' },
  { value: 'exercice', label: 'Exercice', tone: '#b45309' },
  { value: 'quiz', label: 'Quiz', tone: '#6d28d9' },
  { value: 'ressource', label: 'Ressource', tone: '#0e7490' },
];

type LessonForm = { title: string; kind: CourseLesson['kind']; durationMinutes: string; summary: string; resourceUrl: string };

const emptyLesson: LessonForm = { title: '', kind: 'lecon', durationMinutes: '60', summary: '', resourceUrl: '' };

function lessonPayload(form: LessonForm) {
  return {
    title: form.title.trim(),
    kind: form.kind,
    durationMinutes: Number(form.durationMinutes) || 60,
    summary: form.summary.trim() || null,
    resourceUrl: form.resourceUrl.trim() || null,
  };
}

export function Courses() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const toast = useToast();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState('');
  const searchTerm = useDebounced(search.trim());
  const [statusFilter, setStatusFilter] = useState('');
  const [levelFilter, setLevelFilter] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Course | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Course | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [lessonForm, setLessonForm] = useState<LessonForm>(emptyLesson);
  const [lessonError, setLessonError] = useState<string | null>(null);
  const [editingLesson, setEditingLesson] = useState<CourseLesson | null>(null);

  const meta = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['courses', { search: searchTerm, statusFilter, levelFilter }],
    queryFn: () => get<{ items: Course[]; canManage: boolean; stats: Record<string, number> }>(
      `/courses${qs({ search: searchTerm, status: statusFilter, level: levelFilter })}`,
    ),
  });

  const detail = useQuery({
    queryKey: ['course', detailId],
    queryFn: () => get<{
      course: Course; lessons: CourseLesson[]; canManage: boolean;
      totals: { lessons: number; minutes: number; publies: number };
    }>(`/courses/${detailId}`),
    enabled: Boolean(detailId),
  });

  const items = useMemo(() => data?.items ?? [], [data]);
  const stats = data?.stats ?? {};
  const detailCourse = detail.data?.course;
  const lessons = useMemo(() => detail.data?.lessons ?? [], [detail.data]);

  function resetLessonForm() {
    setLessonForm(emptyLesson);
    setEditingLesson(null);
    setLessonError(null);
  }

  function openDetail(course: Course) {
    setDetailId(course.id);
    resetLessonForm();
  }

  const addLesson = useMutation({
    mutationFn: (payload: ReturnType<typeof lessonPayload>) => post(`/courses/${detailId}/lessons`, payload),
    onSuccess: () => {
      toast.success('Leçon ajoutée', 'Le programme et la durée du cours sont à jour.');
      resetLessonForm();
      queryClient.invalidateQueries({ queryKey: ['course', detailId] });
      queryClient.invalidateQueries({ queryKey: ['courses'] });
    },
    onError: (error: ApiError) => setLessonError(error.message),
  });

  const updateLesson = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: ReturnType<typeof lessonPayload> }) => (
      patch(`/courses/${detailId}/lessons/${id}`, payload)
    ),
    onSuccess: () => {
      toast.success('Leçon mise à jour');
      resetLessonForm();
      queryClient.invalidateQueries({ queryKey: ['course', detailId] });
      queryClient.invalidateQueries({ queryKey: ['courses'] });
    },
    onError: (error: ApiError) => setLessonError(error.message),
  });

  const removeLesson = useMutation({
    mutationFn: (lessonId: string) => del(`/courses/${detailId}/lessons/${lessonId}`),
    onSuccess: () => {
      toast.success('Leçon retirée');
      queryClient.invalidateQueries({ queryKey: ['course', detailId] });
      queryClient.invalidateQueries({ queryKey: ['courses'] });
    },
    onError: (error: ApiError) => toast.error('Suppression impossible', error.message),
  });

  function submitLesson() {
    if (lessonForm.title.trim().length < 2) {
      setLessonError('Le titre de la leçon est requis.');
      return;
    }
    const payload = lessonPayload(lessonForm);
    if (editingLesson) updateLesson.mutate({ id: editingLesson.id, payload });
    else addLesson.mutate(payload);
  }

  function editLesson(lesson: CourseLesson) {
    setEditingLesson(lesson);
    setLessonForm({
      title: lesson.title, kind: lesson.kind, durationMinutes: String(lesson.durationMinutes),
      summary: lesson.summary ?? '', resourceUrl: lesson.resourceUrl ?? '',
    });
    setLessonError(null);
  }

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(course: Course) {
    setEditing(course);
    setForm({
      title: course.title,
      subject: course.subject,
      level: course.level,
      teacherId: course.teacherId ?? '',
      status: course.status,
      lessonsCount: String(course.lessonsCount),
      durationHours: String(course.durationHours),
      description: course.description ?? '',
      color: course.color ?? PALETTE[0],
    });
    setFormError(null);
    setFormOpen(true);
  }

  const saveMutation = useMutation({
    mutationFn: (payload: FormState) => (
      editing ? patch(`/courses/${editing.id}`, payload) : post('/courses', payload)
    ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['courses'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(editing ? 'Cours mis à jour' : 'Cours créé', form.title);
      setFormOpen(false);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => patch(`/courses/${id}`, { status }),
    onMutate: async ({ id, status }) => {
      await queryClient.cancelQueries({ queryKey: ['courses'] });
      const snapshot = queryClient.getQueriesData<{ items: Course[] }>({ queryKey: ['courses'] });
      queryClient.setQueriesData<{ items: Course[] }>({ queryKey: ['courses'] }, (old) => old ? {
        ...old, items: old.items.map((course) => course.id === id ? { ...course, status: status as Course['status'] } : course),
      } : old);
      return { snapshot };
    },
    onError: (error: ApiError, _vars, context) => {
      context?.snapshot.forEach(([key, value]) => queryClient.setQueryData(key, value));
      toast.error('Publication impossible', error.message);
    },
    onSuccess: (_data, vars) => toast.success(
      vars.status === 'publie' ? 'Cours publié' : 'Cours dépublié',
      vars.status === 'publie' ? 'Les élèves peuvent accéder au cours.' : 'Le cours n’est plus visible des élèves.',
    ),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['courses'] });
      queryClient.invalidateQueries({ queryKey: ['course'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => del(`/courses/${id}`),
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: ['courses'] });
      const snapshot = queryClient.getQueriesData<{ items: Course[] }>({ queryKey: ['courses'] });
      queryClient.setQueriesData<{ items: Course[] }>({ queryKey: ['courses'] }, (old) => old ? {
        ...old, items: old.items.filter((course) => course.id !== id),
      } : old);
      return { snapshot };
    },
    onError: (error: ApiError, _id, context) => {
      context?.snapshot.forEach(([key, value]) => queryClient.setQueryData(key, value));
      toast.error('Suppression impossible', error.message);
    },
    onSuccess: () => toast.success('Cours supprimé'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['courses'] });
      setToDelete(null);
    },
  });

  function submit() {
    if (form.title.trim().length < 4) {
      setFormError('Le titre doit contenir au moins 4 caractères.');
      return;
    }
    saveMutation.mutate({ ...form, teacherId: form.teacherId || '' });
  }

  return (
    <>
      <PageHeader
        title={__snaT("Cours en ligne")}
        subtitle="Catalogue, programme détaillé (chapitres, leçons, exercices) et publication aux élèves."
        actions={<Button variant="primary" icon={Plus} onClick={openCreate}>Nouveau cours</Button>}
      />

      <div className="grid grid-4">
        <StatCard label="Cours au catalogue" value={stats.total ?? 0} icon={BookOpen} loading={isLoading} foot={<span>{stats.publies ?? 0} publiés</span>} />
        <StatCard label={__snaT("Brouillons")} value={stats.brouillons ?? 0} icon={Layers} tone="amber" loading={isLoading} foot={<span>{stats.archives ?? 0} archivé(s)</span>} />
        <StatCard label="Apprenants" value={formatNumber(stats.apprenants ?? 0)} icon={Users} tone="violet" loading={isLoading} foot={<span>Inscrits aux cours publiés</span>} />
        <StatCard label="Leçons au programme" value={stats.lecons ?? 0} icon={PlayCircle} tone="info" loading={isLoading}
          foot={<span>{stats.programmes ?? 0} programme(s) détaillé(s) · {stats.heures ?? 0} h</span>} />
      </div>

      <div className="row gap-10 wrap mt-16">
        <SearchInput value={search} onChange={setSearch} placeholder="Rechercher un cours ou une matière…" />
        <Select value={levelFilter} onChange={(event) => setLevelFilter(event.target.value)} style={{ width: 'auto', minWidth: 140 }} aria-label={__snaT("Niveau")}>
          <option value="">Tous les niveaux</option>
          {(meta.data?.levels ?? []).map((level) => <option key={level} value={level}>{level}</option>)}
        </Select>
        <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} style={{ width: 'auto', minWidth: 140 }} aria-label={__snaT("Statut")}>
          <option value="">Tous les statuts</option>
          {Object.entries(COURSE_STATUS).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
        </Select>
        {(search || levelFilter || statusFilter) && (
          <Button variant="ghost" onClick={() => { setSearch(''); setLevelFilter(''); setStatusFilter(''); }}>{__snaT("Réinitialiser")}</Button>
        )}
      </div>

      {isLoading && <Card className="mt-16"><TableSkeleton rows={4} cols={3} /></Card>}

      {isError && <Card className="mt-16"><EmptyState icon={AlertTriangle} title={__snaT("Chargement impossible")} action={<Button onClick={() => refetch()}>{__snaT("Réessayer")}</Button>} /></Card>}

      {!isLoading && !isError && items.length === 0 && (
        <Card className="mt-16">
          <EmptyState
            icon={search || levelFilter || statusFilter ? SearchX : BookOpen}
            title={search || levelFilter || statusFilter ? 'Aucun cours ne correspond' : 'Le catalogue est vide'}
            description={search || levelFilter || statusFilter ? 'Modifiez vos filtres pour découvrir d’autres cours.' : 'Créez un cours, ajoutez des leçons puis publiez-le aux élèves.'}
            action={!search && !levelFilter && !statusFilter ? <Button variant="primary" icon={Plus} onClick={openCreate}>Créer un cours</Button> : undefined}
          />
        </Card>
      )}

      <div className="grid grid-3 mt-16">
        {items.map((course) => {
          const color = course.color || PALETTE[0];
          const published = course.status === 'publie';
          return (
            <article className="course-card" key={course.id}>
              <div className="course-cover" style={{ background: `linear-gradient(135deg, ${color}, ${color}dd)` }}>
                <div>
                  <div className="subject">{course.subject}</div>
                  <div className="strong" style={{ fontSize: 12.5, opacity: 0.9, marginTop: 2 }}>{course.level}</div>
                </div>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
                  <Badge tone={published ? 'success' : course.status === 'archive' ? 'neutral' : 'warning'}>
                    {labelOf(COURSE_STATUS, course.status)}
                  </Badge>
                </div>
              </div>
              <div className="course-body">
                <h3 className="course-title">
                  <button type="button" className="link" onClick={() => openDetail(course)}>{course.title}</button>
                </h3>
                <p className="small muted" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                  {course.description ?? 'Aucune description fournie.'}
                </p>
                <div className="course-meta">
                  <span><Layers size={12} /> {course.effectiveLessons ?? course.lessonsCount} leçons</span>
                  <span><Clock size={12} /> {course.effectiveHours ?? course.durationHours} h</span>
                  <span><Users size={12} /> {course.enrolledCount} inscrits</span>
                </div>
                <div className="tiny muted mt-4">
                  {course.outlineCount
                    ? <span className="row gap-4"><CheckCircle2 size={11} /> Programme détaillé : {course.outlineCount} élément(s)</span>
                    : <span className="row gap-4"><Circle size={11} /> Programme détaillé à compléter</span>}
                </div>
                {course.teacherName && <div className="tiny muted">Par {course.teacherName}</div>}
              </div>
              <div className="course-foot">
                <IconButton
                  icon={published ? EyeOff : Eye}
                  label={published ? 'Dépublier' : 'Publier'}
                  onClick={() => statusMutation.mutate({ id: course.id, status: published ? 'brouillon' : 'publie' })}
                />
                <span className="tiny muted grow">{published ? 'Visible des élèves' : 'Non visible'}</span>
                <IconButton icon={ListChecks} label="Programme et leçons" onClick={() => openDetail(course)} />
                <IconButton icon={Pencil} label="Modifier" onClick={() => openEdit(course)} />
                <IconButton icon={Trash2} label="Supprimer" tone="danger" onClick={() => setToDelete(course)} />
              </div>
            </article>
          );
        })}
      </div>

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Modifier le cours' : 'Créer un cours en ligne'}
        description="Les cours publiés sont visibles dans l'espace élève."
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)}>{__snaT("Annuler")}</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>
              {editing ? 'Enregistrer' : 'Créer le cours'}
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          {formError && (
            <div className="form-alert span-2">
              {formError}
            </div>
          )}
          <Field label="Titre du cours" htmlFor="cTitle" className="span-2">
            <Input id="cTitle" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder="Mathématiques — Fonctions et dérivées" />
          </Field>
          <Field label={__snaT("Matière")} htmlFor="cSubject">
            <Select id="cSubject" value={form.subject} onChange={(event) => setForm({ ...form, subject: event.target.value })}>
              {(meta.data?.subjects ?? []).map((subject) => <option key={subject} value={subject}>{subject}</option>)}
            </Select>
          </Field>
          <Field label={__snaT("Niveau")} htmlFor="cLevel">
            <Select id="cLevel" value={form.level} onChange={(event) => setForm({ ...form, level: event.target.value })}>
              {(meta.data?.levels ?? []).map((level) => <option key={level} value={level}>{level}</option>)}
            </Select>
          </Field>
          <Field label={__snaT("Enseignant")} htmlFor="cTeacher">
            <Select id="cTeacher" value={form.teacherId} onChange={(event) => setForm({ ...form, teacherId: event.target.value })}>
              <option value="">Non assigné</option>
              {(meta.data?.teachers ?? []).map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}
            </Select>
          </Field>
          <Field label={__snaT("Statut")} htmlFor="cStatus">
            <Select id="cStatus" value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}>
              {Object.entries(COURSE_STATUS).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
            </Select>
          </Field>
          <Field label="Nombre de leçons" htmlFor="cLessons">
            <Input id="cLessons" type="number" min={0} value={form.lessonsCount} onChange={(event) => setForm({ ...form, lessonsCount: event.target.value })} />
          </Field>
          <Field label="Durée (heures)" htmlFor="cHours">
            <Input id="cHours" type="number" min={0} value={form.durationHours} onChange={(event) => setForm({ ...form, durationHours: event.target.value })} />
          </Field>
          <Field label={__snaT("Description")} htmlFor="cDescription" className="span-2">
            <Textarea id="cDescription" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder="Objectifs, chapitres couverts, ressources…" />
          </Field>
          <Field label="Couleur de couverture" className="span-2">
            <div className="chip-row">
              {PALETTE.map((color) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => setForm({ ...form, color })}
                  aria-label={`Couleur ${color}`}
                  style={{
                    width: 30, height: 30, borderRadius: 9, background: color, border: form.color === color ? '3px solid #0a1f1b' : '3px solid transparent',
                    outline: form.color === color ? '2px solid #fff' : 'none', outlineOffset: -4,
                  }}
                />
              ))}
            </div>
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(detailId)}
        onClose={() => setDetailId(null)}
        wide
        title={detailCourse?.title ?? 'Programme du cours'}
        description={detailCourse ? `${detailCourse.subject} · ${detailCourse.level}${detailCourse.teacherName ? ` · ${detailCourse.teacherName}` : ''}` : undefined}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setDetailId(null)}>{__snaT("Fermer")}</Button>
            {detailCourse && detail.data?.canManage && (
              <Button
                variant="primary"
                icon={detailCourse.status === 'publie' ? EyeOff : Eye}
                onClick={() => statusMutation.mutate({ id: detailCourse.id, status: detailCourse.status === 'publie' ? 'brouillon' : 'publie' })}
                loading={statusMutation.isPending}
              >
                {detailCourse.status === 'publie' ? 'Dépublier' : 'Publier le cours'}
              </Button>
            )}
          </>
        )}
      >
        {detail.isLoading && <TableSkeleton rows={4} cols={2} />}
        {detail.isError && (
          <EmptyState icon={AlertTriangle} title="Programme indisponible"
            action={<Button onClick={() => detail.refetch()}>{__snaT("Réessayer")}</Button>} />
        )}
        {detailCourse && (
          <>
            <div className="row gap-8 wrap mb-12">
              <Badge tone={detailCourse.status === 'publie' ? 'success' : detailCourse.status === 'archive' ? 'neutral' : 'warning'}>
                {labelOf(COURSE_STATUS, detailCourse.status)}
              </Badge>
              <Badge tone="info"><Layers size={11} /> {detail.data?.totals.lessons ?? 0} élément(s)</Badge>
              <Badge tone="neutral"><Clock size={11} /> {Math.round(((detail.data?.totals.minutes ?? 0) / 60) * 10) / 10} h</Badge>
              <Badge tone="violet"><Users size={11} /> {detailCourse.enrolledCount} inscrit(s)</Badge>
            </div>

            {detailCourse.description && <p className="small muted mb-12">{detailCourse.description}</p>}

            <div className="section-head"><h2><ListChecks size={14} /> Programme détaillé</h2>
              <span className="tiny muted">{detail.data?.totals.publies ?? 0} publié(s) sur {detail.data?.totals.lessons ?? 0}</span>
            </div>

            {!lessons.length && (
              <p className="muted-xs">Aucune leçon pour l'instant : ajoutez des chapitres, leçons, exercices ou quiz ci-dessous.</p>
            )}

            <ol className="stack-8" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {lessons.map((lesson, index) => {
                const kind = LESSON_KINDS.find((item) => item.value === lesson.kind);
                return (
                  <li key={lesson.id} className="row gap-10" style={{
                    alignItems: 'center', padding: '9px 12px', border: '1px solid var(--line)',
                    borderRadius: 10, background: 'var(--surface)',
                  }}>
                    <span className="tiny muted" style={{ minWidth: 20 }}>{index + 1}.</span>
                    <div className="grow">
                      <div className="cell-main">
                        {lesson.title}
                        <span className="tiny" style={{ color: kind?.tone, marginLeft: 8 }}>{kind?.label ?? lesson.kind}</span>
                      </div>
                      <div className="cell-sub">
                        {lesson.durationMinutes} min
                        {lesson.summary ? ` · ${lesson.summary}` : ''}
                        {lesson.status === 'brouillon' ? ' · brouillon' : ''}
                      </div>
                    </div>
                    {lesson.resourceUrl && (
                      <a href={lesson.resourceUrl} target="_blank" rel="noreferrer" className="link" aria-label="Ouvrir la ressource">
                        <ExternalLink size={13} />
                      </a>
                    )}
                    {detail.data?.canManage && (
                      <>
                        <IconButton icon={Pencil} label="Modifier la leçon" onClick={() => editLesson(lesson)} />
                        <IconButton icon={Trash2} label="Supprimer la leçon" tone="danger"
                          onClick={() => removeLesson.mutate(lesson.id)} />
                      </>
                    )}
                  </li>
                );
              })}
            </ol>

            {detail.data?.canManage && (
              <div className="form-grid mt-16" style={{ paddingTop: 12, borderTop: '1px solid var(--line)' }}>
                <div className="span-2 section-head">
                  <h2><FilePlus2 size={14} /> {editingLesson ? 'Modifier la leçon' : 'Ajouter une leçon'}</h2>
                  {editingLesson && (
                    <button type="button" className="link" onClick={resetLessonForm}><X size={12} /> {__snaT("Annuler")}</button>
                  )}
                </div>
                {lessonError && (
                  <div className="form-alert span-2">
                    {lessonError}
                  </div>
                )}
                <Field label={__snaT("Titre")} htmlFor="lessonTitle" className="span-2">
                  <Input id="lessonTitle" value={lessonForm.title}
                    onChange={(event) => setLessonForm({ ...lessonForm, title: event.target.value })}
                    placeholder="Chapitre 1 — Généralités sur les fonctions" />
                </Field>
                <Field label={__snaT("Type")} htmlFor="lessonKind">
                  <Select id="lessonKind" value={lessonForm.kind}
                    onChange={(event) => setLessonForm({ ...lessonForm, kind: event.target.value as CourseLesson['kind'] })}>
                    {LESSON_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{kind.label}</option>)}
                  </Select>
                </Field>
                <Field label="Durée (minutes)" htmlFor="lessonDuration">
                  <Input id="lessonDuration" type="number" min={0} max={600} value={lessonForm.durationMinutes}
                    onChange={(event) => setLessonForm({ ...lessonForm, durationMinutes: event.target.value })} />
                </Field>
                <Field label="Résumé" htmlFor="lessonSummary" className="span-2">
                  <Textarea id="lessonSummary" value={lessonForm.summary}
                    onChange={(event) => setLessonForm({ ...lessonForm, summary: event.target.value })}
                    placeholder="Points clés abordés, consignes…" />
                </Field>
                <Field label="Ressource (lien facultatif)" htmlFor="lessonUrl" className="span-2">
                  <Input id="lessonUrl" value={lessonForm.resourceUrl}
                    onChange={(event) => setLessonForm({ ...lessonForm, resourceUrl: event.target.value })}
                    placeholder="https://… (PDF, vidéo, exercice en ligne)" />
                </Field>
                <div className="span-2 row gap-8" style={{ justifyContent: 'flex-end' }}>
                  <Button variant="primary" icon={Plus} onClick={submitLesson}
                    loading={addLesson.isPending || updateLesson.isPending}>
                    {editingLesson ? 'Enregistrer la leçon' : 'Ajouter la leçon'}
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        loading={deleteMutation.isPending}
        title="Supprimer le cours"
        description={toDelete ? `« ${toDelete.title} » sera retiré du catalogue.` : ''}
        confirmLabel="Supprimer"
      />
    </>
  );
}
