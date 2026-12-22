import { useLanguage, translate } from '../../lib/language';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowRight, Award, BarChart3, Bell, BookOpen, Building2, CalendarDays, ClipboardList, CreditCard,
  GraduationCap, HeartPulse, Home, Info, Library, Megaphone, RefreshCw, School, UserCheck, Users,
  UtensilsCrossed, Wallet, AlertTriangle, UsersRound,
} from 'lucide-react';
import { get } from '../../lib/api';
import type { StaffDashboardData } from '../../lib/types';
import { useAuth } from '../../lib/auth';
import { hasStaffPermission } from '../../lib/staff-permissions';
import { formatMoney, relativeTime } from '../../lib/format';
import { Avatar, Badge, Button, Card, EmptyState, PageHeader, ProgressBar, StatCard } from '../../components/ui';
import { MessagesCard } from '../../components/school-comms';
import {
  institutionDashboardMode, institutionNavigationLabel, institutionRouteVisible,
} from '../../lib/institution-types';

/**
 * Tableau de bord du personnel (censeur, surveillant, secrétaire, comptable,
 * bibliothécaire, cantinier, infirmier…).
 *
 * L'écran suit exactement les domaines ouverts par le rôle choisi par la
 * direction : un bibliothécaire voit les prêts, un caissier la caisse du jour,
 * un surveillant les présences. Rien d'autre n'est affiché — et le serveur ne
 * transmet que ces blocs-là.
 */

type ModuleCard = { module: string; to: string; label: string; hint: string; icon: typeof Users; permission?: string };

const MODULES: ModuleCard[] = [
  { module: 'students', to: '/app/eleves', label: 'Élèves', hint: 'Fiches, contacts, dossiers', icon: Users },
  { module: 'admissions', to: '/app/inscriptions', label: 'Inscriptions', hint: 'Demandes à traiter', icon: ClipboardList },
  { module: 'classes', to: '/app/classes', label: 'Classes', hint: 'Effectifs et niveaux', icon: School },
  { module: 'attendance', to: '/app/presences', label: 'Présences', hint: 'Appel et absences', icon: UserCheck },
  { module: 'attendance', to: '/app/presences-equipe', label: 'Présences du personnel', hint: 'Pointage QR/NFC autorisé', icon: UserCheck, permission: 'attendance.manage' },
  { module: 'grades', to: '/app/resultats', label: 'Notes & résultats', hint: 'Saisie et bulletins', icon: Award },
  { module: 'timetable', to: '/app/emploi-du-temps', label: 'Emploi du temps', hint: 'Séances et salles', icon: CalendarDays },
  { module: 'cards', to: '/app/cartes', label: 'Cartes scolaires', hint: 'QR, code-barres, NFC', icon: CreditCard },
  { module: 'library', to: '/app/bibliotheque', label: 'Bibliothèque', hint: 'Prêts et retours', icon: Library },
  { module: 'canteen', to: '/app/cantine', label: 'Cantine', hint: 'Abonnés et repas servis', icon: UtensilsCrossed },
  { module: 'payments', to: '/app/paiements', label: 'Paiements', hint: 'Caisse et reçus', icon: Wallet },
  { module: 'finance', to: '/app/paiements-avances', label: 'Finance', hint: 'Échéanciers et soldes', icon: Wallet, permission: 'finance.manage' },
  { module: 'finance', to: '/app/paiements-avances?onglet=paie', label: 'Paie du personnel', hint: 'Lots et paiements de l’équipe', icon: UsersRound, permission: 'finance.manage' },
  { module: 'courses', to: '/app/cours', label: 'Cours en ligne', hint: 'Contenus publiés', icon: BookOpen },
  { module: 'residences', to: '/app/residences', label: 'Résidences', hint: 'Internat et chambres', icon: Home },
  { module: 'teachers', to: '/app/enseignants', label: 'Enseignants', hint: 'Équipe pédagogique', icon: GraduationCap },
  { module: 'analytics', to: '/app/rapports', label: 'Rapports', hint: 'Analyses et tendances', icon: BarChart3 },
  { module: 'announcements', to: '/app/annonces', label: 'Annonces', hint: 'Communication', icon: Megaphone },
  { module: 'university', to: '/app/facultes', label: 'Université', hint: 'Facultés et filières', icon: Building2 },
];

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Bonjour';
  if (hour < 18) return 'Bon après-midi';
  return 'Bonsoir';
}

export function StaffDashboard() {
  const language = useLanguage();
  const t = (value: string, values?: Readonly<Record<string, string | number>>) => translate(language, value, values);
  const { user } = useAuth();
  const institutionMode = institutionDashboardMode(user?.tenant?.institutionType, user?.tenant?.kind);
  const institutionName = institutionMode === 'early_childhood' ? 'Petite enfance'
    : institutionMode === 'school' ? 'École'
      : institutionMode === 'university' ? 'Université'
        : institutionMode === 'institute' ? 'Institut'
          : institutionMode === 'training' ? 'Centre de formation' : 'Groupe mixte';
  const dashboardTitle = institutionMode === 'school' ? t('Tableau de bord')
    : t('Tableau de bord — {type}', { type: t(institutionName) });
  const learnerLabel = institutionMode === 'early_childhood' ? 'Enfants actifs'
    : institutionMode === 'university' || institutionMode === 'institute' ? 'Étudiants actifs'
      : institutionMode === 'training' ? 'Apprenants actifs' : institutionMode === 'mixed' ? 'Élèves & étudiants actifs' : 'Élèves actifs';
  const { data, isLoading, isFetching, refetch, isError } = useQuery({
    queryKey: ['dashboard', 'staff'],
    queryFn: () => get<StaffDashboardData>('/dashboard'),
  });

  // Les domaines effectifs incluent déjà le croisement rôle × services actifs
  // calculé par l’API. Ne pas afficher le périmètre brut de la session pendant
  // le chargement : un service coupé ne doit pas clignoter dans le tableau de bord.
  const modules = data?.staffModules ?? [];
  const all = modules.includes('*');
  const available = MODULES.filter((entry) => (all || modules.includes(entry.module))
    && (!entry.permission || hasStaffPermission(user, entry.permission))
    && institutionRouteVisible(institutionMode, entry.to));
  const extra = modules.filter((code) => code !== '*' && !MODULES.some((entry) => entry.module === code));
  const canViewStudents = all || modules.includes('students');
  const canViewAttendance = all || modules.includes('attendance');
  const canViewAnnouncements = all || modules.includes('announcements');

  const roleLabel = t(data?.staffRoleLabel ?? user?.staffRoleLabel ?? 'Personnel');
  const attendanceRate = canViewAttendance && data?.kpis.attendanceToday
    ? Math.round(((data.kpis.presentToday ?? 0) / data.kpis.attendanceToday) * 100)
    : null;

  return (
    <>
      <PageHeader
        title={dashboardTitle}
        subtitle={`${roleLabel}${data?.school ? ` · ${data.school.name}` : ''}`}
        actions={<Button icon={RefreshCw} loading={isFetching} onClick={() => refetch()}>{t("Actualiser")}</Button>}
      />

      {!isLoading && !isError && (
        <Card className="dash-launchpad">
          <div className="card-head">
            <div>
              <h3>{t("Mes domaines de travail")}</h3>
              <p className="card-sub">{t('Les écrans que votre rôle {role} vous ouvre', { role: roleLabel })}</p>
            </div>
            <Badge tone="neutral" dot>{t('Domaines ouverts : {count}', { count: available.length })}</Badge>
          </div>
          <div className="card-body">
            {!available.length && (
              <EmptyState
                icon={Info}
                title={t("Aucun domaine ouvert")}
                description={t('Demandez à la direction d’ajuster votre rôle depuis Équipe & accès : chaque rôle ouvre un ensemble précis d’écrans.')}
              />
            )}
            <div className="dash-shortcuts">
              {available.map((entry) => (
                <Link key={entry.to} to={entry.to} className="dash-shortcut">
                  <span className="dash-shortcut-icon"><entry.icon size={16} /></span>
                  <span className="grow">
                    <strong>{t(institutionNavigationLabel(institutionMode, entry.label))}</strong>
                    <span className="tiny muted">{t(entry.hint)}</span>
                  </span>
                  <ArrowRight size={14} className="dash-shortcut-arrow" />
                </Link>
              ))}
            </div>
            {extra.length > 0 && (
              <p className="tiny muted mt-16">
                {t('Autres droits accordés : {rights}.', { rights: extra.join(', ') })}
              </p>
            )}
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

      <section className="hello-card">
        <h2>{t(greeting())}, {user?.name.split(' ')[0]} 👋</h2>
        <p>
          {available.length
            ? t('Domaines accessibles ({count}) : {domains}.', {
              count: available.length,
              domains: `${available.slice(0, 3).map((entry) => t(institutionNavigationLabel(institutionMode, entry.label)).toLowerCase()).join(', ')}${available.length > 3 ? '…' : ''}`,
            })
            : t('Votre espace {role} : aucun domaine n’est encore accessible. Contactez la direction pour élargir vos accès depuis Équipe & accès.', { role: roleLabel })}
        </p>
        <div className="hello-stats">
          {canViewStudents && (
            <div>
              <div className="v">{data?.kpis.activeStudents ?? 0}</div>
              <div className="l">{t(learnerLabel)}</div>
            </div>
          )}
          {canViewAttendance && (
            <div>
              <div className="v">{attendanceRate === null ? '—' : `${attendanceRate} %`}</div>
              <div className="l">{t("Présence du jour")}</div>
            </div>
          )}
          {data?.library && (
            <div>
              <div className="v">{data.library.activeLoans}</div>
              <div className="l">{t('Prêts en cours : {active} · en retard : {late}', { active: data.library.activeLoans, late: data.library.lateLoans })}</div>
            </div>
          )}
          {data?.canteen && (
            <div>
              <div className="v">{data.canteen.servedToday}</div>
              <div className="l">{t("Repas servis aujourd’hui")}</div>
            </div>
          )}
          {data?.cash && (
            <div>
              <div className="v">{formatMoney(data.cash.collectedToday, true)}</div>
              <div className="l">{t("Encaissé aujourd’hui")}</div>
            </div>
          )}
        </div>
      </section>

      <div className="grid grid-4 mt-16">
        {canViewStudents && (
          <StatCard
            label={t(learnerLabel)} icon={Users} loading={isLoading}
            value={String(data?.kpis.activeStudents ?? 0)}
            foot={<span>{t('Inscrits au total : {count}', { count: data?.kpis.students ?? 0 })}</span>}
          />
        )}
        {canViewAttendance && (
          <StatCard
            label={t("Présents aujourd’hui")} icon={UserCheck} tone="info" loading={isLoading}
            value={`${data?.kpis.presentToday ?? 0}`}
            foot={<span>{t('Présence enregistrée : {present} sur {total} pointages', { present: data?.kpis.presentToday ?? 0, total: data?.kpis.attendanceToday ?? 0 })}</span>}
          />
        )}
        {data?.library ? (
          <StatCard
            label={t("Prêts en cours")} icon={Library} tone="violet" loading={isLoading}
            value={String(data.library.activeLoans)}
            foot={<span>{t('En retard : {count} · {available} ouvrages disponibles', { count: data.library.lateLoans, available: data.library.available })}</span>}
          />
        ) : (
          <StatCard
            label={t("Domaines ouverts")} icon={ClipboardList} tone="violet" loading={isLoading}
            value={String(available.length)}
            foot={<span>{t('selon votre rôle')}</span>}
          />
        )}
        {data?.cash ? (
          <StatCard
            label={t("Caisse du jour")} icon={Wallet} tone="amber" loading={isLoading}
            value={formatMoney(data.cash.collectedToday, true)}
            foot={<span>{t('En retard à recouvrer : {amount}', { amount: formatMoney(data.cash.late, true) })}</span>}
          />
        ) : data?.canteen ? (
          <StatCard
            label={t("Repas servis")} icon={UtensilsCrossed} tone="amber" loading={isLoading}
            value={String(data.canteen.servedToday)}
            foot={<span>{t('Abonnés actifs : {count}', { count: data.canteen.subscribers })}</span>}
          />
        ) : canViewAttendance ? (
          <StatCard
            label={t("Présence du jour")} icon={UserCheck} tone="amber" loading={isLoading}
            value={attendanceRate === null ? '—' : `${attendanceRate} %`}
            foot={<span>{t('Présents : {count}', { count: data?.kpis.presentToday ?? 0 })}</span>}
          />
        ) : null}
      </div>

      {canViewAnnouncements && (
        <div className="mt-16">
          <MessagesCard compact />
        </div>
      )}

      <div className="dash-cols mt-16">
        <Card>
          <div className="card-head">
            <div>
              <h3>{t(institutionMode === 'early_childhood' ? 'Accueil des enfants' : institutionMode === 'school' ? 'Vie de l’école' : institutionMode === 'mixed' ? 'Vie scolaire & campus' : institutionMode === 'training' ? 'Vie de formation' : 'Vie académique')}</h3>
              <p className="card-sub">{t("Repères du jour")}</p>
            </div>
            {canViewAttendance && <Link to="/app/presences" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Présences")}</Link>}
          </div>
          <div className="card-body stack gap-12">
            {canViewAttendance && (
              <>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">{t("Taux de présence du jour")}</span>
                  <span className="strong">{attendanceRate === null ? '—' : `${attendanceRate}%`}</span>
                </div>
                <ProgressBar value={attendanceRate ?? 0} tone="primary" />
                <div className="row gap-16 small muted">
                  <span>{t('Présents : {count}', { count: data?.kpis.presentToday ?? 0 })}</span>
                  <span>{t('Absents ou en retard : {count}', { count: Math.max(0, (data?.kpis.attendanceToday ?? 0) - (data?.kpis.presentToday ?? 0)) })}</span>
                </div>
                <div className="dash-divider" />
              </>
            )}
            {data?.library && (
              <div className="stack gap-8">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">{t("Ouvrages disponibles")}</span>
                  <span className="strong">{data.library.available}</span>
                </div>
                {(data.library.overdueItems ?? []).length > 0 && (
                  <div className="stack gap-6 mt-4">
                    <div className="tiny strong" style={{ color: 'var(--danger, #bf3527)' }}>{t("Prêts en retard")}</div>
                    {(data.library.overdueItems ?? []).map((item) => (
                      <div key={item.id} className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                        <span className="truncate">{item.bookTitle} · {item.studentName}</span>
                        <Badge tone="danger">{t('Retard')}</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {data?.canteen && (
              <div className="stack gap-8">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">{t("Abonnés à la cantine")}</span>
                  <span className="strong">{data.canteen.subscribers}</span>
                </div>
                {(data.canteen.menus ?? []).length > 0 && (
                  <div className="stack gap-6 mt-4">
                    <div className="tiny strong muted">{t("Menu du jour")}</div>
                    {(data.canteen.menus ?? []).map((m, idx) => (
                      <div key={idx} className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                        <span className="truncate">{m.meal} · {m.title}</span>
                        <span className="strong nowrap">{formatMoney(m.priceMinor, true)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {(data?.today?.schedule ?? []).length > 0 && (
              <div className="stack gap-8">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <div>
                    <span className="small muted">{t("Emploi du temps du jour")}</span>
                    {data?.today?.day && <div className="tiny muted">{t(data.today.day)}</div>}
                  </div>
                  <Link to="/app/emploi-du-temps" className="tiny strong" style={{ color: 'var(--primary-700)' }}>{t("Voir")}</Link>
                </div>
                {(data?.today?.schedule ?? []).slice(0, 4).map((session) => (
                  <div key={session.id} className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                    <span className="truncate">
                      <strong>{session.startTime}–{session.endTime}</strong> · {session.title}
                      <span className="tiny muted" style={{ display: 'block' }}>
                        {[session.className ?? session.programName, session.room].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <Badge tone="neutral">{t(session.kind)}</Badge>
                  </div>
                ))}
              </div>
            )}
            {data?.university && (
              <div className="stack gap-8">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">{t("Suivi universitaire")}</span>
                  <Link to="/app/facultes" className="tiny strong" style={{ color: 'var(--primary-700)' }}>{t("Facultés")}</Link>
                </div>
                <div className="row gap-16 small muted wrap">
                  <span>{t('Facultés : {count}', { count: data.university.faculties })}</span>
                  <span>{t('Programmes : {count}', { count: data.university.programs })}</span>
                  <span>{t('Unités : {count}', { count: data.university.courseUnits })}</span>
                  {data.university.students !== null && (
                    <span>{t('Étudiants actifs : {count}', { count: data.university.students })}</span>
                  )}
                </div>
              </div>
            )}
            {data?.admissions && (
              <div className="stack gap-8">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">{t("Inscriptions en attente")}</span>
                  <Link to="/app/inscriptions" className="strong" style={{ color: 'var(--primary-700)' }}>
                    {data.admissions.pending}
                  </Link>
                </div>
                {data.admissions.recent.slice(0, 3).map((adm) => (
                  <div key={adm.id} className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                    <span className="truncate">{adm.studentName} ({adm.level})</span>
                    <Badge tone="warning">{adm.reference}</Badge>
                  </div>
                ))}
              </div>
            )}
            {(data?.absents ?? []).length > 0 && (
              <div className="stack gap-6">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="tiny strong muted">{t("Absences & retards du jour")}</span>
                  <Link to="/app/presences" className="tiny strong" style={{ color: 'var(--primary-700)' }}>{t("Voir l’appel")}</Link>
                </div>
                {(data?.absents ?? []).slice(0, 4).map((a, idx) => (
                  <div key={idx} className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                    <span className="truncate">{a.firstName} {a.lastName}{a.className ? ` · ${a.className}` : ''}</span>
                    <Badge tone={a.status === 'absent' ? 'danger' : 'warning'}>{t(a.status === 'absent' ? 'Absent' : 'Retard')}</Badge>
                  </div>
                ))}
              </div>
            )}
            {data?.cash && (
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small muted">{t("Impayés à relancer")}</span>
                <span className="strong">{formatMoney(data.cash.late, true)}</span>
              </div>
            )}
            {!canViewAttendance && !data?.library && !data?.canteen && !data?.cash && !data?.admissions
              && !data?.university && !(data?.today?.schedule ?? []).length && !(data?.absents ?? []).length
              && !canViewAnnouncements && (
                <p className="small muted" style={{ lineHeight: 1.7 }}>
                  {t('Votre rôle n’ouvre pas de suivi particulier. Consultez les domaines accessibles ci-dessus ou demandez une évolution de vos accès à la direction.')}
                </p>
              )}
          </div>
        </Card>

        {canViewAnnouncements && (
          <Card>
            <div className="card-head">
              <div>
                <h3>{t("Annonces")}</h3>
              <p className="card-sub">{t("Dernières communications de l’école")}</p>
            </div>
            <Link to="/app/annonces" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Voir")}</Link>
          </div>
          <div className="card-body" style={{ paddingTop: 10 }}>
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
                <div className="tiny muted mt-4">{relativeTime(announcement.publishedAt ?? announcement.createdAt ?? null)}</div>
              </div>
            ))}
            {!isLoading && !(data?.announcements ?? []).length && (
              <EmptyState icon={Megaphone} title={t("Aucune annonce")} description={t("Les communications de la direction apparaîtront ici.")} />
            )}
          </div>
          </Card>
        )}
      </div>

      <div className="row gap-8 wrap mt-16">
        <Avatar name={user?.name ?? 'Personnel'} size="sm" />
        <span className="tiny muted">
          {t('Connecté en tant que {role}', { role: roleLabel })} · {user?.email}
          {data?.school ? ` · ${data.school.name}` : ''}
          {' · '}
          <HeartPulse size={11} style={{ verticalAlign: -1 }} /> {t('Seuls les domaines de votre rôle sont visibles.')}
        </span>
      </div>

    </>
  );
}
