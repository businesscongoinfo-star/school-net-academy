import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowRight, Award, BarChart3, BookOpen, Building2, CalendarClock,
  CheckCircle2, Circle, ClipboardList, Clock, CreditCard, GraduationCap, Layers,
  Library, RefreshCw, School, ShieldCheck, UserCheck, Users, Wallet,
} from 'lucide-react';
import { get } from '../../lib/api';
import { useAuth } from '../../lib/auth';
import { useLanguage, translate } from '../../lib/language';
import type { DashboardData } from '../../lib/types';
import { dashboardRouteEnabled, dashboardServiceEnabled } from '../../lib/dashboard-services';
import type { InstitutionDashboardMode } from '../../lib/institution-types';
import { formatMoney, formatNumber } from '../../lib/format';
import {
  Badge, Button, Card, EmptyState, PageHeader, ProgressBar, SectionHead, StatCard, TableSkeleton,
} from '../../components/ui';
import { MethodDonut, RevenueChart } from '../../components/charts';
import { MessagesCard, PublicationsCard } from '../../components/school-comms';

export type AcademicDashboardMode = Extract<InstitutionDashboardMode, 'university' | 'institute' | 'training'>;

type Shortcut = { to: string; label: string; hint: string; icon: typeof Users };
type SetupStep = { key: string; label: string; hint: string; to: string; done: boolean };

const PROFILES: Record<AcademicDashboardMode, {
  title: string;
  intro: string;
  learnerLabel: string;
  programLabel: string;
  structureLabel: string;
  courseLabel: string;
  feeLabel: string;
  agendaTitle: string;
  operationsTitle: string;
  shortcuts: Shortcut[];
}> = {
  university: {
    title: 'Pilotage universitaire',
    intro: 'Pilotez les admissions, les facultés, les filières, les crédits, les examens et les frais académiques.',
    learnerLabel: 'Étudiants actifs',
    programLabel: 'Filières ouvertes',
    structureLabel: 'Unités d’enseignement',
    courseLabel: 'Crédits organisés',
    feeLabel: 'Frais académiques encaissés (30 jours)',
    agendaTitle: 'Cours, TD, TP et examens du jour',
    operationsTitle: 'Organisation académique',
    shortcuts: [
      { to: '/app/inscriptions', label: 'Admissions universitaires', hint: 'Préinscriptions et décisions', icon: ClipboardList },
      { to: '/app/eleves?new=1', label: 'Inscrire un étudiant', hint: 'Filière, niveau et contact', icon: UserCheck },
      { to: '/app/facultes', label: 'Facultés', hint: 'Départements, doyens et services', icon: Building2 },
      { to: '/app/filieres', label: 'Filières & diplômes', hint: 'Programmes, durée et frais', icon: GraduationCap },
      { to: '/app/unites', label: 'Unités d’enseignement', hint: 'Semestres, crédits et enseignants', icon: Layers },
      { to: '/app/emploi-du-temps', label: 'Planning du campus', hint: 'Cours, examens et salles', icon: CalendarClock },
      { to: '/app/resultats#promotion-deliberation', label: 'Délibérations & passages annuels', hint: 'Clôture, promotion, redoublement ou diplôme', icon: Award },
      { to: '/app/paiements-avances', label: 'Frais académiques', hint: 'Factures, échéanciers et reçus', icon: Wallet },
      { to: '/app/bibliotheque', label: 'Bibliothèque', hint: 'Prêts, retours et retards', icon: Library },
    ],
  },
  institute: {
    title: 'Pilotage de l’institut',
    intro: 'Suivez les étudiants, les départements, les programmes, les évaluations et les frais de formation.',
    learnerLabel: 'Étudiants & stagiaires',
    programLabel: 'Programmes actifs',
    structureLabel: 'Unités & modules',
    courseLabel: 'Crédits ou modules organisés',
    feeLabel: 'Frais de formation encaissés (30 jours)',
    agendaTitle: 'Cours, ateliers et évaluations du jour',
    operationsTitle: 'Organisation de l’institut',
    shortcuts: [
      { to: '/app/inscriptions', label: 'Admissions & inscriptions', hint: 'Dossiers et décisions', icon: ClipboardList },
      { to: '/app/eleves?new=1', label: 'Inscrire un étudiant', hint: 'Programme, niveau et contact', icon: UserCheck },
      { to: '/app/facultes', label: 'Départements', hint: 'Services et responsables', icon: Building2 },
      { to: '/app/filieres', label: 'Programmes & diplômes', hint: 'Parcours et débouchés', icon: GraduationCap },
      { to: '/app/unites', label: 'Unités & modules', hint: 'Contenus, crédits et formateurs', icon: Layers },
      { to: '/app/emploi-du-temps', label: 'Calendrier des cours', hint: 'Séances, ateliers et salles', icon: CalendarClock },
      { to: '/app/resultats#promotion-deliberation', label: 'Délibérations & passages annuels', hint: 'Clôture, promotion, redoublement ou diplôme', icon: Award },
      { to: '/app/paiements-avances', label: 'Frais de formation', hint: 'Factures et échéanciers', icon: Wallet },
      { to: '/app/bibliotheque', label: 'Centre de ressources', hint: 'Prêts et retours', icon: Library },
    ],
  },
  training: {
    title: 'Pilotage du centre de formation',
    intro: 'Organisez les inscriptions, les programmes courts, les groupes, les séances, les évaluations et les certificats.',
    learnerLabel: 'Apprenants actifs',
    programLabel: 'Programmes de formation',
    structureLabel: 'Cours en ligne publiés',
    courseLabel: 'Sessions aujourd’hui',
    feeLabel: 'Frais de formation encaissés (30 jours)',
    agendaTitle: 'Sessions, ateliers et évaluations du jour',
    operationsTitle: 'Offre et parcours de formation',
    shortcuts: [
      { to: '/app/inscriptions', label: 'Demandes d’inscription', hint: 'Candidatures et convocations', icon: ClipboardList },
      { to: '/app/eleves?new=1', label: 'Inscrire un apprenant', hint: 'Programme et coordonnées', icon: UserCheck },
      { to: '/app/filieres', label: 'Programmes de formation', hint: 'Parcours, durée et frais', icon: GraduationCap },
      { to: '/app/cours', label: 'Cours & ressources', hint: 'Supports et leçons en ligne', icon: BookOpen },
      { to: '/app/classes', label: 'Groupes & promotions', hint: 'Effectifs et cohortes', icon: Users },
      { to: '/app/emploi-du-temps', label: 'Planning des sessions', hint: 'Ateliers, horaires et salles', icon: CalendarClock },
      { to: '/app/presences', label: 'Assiduité', hint: 'Pointage des apprenants', icon: UserCheck },
      { to: '/app/resultats#promotion-deliberation', label: 'Délibérations & passages annuels', hint: 'Clôture, promotion, redoublement ou diplôme', icon: Award },
      { to: '/app/paiements-avances', label: 'Frais de formation', hint: 'Factures, reçus et échéances', icon: Wallet },
    ],
  },
};

const SETUP_DISMISSED_PREFIX = 'sna.academic-setup.dismissed.';

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Bonjour';
  if (hour < 18) return 'Bon après-midi';
  return 'Bonsoir';
}

function stepsFor(mode: AcademicDashboardMode, data?: DashboardData): SetupStep[] {
  const learners = data?.university.students ?? data?.kpis.universityStudents ?? 0;
  if (mode === 'training') {
    return [
      { key: 'program', label: 'Créer un programme de formation', hint: 'Parcours, durée et tarif', to: '/app/filieres', done: (data?.kpis.programs ?? 0) > 0 },
      { key: 'course', label: 'Préparer les cours et ressources', hint: 'Supports et leçons', to: '/app/cours', done: (data?.kpis.courses ?? 0) > 0 },
      { key: 'groups', label: 'Créer les groupes de formation', hint: 'Promotions et effectifs', to: '/app/classes', done: (data?.kpis.classes ?? 0) > 0 },
      { key: 'learner', label: 'Inscrire le premier apprenant', hint: 'Profil, programme et contact', to: '/app/eleves?new=1', done: learners > 0 },
    ];
  }
  return [
    { key: 'faculty', label: 'Créer une faculté ou un département', hint: 'Services et responsables', to: '/app/facultes', done: (data?.university.faculties ?? 0) > 0 },
    { key: 'program', label: 'Ouvrir une filière ou un programme', hint: 'Diplôme, durée et frais', to: '/app/filieres', done: (data?.university.programs ?? 0) > 0 },
    { key: 'units', label: 'Structurer les unités d’enseignement', hint: 'Semestres, crédits et enseignants', to: '/app/unites', done: (data?.university.courseUnits ?? 0) > 0 },
    { key: 'learner', label: 'Inscrire le premier étudiant', hint: 'Filière, niveau et contact', to: '/app/eleves?new=1', done: learners > 0 },
  ];
}

export function AcademicDashboard({ mode }: { mode: AcademicDashboardMode }) {
  const language = useLanguage();
  const t = (value: string, values?: Readonly<Record<string, string | number>>) => translate(language, value, values);
  const { user } = useAuth();
  const profile = PROFILES[mode];
  const [setupHidden, setSetupHidden] = useState(() => {
    try { return localStorage.getItem(`${SETUP_DISMISSED_PREFIX}${mode}`) === '1'; } catch { return false; }
  });
  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ['dashboard', 'academic', mode],
    queryFn: () => get<DashboardData>('/dashboard'),
  });
  const hasService = (service: string) => dashboardServiceEnabled(data?.enabledServices, service);
  const routeEnabled = (route: string) => dashboardRouteEnabled(data?.enabledServices, route);

  const dateLocale = language === 'fr' ? 'fr-FR' : language;
  const today = new Intl.DateTimeFormat(dateLocale, {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }).format(new Date());
  const todayWeekday = new Intl.DateTimeFormat(dateLocale, { weekday: 'long' }).format(new Date());
  const learners = hasService('universite')
    ? data?.university.students ?? data?.kpis.universityStudents ?? 0
    : data?.kpis.students ?? 0;
  const attendance = data?.today.attendance;
  const attendanceRate = attendance?.total
    ? Math.round((attendance.present / attendance.total) * 100)
    : null;
  const outstanding = hasService('paiements') ? (data?.kpis.pending ?? 0) + (data?.kpis.late ?? 0) : 0;
  const setupSteps = stepsFor(mode, data).filter((step) => routeEnabled(step.to));
  const shortcuts = profile.shortcuts.filter((shortcut) => routeEnabled(shortcut.to));
  const setupDone = setupSteps.filter((step) => step.done).length;
  const showSetup = !isLoading && !setupHidden && setupDone < setupSteps.length;
  const isUniversityOrInstitute = mode !== 'training';

  const dismissSetup = () => {
    setSetupHidden(true);
    try { localStorage.setItem(`${SETUP_DISMISSED_PREFIX}${mode}`, '1'); } catch { /* stockage indisponible */ }
  };

  const todos: { key: string; tone: 'danger' | 'warning' | 'info'; icon: typeof Wallet; title: string; detail: string; to: string }[] = [];
  if ((data?.kpis.admissionsPending ?? 0) > 0) {
    todos.push({
      key: 'admissions', tone: 'warning', icon: ClipboardList,
      title: t('Dossiers d’admission à traiter : {count}', { count: data?.kpis.admissionsPending ?? 0 }),
      detail: t('Examinez les candidatures et confirmez les décisions.'), to: '/app/inscriptions',
    });
  }
  if (hasService('paiements') && (data?.kpis.late ?? 0) > 0) {
    todos.push({
      key: 'fees-late', tone: 'danger', icon: Wallet,
      title: t('Frais de formation en retard : {amount}', { amount: formatMoney(data?.kpis.late, true) }),
      detail: t('Consultez les factures et relancez les échéances.'), to: '/app/paiements-avances',
    });
  }
  if (hasService('bibliotheque') && (data?.university.library.lateLoans ?? 0) > 0 && isUniversityOrInstitute) {
    todos.push({
      key: 'library', tone: 'warning', icon: Library,
      title: t('Ouvrages à retourner : {count}', { count: data?.university.library.lateLoans ?? 0 }),
      detail: t('Suivez les retards et les retours à la bibliothèque.'), to: '/app/bibliotheque',
    });
  }
  if (hasService('presences') && attendance && attendance.absent > 0) {
    todos.push({
      key: 'attendance', tone: 'info', icon: UserCheck,
      title: t('Absences signalées aujourd’hui : {count}', { count: attendance.absent }),
      detail: t('Présence : {rate}% · retards : {count}', { rate: attendanceRate ?? 0, count: attendance.late }),
      to: '/app/presences',
    });
  }

  if (isError) {
    return (
      <>
        <PageHeader title={t(profile.title)} subtitle={t('Suivi des études et des frais')} />
        <Card>
          <EmptyState
            icon={AlertTriangle}
            title={t('Les données n’ont pas pu être chargées')}
            description={t('Vérifiez votre connexion puis réessayez.')}
            action={<Button variant="primary" onClick={() => refetch()}>{t('Réessayer')}</Button>}
          />
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title={t(profile.title)}
        subtitle={`${today.charAt(0).toUpperCase()}${today.slice(1)} · ${data?.school?.name ?? user?.tenant?.name ?? t('Établissement')}`}
        actions={(
          <div className="row gap-8 wrap">
            <Link to="/app/eleves?new=1" className="btn btn-secondary"><UserCheck size={15} /> {t(mode === 'training' ? 'Inscrire un apprenant' : 'Inscrire un étudiant')}</Link>
            {hasService('paiements') && <Link to="/app/paiements-avances" className="btn btn-primary"><Wallet size={15} /> {t(mode === 'training' ? 'Frais de formation' : 'Frais académiques')}</Link>}
            <Button icon={RefreshCw} loading={isFetching} onClick={() => refetch()}>{t('Actualiser')}</Button>
          </div>
        )}
      />

      {shortcuts.length > 0 && (
        <Card className="card-pad dash-launchpad">
          <SectionHead title={t('Raccourcis métier')} action={<Badge tone="neutral" dot>{t('Actions : {count}', { count: shortcuts.length })}</Badge>} />
          <div className="dash-shortcuts">
            {shortcuts.map((shortcut) => (
              <Link key={shortcut.to} to={shortcut.to} className="dash-shortcut">
                <span className="dash-shortcut-icon"><shortcut.icon size={16} /></span>
                <span className="grow"><strong>{t(shortcut.label)}</strong><span className="tiny muted">{t(shortcut.hint)}</span></span>
                <ArrowRight size={14} className="dash-shortcut-arrow" />
              </Link>
            ))}
          </div>
        </Card>
      )}

      <section className="hello-card">
        <h2>{t(greeting())}, {user?.name.split(' ')[0]} 👋</h2>
        <p>{t(profile.intro)}</p>
        <div className="hello-stats">
          <div><div className="v">{formatNumber(learners)}</div><div className="l">{t(profile.learnerLabel)}</div></div>
          {hasService('universite') && <div><div className="v">{formatNumber(data?.university.programs ?? data?.kpis.programs ?? 0)}</div><div className="l">{t(profile.programLabel)}</div></div>}
          {hasService('presences') && <div><div className="v">{attendanceRate === null ? '—' : `${attendanceRate}%`}</div><div className="l">{t('Assiduité du jour')}</div></div>}
          {hasService('paiements') && <div><div className="v">{formatMoney(outstanding, true)}</div><div className="l">{t('Frais restant à recouvrer')}</div></div>}
        </div>
      </section>

      <div className="grid grid-4 mt-16">
        <StatCard
          label={t(profile.learnerLabel)} icon={Users} loading={isLoading}
          value={formatNumber(learners)}
          foot={<span>{t('Nouveaux dossiers ce mois-ci : {count}', { count: data?.kpis.newStudents ?? 0 })}</span>}
        />
        {hasService('universite') && <StatCard
          label={t(profile.programLabel)} icon={GraduationCap} tone="violet" loading={isLoading}
          value={formatNumber(data?.university.programs ?? data?.kpis.programs ?? 0)}
          foot={<span>{t(mode === 'training' ? 'Parcours proposés' : 'Filières et parcours')}</span>}
        />}
        {mode === 'training' ? (hasService('cours_en_ligne') && <StatCard
          label={t(profile.structureLabel)} icon={BookOpen} tone="info" loading={isLoading}
          value={formatNumber(data?.kpis.courses ?? 0)}
          foot={<span>{t(hasService('emploi_du_temps') ? profile.courseLabel : 'Cours publiés')}{hasService('emploi_du_temps') ? ` · ${formatNumber(data?.today.schedule.length ?? 0)}` : ''}</span>}
        />) : (hasService('universite') && <StatCard
          label={t(profile.structureLabel)} icon={Layers} tone="info" loading={isLoading}
          value={formatNumber(data?.university.courseUnits ?? 0)}
          foot={<span>{t(profile.courseLabel)} · {formatNumber(data?.university.credits ?? 0)}</span>}
        />)}
        {hasService('paiements') && <StatCard
          label={t(profile.feeLabel)} icon={Wallet} tone="amber" loading={isLoading}
          value={formatMoney(data?.kpis.collected30d ?? 0, true)}
          foot={<span>{t('À recouvrer : {amount}', { amount: formatMoney(outstanding, true) })}</span>}
        />}
      </div>

      {user?.platformRole && (
        <Card className="card-pad mt-16">
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="stat-icon" style={{ flex: 'none' }}><Building2 size={17} /></span>
            <div className="grow">
              <strong>{t('Vous êtes connecté en tant qu’administrateur de la plateforme')}</strong>
              <p className="small" style={{ marginTop: 4 }}>{t('Les chiffres affichés concernent cet établissement. La gestion globale reste dans la console de la plateforme.')}</p>
            </div>
            <Link to="/plateforme" className="btn btn-secondary"><Building2 size={15} /> {t('Console')}</Link>
          </div>
        </Card>
      )}

      {!isLoading && !data?.school && (
        <Card className="card-pad mt-16" style={{ borderColor: 'var(--warning, #f59e0b)' }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
            <AlertTriangle size={18} />
            <div><strong>{t('Aucun établissement associé')}</strong><p className="small muted mt-4">{t('Contactez l’assistance pour rattacher votre compte à un établissement.')}</p></div>
          </div>
        </Card>
      )}

      {showSetup && (
        <section className="dash-setup mt-16">
          <div className="dash-setup-head">
            <div className="grow">
              <h2>{t(mode === 'training' ? 'Démarrer le centre de formation' : 'Démarrer le parcours académique')}</h2>
              <p>{t('Étapes de mise en route : {done}/{total} terminées.', { done: setupDone, total: setupSteps.length })}</p>
            </div>
            <div className="dash-setup-progress"><ProgressBar value={(setupDone / setupSteps.length) * 100} /></div>
            <button type="button" className="link-btn" onClick={dismissSetup}>{t('Masquer')}</button>
          </div>
          <div className="dash-setup-steps">
            {setupSteps.map((step) => (
              <Link key={step.key} to={step.to} className={`dash-setup-step${step.done ? ' done' : ''}`}>
                {step.done ? <CheckCircle2 size={17} /> : <Circle size={17} />}
                <span className="grow"><strong>{t(step.label)}</strong><span>{t(step.hint)}</span></span>
                <ArrowRight size={15} />
              </Link>
            ))}
          </div>
        </section>
      )}

      {todos.length > 0 && (
        <Card className="mt-16">
          <div className="card-head">
            <div><h3>{t('À suivre aujourd’hui')}</h3><p className="card-sub">{t('Priorités académiques, financières et de présence')}</p></div>
            <Badge tone="warning">{todos.length}</Badge>
          </div>
          <div className="card-body stack gap-8">
            {todos.map((todo) => (
              <Link key={todo.key} to={todo.to} className={`dash-todo ${todo.tone}`}>
                <span className="dash-todo-icon"><todo.icon size={15} /></span>
                <span className="grow"><strong>{todo.title}</strong><span className="tiny muted">{todo.detail}</span></span>
                <ArrowRight size={14} />
              </Link>
            ))}
          </div>
        </Card>
      )}

      <div className="dash-cols mt-16">
        {hasService('emploi_du_temps') && <Card>
          <div className="card-head">
            <div><h3>{t(profile.agendaTitle)}</h3><p className="card-sub">{todayWeekday.charAt(0).toUpperCase() + todayWeekday.slice(1)} · {t('Planning des cours et des salles')}</p></div>
            <Link to="/app/emploi-du-temps" className="small strong" style={{ color: 'var(--primary-700)' }}>{t('Planning')}</Link>
          </div>
          <div className="card-body">
            {isLoading && <TableSkeleton rows={4} cols={3} />}
            {!isLoading && !(data?.today.schedule ?? []).length && (
              <EmptyState icon={CalendarClock} title={t('Aucune session programmée')} description={t('Les séances du jour apparaîtront ici dès la publication du planning.')} />
            )}
            {(data?.today.schedule ?? []).map((session) => (
              <div key={session.id} className="list-row">
                <span className="tag" style={{ minWidth: 82, justifyContent: 'center' }}><Clock size={11} /> {session.startTime}</span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="cell-main truncate">{session.title}</div>
                  <div className="cell-sub">{session.programName ?? session.className ?? t('Groupe non affecté')}{session.room ? ` · ${session.room}` : ''}{session.teacherName ? ` · ${session.teacherName}` : ''}</div>
                </div>
                <Badge tone={session.kind === 'Examen' ? 'warning' : 'neutral'}>{t(session.kind)}</Badge>
              </div>
            ))}
          </div>
        </Card>}

        <Card>
          <div className="card-head">
            <div><h3>{t(profile.operationsTitle)}</h3><p className="card-sub">{t('Effectifs, progression et organisation des parcours')}</p></div>
            <Link to={hasService('universite') ? mode === 'training' ? '/app/filieres' : '/app/facultes' : '/app/eleves'} className="small strong" style={{ color: 'var(--primary-700)' }}>{t('Gérer')}</Link>
          </div>
          <div className="card-body stack gap-12">
            <div className="row" style={{ justifyContent: 'space-between' }}><span className="small muted">{t(profile.learnerLabel)}</span><strong>{formatNumber(learners)}</strong></div>
            {hasService('universite') && <div className="row" style={{ justifyContent: 'space-between' }}><span className="small muted">{t(profile.programLabel)}</span><strong>{formatNumber(data?.university.programs ?? data?.kpis.programs ?? 0)}</strong></div>}
            {mode !== 'training' ? (
              hasService('universite') && <>
                <div className="row" style={{ justifyContent: 'space-between' }}><span className="small muted">{t('Facultés ou départements')}</span><strong>{formatNumber(data?.university.faculties ?? 0)}</strong></div>
                <div className="row" style={{ justifyContent: 'space-between' }}><span className="small muted">{t('Unités d’enseignement')}</span><strong>{formatNumber(data?.university.courseUnits ?? 0)} · {formatNumber(data?.university.credits ?? 0)} {t('crédits')}</strong></div>
              </>
            ) : (
              <>
                {hasService('cours_en_ligne') && <div className="row" style={{ justifyContent: 'space-between' }}><span className="small muted">{t('Cours publiés')}</span><strong>{formatNumber(data?.kpis.courses ?? 0)}</strong></div>}
                <div className="row" style={{ justifyContent: 'space-between' }}><span className="small muted">{t('Groupes de formation')}</span><strong>{formatNumber(data?.kpis.classes ?? 0)}</strong></div>
              </>
            )}
            {hasService('presences') && <>
              <div className="dash-divider" />
              <div className="row" style={{ justifyContent: 'space-between' }}><span className="small muted">{t('Assiduité du jour')}</span><strong>{attendanceRate === null ? '—' : `${attendanceRate}%`}</strong></div>
              {attendanceRate !== null && <ProgressBar value={attendanceRate} tone="primary" />}
              <div className="row gap-16 small muted wrap"><span>{t('Présents : {count}', { count: attendance?.present ?? 0 })}</span><span>{t('Absents : {count}', { count: attendance?.absent ?? 0 })}</span><span>{t('Retards : {count}', { count: attendance?.late ?? 0 })}</span></div>
            </>}
            <div className="row gap-8 wrap pt-4">
              <Link to="/app/eleves"><Button size="sm" variant="secondary" icon={Users}>{t(mode === 'training' ? 'Apprenants' : 'Étudiants')}</Button></Link>
              {hasService('notes') && <Link to="/app/resultats"><Button size="sm" variant="secondary" icon={Award}>{t('Évaluations & résultats')}</Button></Link>}
              {hasService('paiements') && <Link to="/app/paiements-avances"><Button size="sm" variant="secondary" icon={Wallet}>{t('Frais et factures')}</Button></Link>}
            </div>
          </div>
        </Card>
      </div>

      {hasService('paiements') && <div className="dash-cols mt-16">
        <Card>
          <div className="card-head"><div><h3>{t('Encaissements de l’établissement')}</h3><p className="card-sub">{t('Six derniers mois · {amount} encaissés', { amount: formatMoney(data?.kpis.collected ?? 0, true) })}</p></div><Link to="/app/paiements-avances" className="small strong" style={{ color: 'var(--primary-700)' }}>{t('Voir les factures')}</Link></div>
          <div className="card-body">{isLoading ? <div className="skeleton" style={{ height: 220 }} /> : <RevenueChart data={data?.revenueSeries ?? []} />}</div>
        </Card>
        <Card>
          <div className="card-head"><div><h3>{t('Modes de paiement')}</h3><p className="card-sub">{t('Répartition des frais reçus')}</p></div></div>
          <div className="card-body">{isLoading ? <div className="skeleton" style={{ height: 220 }} /> : <MethodDonut data={data?.paymentMethods ?? []} />}</div>
        </Card>
      </div>}

      {mode !== 'training' && hasService('bibliotheque') && (
        <Card className="card-pad mt-16">
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="stat-icon" style={{ flex: 'none' }}><Library size={17} /></span>
            <div className="grow">
              <strong>{t('Bibliothèque et ressources du campus')}</strong>
              <p className="small muted mt-4">{t('Ouvrages disponibles : {available}/{copies} · prêts en cours : {active} · en retard : {late}', {
                available: data?.university.library.available ?? 0,
                copies: data?.university.library.copies ?? 0,
                active: data?.university.library.activeLoans ?? 0,
                late: data?.university.library.lateLoans ?? 0,
              })}</p>
            </div>
            <Link to="/app/bibliotheque" className="btn btn-secondary"><Library size={15} /> {t('Ouvrir la bibliothèque')}</Link>
          </div>
        </Card>
      )}

      {hasService('paiements') && hasService('communication') && <Card className="card-pad mt-16">
        <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
          <span className="stat-icon" style={{ flex: 'none' }}><CreditCard size={17} /></span>
          <div className="grow">
            <strong>{t('Notifications automatiques après paiement')}</strong>
            <p className="small muted mt-4">{t('Un paiement confirmé prépare automatiquement le reçu par SMS et par e-mail aux coordonnées de la famille; les étudiants et apprenants disposant d’un compte reçoivent aussi leur confirmation.')}</p>
            <p className="tiny muted mt-4">{t('L’envoi effectif dépend des coordonnées enregistrées et de la configuration des fournisseurs SMS et e-mail.')}</p>
          </div>
          <Link to="/app/parametres?section=notifications" className="btn btn-secondary"><ShieldCheck size={15} /> {t('Vérifier les notifications')}</Link>
        </div>
      </Card>}

      {(hasService('communication') || hasService('notes')) && <div className="dash-cols mt-16">
        {hasService('communication') && <MessagesCard compact />}
        {hasService('notes') && <PublicationsCard />}
      </div>}

      <div className="tiny muted mt-16">
        <BarChart3 size={12} style={{ verticalAlign: 'middle', marginRight: 4 }} />
        {t('Connecté en tant que {role}', { role: t('Direction') })} · {user?.email}
      </div>
    </>
  );
}
