import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, ArrowLeft, BookOpen, ExternalLink, GraduationCap, RefreshCw } from 'lucide-react';
import { get } from '../lib/api';
import { translate, useLanguage } from '../lib/language';
import type { Course, CourseLesson } from '../lib/types';
import { Badge, Button, Card, EmptyState, PageHeader, TableSkeleton } from '../components/ui';
import { LearningTutor } from '../components/learning-tutor';
import { SupportLinks } from '../components/media-fields';
import { StaticText } from '../components/static-text';


const COPY = {
  fr: { title: 'Apprendre à la maison', subtitle: 'Cours et activités publiés par votre établissement pour le niveau de vos enfants.', back: 'Retour aux cours', loading: 'Chargement des cours…', error: 'Impossible de charger les cours.', retry: 'Réessayer', empty: 'Aucun cours publié pour le moment', emptyHint: 'Les cours publiés pour le niveau de vos enfants apparaîtront ici.', noLessons: 'Aucune activité publiée pour ce cours.', open: 'Ouvrir le cours', resource: 'Ouvrir la ressource', lessons: 'activité(s)', by: 'Par', note: 'Cette vue utilise le compte parent : les élèves n’ont pas encore de compte individuel ici.', external: 'Les liens de ressources et de séances en direct ouvrent des sites externes. Vérifiez leur fiabilité avant de partager des données personnelles.', exercise: 'Exercice', quiz: 'Quiz', lecon: 'Leçon', chapitre: 'Chapitre', ressource: 'Ressource', live: 'Cours en direct', scheduled: 'Séance prévue', joinLive: 'Rejoindre la visioconférence' },
  en: { title: 'Learn at home', subtitle: 'Courses and activities published by your school for your children’s level.', back: 'Back to courses', loading: 'Loading courses…', error: 'Could not load courses.', retry: 'Try again', empty: 'No published courses yet', emptyHint: 'Courses published for your children’s level will appear here.', noLessons: 'No activities have been published for this course.', open: 'Open course', resource: 'Open resource', lessons: 'activities', by: 'By', note: 'This view uses a parent account: individual student accounts are not yet available here.', external: 'Resource and live-session links open external sites. Check that they are trustworthy before sharing personal information.', exercise: 'Exercise', quiz: 'Quiz', lecon: 'Lesson', chapitre: 'Chapter', ressource: 'Resource', live: 'Live class', scheduled: 'Scheduled session', joinLive: 'Join the live class' },
  sw: { title: 'Jifunze nyumbani', subtitle: 'Kozi na shughuli zilizochapishwa na shule kwa kiwango cha watoto wako.', back: 'Rudi kwenye kozi', loading: 'Inapakia kozi…', error: 'Kozi hazikuweza kupakiwa.', retry: 'Jaribu tena', empty: 'Hakuna kozi zilizochapishwa bado', emptyHint: 'Kozi za kiwango cha watoto wako zitaonekana hapa.', noLessons: 'Hakuna shughuli zilizochapishwa kwa kozi hii.', open: 'Fungua kozi', resource: 'Fungua nyenzo', lessons: 'shughuli', by: 'Na', note: 'Mwonekano huu hutumia akaunti ya mzazi: akaunti binafsi za wanafunzi hazipatikani hapa bado.', external: 'Viungo vya nyenzo na vipindi vya moja kwa moja hufungua tovuti za nje. Hakikisha zinaaminika kabla ya kushiriki taarifa binafsi.', exercise: 'Zoezi', quiz: 'Jaribio', lecon: 'Somo', chapitre: 'Sura', ressource: 'Nyenzo', live: 'Darasa la moja kwa moja', scheduled: 'Kipindi kilichopangwa', joinLive: 'Jiunge na darasa la moja kwa moja' },
  ar: { title: 'التعلّم في المنزل', subtitle: 'دروس وأنشطة نشرتها مؤسستك لمستوى أطفالك.', back: 'العودة إلى الدروس', loading: 'جارٍ تحميل الدروس…', error: 'تعذّر تحميل الدروس.', retry: 'إعادة المحاولة', empty: 'لا توجد دروس منشورة بعد', emptyHint: 'ستظهر هنا الدروس المنشورة لمستوى أطفالك.', noLessons: 'لا توجد أنشطة منشورة لهذا الدرس.', open: 'فتح الدرس', resource: 'فتح المورد', lessons: 'أنشطة', by: 'بواسطة', note: 'تستخدم هذه الصفحة حساب ولي الأمر؛ لا تتوفر بعد حسابات مستقلة للطلاب هنا.', external: 'تفتح روابط الموارد والجلسات المباشرة مواقع خارجية. تحقّق من موثوقيتها قبل مشاركة المعلومات الشخصية.', exercise: 'تمرين', quiz: 'اختبار', lecon: 'درس', chapitre: 'فصل', ressource: 'مورد', live: 'درس مباشر', scheduled: 'موعد الجلسة', joinLive: 'الانضمام إلى الدرس المباشر' },
  pt: { title: 'Aprender em casa', subtitle: 'Cursos e atividades publicados pela instituição para o nível dos seus filhos.', back: 'Voltar aos cursos', loading: 'A carregar cursos…', error: 'Não foi possível carregar os cursos.', retry: 'Tentar novamente', empty: 'Ainda não há cursos publicados', emptyHint: 'Os cursos publicados para o nível dos seus filhos aparecerão aqui.', noLessons: 'Não há atividades publicadas neste curso.', open: 'Abrir curso', resource: 'Abrir recurso', lessons: 'atividades', by: 'Por', note: 'Esta área usa a conta do encarregado: ainda não existem contas individuais para alunos aqui.', external: 'Os recursos e as sessões em direto abrem sites externos. Verifique a sua fiabilidade antes de partilhar dados pessoais.', exercise: 'Exercício', quiz: 'Questionário', lecon: 'Aula', chapitre: 'Capítulo', ressource: 'Recurso', live: 'Aula em direto', scheduled: 'Sessão agendada', joinLive: 'Participar na aula em direto' },
} as const;

type Detail = { course: Course; lessons: CourseLesson[]; totals: { lessons: number; minutes: number } };

function formatLiveAt(value: string, language: keyof typeof COPY) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  const locale = language === 'fr' ? 'fr-FR' : language;
  return new Intl.DateTimeFormat(locale, {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(date);
}

export function Learning() {
  const language = useLanguage();
  const copy = COPY[language];
  const [selected, setSelected] = useState<string | null>(null);
  const courses = useQuery({ queryKey: ['learning', 'courses'], queryFn: () => get<{ items: Course[] }>('/courses') });
  const detail = useQuery({ queryKey: ['learning', 'course', selected], queryFn: () => get<Detail>(`/courses/${encodeURIComponent(selected!)}`), enabled: Boolean(selected) });
  const items = courses.data?.items ?? [];
  const current = detail.data;
  const label = (kind: CourseLesson['kind']) => kind === 'exercice' ? copy.exercise : kind === 'live' ? copy.live : copy[kind];

  return <div className="learning-page" dir={language === 'ar' ? 'rtl' : 'ltr'}>
    <PageHeader title={copy.title} subtitle={copy.subtitle} actions={<Button icon={RefreshCw} onClick={() => selected ? detail.refetch() : courses.refetch()}>{copy.retry}</Button>} />
    <div className="learning-notice"><GraduationCap size={19} aria-hidden="true" /><span>{copy.note}</span></div>
    {selected ? <>
      <Button variant="ghost" icon={ArrowLeft} onClick={() => setSelected(null)}>{copy.back}</Button>
      {detail.isLoading && <Card className="card-pad"><TableSkeleton /></Card>}
      {detail.isError && <Card className="card-pad"><EmptyState icon={AlertTriangle} title={copy.error} action={<Button onClick={() => detail.refetch()}>{copy.retry}</Button>} /></Card>}
      {current && <Card className="card-pad learning-detail">
        <div className="row gap-8 wrap"><Badge tone="info">{translate(language, current.course.subject)}</Badge><Badge>{translate(language, current.course.level)}</Badge></div>
        {current.course.coverUrl && <img className="learning-cover" src={current.course.coverUrl} alt="" loading="lazy" />}
        <h2>{current.course.title}</h2>
        <SupportLinks supports={current.course.supports} heading="Supports du cours" />
        {current.course.teacherName && <p className="small muted">{copy.by} {current.course.teacherName}</p>}
        {current.course.description && <p className="learning-description">{current.course.description}</p>}
        <h3>{current.totals.lessons} {copy.lessons}</h3>
        {!current.lessons.length && <p className="muted">{copy.noLessons}</p>}
        <ol className="learning-lessons">
          {current.lessons.map((lesson, index) => {
            const liveDate = lesson.liveAt ? formatLiveAt(lesson.liveAt, language) : null;
            return <li key={lesson.id}>
              <div className="learning-lesson-number" aria-hidden="true">{index + 1}</div>
              <div className="grow"><div className="learning-lesson-title">{lesson.title}</div>
                <div className="small muted">{label(lesson.kind)} · {lesson.durationMinutes}{<StaticText source={" min"} />}</div>
                {lesson.kind === 'live' && <div className="row gap-8 wrap mt-4">
                  <Badge tone="danger">{copy.live}</Badge>
                  {liveDate && <Badge tone="info">{copy.scheduled}: {liveDate}</Badge>}
                </div>}
                {lesson.summary && <p className="learning-description">{lesson.summary}</p>}
                {lesson.resourceUrl && <a className="learning-resource" href={lesson.resourceUrl} target="_blank" rel="noopener noreferrer">{copy.resource} <ExternalLink size={14} /></a>}
                {lesson.kind === 'live' && lesson.meetingUrl && <a className="learning-resource" href={lesson.meetingUrl} target="_blank" rel="noopener noreferrer">{copy.joinLive} <ExternalLink size={14} /></a>}
              </div>
            </li>;
          })}
        </ol>
        {current.lessons.some((lesson) => lesson.resourceUrl || lesson.meetingUrl) && <p className="small muted learning-warning">{copy.external}</p>}
      </Card>}
    </> : <>
      {courses.isLoading && <Card className="card-pad" aria-label={copy.loading}><TableSkeleton /></Card>}
      {courses.isError && <Card className="card-pad"><EmptyState icon={AlertTriangle} title={copy.error} action={<Button onClick={() => courses.refetch()}>{copy.retry}</Button>} /></Card>}
      {!courses.isLoading && !courses.isError && items.length === 0 && <Card className="card-pad"><EmptyState icon={BookOpen} title={copy.empty} description={copy.emptyHint} /></Card>}
      <div className="learning-grid">{items.map((course) => <Card key={course.id} className="learning-course">
        {course.coverUrl && <img className="learning-cover" src={course.coverUrl} alt="" loading="lazy" />}
        <div className="row gap-8 wrap"><Badge tone="info">{translate(language, course.subject)}</Badge><Badge>{translate(language, course.level)}</Badge></div>
        <h2>{course.title}</h2>
        {course.description && <p className="small muted">{course.description}</p>}
        <div className="small muted">{course.effectiveLessons ?? 0} {copy.lessons}</div>
        <Button variant="primary" icon={BookOpen} onClick={() => setSelected(course.id)}>{copy.open}</Button>
      </Card>)}</div>
    </>}
    <LearningTutor />
  </div>;
}
