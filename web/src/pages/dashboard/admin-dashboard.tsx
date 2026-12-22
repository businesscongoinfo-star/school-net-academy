import { useLanguage, translate } from '../../lib/language';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowRight, ArrowUpRight, Award, BookOpen, CalendarClock, ClipboardList, GraduationCap,
  Megaphone, TrendingDown, TrendingUp, UserPlus, Users, Wallet, AlertTriangle, School, Bell,
  Building2, Layers, Library, UserCheck, Clock, CreditCard, RefreshCw, BarChart3, FileText, Ban,
  CheckCircle2, Circle, MessagesSquare, LifeBuoy, ShieldAlert, UsersRound,
} from 'lucide-react';
import { get } from '../../lib/api';
import type { DashboardData, Student } from '../../lib/types';
import { useAuth } from '../../lib/auth';
import { hasStaffPermission } from '../../lib/staff-permissions';
import { dashboardRouteEnabled, dashboardServiceEnabled } from '../../lib/dashboard-services';
import { ADMISSION_STATUS, AUDIENCE, PAYMENT_STATUS, ROLE_LABEL, appreciationOf } from '../../lib/labels';
import { formatAverage, formatDate, formatMoney, formatNumber, relativeTime, daysUntil } from '../../lib/format';
import {
  Avatar, Badge, Button, Card, EmptyState, PageHeader, ProgressBar, SectionHead, StatCard, TableSkeleton,
} from '../../components/ui';
import { LevelBars, MethodDonut, RevenueChart } from '../../components/charts';
import { tones } from '../../components/tone';
import { MessagesCard, PublicationsCard } from '../../components/school-comms';
import { institutionDashboardMode, institutionTypeLabel } from '../../lib/institution-types';

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Bonjour';
  if (hour < 18) return 'Bon après-midi';
  return 'Bonsoir';
}

const ACTIVITY_ICON: Record<string, { icon: typeof Wallet; className: string; color: string }> = {
  payment: { icon: Wallet, className: 'amber', color: tones.warning },
  admission: { icon: ClipboardList, className: 'info', color: tones.info },
  student: { icon: UserPlus, className: 'violet', color: tones.violet },
  course: { icon: BookOpen, className: 'primary', color: tones.primary },
};

type Shortcut = { to: string; label: string; hint: string; icon: typeof Users; permission?: string };

const PAYROLL_SHORTCUT: Shortcut = {
  to: '/app/paiements-avances?onglet=paie', label: 'Paie du personnel',
  hint: 'Lots et paiements de l’équipe', icon: UsersRound, permission: 'finance.manage',
};

const ADMIN_SHORTCUTS: Shortcut[] = [
  { to: '/app/eleves?new=1', label: 'Nouvel élève', hint: 'Inscrire et affecter', icon: UserPlus },
  { to: '/app/paiements', label: 'Encaisser', hint: 'Reçus et relances', icon: Wallet },
  { to: '/app/presences', label: 'Pointer', hint: 'Présences du jour', icon: UserCheck },
  { to: '/app/inscriptions', label: 'Admissions', hint: 'Dossiers en attente', icon: ClipboardList },
  { to: '/app/classes', label: 'Classes', hint: 'Effectifs et niveaux', icon: School },
  { to: '/app/emploi-du-temps', label: 'Emploi du temps', hint: 'Séances et salles', icon: CalendarClock },
  { to: '/app/resultats#promotion-deliberation', label: 'Délibérations & passages annuels', hint: 'Clôture, promotion, redoublement ou diplôme', icon: Award },
  { to: '/app/cartes', label: 'Cartes scolaires', hint: 'QR, code-barres, NFC', icon: CreditCard },
  { to: '/app/messages', label: 'Messagerie', hint: 'Familles et sécurité', icon: MessagesSquare },
  { to: '/app/assistance', label: 'Assistance', hint: 'Tickets et support', icon: LifeBuoy },
  { to: '/app/rapports', label: 'Rapports', hint: 'Analyses et risques', icon: BarChart3 },
  { to: '/app/presences-equipe', label: 'Présences du personnel', hint: 'Arrivées et départs · QR/NFC', icon: Clock },
  { to: '/app/enseignants', label: 'Enseignants', hint: 'Profils, cartes et affectations', icon: GraduationCap },
  { to: '/app/equipe', label: 'Équipe & accès', hint: 'Comptes et autorisations', icon: Users },
  { to: '/app/etablissements', label: 'Établissements', hint: 'Espaces et demandes', icon: Building2 },
];

const EARLY_CHILDHOOD_SHORTCUTS: Shortcut[] = [
  { to: '/app/eleves?new=1', label: 'Accueillir un enfant', hint: 'Créer son dossier et prévenir la famille', icon: UserPlus },
  { to: '/app/inscriptions', label: 'Admissions', hint: 'Demandes et dossiers des familles', icon: ClipboardList },
  { to: '/app/classes', label: 'Groupes d’accueil', hint: 'Effectifs et responsables', icon: School },
  { to: '/app/presences', label: 'Présences & départs', hint: 'Suivre la journée des enfants', icon: UserCheck },
  { to: '/app/paiements-avances', label: 'Frais et factures', hint: 'Échéances et reçus', icon: Wallet },
  { to: '/app/cantine', label: 'Repas & cantine', hint: 'Menus et repas servis', icon: Building2 },
  { to: '/app/messages', label: 'Familles', hint: 'Échanges et informations', icon: MessagesSquare },
  { to: '/app/presences-equipe', label: 'Présences du personnel', hint: 'Arrivées et départs · QR/NFC', icon: Clock },
];

const MIXED_ADMIN_SHORTCUTS: Shortcut[] = [
  ...ADMIN_SHORTCUTS.slice(0, 7),
  { to: '/app/presences-equipe', label: 'Présences du personnel', hint: 'Arrivées et départs · QR/NFC', icon: Clock },
  { to: '/app/facultes', label: 'Facultés', hint: 'Organisation universitaire', icon: Building2 },
  { to: '/app/filieres', label: 'Filières', hint: 'Programmes et diplômes', icon: Layers },
  { to: '/app/unites', label: "Unités d'enseignement", hint: 'Semestres et crédits', icon: BookOpen },
  { to: '/app/paiements-avances', label: 'Frais académiques', hint: 'Factures et échéanciers', icon: Wallet },
];

const TEACHER_SHORTCUTS: Shortcut[] = [
  { to: '/app/presences', label: 'Pointer', hint: 'Appel de la séance', icon: UserCheck },
  { to: '/app/resultats', label: 'Notes & bulletins', hint: 'Saisie et résultats', icon: Award },
  { to: '/app/cours', label: 'Mes cours', hint: 'Contenus en ligne', icon: BookOpen },
  { to: '/app/emploi-du-temps', label: 'Emploi du temps', hint: 'Séances à venir', icon: CalendarClock },
  { to: '/app/eleves', label: 'Mes élèves', hint: 'Fiches et contacts', icon: Users },
  { to: '/app/annonces', label: 'Annonces', hint: 'Communication', icon: Megaphone },
];

const PARENT_SHORTCUTS: Shortcut[] = [
  { to: '/app/mes-enfants', label: 'Mes enfants', hint: 'Fiche et suivi', icon: Users },
  { to: '/app/paiements', label: 'Paiements', hint: 'Reçus et échéances', icon: Wallet },
  { to: '/app/resultats', label: 'Résultats', hint: 'Notes et bulletins', icon: Award },
  { to: '/app/annonces', label: 'Annonces', hint: 'Messages de l’école', icon: Megaphone },
];

const SETUP_KEY = 'sna.setup.dismissed';

export function AdminDashboard() {
  const language = useLanguage();
  const t = (value: string, values?: Readonly<Record<string, string | number>>) => translate(language, value, values);
  const { user } = useAuth();
  const institutionMode = institutionDashboardMode(user?.tenant?.institutionType, user?.tenant?.kind);
  const setupKey = institutionMode === 'school' ? SETUP_KEY : `${SETUP_KEY}.${institutionMode}`;
  const isEarlyChildhood = institutionMode === 'early_childhood';
  const isMixed = institutionMode === 'mixed';
  const isSchoolProfile = institutionMode === 'school' || isEarlyChildhood;
  const [setupHidden, setSetupHidden] = useState(() => {
    try { return localStorage.getItem(setupKey) === '1'; } catch { return false; }
  });
  const role = user?.role ?? 'admin';
  const isAdmin = role === 'admin';
  const isParent = role === 'parent';
  const isTeacher = role === 'teacher';

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey: ['dashboard'],
    queryFn: () => get<DashboardData>('/dashboard'),
  });

  const children = useQuery({
    queryKey: ['students', 'children'],
    queryFn: () => get<{ items: Student[] }>('/students'),
    enabled: isParent,
  });
  const hasService = (service: string) => dashboardServiceEnabled(data?.enabledServices, service);
  const routeEnabled = (route: string) => dashboardRouteEnabled(data?.enabledServices, route);

  const dateLocale = language === 'fr' ? 'fr-FR' : language;
  const todayDate = new Date();
  const today = new Intl.DateTimeFormat(dateLocale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(todayDate);
  const todayWeekday = new Intl.DateTimeFormat(dateLocale, { weekday: 'long' }).format(todayDate);
  const kpis = data?.kpis;
  const dashboardTitle = isAdmin
    ? t('Tableau de bord — {type}', { type: t(institutionTypeLabel(user?.tenant?.institutionType)) })
    : t('Tableau de bord');

  if (isError) {
    return (
      <>
        <PageHeader title={dashboardTitle} subtitle={t("Impossible de charger les données.")} />
        <Card>
          <EmptyState
            icon={AlertTriangle}
            title={t("Les données n'ont pas pu être chargées")}
            description={t("Vérifiez votre connexion puis réessayez.")}
            action={<Button variant="primary" onClick={() => refetch()}>{t("Réessayer")}</Button>}
          />
        </Card>
      </>
    );
  }

  const nextDue = data?.upcomingDues
    ?.filter((due) => due.dueDate)
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0];

  const totalStudents = children.data?.items.length ?? 0;
  const childrenAverage = (() => {
    const withAverage = (children.data?.items ?? []).filter((s) => s.average !== null && s.average !== undefined);
    if (!withAverage.length) return null;
    return withAverage.reduce((sum, s) => sum + (s.average ?? 0), 0) / withAverage.length;
  })();

  const attendanceRate = data?.today.attendance.total
    ? Math.round((data.today.attendance.present / data.today.attendance.total) * 100)
    : 0;

  // Ce qui mérite une action aujourd'hui, dans l'ordre d'urgence.
  const todos: { key: string; tone: 'danger' | 'warning' | 'info'; icon: typeof Ban; title: string; detail: string; to: string }[] = [];
  if (isAdmin && hasService('communication') && (data?.comms?.securityMessages ?? 0) > 0) {
    todos.push({
      key: 'securite', tone: 'danger', icon: ShieldAlert,
      title: t('Messages de sécurité à lire : {count}', { count: data?.comms?.securityMessages ?? 0 }),
      detail: t('Consultez et répondez sans délai dans la messagerie.'),
      to: '/app/messages',
    });
  }
  if (isAdmin && hasService('communication') && (data?.comms?.unreadMessages ?? 0) > 0) {
    todos.push({
      key: 'messages', tone: 'info', icon: MessagesSquare,
      title: t('Messages de familles en attente : {count}', { count: data?.comms?.unreadMessages ?? 0 }),
      detail: t('Les familles reçoivent votre réponse par e-mail et SMS.'),
      to: '/app/messages',
    });
  }
  if (isAdmin && (data?.comms?.openSupportTickets ?? 0) > 0) {
    todos.push({
      key: 'support', tone: 'warning', icon: LifeBuoy,
      title: t('Tickets d’assistance ouverts : {count}', { count: data?.comms?.openSupportTickets ?? 0 }),
      detail: t('Demandes de l’école ou des parents à suivre.'),
      to: '/app/assistance',
    });
  }
  if (isAdmin && hasService('paiements') && (kpis?.late ?? 0) > 0) {
    todos.push({
      key: 'impayes', tone: 'danger', icon: Wallet,
      title: t('Impayés en retard à recouvrer : {amount}', { amount: formatMoney(kpis?.late, true) }),
      detail: t('Relancez les familles depuis les paiements.'),
      to: '/app/paiements',
    });
  }
  if (isAdmin && (kpis?.admissionsPending ?? 0) > 0) {
    todos.push({
      key: 'admissions', tone: 'warning', icon: ClipboardList,
      title: t('Dossiers d’admission à traiter : {count}', { count: kpis?.admissionsPending ?? 0 }),
      detail: t('Décidez ou complétez les dossiers reçus.'),
      to: '/app/inscriptions',
    });
  }
  if (!isParent && isMixed && hasService('bibliotheque') && (data?.university.library.lateLoans ?? 0) > 0) {
    todos.push({
      key: 'bibliotheque', tone: 'warning', icon: Library,
      title: t('Ouvrages non rendus : {count}', { count: data?.university.library.lateLoans ?? 0 }),
      detail: t('Prêts en retard à relancer à la bibliothèque.'),
      to: '/app/bibliotheque',
    });
  }
  if (!isParent && hasService('presences') && data?.today.attendance.total && data.today.attendance.absent > 0) {
    todos.push({
      key: 'absences', tone: 'info', icon: UserCheck,
      title: t('Absences enregistrées aujourd’hui : {count}', { count: data.today.attendance.absent }),
      detail: t('Présence : {rate}% · retards : {count}', { rate: attendanceRate, count: data.today.attendance.late }),
      to: '/app/presences',
    });
  }

  const shortcutSet = isAdmin
    ? isEarlyChildhood ? EARLY_CHILDHOOD_SHORTCUTS : isMixed ? MIXED_ADMIN_SHORTCUTS : ADMIN_SHORTCUTS
    : isTeacher ? TEACHER_SHORTCUTS : PARENT_SHORTCUTS;
  const shortcuts = [
    ...shortcutSet,
    ...(isAdmin && hasStaffPermission(user, 'finance.manage') ? [PAYROLL_SHORTCUT] : []),
  ].filter((shortcut) => routeEnabled(shortcut.to)
    && (!shortcut.permission || hasStaffPermission(user, shortcut.permission)));
  const recentActivity = (data?.recentActivity ?? []).filter((activity) => (
    (activity.kind !== 'payment' || hasService('paiements'))
    && (activity.kind !== 'course' || hasService('cours_en_ligne'))
  ));

  /* Premiers pas adaptés au type d'établissement, sans réinterpréter `kind`. */
  const setupSteps = (isEarlyChildhood
    ? [
      { key: 'group', label: 'Créer le premier groupe d’accueil', hint: 'Effectif et responsables', to: '/app/classes', done: (kpis?.classes ?? 0) > 0 },
      { key: 'team', label: 'Ajouter les éducateurs', hint: 'Accès et domaines de travail', to: '/app/enseignants', done: (kpis?.teachers ?? 0) > 0 },
      { key: 'child', label: 'Accueillir le premier enfant', hint: 'Dossier et coordonnées familiales', to: '/app/eleves?new=1', done: (kpis?.students ?? 0) > 0 },
      { key: 'fees', label: 'Définir les frais et échéances', hint: 'Factures, reçus et relances', to: '/app/paiements-avances', done: (kpis?.transactions ?? 0) > 0 },
    ]
    : isMixed
      ? [
        { key: 'class', label: 'Créer une classe scolaire', hint: 'Niveaux et effectifs', to: '/app/classes', done: (kpis?.classes ?? 0) > 0 },
        { key: 'faculty', label: 'Créer une faculté', hint: 'Organisation du campus', to: '/app/facultes', done: (data?.university.faculties ?? 0) > 0 },
        { key: 'program', label: 'Ouvrir une filière universitaire', hint: 'Programmes, crédits et frais', to: '/app/filieres', done: (data?.university.programs ?? 0) > 0 },
        { key: 'student', label: 'Inscrire un premier élève ou étudiant', hint: 'Dossier et affectation', to: '/app/eleves?new=1', done: (kpis?.students ?? 0) > 0 },
      ]
      : [
        { key: 'classe', label: 'Créer la première classe', hint: 'Niveau, effectif, salle', to: '/app/classes', done: (kpis?.classes ?? 0) > 0 },
        { key: 'equipe', label: 'Ajouter les enseignants', hint: 'Ils reçoivent un accès', to: '/app/enseignants', done: (kpis?.teachers ?? 0) > 0 },
        { key: 'eleve', label: 'Inscrire un premier élève', hint: 'Fiche, matricule, carte', to: '/app/eleves?new=1', done: (kpis?.students ?? 0) > 0 },
        { key: 'frais', label: 'Définir la grille de frais', hint: 'Échéances et encaissements', to: '/app/paiements-avances', done: (kpis?.transactions ?? 0) > 0 },
      ]).filter((step) => routeEnabled(step.to));
  const setupDone = setupSteps.filter((step) => step.done).length;
  const showSetup = isAdmin && !isLoading && !setupHidden && setupDone < setupSteps.length;

  const dismissSetup = () => {
    setSetupHidden(true);
    try { localStorage.setItem(setupKey, '1'); } catch { /* stockage indisponible */ }
  };

  return (
    <>
      <PageHeader
        title={dashboardTitle}
        subtitle={`${today.charAt(0).toUpperCase()}${today.slice(1)} · ${t(data?.term ?? 'Trimestre en cours')}`}
        actions={(
          <div className="row gap-8 wrap">
            <Button icon={RefreshCw} loading={isFetching} onClick={() => refetch()}>{t("Actualiser")}</Button>
            {isAdmin && (
              <>
                <Link to="/app/eleves?new=1" className="btn btn-secondary"><UserPlus size={15} /> {t(isEarlyChildhood ? 'Accueillir un enfant' : isMixed ? 'Nouvel élève ou étudiant' : 'Nouvel élève')}</Link>
                {hasService('paiements') && <Link to={isEarlyChildhood || isMixed ? '/app/paiements-avances?new=1' : '/app/paiements?new=1'} className="btn btn-primary"><Wallet size={15} /> {t(isEarlyChildhood ? 'Frais & cantine' : isMixed ? 'Frais scolaires & universitaires' : 'Encaisser')}</Link>}
              </>
            )}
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

      {/* Bandeau de synthèse : l'essentiel de la journée en une ligne */}
      <section className="hello-card">
        <h2>{t(greeting())}, {user?.name.split(' ')[0]} 👋</h2>
        <p>
          {isAdmin && institutionMode === 'school' && t("Voici l'état de l'école aujourd'hui : effectifs, recouvrement, vie scolaire et pédagogie.")}
          {isAdmin && isEarlyChildhood && t('Suivez l’accueil des enfants, les groupes, les présences, les repas et les échanges avec les familles.')}
          {isAdmin && isMixed && t('Pilotez vos classes scolaires et vos parcours universitaires depuis un espace commun, avec des indicateurs adaptés à chaque activité.')}
          {isTeacher && t('Vos classes, les résultats du trimestre et vos cours en ligne en un coup d’œil.')}
          {isParent && t('Suivez la scolarité de vos enfants : paiements, moyennes et communications de l’école.')}
        </p>
        <div className="hello-stats">
          <div>
            <div className="v">{isParent ? totalStudents : formatNumber(kpis?.students ?? 0)}</div>
            <div className="l">{isParent ? t('Enfants inscrits') : isEarlyChildhood ? t('Enfants accueillis') : isMixed ? t('Élèves & étudiants') : t('Élèves actifs')}</div>
          </div>
          {hasService('notes') && <div>
            <div className="v">{formatAverage(isParent ? childrenAverage : kpis?.average ?? null)}<span style={{ fontSize: 12, color: '#8dc2b8' }}>/20</span></div>
            <div className="l">{t("Moyenne générale")}</div>
          </div>}
          {isAdmin && (
            <>
              {hasService('paiements') && <div>
                <div className="v">{formatMoney(kpis?.collected30d, true)}</div>
                <div className="l">{t(isEarlyChildhood ? 'Recouvré sur 30 jours' : 'Encaissé sur 30 jours')}</div>
              </div>}
              {isEarlyChildhood ? (
                <div>
                  <div className="v">{formatNumber(kpis?.classes ?? 0)}</div>
                  <div className="l">{t('Groupes d’accueil')}</div>
                </div>
              ) : (
                <div>
                  <div className="v">{formatNumber(kpis?.admissionsPending ?? 0)}</div>
                  <div className="l">{t(isMixed ? 'Candidatures à traiter' : 'Dossiers à traiter')}</div>
                </div>
              )}
            </>
          )}
          {isTeacher && (
            <>
              <div>
                <div className="v">{formatNumber(kpis?.classes ?? 0)}</div>
                <div className="l">{t("Classes suivies")}</div>
              </div>
              <div>
                <div className="v">{formatNumber(kpis?.courses ?? 0)}</div>
                <div className="l">{t("Cours publiés")}</div>
              </div>
            </>
          )}
          {isParent && hasService('paiements') && nextDue && (
            <div>
              <div className="v">{formatDate(nextDue.dueDate)}</div>
              <div className="l">{t('Prochaine échéance · {amount}', { amount: formatMoney(nextDue.amount, true) })}</div>
            </div>
          )}
        </div>
      </section>

      {/* Agent de la plateforme : il pilote les établissements, pas une école. */}
      {user?.platformRole && (
        <Card className="card-pad" style={{ marginBottom: 16 }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="stat-icon" style={{ flex: 'none' }}><Building2 size={17} /></span>
            <div className="grow">
              <strong>{t('Vous êtes connecté en tant qu’administrateur de la plateforme')}</strong>
              <p className="small" style={{ marginTop: 4 }}>
                {t('Les indicateurs ci-dessous concernent l’établissement rattaché à votre compte. La gestion de tous les établissements, des abonnements et du support se fait depuis la console de la plateforme.')}
              </p>
            </div>
            <Link to="/plateforme" className="btn btn-secondary"><Building2 size={15} /> {t('Console')}</Link>
          </div>
        </Card>
      )}

      {!isLoading && !isParent && data && !data.school && (
        <Card className="card-pad" style={{ marginBottom: 16, borderColor: 'var(--warning, #f59e0b)' }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="empty-icon" style={{ margin: 0 }}><AlertTriangle size={18} /></span>
            <div className="grow">
              <strong>{t("Votre compte n'est rattaché à aucun établissement")}</strong>
              <p className="small" style={{ marginTop: 4 }}>
                {t('Vos données saisies sont bien enregistrées : elles sont seulement invisibles tant que le rattachement manque. Le rattachement est réparé automatiquement au prochain démarrage du serveur ; en attendant, écrivez au support depuis Paramètres.')}
              </p>
            </div>
          </div>
        </Card>
      )}

      {showSetup && (
        <section className="dash-setup">
          <div className="dash-setup-head">
            <div className="grow">
              <h2>{t(isEarlyChildhood ? 'Premiers pas en petite enfance' : isMixed ? 'Mettre en place les volets scolaire et universitaire' : 'Vos premiers pas')}</h2>
              <p>{t("Étapes de mise en route : {done}/{total} terminées.", { done: setupDone, total: setupSteps.length })}</p>
            </div>
            <div className="dash-setup-progress">
              <ProgressBar value={(setupDone / setupSteps.length) * 100} />
            </div>
            <button type="button" className="link-btn" onClick={dismissSetup}>{t('Masquer')}</button>
          </div>
          <div className="dash-setup-steps">
            {setupSteps.map((step) => (
              <Link key={step.key} to={step.to} className={`dash-setup-step${step.done ? ' done' : ''}`}>
                {step.done ? <CheckCircle2 size={17} /> : <Circle size={17} />}
                <span className="grow">
                  <strong>{t(step.label)}</strong>
                  <span>{t(step.hint)}</span>
                </span>
                <ArrowRight size={15} />
              </Link>
            ))}
          </div>
        </section>
      )}

      {/* Indicateurs clés */}
      <div className="grid grid-4 mt-16">
        {isAdmin && (
          <>
            <StatCard
              label={t(isEarlyChildhood ? 'Enfants accueillis' : isMixed ? 'Élèves & étudiants actifs' : 'Élèves actifs')} icon={Users} loading={isLoading}
              value={formatNumber(kpis?.students)}
              foot={<><span className="trend up"><ArrowUpRight size={13} /></span><span>{t(isEarlyChildhood ? 'Nouveaux enfants ce mois-ci : {count}' : 'Nouveaux élèves ce mois-ci : {count}', { count: kpis?.newStudents ?? 0 })}</span></>}
            />
            {hasService('paiements') && <>
              <StatCard
                label={t("Encaissé (30 jours)")} icon={Wallet} tone="amber" loading={isLoading}
                value={formatMoney(kpis?.collected30d, true)}
                foot={kpis?.growth !== null && kpis?.growth !== undefined ? (
                  <>
                    <span className={kpis.growth >= 0 ? 'trend up' : 'trend down'}>
                      {kpis.growth >= 0 ? <TrendingUp size={13} /> : <TrendingDown size={13} />}
                      {kpis.growth >= 0 ? '+' : ''}{kpis.growth}%
                    </span>
                    <span>{t('vs 30 jours précédents')}</span>
                  </>
                ) : <span>{t("Sur la période")}</span>}
              />
              <StatCard
                label={t(isEarlyChildhood ? 'Frais & repas à recouvrer' : isMixed ? 'Soldes scolaires & académiques' : 'Reste à recouvrer')} icon={CalendarClock} tone="danger" loading={isLoading}
                value={formatMoney((kpis?.pending ?? 0) + (kpis?.late ?? 0), true)}
                foot={<><span className="trend down">{formatMoney(kpis?.late, true)}</span><span>{t('En retard')}</span></>}
              />
            </>}
            {!isEarlyChildhood && hasService('notes') && <StatCard
              label={t("Moyenne générale")} icon={Award} tone="violet" loading={isLoading}
              value={`${formatAverage(kpis?.average)}/20`}
              foot={<><Badge tone={appreciationOf(kpis?.average ?? null).tone}>{t(appreciationOf(kpis?.average ?? null).label)}</Badge></>}
            />}
          </>
        )}
        {isTeacher && (
          <>
            <StatCard label={t("Élèves suivis")} icon={Users} loading={isLoading} value={formatNumber(kpis?.students)} foot={<span>{t("Sur l'ensemble des classes")}</span>} />
            <StatCard label={t("Classes")} icon={School} tone="info" loading={isLoading} value={formatNumber(kpis?.classes)} foot={<span>{t('Enseignants actifs : {count}', { count: kpis?.teachers ?? 0 })}</span>} />
            <StatCard label={t("Cours publiés")} icon={BookOpen} tone="amber" loading={isLoading} value={formatNumber(kpis?.courses)} foot={<span>{t("Plateforme en ligne")}</span>} />
            <StatCard label={t("Moyenne générale")} icon={Award} tone="violet" loading={isLoading} value={`${formatAverage(kpis?.average)}/20`} foot={<Badge tone={appreciationOf(kpis?.average ?? null).tone}>{t(appreciationOf(kpis?.average ?? null).label)}</Badge>} />
          </>
        )}
        {isParent && (
          <>
            <StatCard label={t("Mes enfants")} icon={Users} loading={isLoading} value={formatNumber(totalStudents)} foot={<span>{t("Inscrits cette année")}</span>} />
            {hasService('notes') && <StatCard label={t("Moyenne")} icon={Award} tone="violet" loading={isLoading} value={`${formatAverage(childrenAverage)}/20`} foot={<Badge tone={appreciationOf(childrenAverage).tone}>{t(appreciationOf(childrenAverage).label)}</Badge>} />}
            {hasService('paiements') && <>
              <StatCard label={t("Solde restant")} icon={Wallet} tone="danger" loading={isLoading} value={formatMoney((kpis?.pending ?? 0) + (kpis?.late ?? 0), true)} foot={<span>{t("Échéances à venir")}</span>} />
              <StatCard label={t("Prochaine échéance")} icon={CalendarClock} tone="amber" loading={isLoading} value={nextDue ? formatDate(nextDue.dueDate) : t('Aucune')} foot={<span>{nextDue ? formatMoney(nextDue.amount) : t('Tout est réglé')}</span>} />
            </>}
          </>
        )}
      </div>

      {/* À traiter : une seule liste, ordonnée par urgence */}
      {todos.length > 0 && (
        <Card className="mt-16">
          <div className="card-head">
            <div>
              <h3>{t("À traiter aujourd'hui")}</h3>
              <p className="card-sub">{t('Les points qui demandent une décision de votre part')}</p>
            </div>
            <Badge tone="warning">{todos.length}</Badge>
          </div>
          <div className="card-body stack gap-8">
            {todos.map((todo) => (
              <Link key={todo.key} to={todo.to} className={`dash-todo ${todo.tone}`}>
                <span className="dash-todo-icon"><todo.icon size={15} /></span>
                <span className="grow">
                  <strong>{todo.title}</strong>
                  <span className="tiny muted">{todo.detail}</span>
                </span>
                <ArrowRight size={14} />
              </Link>
            ))}
          </div>
        </Card>
      )}

      {/* Enfants (parents) */}
      {isParent && (
        <div className="mt-16">
          <Card>
            <div className="card-head">
              <div>
                <h3>{t("Mes enfants")}</h3>
                <p className="card-sub">{t("Situation scolaire et financière")}</p>
              </div>
              <Link to="/app/mes-enfants" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Voir les fiches")}</Link>
            </div>
            <div className="card-body stack gap-12">
              {children.isLoading && <TableSkeleton rows={2} cols={3} />}
              {!children.isLoading && (children.data?.items ?? []).map((child) => {
                const annualFee = (child.tuitionFee ?? 0) + 25000;
                const progress = hasService('paiements') && annualFee ? Math.min(100, Math.round((child.paidTotal / annualFee) * 100)) : 0;
                return (
                  <div key={child.id} className="row gap-12" style={{ padding: '10px 0', borderBottom: '1px solid #eef2f0' }}>
                    <Avatar name={`${child.firstName} ${child.lastName}`} color={child.gender === 'F' ? '#7c3aed' : '#0f766e'} />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="strong">{child.firstName} {child.lastName}</div>
                      <div className="tiny muted">{t(child.className ?? 'Non affecté')} · {child.matricule}</div>
                      {hasService('paiements') && <div className="progress mt-8" style={{ maxWidth: 260 }}><span style={{ width: `${progress}%` }} /></div>}
                    </div>
                    <div className="right">
                      {hasService('notes') && <div className="strong">{child.average !== null && child.average !== undefined ? `${formatAverage(child.average)}/20` : '—'}</div>}
                      {hasService('paiements') && <div className="tiny muted">{t('{rate}% des frais réglés', { rate: progress })}</div>}
                    </div>
                  </div>
                );
              })}
              {!children.isLoading && !(children.data?.items ?? []).length && (
                <EmptyState icon={Users} title={t("Aucun enfant rattaché")} description={t("Contactez le secrétariat pour associer votre compte à la fiche de votre enfant.")} />
              )}
            </div>
          </Card>
        </div>
      )}

      {!isParent && isAdmin && hasService('paiements') && <OnlineWalletCard />}

      {!isParent && (hasService('communication') || hasService('notes')) && (
        <div className="dash-cols mt-16">
          {hasService('communication') && <MessagesCard />}
          {hasService('notes') && <PublicationsCard />}
        </div>
      )}

      {/* Finances : recettes et canaux d'encaissement */}
      {!isParent && isAdmin && hasService('paiements') && (
        <div className="dash-cols mt-16">
          <Card>
            <div className="card-head">
              <div>
                <h3>{t("Encaissements")}</h3>
                <p className="card-sub">{t('6 derniers mois · {amount} au total', { amount: formatMoney(kpis?.collected, true) })}</p>
              </div>
              <Badge tone="success" dot>{t('À jour')}</Badge>
            </div>
            <div className="card-body">
              {isLoading ? <div className="skeleton" style={{ height: 240 }} /> : <RevenueChart data={data?.revenueSeries ?? []} />}
            </div>
          </Card>
          <Card>
            <div className="card-head">
              <div>
                <h3>{t("Moyens de paiement")}</h3>
                <p className="card-sub">{t('Opérations enregistrées : {count}', { count: formatNumber(kpis?.transactions ?? 0) })}</p>
              </div>
            </div>
            <div className="card-body">
              {isLoading ? (
                <div className="skeleton" style={{ height: 200 }} />
              ) : data?.paymentMethods?.length ? (
                <MethodDonut data={data.paymentMethods} />
              ) : (
                <EmptyState icon={Wallet} title={t("Aucun encaissement")} description={t("Les répartitions apparaîtront dès le premier paiement.")} />
              )}
            </div>
          </Card>
        </div>
      )}

      {/* Suivi opérationnel : activité, échéances, annonces */}
      <div className="dash-cols mt-16">
        <Card>
          <div className="card-head">
            <div>
              <h3>{t("Activité récente")}</h3>
              <p className="card-sub">{t("Dernières écritures dans la plateforme")}</p>
            </div>
            {routeEnabled(isAdmin ? '/app/inscriptions' : '/app/resultats') && <Link to={isAdmin ? '/app/inscriptions' : '/app/resultats'} className="small strong" style={{ color: 'var(--primary-700)' }}>
              {t("Tout voir")} <ArrowRight size={13} style={{ verticalAlign: -2 }} />
            </Link>}
          </div>
          <div className="card-body" style={{ paddingTop: 8 }}>
            {isLoading && <TableSkeleton rows={5} cols={3} />}
            {!isLoading && recentActivity.map((activity) => {
              const config = ACTIVITY_ICON[activity.kind] ?? ACTIVITY_ICON.payment;
              const Icon = config.icon;
              const paymentType = activity.detail_type === 'Scolarité' ? t('Frais de scolarité')
                : activity.detail_type === 'Inscription' ? t('Frais d’inscription')
                  : activity.detail_type ? t(activity.detail_type) : '';
              const activityDetail = activity.kind === 'payment' && activity.amount !== null && activity.amount !== undefined
                ? t('Paiement de {amount} — {type}', { amount: formatMoney(activity.amount), type: paymentType })
                : activity.kind === 'admission' && activity.detail_level
                  ? t('Demande d’inscription en {level}', { level: t(activity.detail_level) })
                  : activity.kind === 'student'
                    ? t('Nouvelle inscription élève')
                    : activity.kind === 'course'
                      ? t(activity.status === 'publie' ? 'Cours publié' : 'Cours en brouillon')
                      : t(activity.detail);
              return (
                <div className="list-row" key={`${activity.kind}-${activity.id}`}>
                  <span className={`activity-dot stat-icon ${config.className}`} style={{ width: 32, height: 32, borderRadius: 9 }}>
                    <Icon size={15} />
                  </span>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="strong truncate" style={{ fontSize: 13 }}>{activity.subject}</div>
                    <div className="tiny muted truncate">{activityDetail}</div>
                  </div>
                  <div className="right">
                    <div className="tiny muted nowrap">{relativeTime(activity.occurred_at)}</div>
                    {activity.kind === 'payment' && (
                      <Badge tone={PAYMENT_STATUS[activity.status]?.tone ?? 'neutral'}>
                        {t(PAYMENT_STATUS[activity.status]?.label ?? activity.status)}
                      </Badge>
                    )}
                    {activity.kind === 'admission' && (
                      <Badge tone={ADMISSION_STATUS[activity.status]?.tone ?? 'neutral'}>
                        {t(ADMISSION_STATUS[activity.status]?.short ?? activity.status)}
                      </Badge>
                    )}
                  </div>
                </div>
              );
            })}
            {!isLoading && !recentActivity.length && (
              <EmptyState icon={FileText} title={t("Aucune activité")} description={t("Les inscriptions, paiements et publications apparaîtront ici.")} />
            )}
          </div>
        </Card>

        <div className="stack gap-16">
          {hasService('paiements') && <Card>
            <div className="card-head">
              <div>
                <h3>{t("Échéances à venir")}</h3>
                <p className="card-sub">{isParent ? t('Vos prochains règlements') : t('Les prochains encaissements attendus')}</p>
              </div>
              <Link to="/app/paiements" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Paiements")}</Link>
            </div>
            <div className="card-body" style={{ paddingTop: 10 }}>
              {isLoading && <TableSkeleton rows={4} cols={3} />}
              {!isLoading && (data?.upcomingDues ?? []).slice(0, 4).map((due) => {
                const days = daysUntil(due.dueDate);
                const late = due.status === 'retard' || (days !== null && days < 0);
                return (
                  <div className="due-row" key={due.id}>
                    <Avatar name={due.studentName} size="sm" color={late ? '#bf3527' : '#0f766e'} />
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="strong truncate" style={{ fontSize: 12.5 }}>{due.studentName}</div>
                      <div className="tiny muted">{due.className ?? '—'} · {formatDate(due.dueDate)}</div>
                    </div>
                    <div className="right">
                      <div className="strong nowrap" style={{ fontSize: 12.5 }}>{formatMoney(due.amount, true)}</div>
                      <Badge tone={late ? 'danger' : 'warning'}>{late ? t('En retard') : days === null ? t('À venir') : t('dans {days} j', { days })}</Badge>
                    </div>
                  </div>
                );
              })}
              {!isLoading && !(data?.upcomingDues ?? []).length && (
                <EmptyState icon={CalendarClock} title={t("Aucune échéance")} description={t("Tous les paiements sont réglés.")} />
              )}
            </div>
          </Card>}

          {hasService('communication') && <Card>
            <div className="card-head">
              <div>
                <h3>{t("Annonces")}</h3>
                <p className="card-sub">{t("Dernières communications publiées")}</p>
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
                    {AUDIENCE[announcement.audience]?.label ? t(AUDIENCE[announcement.audience].label) : ''} · {relativeTime(announcement.publishedAt)}
                  </div>
                </div>
              ))}
              {!isLoading && !(data?.announcements ?? []).length && (
                <EmptyState icon={Megaphone} title={t("Aucune annonce")} description={t("Les communications publiées apparaîtront ici.")} />
              )}
            </div>
          </Card>}
        </div>
      </div>

      {/* Vie scolaire et campus : présences, séances, université, classes */}
      {!isParent && isMixed && data && (
        <>
          {(hasService('presences') || hasService('emploi_du_temps') || hasService('universite') || hasService('bibliotheque')) && <div className="dash-facts mt-16">
            {hasService('presences') && <div className="dash-fact">
              <span className="dash-fact-icon"><UserCheck size={15} /></span>
              <div>
                <div className="dash-fact-value">{data.today.attendance.total ? `${attendanceRate} %` : '—'}</div>
                <div className="dash-fact-label">{t("Présence du jour")}</div>
              </div>
            </div>}
            {hasService('emploi_du_temps') && <div className="dash-fact">
              <span className="dash-fact-icon"><Clock size={15} /></span>
              <div>
                <div className="dash-fact-value">{data.today.schedule.length}</div>
                <div className="dash-fact-label">{t('Séances programmées')}</div>
              </div>
            </div>}
            {hasService('universite') && <div className="dash-fact">
              <span className="dash-fact-icon"><GraduationCap size={15} /></span>
              <div>
                <div className="dash-fact-value">{formatNumber(data.university.students)}</div>
                <div className="dash-fact-label">{t('Étudiants : {count} · filières : {programs}', { count: data.university.students, programs: data.university.programs })}</div>
              </div>
            </div>}
            {hasService('bibliotheque') && <div className="dash-fact">
              <span className="dash-fact-icon"><Library size={15} /></span>
              <div>
                <div className="dash-fact-value">{formatNumber(data.university.library.activeLoans)}</div>
                <div className="dash-fact-label">{t('Prêts en cours : {count} · en retard : {late}', { count: data.university.library.activeLoans, late: data.university.library.lateLoans })}</div>
              </div>
            </div>}
          </div>}

          <div className="dash-cols mt-16">
            {hasService('emploi_du_temps') && <Card>
              <div className="card-head">
                <div>
                  <h3>{t('Séances de {day}', { day: todayWeekday })}</h3>
                  <p className="card-sub">{t("Emploi du temps du jour")}</p>
                </div>
                <Link to="/app/emploi-du-temps" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Planning")}</Link>
              </div>
              <div className="card-body">
                {data.today.schedule.length === 0 && (
                  <EmptyState icon={CalendarClock} title={t("Aucune séance aujourd'hui")} description={t('Le planning reprend au prochain jour ouvré.')} />
                )}
                {data.today.schedule.map((session) => (
                  <div key={session.id} className="list-row">
                    <span className="tag" style={{ minWidth: 82, justifyContent: 'center' }}>
                      <Clock size={11} /> {session.startTime}
                    </span>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="cell-main truncate">{session.title}</div>
                      <div className="cell-sub">
                        {session.className ?? session.programName ?? '—'}
                        {session.room ? ` · ${session.room}` : ''}
                        {session.teacherName ? ` · ${session.teacherName}` : ''}
                      </div>
                    </div>
                    <Badge tone="neutral">{t(session.kind)}</Badge>
                  </div>
                ))}
              </div>
            </Card>}

            {(hasService('presences') || hasService('universite') || hasService('bibliotheque')) && <Card>
              <div className="card-head">
                <div>
                  <h3>{t(hasService('presences') ? 'Vie scolaire' : hasService('universite') ? 'Université' : 'Bibliothèque')}</h3>
                  {hasService('presences') && <p className="card-sub">{t("Assiduité et suivi de la journée")}</p>}
                </div>
                {hasService('presences') && <Link to="/app/presences" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Pointer")}</Link>}
              </div>
              <div className="card-body stack gap-12">
                {hasService('presences') && <>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <span className="small muted">{t("Taux de présence du jour")}</span>
                    <span className="strong">{data.today.attendance.total ? `${attendanceRate}%` : '—'}</span>
                  </div>
                  <ProgressBar value={attendanceRate} tone="primary" />
                  <div className="row gap-16 small muted">
                    <span>{t('Présents : {count}', { count: data.today.attendance.present })}</span>
                    <span>{t('Retards : {count}', { count: data.today.attendance.late })}</span>
                    <span>{t('Absents : {count}', { count: data.today.attendance.absent })}</span>
                  </div>
                </>}
                {hasService('universite') && <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">{t("Unités d'enseignement")}</span>
                  <span className="strong">{formatNumber(data.university.courseUnits)}</span>
                </div>}
                {hasService('bibliotheque') && <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">{t("Ouvrages disponibles")}</span>
                  <span className="strong">{formatNumber(data.university.library.available)} / {formatNumber(data.university.library.copies)}</span>
                </div>}
                {(hasService('universite') || hasService('bibliotheque')) && <div className="row gap-8 wrap pt-4">
                  {hasService('universite') && <>
                    <Link to="/app/facultes"><Button size="sm" variant="secondary" icon={Building2}>{t("Facultés")}</Button></Link>
                    <Link to="/app/unites"><Button size="sm" variant="secondary" icon={Layers}>{t('Unités')}</Button></Link>
                  </>}
                  {isAdmin && hasService('bibliotheque') && <Link to="/app/bibliotheque"><Button size="sm" variant="secondary" icon={Library}>{t("Bibliothèque")}</Button></Link>}
                </div>}
              </div>
            </Card>}
          </div>
        </>
      )}

      {/* Effectifs : répartition et classes les plus chargées */}
      {!isParent && (isSchoolProfile || isMixed) && hasService('analytique') && (
        <div className="dash-cols mt-16">
          <Card>
            <div className="card-head">
              <div>
                <h3>{t(isEarlyChildhood ? "Répartition par groupe d'accueil" : isMixed ? 'Répartition des classes et cohortes' : 'Répartition par niveau')}</h3>
                <p className="card-sub">{t(isEarlyChildhood ? 'Enfants accueillis par groupe' : isMixed ? 'Élèves et étudiants actifs' : 'Élèves actifs par classe')}</p>
              </div>
              <Link to="/app/classes" className="small strong" style={{ color: 'var(--primary-700)' }}>{t(isEarlyChildhood ? 'Groupes' : 'Classes')}</Link>
            </div>
            <div className="card-body">
              {isLoading ? <div className="skeleton" style={{ height: 210 }} /> : <LevelBars data={data?.studentsByLevel ?? []} />}
            </div>
          </Card>
          <Card>
            <div className="card-head">
              <div>
                <h3>{t(isEarlyChildhood ? "Groupes d'accueil les plus fréquentés" : isMixed ? 'Cohortes les plus chargées' : 'Classes les plus remplies')}</h3>
                <p className="card-sub">{t(hasService('paiements')
                  ? isEarlyChildhood ? 'Enfants accueillis et frais encaissés' : 'Effectif et encaissements par classe'
                  : isEarlyChildhood ? 'Enfants accueillis par groupe' : isMixed ? 'Élèves et étudiants actifs' : 'Élèves actifs par classe')}</p>
              </div>
              <Link to="/app/classes" className="small strong" style={{ color: 'var(--primary-700)' }}>{t(isEarlyChildhood ? 'Gérer les groupes' : 'Gérer')}</Link>
            </div>
            <div className="card-body">
              {isLoading && <TableSkeleton rows={4} cols={3} />}
              {(data?.topClasses ?? []).map((cls) => (
                <div className="list-row" key={cls.id}>
                  <span className="stat-icon" style={{ width: 32, height: 32, borderRadius: 9 }}>
                    <GraduationCap size={15} />
                  </span>
                  <div className="grow">
                    <div className="strong" style={{ fontSize: 13 }}>{cls.name}</div>
                    <div className="tiny muted">
                      {t(cls.level)}{hasService('paiements') ? ` · ${t('Encaissés : {amount}', { amount: formatMoney(cls.collected, true) })}` : ''}
                    </div>
                  </div>
                  <div className="row gap-8" style={{ minWidth: 120 }}>
                    <div className="progress grow"><span style={{ width: `${Math.min(100, (cls.studentCount / 35) * 100)}%` }} /></div>
                    <span className="tiny muted nowrap">{t(isEarlyChildhood ? 'Enfants : {count}' : isMixed ? 'Élèves & étudiants : {count}' : 'Élèves : {count}', { count: cls.studentCount })}</span>
                  </div>
                </div>
              ))}
              {!isLoading && !(data?.topClasses ?? []).length && (
                <EmptyState icon={School} title={t("Aucune classe")} description={t("Créez vos classes pour suivre leurs effectifs.")} />
              )}
            </div>
          </Card>
        </div>
      )}

      <div className="tiny muted mt-16">
        {t('Connecté en tant que {role}', { role: t(ROLE_LABEL[role] ?? 'Direction') })} · {user?.email}
      </div>
    </>
  );
}

export default AdminDashboard;

/**
 * Carte « Encaissements en ligne » du tableau de bord.
 *
 * Visible seulement pour la direction, quand le module financier est ouvert :
 * solde retirable, retraits en cours et raccourci vers la demande de retrait.
 * En cas de module fermé ou d'erreur, la carte disparaît silencieusement plutôt
 * que d'afficher un bloc vide.
 */
function OnlineWalletCard() {
  const language = useLanguage();
  const t = (value: string, values?: Readonly<Record<string, string | number>>) => translate(language, value, values);
  const wallet = useQuery({
    queryKey: ['finance', 'wallet', 'dashboard'],
    queryFn: () => get<{
      wallet: { availableMinor: number; creditsMinor: number; currency: string; withdrawals: { status: string }[] };
      onlineCollection: boolean; decimals: number;
    }>('/finance/wallet'),
    retry: false,
    staleTime: 60_000,
  });

  if (wallet.isError || !wallet.data) return null;
  const data = wallet.data.wallet;
  const pending = data.withdrawals.filter((item) => ['demandee', 'validee'].includes(item.status)).length;

  return (
    <Card className="mt-16">
      <div className="card-head">
        <div>
          <h3>{t("Encaissements en ligne")}</h3>
          <p className="card-sub">
            {wallet.data.onlineCollection
              ? t('Frais d’inscription et factures réglés en ligne par les familles')
              : t('Activez l’encaissement en ligne pour recevoir les paiements des familles')}
          </p>
        </div>
        <Badge tone={wallet.data.onlineCollection ? 'success' : 'warning'} dot>
          {t(wallet.data.onlineCollection ? 'Ouvert' : 'Désactivé')}
        </Badge>
      </div>
      <div className="card-body">
        <div className="grid grid-3">
          <StatCard label={t('Solde retirable estimé')} icon={Wallet} value={`${formatNumber(data.availableMinor / 10 ** wallet.data.decimals)} ${data.currency}`} />
          <StatCard label={t("Encaissé en ligne")} icon={ArrowUpRight} tone="info" value={`${formatNumber(data.creditsMinor / 10 ** wallet.data.decimals)} ${data.currency}`} />
          <StatCard label={t("Retraits en cours")} icon={RefreshCw} tone="amber" value={formatNumber(pending)} foot={<span>{t("En attente de validation")}</span>} />
        </div>
        <div className="row gap-8 mt-16 dashboard-wallet-actions">
          <Link to="/app/paiements-avances?onglet=encaissements">
            <Button variant="primary" icon={ArrowRight}>{t("Gérer les encaissements et retraits")}</Button>
          </Link>
          <Link to="/app/inscriptions">
            <Button variant="secondary" icon={ClipboardList}>{t("Voir les inscriptions")}</Button>
          </Link>
        </div>
      </div>
    </Card>
  );
}
