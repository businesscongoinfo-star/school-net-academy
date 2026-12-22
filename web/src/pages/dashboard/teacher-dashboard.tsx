import { useLanguage, translate } from '../../lib/language';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowRight, Award, BarChart3, BookOpen, CalendarClock, ClipboardList, Clock, GraduationCap,
  Megaphone, MessagesSquare, RefreshCw, School, UserCheck, Users, AlertTriangle, Bell, Info,
} from 'lucide-react';
import { get } from '../../lib/api';
import type { TeacherDashboardData } from '../../lib/types';
import { useAuth } from '../../lib/auth';
import { hasStaffModule } from '../../lib/staff-permissions';
import { dashboardRouteEnabled, dashboardServiceEnabled } from '../../lib/dashboard-services';
import { formatAverage, formatDate, relativeTime } from '../../lib/format';
import { appreciationOf, AUDIENCE } from '../../lib/labels';
import {
  Avatar, Badge, Button, Card, EmptyState, PageHeader, ProgressBar, SectionHead, StatCard, TableSkeleton,
} from '../../components/ui';
import { MessagesCard } from '../../components/school-comms';
import {
  institutionDashboardMode, institutionNavigationLabel, institutionRouteVisible,
} from '../../lib/institution-types';

/**
 * Tableau de bord de l'enseignant.
 *
 * Il ne montre que le travail de l'enseignant connecté : ses classes, ses
 * séances du jour, les notes déjà saisies et les absences à suivre. Aucun
 * montant encaissé par les familles n'apparaît ici — ce n'est pas son métier,
 * et le serveur ne les envoie même pas.
 */

const SHORTCUTS = [
  { to: '/app/presences-equipe', label: 'Mon pointage', hint: 'Signer mon arrivée ou mon départ · QR/NFC', icon: Clock },
  { to: '/app/presences', label: 'Faire l’appel', hint: 'Pointer la séance', icon: UserCheck },
  { to: '/app/resultats', label: 'Notes & bulletins', hint: 'Saisir les notes', icon: Award },
  { to: '/app/cours', label: 'Mes cours', hint: 'Contenus en ligne', icon: BookOpen },
  { to: '/app/emploi-du-temps', label: 'Emploi du temps', hint: 'Séances de la semaine', icon: CalendarClock },
  { to: '/app/messages', label: 'Messagerie', hint: 'Échanges familles & école', icon: MessagesSquare },
  { to: '/app/rapports', label: 'Rapports', hint: 'Analyses de classe', icon: BarChart3 },
];

const ACADEMIC_SHORTCUTS = [
  { to: '/app/presences-equipe', label: 'Mon pointage', hint: 'Signer mon arrivée ou mon départ · QR/NFC', icon: Clock },
  { to: '/app/unites', label: "Mes unités d'enseignement", hint: 'Modules, semestres et crédits', icon: BookOpen },
  { to: '/app/filieres', label: 'Mes programmes', hint: 'Étudiants et parcours suivis', icon: GraduationCap },
  { to: '/app/emploi-du-temps', label: 'Planning académique', hint: 'Cours, TD, TP et examens', icon: CalendarClock },
  { to: '/app/resultats', label: 'Évaluations & résultats', hint: 'Saisir et suivre les résultats', icon: Award },
  { to: '/app/presences', label: 'Assiduité', hint: 'Présences des groupes', icon: UserCheck },
  { to: '/app/messages', label: 'Messagerie', hint: 'Échanges avec les apprenants', icon: MessagesSquare },
];

const SHORTCUT_MODULE: Record<string, string> = {
  '/app/unites': 'university',
  '/app/filieres': 'university',
  '/app/presences': 'attendance',
  '/app/resultats': 'grades',
  '/app/cours': 'courses',
  '/app/emploi-du-temps': 'timetable',
  '/app/messages': 'announcements',
  '/app/rapports': 'analytics',
};
function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Bonjour';
  if (hour < 18) return 'Bon après-midi';
  return 'Bonsoir';
}

export function TeacherDashboard() {
  const language = useLanguage();
  const t = (value: string, values?: Readonly<Record<string, string | number>>) => translate(language, value, values);
  const { user } = useAuth();
  const institutionMode = institutionDashboardMode(user?.tenant?.institutionType, user?.tenant?.kind);
  const isEarlyChildhood = institutionMode === 'early_childhood';
  const isTraining = institutionMode === 'training';
  const isMixed = institutionMode === 'mixed';
  const isAcademic = ['university', 'institute', 'training'].includes(institutionMode);
  const hasAcademicFeatures = isAcademic || isMixed;
  const learnerLabel = isEarlyChildhood ? 'Enfants accompagnés'
    : institutionMode === 'university' || institutionMode === 'institute' ? 'Étudiants suivis'
      : institutionMode === 'training' ? 'Apprenants suivis' : institutionMode === 'mixed' ? 'Élèves & étudiants' : 'Élèves suivis';
  const groupLabel = isEarlyChildhood ? "Groupes d'accueil"
    : institutionMode === 'university' ? 'Programmes universitaires'
      : institutionMode === 'institute' ? 'Programmes de l’institut'
        : institutionMode === 'training' ? 'Programmes de formation'
          : institutionMode === 'mixed' ? 'Classes & programmes' : 'Classes suivies';
  const institutionName = institutionMode === 'early_childhood' ? 'Petite enfance'
    : institutionMode === 'school' ? 'École'
      : institutionMode === 'university' ? 'Université'
        : institutionMode === 'institute' ? 'Institut'
          : institutionMode === 'training' ? 'Centre de formation' : 'Groupe mixte';
  const { data, isLoading, isFetching, refetch, isError } = useQuery({
    queryKey: ['dashboard', 'teacher'],
    queryFn: () => get<TeacherDashboardData>('/dashboard'),
  });
  const canAccess = (module: string, service: string) => hasStaffModule(user, module)
    && dashboardServiceEnabled(data?.enabledServices, service);
  const canViewAttendance = canAccess('attendance', 'presences');
  const canViewGrades = canAccess('grades', 'notes');
  const canViewCourses = canAccess('courses', 'cours_en_ligne');
  const canViewTimetable = canAccess('timetable', 'emploi_du_temps');
  const canViewAnnouncements = canAccess('announcements', 'communication');
  const canViewUniversity = canAccess('university', 'universite');
  const canViewClasses = hasStaffModule(user, 'classes');
  const canViewStudents = hasStaffModule(user, 'students');
  const shortcuts = (hasAcademicFeatures ? ACADEMIC_SHORTCUTS : SHORTCUTS)
    .filter((shortcut) => institutionRouteVisible(institutionMode, shortcut.to))
    .filter((shortcut) => {
      const module = SHORTCUT_MODULE[shortcut.to];
      return (!module || hasStaffModule(user, module))
        && dashboardRouteEnabled(data?.enabledServices, shortcut.to);
    })
    .map((shortcut) => ({ ...shortcut, label: institutionNavigationLabel(institutionMode, shortcut.label) }));

  const dashboardTitle = institutionMode === 'school' ? t('Tableau de bord')
    : t('Tableau de bord — {type}', { type: t(institutionName) });
  const periodLabel = isAcademic ? data?.term ?? 'Période en cours' : data?.term ?? 'Trimestre en cours';
  const dateLocale = language === 'fr' ? 'fr-FR' : language;
  const todayDate = new Date();
  const today = new Intl.DateTimeFormat(dateLocale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(todayDate);
  const todayWeekday = new Intl.DateTimeFormat(dateLocale, { weekday: 'long' }).format(todayDate);
  const kpis = data?.kpis;
  const rate = kpis?.attendanceRate ?? null;
  const programGroupCount = isAcademic
    ? data?.myPrograms?.length ?? 0
    : isMixed ? (kpis?.classes ?? 0) + (data?.myPrograms?.length ?? 0) : kpis?.classes ?? 0;

  return (
    <>
      <PageHeader
        title={dashboardTitle}
        subtitle={`${today.charAt(0).toUpperCase()}${today.slice(1)} · ${t(periodLabel)}`}
        actions={(
          <div className="row gap-8 wrap">
            {canViewAttendance && <Link to="/app/presences"><Button variant="primary" icon={UserCheck}>{t(isEarlyChildhood ? 'Pointer les présences' : 'Faire l’appel')}</Button></Link>}
            {!isEarlyChildhood && canViewGrades && <Link to="/app/resultats"><Button variant="secondary" icon={Award}>{t(isAcademic ? 'Saisir des résultats' : 'Saisir une note')}</Button></Link>}
            <Button icon={RefreshCw} loading={isFetching} onClick={() => refetch()}>{t("Actualiser")}</Button>
          </div>
        )}
      />

      {shortcuts.length > 0 && (
        <Card className="card-pad dash-launchpad">
          <SectionHead title={t("Raccourcis")} action={<span className="small muted">{t('Actions fréquentes : {count}', { count: shortcuts.length })}</span>} />
          <div className="dash-shortcuts">
            {shortcuts.map((shortcut) => (
              <Link key={shortcut.to} to={shortcut.to} className="dash-shortcut">
                <span className="dash-shortcut-icon"><shortcut.icon size={16} /></span>
                <span className="grow">
                  <strong>{t(shortcut.label)}</strong>
                  <span className="tiny muted">{t(shortcut.hint)}</span>
                </span>
                <ArrowRight size={14} className="dash-shortcut-arrow" />
              </Link>
            ))}
          </div>
        </Card>
      )}

      {isError && (
        <Card className="card-pad">
          <EmptyState
            icon={AlertTriangle}
            title={t("Les données n’ont pas pu être chargées")}
            description={t("Vérifiez votre connexion puis réessayez.")}
            action={<Button variant="primary" onClick={() => refetch()}>{t("Réessayer")}</Button>}
          />
        </Card>
      )}

      {!isLoading && !isError && !data?.teacher && (
        <Card className="card-pad" style={{ marginBottom: 16, borderColor: 'var(--warning, #f59e0b)' }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="empty-icon" style={{ margin: 0 }}><Info size={18} /></span>
            <div className="grow">
              <strong>{t("Votre fiche enseignant n’est pas encore reliée à ce compte")}</strong>
              <p className="small" style={{ marginTop: 4 }}>
                {t('Vos classes, séances et notes sont peut-être déjà enregistrées dans l’établissement avec une autre adresse e-mail. Demandez à la direction d’utiliser l’adresse {email} sur votre fiche enseignant. Votre tableau de bord se mettra à jour automatiquement.', { email: user?.email ?? '' })}
              </p>
            </div>
          </div>
        </Card>
      )}

      <section className="hello-card">
        <h2>{t(greeting())}, {user?.name.split(' ')[0]} 👋</h2>
        <p>
          {data?.teacher
            ? t(isEarlyChildhood
              ? 'Votre rôle : {subject} · {name}. Retrouvez les groupes d’accueil, les présences et les échanges avec les familles.'
              : isAcademic
                ? 'Votre enseignement : {subject} · {name}. Retrouvez vos étudiants, unités, programmes, séances et évaluations.'
                : 'Votre enseignement : {subject} · {name}. Retrouvez vos classes, vos séances et les notes du trimestre en un coup d’œil.',
            { subject: t(data.teacher.subject), name: data.teacher.name })
            : t(isEarlyChildhood ? 'Voici l’essentiel de votre journée d’accueil.' : isAcademic ? 'Voici l’essentiel de vos enseignements et formations.' : 'Voici l’essentiel de votre journée d’enseignement.')}
        </p>
        <div className="hello-stats">
          {canViewStudents && (
            <div>
              <div className="v">{kpis?.students ?? 0}</div>
              <div className="l">{t(learnerLabel)}</div>
            </div>
          )}
          {(isAcademic ? canViewUniversity : canViewClasses || canViewUniversity) && (
            <div>
              <div className="v">{programGroupCount}</div>
              <div className="l">{t(groupLabel)}</div>
            </div>
          )}
          {!isEarlyChildhood && canViewGrades && (
            <div>
              <div className="v">{formatAverage(kpis?.average ?? null)}<span style={{ fontSize: 12, color: '#8dc2b8' }}>/20</span></div>
              <div className="l">{t(isAcademic ? 'Moyenne des évaluations' : 'Moyenne de mes classes')}</div>
            </div>
          )}
          {isEarlyChildhood && canViewAttendance && (
            <div>
              <div className="v">{rate === null ? '—' : `${rate}%`}</div>
              <div className="l">{t('Présence du jour')}</div>
            </div>
          )}
          {canViewTimetable && (
            <div>
              <div className="v">{kpis?.sessionsToday ?? 0}</div>
              <div className="l">{t(isEarlyChildhood ? 'Activités aujourd’hui' : isTraining ? 'Sessions aujourd’hui' : 'Séances aujourd’hui')}</div>
            </div>
          )}
        </div>
      </section>

      <div className="grid grid-4 mt-16">
        {canViewStudents && (
          <StatCard
            label={t(learnerLabel)} icon={Users} loading={isLoading}
            value={String(kpis?.students ?? 0)}
            foot={<span>{t('{groups} : {count}', { groups: groupLabel, count: programGroupCount })}</span>}
          />
        )}
        {isAcademic && canViewUniversity ? (
          <StatCard label={t(institutionMode === 'training' ? 'Modules attribués' : "Unités d'enseignement attribuées")} icon={BookOpen} tone="violet" loading={isLoading}
            value={String(data?.myUnits?.length ?? 0)}
            foot={<span>{t('Programmes suivis : {count}', { count: data?.myPrograms?.length ?? 0 })}</span>} />
        ) : isEarlyChildhood && canViewClasses ? (
          <StatCard label={t("Groupes d'accueil")} icon={School} tone="violet" loading={isLoading}
            value={String(kpis?.classes ?? 0)} foot={<span>{t('Groupes suivis par votre équipe')}</span>} />
        ) : !isAcademic && canViewClasses && canViewGrades ? (
          <StatCard label={t("Notes saisies")} icon={Award} tone="violet" loading={isLoading}
            value={String(kpis?.gradesEntered ?? 0)} foot={<span>{t(periodLabel)}</span>} />
        ) : null}
        {canViewAttendance && (
          <StatCard
            label={t("Présence du jour")} icon={UserCheck} tone="info" loading={isLoading}
            value={rate === null ? '—' : `${rate}%`}
            foot={<span>{t('Pointages dans mes groupes : {count}', { count: data?.today?.attendance?.total ?? 0 })}</span>}
          />
        )}
        {!isEarlyChildhood && canViewGrades && <StatCard
          label={t(isAcademic ? 'Moyenne des évaluations' : 'Moyenne')} icon={GraduationCap} tone="amber" loading={isLoading}
          value={`${formatAverage(kpis?.average ?? null)}/20`}
          foot={<Badge tone={appreciationOf(kpis?.average ?? null).tone}>{t(appreciationOf(kpis?.average ?? null).label)}</Badge>}
        />}
        {isEarlyChildhood && canViewTimetable && <StatCard
          label={t('Activités du jour')} icon={CalendarClock} tone="amber" loading={isLoading}
          value={String(kpis?.sessionsToday ?? 0)} foot={<span>{t('Temps d’accueil et ateliers')}</span>} />}
      </div>

      {canViewAnnouncements && (
        <div className="mt-16">
          <MessagesCard compact />
        </div>
      )}

      <div className="dash-cols mt-16">
        {canViewTimetable && (
          <Card>
            <div className="card-head">
              <div>
                <h3>{t("Séances du jour")}</h3>
              <p className="card-sub">{todayWeekday.charAt(0).toUpperCase() + todayWeekday.slice(1)} · {t('emploi du temps personnel')}</p>
            </div>
            <Link to="/app/emploi-du-temps" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Planning")}</Link>
          </div>
          <div className="card-body">
            {isLoading && <TableSkeleton rows={3} cols={3} />}
            {!isLoading && !(data?.today?.schedule ?? []).length && (
              <EmptyState
                icon={CalendarClock}
                title={t("Aucune séance aujourd’hui")}
                description={t("Votre emploi du temps reprend au prochain jour de cours.")}
              />
            )}
            {(data?.today?.schedule ?? []).map((session) => (
              <div key={session.id} className="list-row">
                <span className="tag" style={{ minWidth: 82, justifyContent: 'center' }}>
                  <Clock size={11} /> {session.startTime}
                </span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="cell-main truncate">{session.title}</div>
                  <div className="cell-sub">
                    {session.className ?? session.programName ?? '—'}
                    {session.room ? ` · ${session.room}` : ''}
                  </div>
                </div>
                <Badge tone="neutral">{t(session.kind)}</Badge>
              </div>
            ))}
          </div>
          </Card>
        )}

        {(isAcademic ? canViewUniversity : canViewClasses) && (
          <Card>
          <div className="card-head">
            <div>
              <h3>{t(isAcademic ? (isTraining ? 'Mes programmes de formation' : 'Mes programmes académiques') : isEarlyChildhood ? "Mes groupes d'accueil" : 'Mes classes')}</h3>
              <p className="card-sub">{t(isAcademic ? 'Étudiants, modules et unités suivis' : isEarlyChildhood ? 'Effectifs et groupes dont vous vous occupez' : 'Effectif et moyenne du trimestre')}</p>
            </div>
            <Link to={isAcademic ? '/app/filieres' : '/app/classes'} className="small strong" style={{ color: 'var(--primary-700)' }}>{t(isAcademic ? 'Programmes' : isEarlyChildhood ? 'Groupes' : 'Classes')}</Link>
          </div>
          <div className="card-body stack gap-12">
            {isLoading && <TableSkeleton rows={3} cols={3} />}
            {isAcademic ? (
              <>
                {!isLoading && !(data?.myPrograms ?? []).length && (
                  <EmptyState icon={GraduationCap}
                    title={t('Aucun programme rattaché')}
                    description={t('La direction peut vous confier une unité ou un programme depuis l’espace académique.')} />
                )}
                {(data?.myPrograms ?? []).map((program) => (
                  <div key={program.id} className="row gap-12" style={{ padding: '8px 0', borderBottom: '1px solid #eef2f0' }}>
                    <span className="stat-icon" style={{ width: 32, height: 32, borderRadius: 9 }}><GraduationCap size={15} /></span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="strong" style={{ fontSize: 13 }}>{program.name}</div>
                      <div className="tiny muted">{t(program.degree)} · {t('Étudiants : {count}', { count: program.studentCount })} · {t('Unités : {count}', { count: program.unitCount })}</div>
                    </div>
                    <Link to={`/app/filieres/${program.id}`} className="tiny strong" style={{ color: 'var(--primary-700)' }}>{t('Ouvrir')}</Link>
                  </div>
                ))}
              </>
            ) : (
              <>
                {!isLoading && !(data?.myClasses ?? []).length && (
                  <EmptyState icon={School}
                    title={t(isEarlyChildhood ? "Aucun groupe d'accueil rattaché" : 'Aucune classe rattachée')}
                    description={t(isEarlyChildhood ? 'La direction peut vous confier un groupe depuis l’écran Classes.' : 'La direction peut vous confier une classe depuis l’écran Classes.')} />
                )}
                {(data?.myClasses ?? []).map((cls) => (
                  <div key={cls.id} className="row gap-12" style={{ padding: '8px 0', borderBottom: '1px solid #eef2f0' }}>
                    <span className="stat-icon" style={{ width: 32, height: 32, borderRadius: 9 }}><GraduationCap size={15} /></span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="strong" style={{ fontSize: 13 }}>{cls.name}</div>
                      <div className="tiny muted">{t(cls.level)}{cls.room ? ` · ${t('Salle {room}', { room: cls.room })}` : ''} · {t('Enfants : {count}', { count: cls.students })}</div>
                    </div>
                    {!isEarlyChildhood && canViewGrades && <div className="right">
                      <div className="strong nowrap">{cls.average === null ? '—' : `${formatAverage(cls.average)}/20`}</div>
                      <div className="tiny muted">{t('Moyenne')}</div>
                    </div>}
                  </div>
                ))}
              </>
            )}
          </div>
          </Card>
        )}
      </div>

      {isMixed && canViewUniversity && (data?.myPrograms ?? []).length > 0 && (
        <Card className="card-pad mt-16">
          <SectionHead title={t('Mes programmes universitaires')} action={<Link to="/app/filieres" className="small strong">{t('Voir les filières')}</Link>} />
          <div className="dash-shortcuts">
            {(data?.myPrograms ?? []).map((program) => (
              <Link key={program.id} to={`/app/filieres/${program.id}`} className="dash-shortcut">
                <span className="dash-shortcut-icon"><GraduationCap size={16} /></span>
                <span className="grow"><strong>{program.name}</strong><span className="tiny muted">{t('Étudiants : {count} · unités : {units}', { count: program.studentCount, units: program.unitCount })}</span></span>
                <ArrowRight size={14} className="dash-shortcut-arrow" />
              </Link>
            ))}
          </div>
        </Card>
      )}

      <div className="dash-cols mt-16">
        {canViewAttendance && (
          <Card>
            <div className="card-head">
              <div>
                <h3>{t(isEarlyChildhood ? 'Présences à suivre aujourd’hui' : 'Absences et retards du jour')}</h3>
              <p className="card-sub">{t(isEarlyChildhood ? 'Enfants à accompagner avant le départ' : 'À suivre avant la fin de la journée')}</p>
            </div>
            <Link to="/app/presences" className="small strong" style={{ color: 'var(--primary-700)' }}>{t(isEarlyChildhood ? 'Voir les présences' : 'Pointer')}</Link>
          </div>
          <div className="card-body">
            {!isLoading && !(data?.absents ?? []).length && (
              <EmptyState icon={UserCheck} title={t("Personne à signaler")} description={t(isEarlyChildhood ? 'Aucune absence ni retard enregistré dans vos groupes aujourd’hui.' : 'Aucune absence ni retard enregistré aujourd’hui dans vos classes.')} />
            )}
            {(data?.absents ?? []).map((row, index) => (
              <div className="list-row" key={`${row.lastName}-${index}`}>
                <Avatar name={`${row.firstName} ${row.lastName}`} size="sm" color={row.status === 'absent' ? '#bf3527' : '#c98a1a'} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="strong truncate" style={{ fontSize: 12.5 }}>{row.firstName} {row.lastName}</div>
                  <div className="tiny muted">{row.className ?? row.programName ?? '—'}{row.session ? ` · ${row.session}` : ''}</div>
                </div>
                <Badge tone={row.status === 'absent' ? 'danger' : 'warning'}>
                  {t(row.status === 'absent' ? 'Absent' : 'Retard')}
                </Badge>
              </div>
            ))}
            {rate !== null && (
              <div className="mt-16">
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <span className="small muted">{t("Taux de présence du jour")}</span>
                  <span className="strong">{rate}%</span>
                </div>
                <ProgressBar value={rate} tone="primary" />
              </div>
            )}
          </div>
          </Card>
        )}

        {canViewAnnouncements && (
          <Card>
            <div className="card-head">
              <div>
                <h3>{t("Annonces de l’école")}</h3>
              <p className="card-sub">{t("Communications qui vous concernent")}</p>
            </div>
            <Link to="/app/annonces" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Voir")}</Link>
          </div>
          <div className="card-body" style={{ paddingTop: 10 }}>
            {isLoading && <TableSkeleton rows={2} cols={2} />}
            {(data?.announcements ?? []).map((announcement) => (
              <div key={announcement.id} style={{ padding: '10px 0', borderBottom: '1px solid #eef2f0' }}>
                <div className="row gap-8" style={{ marginBottom: 3 }}>
                  <Bell size={13} style={{ color: 'var(--primary)' }} />
                  <Badge tone="primary">{t(announcement.category === 'communique' ? 'Communiqué' : 'Annonce')}</Badge>
                  <span className="strong truncate" style={{ fontSize: 12.5 }}>{announcement.title}</span>
                </div>
                <div className="tiny muted" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                  {announcement.body}
                </div>
                <div className="tiny muted mt-4">
                  {t(AUDIENCE[announcement.audience ?? '']?.label ?? 'Tous')} · {relativeTime(announcement.publishedAt ?? null)}
                </div>
              </div>
            ))}
            {!isLoading && !(data?.announcements ?? []).length && (
              <EmptyState icon={Megaphone} title={t("Aucune annonce")} description={t("Les communications de la direction apparaîtront ici.")} />
            )}
            {canViewCourses && (
              <div className="mt-16">
                <Link to="/app/cours"><Button size="sm" variant="secondary" icon={ClipboardList}>{t("Mes cours en ligne")}</Button></Link>
              </div>
            )}
          </div>
          </Card>
        )}
      </div>

      <div className="dash-cols mt-16">
        {canViewCourses && (
          <Card>
            <div className="card-head">
              <div>
                <h3>{t("Mes cours en ligne")}</h3>
              <p className="card-sub">{t("Ressources et supports de cours")}</p>
            </div>
            <Link to="/app/cours" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Voir les cours")}</Link>
          </div>
          <div className="card-body">
            {isLoading && <TableSkeleton rows={3} cols={2} />}
            {!isLoading && !(data?.myCourses ?? []).length && (
              <EmptyState icon={BookOpen} title={t("Aucun cours en ligne")} description={t("Publiez des leçons et devoirs pour vos classes.")} />
            )}
            {(data?.myCourses ?? []).map((course) => (
              <div className="list-row" key={course.id}>
                <span className="stat-icon" style={{ width: 32, height: 32, borderRadius: 9 }}><BookOpen size={15} /></span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="strong truncate" style={{ fontSize: 13 }}>{course.title}</div>
                  <div className="tiny muted">
                    {t(course.subject)} · {t(course.level)} · {t('{lessons} leçons · {students} inscrits', { lessons: course.lessonsCount, students: course.enrolledCount })}
                  </div>
                </div>
                <Badge tone={course.status === 'publie' ? 'success' : 'neutral'}>
                  {t(course.status === 'publie' ? 'Publié' : 'Brouillon')}
                </Badge>
              </div>
            ))}
          </div>
          </Card>
        )}

        {!isEarlyChildhood && canViewGrades && <Card>
          <div className="card-head">
            <div>
              <h3>{t(isAcademic ? 'Dernières évaluations saisies' : 'Dernières notes saisies')}</h3>
              <p className="card-sub">{t(data?.term ?? 'Trimestre en cours')}</p>
            </div>
            <Link to="/app/resultats" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Notes & bulletins")}</Link>
          </div>
          <div className="card-body">
            {isLoading && <TableSkeleton rows={3} cols={3} />}
            {!isLoading && !(data?.recentGrades ?? []).length && (
              <EmptyState icon={Award} title={t("Aucune note récente")} description={t("Vos dernières évaluations saisies apparaîtront ici.")} />
            )}
            {(data?.recentGrades ?? []).map((grade) => (
              <div className="list-row" key={grade.id}>
                <span className="stat-icon" style={{ width: 32, height: 32, borderRadius: 9 }}><Award size={15} /></span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="strong truncate" style={{ fontSize: 13 }}>{grade.studentName}</div>
                  <div className="tiny muted">
                    {grade.subject}{grade.className ? ` · ${grade.className}` : ''}
                    {grade.evaluatedAt ? ` · ${formatDate(grade.evaluatedAt, true)}` : ''}
                  </div>
                </div>
                <div className="right">
                  <div className="strong nowrap">{formatAverage(grade.score)}/20</div>
                  <div className="tiny muted">{t('Coefficient : {coefficient}', { coefficient: grade.coefficient })}</div>
                </div>
              </div>
            ))}
          </div>
        </Card>}
      </div>

      <div className="tiny muted mt-16">
        {t('Connecté en tant que {role}', { role: t('Enseignant') })} · {user?.email}
        {data?.school ? ` · ${data.school.name}` : ''}
        {' · '}
        {formatDate(new Date().toISOString(), true)}
      </div>
    </>
  );
}
