import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus, Pencil, Trash2, BookOpen, Users, Clock, PlayCircle, SearchX,
  Layers, Eye, EyeOff, AlertTriangle, ListChecks, FilePlus2, CheckCircle2, Circle,
  ExternalLink, X, CalendarClock,
} from 'lucide-react';
import { del, get, patch, post, qs, ApiError } from '../lib/api';
import { useDebounced } from '../lib/use-debounced';
import { MediaFields, SupportLinks, persistMedia, useMediaDraft } from '../components/media-fields';
import { useAuth } from '../lib/auth';
import { hasStaffPermission } from '../lib/staff-permissions';
import type { Course, CourseLesson, Meta } from '../lib/types';
import { COURSE_STATUS, labelOf } from '../lib/labels';
import { formatNumber } from '../lib/format';
import {
  Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, SearchInput, Select,
  StatCard, TableSkeleton, Textarea,
} from '../components/ui';
import { ConfirmDialog, Modal } from '../components/overlays';
import { useToast } from '../components/toast';

const PALETTE = ['#1d4390', '#1d4ed8', '#b45309', '#6d28d9', '#15803d', '#0e7490', '#be123c', '#a16207'];

type FormState = {
  title: string; subject: string; level: string; teacherId: string; status: string;
  lessonsCount: string; durationHours: string; description: string; color: string;
};

const emptyForm: FormState = {
  title: '', subject: '', level: '', teacherId: '', status: 'brouillon',
  lessonsCount: '0', durationHours: '0', description: '', color: PALETTE[0],
};

const LESSON_KINDS: { value: CourseLesson['kind']; label: string; tone: string }[] = [
  { value: 'chapitre', label: 'Chapitre', tone: 'var(--primary-700)' },
  { value: 'lecon', label: 'Leçon', tone: '#1d4ed8' },
  { value: 'exercice', label: 'Exercice', tone: '#b45309' },
  { value: 'quiz', label: 'Quiz', tone: '#6d28d9' },
  { value: 'ressource', label: 'Ressource', tone: '#0e7490' },
  { value: 'live', label: 'Cours en direct', tone: '#be123c' },
];

type LessonForm = {
  title: string; kind: CourseLesson['kind']; durationMinutes: string;
  summary: string; resourceUrl: string; liveAt: string; meetingUrl: string;
};

const emptyLesson: LessonForm = {
  title: '', kind: 'lecon', durationMinutes: '60', summary: '', resourceUrl: '', liveAt: '', meetingUrl: '',
};

function toLocalDateTime(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

function isSafeMeetingUrl(value: string) {
  try {
    const url = new URL(value.trim());
    return url.protocol === 'https:' && Boolean(url.hostname) && !url.username && !url.password;
  } catch { return false; }
}

function formatLiveDate(value?: string | null, language: ReturnType<typeof useLanguageForStaticUI> = 'fr') {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const locale = language === 'fr' ? 'fr-FR' : language;
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

function lessonPayload(form: LessonForm) {
  return {
    title: form.title.trim(),
    kind: form.kind,
    durationMinutes: Number(form.durationMinutes) || 60,
    summary: form.summary.trim() || null,
    resourceUrl: form.resourceUrl.trim() || null,
    liveAt: form.kind === 'live' && form.liveAt ? new Date(form.liveAt).toISOString() : null,
    meetingUrl: form.kind === 'live' ? form.meetingUrl.trim() || null : null,
  };
}

export function Courses() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => (
    translateStaticUI(__snaLanguage, text, values)
  );
  const __snaError = (message: string) => {
    const match = message.match(/^([a-zA-Z][a-zA-Z0-9]*)\s*:\s*(.+)$/);
    if (!match) return __snaT(message);
    const fields: Record<string, string> = {
      title: 'Titre', subject: 'Matière', level: 'Niveau', teacherId: 'Enseignant', status: 'Statut',
      lessonsCount: 'Nombre de leçons', durationHours: 'Durée (heures)', description: 'Description',
      color: 'Couleur de couverture', durationMinutes: 'Durée (minutes)', resourceUrl: 'Ressource (lien facultatif)',
      meetingUrl: 'Lien de visioconférence', liveAt: 'Date et heure de la séance', summary: 'Résumé', position: 'Position',
    };
    const field = fields[match[1]];
    return field ? `${__snaT(field)}: ${__snaT(match[2])}` : __snaT(message);
  };
  const { user } = useAuth();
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
  const courseMedia = useMediaDraft(editing);
  const [lessonForm, setLessonForm] = useState<LessonForm>(emptyLesson);
  const [lessonError, setLessonError] = useState<string | null>(null);
  const [editingLesson, setEditingLesson] = useState<CourseLesson | null>(null);

  const meta = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });
  const higherEducation = meta.data?.higherEducation === true;
  const subjectOptions = [...new Set([form.subject, ...(meta.data?.subjects ?? [])].filter(Boolean))];
  const levelOptions = [...new Set([form.level, ...(meta.data?.levels ?? [])].filter(Boolean))];
  const subjectPlaceholder = higherEducation ? 'Matière ou domaine d’enseignement' : 'Matière enseignée';
  const courseLevelPlaceholder = higherEducation ? 'Niveau ou parcours' : 'Classe ou niveau';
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
  const canManageCourses = Boolean(data?.canManage ?? (user?.role === 'teacher'
    || hasStaffPermission(user, 'courses.manage')));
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
      toast.success(__snaT('Leçon ajoutée'), __snaT('Le programme et la durée du cours sont à jour.'));
      resetLessonForm();
      queryClient.invalidateQueries({ queryKey: ['course', detailId] });
      queryClient.invalidateQueries({ queryKey: ['courses'] });
    },
    onError: (error: ApiError) => setLessonError(__snaError(error.message)),
  });

  const updateLesson = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: ReturnType<typeof lessonPayload> }) => (
      patch(`/courses/${detailId}/lessons/${id}`, payload)
    ),
    onSuccess: () => {
      toast.success(__snaT('Leçon mise à jour'));
      resetLessonForm();
      queryClient.invalidateQueries({ queryKey: ['course', detailId] });
      queryClient.invalidateQueries({ queryKey: ['courses'] });
    },
    onError: (error: ApiError) => setLessonError(__snaError(error.message)),
  });

  const removeLesson = useMutation({
    mutationFn: (lessonId: string) => del(`/courses/${detailId}/lessons/${lessonId}`),
    onSuccess: () => {
      toast.success(__snaT('Leçon retirée'));
      queryClient.invalidateQueries({ queryKey: ['course', detailId] });
      queryClient.invalidateQueries({ queryKey: ['courses'] });
    },
    onError: (error: ApiError) => toast.error(__snaT('Suppression impossible'), __snaError(error.message)),
  });

  function submitLesson() {
    if (lessonForm.title.trim().length < 2) {
      setLessonError(__snaT('Le titre de la leçon est requis.'));
      return;
    }
    if (lessonForm.kind === 'live') {
      if (!lessonForm.liveAt || !lessonForm.meetingUrl.trim()) {
        setLessonError(__snaT('Une date et un lien de visioconférence sont requis pour le direct.'));
        return;
      }
      if (!Number.isFinite(new Date(lessonForm.liveAt).getTime())) {
        setLessonError(__snaT('La date et l’heure de la séance sont invalides.'));
        return;
      }
      if (!isSafeMeetingUrl(lessonForm.meetingUrl)) {
        setLessonError(__snaT('Le lien de la visioconférence doit être une adresse HTTPS valide.'));
        return;
      }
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
      liveAt: toLocalDateTime(lesson.liveAt), meetingUrl: lesson.meetingUrl ?? '',
    });
    setLessonError(null);
  }

  function openCreate() {
    setEditing(null);
    const defaultSubject = higherEducation || !meta.data
      ? meta.data?.subjects[0] ?? ''
      : meta.data?.subjects.includes('Mathématiques') ? 'Mathématiques' : meta.data?.subjects[0] ?? '';
    setForm({ ...emptyForm, subject: defaultSubject, level: '' });
    setFormError(null);
    courseMedia.reset();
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
    courseMedia.reset();
    setFormOpen(true);
  }

  const saveMutation = useMutation({
    mutationFn: async (payload: FormState) => {
      const result = editing
        ? await patch<{ course: { id: string } }>(`/courses/${editing.id}`, payload)
        : await post<{ course: { id: string } }>('/courses', payload);
      try {
        await persistMedia(`/courses/${editing?.id ?? result.course.id}`, editing, courseMedia.draft);
      } catch (error) {
        // Le cours est déjà enregistré : la fiche passe en modification pour reprendre les fichiers.
        setEditing({ ...(editing ?? {}), id: result.course.id } as Course);
        courseMedia.reset();
        queryClient.invalidateQueries({ queryKey: ['courses'] });
        throw new Error(`${__snaT('Le cours est enregistré, mais un fichier n’a pas pu être ajouté.')} ${(error as ApiError).message ?? ''}`.trim());
      }
      return result;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['courses'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(__snaT(editing ? 'Cours mis à jour' : 'Cours créé'), form.title);
      setFormOpen(false);
    },
    onError: (error: ApiError) => setFormError(__snaError(error.message)),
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
      toast.error(__snaT('Publication impossible'), __snaError(error.message));
    },
    onSuccess: (_data, vars) => toast.success(
      __snaT(vars.status === 'publie' ? 'Cours publié' : 'Cours dépublié'),
      __snaT(vars.status === 'publie' ? 'Les élèves peuvent accéder au cours.' : 'Le cours n’est plus visible des élèves.'),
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
      toast.error(__snaT('Suppression impossible'), __snaError(error.message));
    },
    onSuccess: () => toast.success(__snaT('Cours supprimé')),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['courses'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      setToDelete(null);
    },
  });

  function submit() {
    if (form.title.trim().length < 4) {
      setFormError(__snaT('Le titre doit contenir au moins 4 caractères.'));
      return;
    }
    if (form.subject.trim().length < 2) {
      setFormError(__snaT('Indiquez une matière ou un domaine d’enseignement.'));
      return;
    }
    if (!form.level.trim()) {
      setFormError(__snaT('Indiquez un niveau ou un parcours.'));
      return;
    }
    saveMutation.mutate({ ...form, teacherId: form.teacherId || '' });
  }

  return (
    <div dir={__snaLanguage === 'ar' ? 'rtl' : 'ltr'}>
      <PageHeader
        title={__snaT('Cours en ligne')}
        subtitle={__snaT('Catalogue, programme détaillé (chapitres, leçons, exercices) et publication aux élèves.')}
        actions={canManageCourses ? <Button variant="primary" icon={Plus} onClick={openCreate}>{__snaT('Nouveau cours')}</Button> : undefined}
      />

      <div className="grid grid-4">
        <StatCard label={__snaT('Cours au catalogue')} value={stats.total ?? 0} icon={BookOpen} loading={isLoading} foot={<span>{__snaT('{count} publié(s)', { count: stats.publies ?? 0 })}</span>} />
        <StatCard label={__snaT('Brouillons')} value={stats.brouillons ?? 0} icon={Layers} tone="amber" loading={isLoading} foot={<span>{__snaT('{count} archivé(s)', { count: stats.archives ?? 0 })}</span>} />
        <StatCard label={__snaT('Apprenants')} value={formatNumber(stats.apprenants ?? 0)} icon={Users} tone="violet" loading={isLoading} foot={<span>{__snaT('Inscrits aux cours publiés')}</span>} />
        <StatCard label={__snaT('Leçons au programme')} value={stats.lecons ?? 0} icon={PlayCircle} tone="info" loading={isLoading}
          foot={<span>{__snaT('{count} programme(s) détaillé(s) · {hours} h', { count: stats.programmes ?? 0, hours: stats.heures ?? 0 })}</span>} />
      </div>

      <div className="row gap-10 wrap mt-16">
        <SearchInput value={search} onChange={setSearch} placeholder={__snaT('Rechercher un cours ou une matière…')} />
        <Select value={levelFilter} onChange={(event) => setLevelFilter(event.target.value)} style={{ width: 'auto', minWidth: 140 }} aria-label={__snaT('Niveau')}>
          <option value="">{__snaT('Tous les niveaux')}</option>
          {(meta.data?.levels ?? []).map((level) => <option key={level} value={level}>{__snaT(level)}</option>)}
        </Select>
        <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} style={{ width: 'auto', minWidth: 140 }} aria-label={__snaT('Statut')}>
          <option value="">{__snaT('Tous les statuts')}</option>
          {Object.entries(COURSE_STATUS).map(([key, value]) => <option key={key} value={key}>{__snaT(value.label)}</option>)}
        </Select>
        {(search || levelFilter || statusFilter) && (
          <Button variant="ghost" onClick={() => { setSearch(''); setLevelFilter(''); setStatusFilter(''); }}>{__snaT('Réinitialiser')}</Button>
        )}
      </div>

      {isLoading && <Card className="mt-16"><TableSkeleton rows={4} cols={3} /></Card>}

      {isError && <Card className="mt-16"><EmptyState icon={AlertTriangle} title={__snaT("Chargement impossible")} action={<Button onClick={() => refetch()}>{__snaT("Réessayer")}</Button>} /></Card>}

      {!isLoading && !isError && items.length === 0 && (
        <Card className="mt-16">
          <EmptyState
            icon={search || levelFilter || statusFilter ? SearchX : BookOpen}
            title={__snaT(search || levelFilter || statusFilter ? 'Aucun cours ne correspond' : 'Le catalogue est vide')}
            description={__snaT(search || levelFilter || statusFilter ? 'Modifiez vos filtres pour découvrir d’autres cours.' : 'Créez un cours, ajoutez des leçons puis publiez-le aux élèves.')}
            action={canManageCourses && !search && !levelFilter && !statusFilter ? <Button variant="primary" icon={Plus} onClick={openCreate}>{__snaT('Créer un cours')}</Button> : undefined}
          />
        </Card>
      )}

      <div className="grid grid-3 mt-16">
        {items.map((course) => {
          const color = course.color || PALETTE[0];
          const published = course.status === 'publie';
          return (
            <article className="course-card" key={course.id}>
              <div className={course.coverUrl ? 'course-cover has-image' : 'course-cover'}
                style={course.coverUrl
                  ? { backgroundImage: `linear-gradient(160deg, rgba(11,26,51,0.35), rgba(11,26,51,0.78)), url("${course.coverUrl}")` }
                  : { background: `linear-gradient(135deg, ${color}, ${color}dd)` }}>
                <div>
                  <div className="subject">{__snaT(course.subject)}</div>
                  <div className="strong" style={{ fontSize: 12.5, opacity: 0.9, marginTop: 2 }}>{__snaT(course.level)}</div>
                </div>
                <div style={{ marginLeft: 'auto', display: 'flex', gap: 4 }}>
                  <Badge tone={published ? 'success' : course.status === 'archive' ? 'neutral' : 'warning'}>
                    {__snaT(labelOf(COURSE_STATUS, course.status))}
                  </Badge>
                </div>
              </div>
              <div className="course-body">
                <h3 className="course-title">
                  <button type="button" className="link" onClick={() => openDetail(course)}>{course.title}</button>
                </h3>
                <p className="small muted" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                  {course.description ?? __snaT('Aucune description fournie.')}
                </p>
                <div className="course-meta">
                  <span><Layers size={12} /> {__snaT('Leçons : {count}', { count: course.effectiveLessons ?? course.lessonsCount })}</span>
                  <span><Clock size={12} /> {__snaT('Durée : {count} h', { count: course.effectiveHours ?? course.durationHours })}</span>
                  <span><Users size={12} /> {__snaT('Inscrits : {count}', { count: course.enrolledCount })}</span>
                </div>
                <div className="tiny muted mt-4">
                  {course.outlineCount
                    ? <span className="row gap-4"><CheckCircle2 size={11} /> {__snaT('Programme détaillé : {count} élément(s)', { count: course.outlineCount })}</span>
                    : <span className="row gap-4"><Circle size={11} /> {__snaT('Programme détaillé à compléter')}</span>}
                </div>
                {course.teacherName && <div className="tiny muted">{__snaT('Par {name}', { name: course.teacherName })}</div>}
              </div>
              <div className="course-foot">
                {canManageCourses && <IconButton
                  icon={published ? EyeOff : Eye}
                  label={__snaT(published ? 'Dépublier' : 'Publier')}
                  onClick={() => statusMutation.mutate({ id: course.id, status: published ? 'brouillon' : 'publie' })}
                />}
                <span className="tiny muted grow">{__snaT(published ? 'Visible des élèves' : 'Non visible')}</span>
                <IconButton icon={ListChecks} label={__snaT('Programme et leçons')} onClick={() => openDetail(course)} />
                {canManageCourses && <IconButton icon={Pencil} label={__snaT('Modifier')} onClick={() => openEdit(course)} />}
                {canManageCourses && <IconButton icon={Trash2} label={__snaT('Supprimer')} tone="danger" onClick={() => setToDelete(course)} />}
              </div>
            </article>
          );
        })}
      </div>

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={__snaT(editing ? 'Modifier le cours' : 'Créer un cours en ligne')}
        description={__snaT('Les cours publiés sont visibles dans l’espace élève.')}
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)}>{__snaT("Annuler")}</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>
              {__snaT(editing ? 'Enregistrer' : 'Créer le cours')}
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
          <Field label={__snaT('Titre du cours')} htmlFor="cTitle" className="span-2">
            <Input id="cTitle" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder={__snaT('Titre du cours')} />
          </Field>
          <Field label={__snaT("Matière")} htmlFor="cSubject">
            <Input id="cSubject" list="course-subject-options" maxLength={60} value={form.subject}
              onChange={(event) => setForm({ ...form, subject: event.target.value })}
              placeholder={__snaT(subjectPlaceholder)} />
            <datalist id="course-subject-options">
              {subjectOptions.map((subject) => <option key={subject} value={subject} />)}
            </datalist>
          </Field>
          <Field label={__snaT("Niveau ou parcours")} htmlFor="cLevel">
            <Input id="cLevel" list="course-level-options" maxLength={30} value={form.level}
              onChange={(event) => setForm({ ...form, level: event.target.value })}
              placeholder={__snaT(courseLevelPlaceholder)} />
            <datalist id="course-level-options">
              {levelOptions.map((level) => <option key={level} value={level} />)}
            </datalist>
          </Field>
          <Field label={__snaT("Enseignant")} htmlFor="cTeacher">
            <Select id="cTeacher" value={form.teacherId} onChange={(event) => setForm({ ...form, teacherId: event.target.value })}>
              <option value="">{__snaT('Non assigné')}</option>
              {(meta.data?.teachers ?? []).map((teacher) => <option key={teacher.id} value={teacher.id}>{teacher.name}</option>)}
            </Select>
          </Field>
          <Field label={__snaT("Statut")} htmlFor="cStatus">
            <Select id="cStatus" value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}>
              {Object.entries(COURSE_STATUS).map(([key, value]) => <option key={key} value={key}>{__snaT(value.label)}</option>)}
            </Select>
          </Field>
          <Field label={__snaT('Nombre de leçons')} htmlFor="cLessons">
            <Input id="cLessons" type="number" min={0} value={form.lessonsCount} onChange={(event) => setForm({ ...form, lessonsCount: event.target.value })} />
          </Field>
          <Field label={__snaT('Durée (heures)')} htmlFor="cHours">
            <Input id="cHours" type="number" min={0} value={form.durationHours} onChange={(event) => setForm({ ...form, durationHours: event.target.value })} />
          </Field>
          <Field label={__snaT("Description")} htmlFor="cDescription" className="span-2">
            <Textarea id="cDescription" value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} placeholder={__snaT('Objectifs, chapitres couverts, ressources…')} />
          </Field>
          <MediaFields media={courseMedia} idPrefix="c" kind="course" />
          <Field label={__snaT('Couleur de couverture')} className="span-2">
            <div className="chip-row">
              {PALETTE.map((color) => (
                <button
                  key={color}
                  type="button"
                  onClick={() => setForm({ ...form, color })}
                  aria-label={__snaT('Couleur {color}', { color })}
                  style={{
                    width: 30, height: 30, borderRadius: 9, background: color, border: form.color === color ? '3px solid #0b1a33' : '3px solid transparent',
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
        title={detailCourse?.title ?? __snaT('Programme du cours')}
        description={detailCourse ? `${__snaT(detailCourse.subject)} · ${__snaT(detailCourse.level)}${detailCourse.teacherName ? ` · ${detailCourse.teacherName}` : ''}` : undefined}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setDetailId(null)}>{__snaT('Fermer')}</Button>
            {detailCourse && detail.data?.canManage && (
              <Button
                variant="primary"
                icon={detailCourse.status === 'publie' ? EyeOff : Eye}
                onClick={() => statusMutation.mutate({ id: detailCourse.id, status: detailCourse.status === 'publie' ? 'brouillon' : 'publie' })}
                loading={statusMutation.isPending}
              >
                {__snaT(detailCourse.status === 'publie' ? 'Dépublier' : 'Publier le cours')}
              </Button>
            )}
          </>
        )}
      >
        {detail.isLoading && <TableSkeleton rows={4} cols={2} />}
        {detail.isError && (
          <EmptyState icon={AlertTriangle} title={__snaT('Programme indisponible')}
            action={<Button onClick={() => detail.refetch()}>{__snaT("Réessayer")}</Button>} />
        )}
        {detailCourse && (
          <>
            <SupportLinks supports={detailCourse.supports} heading="Supports du cours" />
            <div className="row gap-8 wrap mb-12">
              <Badge tone={detailCourse.status === 'publie' ? 'success' : detailCourse.status === 'archive' ? 'neutral' : 'warning'}>
                {__snaT(labelOf(COURSE_STATUS, detailCourse.status))}
              </Badge>
              <Badge tone="info"><Layers size={11} /> {__snaT('{count} élément(s)', { count: detail.data?.totals.lessons ?? 0 })}</Badge>
              <Badge tone="neutral"><Clock size={11} /> {__snaT('Durée : {count} h', { count: Math.round(((detail.data?.totals.minutes ?? 0) / 60) * 10) / 10 })}</Badge>
              <Badge tone="violet"><Users size={11} /> {__snaT('Inscrits : {count}', { count: detailCourse.enrolledCount })}</Badge>
            </div>

            {detailCourse.description && <p className="small muted mb-12">{detailCourse.description}</p>}

            <div className="section-head"><h2><ListChecks size={14} /> {__snaT('Programme détaillé')}</h2>
              <span className="tiny muted">{__snaT('{published} publié(s) sur {total}', { published: detail.data?.totals.publies ?? 0, total: detail.data?.totals.lessons ?? 0 })}</span>
            </div>

            {!lessons.length && (
              <p className="muted-xs">{__snaT('Aucune leçon pour l’instant : ajoutez des chapitres, leçons, exercices ou quiz ci-dessous.')}</p>
            )}

            <ol className="stack-8" style={{ listStyle: 'none', padding: 0, margin: 0 }}>
              {lessons.map((lesson, index) => {
                const kind = LESSON_KINDS.find((item) => item.value === lesson.kind);
                const liveDate = formatLiveDate(lesson.liveAt, __snaLanguage);
                return (
                  <li key={lesson.id} className="row gap-10" style={{
                    alignItems: 'flex-start', padding: '9px 12px', border: '1px solid var(--line)',
                    borderRadius: 10, background: 'var(--surface)',
                  }}>
                    <span className="tiny muted" style={{ minWidth: 20 }}>{index + 1}.</span>
                    <div className="grow">
                      <div className="cell-main">
                        {lesson.title}
                        <span className="tiny" style={{ color: kind?.tone, marginLeft: 8 }}>{__snaT(kind?.label ?? lesson.kind)}</span>
                      </div>
                      <div className="cell-sub">
                        {lesson.durationMinutes} {__snaT('min')}
                        {lesson.summary ? ` · ${lesson.summary}` : ''}
                        {lesson.status === 'brouillon' ? ` · ${__snaT('Brouillon')}` : ''}
                      </div>
                      {lesson.kind === 'live' && liveDate && <div className="cell-sub row gap-4 mt-4"><CalendarClock size={12} /> {__snaT('Séance prévue')} · {liveDate}</div>}
                      {lesson.kind === 'live' && lesson.meetingUrl && <a href={lesson.meetingUrl} target="_blank" rel="noopener noreferrer" className="learning-resource">{__snaT('Ouvrir la visioconférence')} <ExternalLink size={13} /></a>}
                    </div>
                    {lesson.resourceUrl && (
                      <a href={lesson.resourceUrl} target="_blank" rel="noopener noreferrer" className="link" aria-label={__snaT('Ouvrir la ressource')}>
                        <ExternalLink size={13} />
                      </a>
                    )}
                    {detail.data?.canManage && (
                      <>
                        <IconButton icon={Pencil} label={__snaT('Modifier la leçon')} onClick={() => editLesson(lesson)} />
                        <IconButton icon={Trash2} label={__snaT('Supprimer la leçon')} tone="danger"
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
                  <h2><FilePlus2 size={14} /> {__snaT(editingLesson ? 'Modifier la leçon' : 'Ajouter une leçon')}</h2>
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
                    placeholder={__snaT('Chapitre 1 — Généralités sur les fonctions')} />
                </Field>
                <Field label={__snaT("Type")} htmlFor="lessonKind">
                  <Select id="lessonKind" value={lessonForm.kind}
                    onChange={(event) => setLessonForm({ ...lessonForm, kind: event.target.value as CourseLesson['kind'] })}>
                    {LESSON_KINDS.map((kind) => <option key={kind.value} value={kind.value}>{__snaT(kind.label)}</option>)}
                  </Select>
                </Field>
                <Field label={__snaT('Durée (minutes)')} htmlFor="lessonDuration">
                  <Input id="lessonDuration" type="number" min={0} max={600} value={lessonForm.durationMinutes}
                    onChange={(event) => setLessonForm({ ...lessonForm, durationMinutes: event.target.value })} />
                </Field>
                {lessonForm.kind === 'live' && <>
                  <Field label={__snaT('Date et heure de la séance')} htmlFor="lessonLiveAt" className="span-2">
                    <Input id="lessonLiveAt" type="datetime-local" required value={lessonForm.liveAt}
                      onChange={(event) => setLessonForm({ ...lessonForm, liveAt: event.target.value })} />
                  </Field>
                  <Field label={__snaT('Lien de visioconférence')} htmlFor="lessonMeetingUrl" className="span-2">
                    <Input id="lessonMeetingUrl" type="url" required maxLength={400} value={lessonForm.meetingUrl}
                      onChange={(event) => setLessonForm({ ...lessonForm, meetingUrl: event.target.value })}
                      placeholder={__snaT('https://… lien de réunion')} />
                  </Field>
                  <p className="small muted span-2">{__snaT('Collez un lien HTTPS fourni par votre service de visioconférence. La date s’affichera à l’heure locale de chaque utilisateur.')}</p>
                </>}
                <Field label={__snaT('Résumé')} htmlFor="lessonSummary" className="span-2">
                  <Textarea id="lessonSummary" value={lessonForm.summary}
                    onChange={(event) => setLessonForm({ ...lessonForm, summary: event.target.value })}
                    placeholder={__snaT('Points clés abordés, consignes…')} />
                </Field>
                <Field label={__snaT('Ressource (lien facultatif)')} htmlFor="lessonUrl" className="span-2">
                  <Input id="lessonUrl" value={lessonForm.resourceUrl}
                    onChange={(event) => setLessonForm({ ...lessonForm, resourceUrl: event.target.value })}
                    placeholder={__snaT('https://… (PDF, vidéo, exercice en ligne)')} />
                </Field>
                <div className="span-2 row gap-8" style={{ justifyContent: 'flex-end' }}>
                  <Button variant="primary" icon={Plus} onClick={submitLesson}
                    loading={addLesson.isPending || updateLesson.isPending}>
                    {__snaT(editingLesson ? 'Enregistrer la leçon' : 'Ajouter la leçon')}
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
        title={__snaT('Supprimer le cours')}
        description={toDelete ? __snaT('« {title} » sera retiré du catalogue.', { title: toDelete.title }) : ''}
        confirmLabel={__snaT('Supprimer')}
      />
    </div>
  );
}
