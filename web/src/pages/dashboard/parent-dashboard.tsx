import { useLanguage, translate } from '../../lib/language';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowRight, Award, BarChart3, Bell, Bot, CalendarClock, Clock, Megaphone, RefreshCw, ShoppingBag, Users, Wallet, AlertTriangle,
  BookOpen, UserCheck, LifeBuoy, MessagesSquare, UserPlus,
} from 'lucide-react';
import { get } from '../../lib/api';
import type { ParentDashboardData } from '../../lib/types';
import { useAuth } from '../../lib/auth';
import { dashboardRouteEnabled, dashboardServiceEnabled } from '../../lib/dashboard-services';
import { formatAverage, formatDate, formatMoney, daysUntil, relativeTime } from '../../lib/format';
import { appreciationOf, AUDIENCE } from '../../lib/labels';
import {
  Avatar, Badge, Button, Card, EmptyState, PageHeader, SectionHead, StatCard, TableSkeleton,
} from '../../components/ui';
import { MessagesCard, PublicationsCard } from '../../components/school-comms';
import {
  institutionDashboardMode, institutionNavigationLabel, institutionRouteVisible,
} from '../../lib/institution-types';

/**
 * Tableau de bord du parent.
 *
 * Un parent ne voit que **ses enfants** : notes, présences, échéances et
 * annonces. Aucun chiffre de l'établissement (effectifs, recettes, autres
 * familles) n'est transmis par le serveur.
 */

const SHORTCUTS = [
  { to: '/app/apprendre', label: 'Apprendre à la maison', hint: 'Cours et activités', icon: BookOpen },
  { to: '/app/mes-enfants', label: 'Mes enfants', hint: 'Fiche et suivi', icon: Users },
  { to: '/app/paiements', label: 'Paiements', hint: 'Reçus et échéances', icon: Wallet },
  { to: '/app/resultats', label: 'Résultats', hint: 'Notes et bulletins', icon: Award },
  { to: '/app/annonces', label: 'Annonces', hint: 'Messages de l’école', icon: Megaphone },
  { to: '/app/messages', label: 'Écrire à l’école', hint: 'Support, sécurité, scolarité', icon: MessagesSquare },
  { to: '/app/assistance', label: 'Assistance', hint: 'Support école & plateforme', icon: LifeBuoy },
  { to: '/app/ressources', label: 'Ressources scolaires', hint: 'Documents et supports de cours', icon: ShoppingBag },
  { to: '/app/tuteur', label: 'Assistant pédagogique', hint: 'Aide aux devoirs et révisions', icon: Bot },
  { to: '/app/rapports', label: 'Rapports', hint: 'Analyses et tendances', icon: BarChart3 },
];

function greeting() {
  const hour = new Date().getHours();
  if (hour < 12) return 'Bonjour';
  if (hour < 18) return 'Bon après-midi';
  return 'Bonsoir';
}

export function ParentDashboard() {
  const language = useLanguage();
  const t = (value: string, values?: Readonly<Record<string, string | number>>) => translate(language, value, values);
  const { user } = useAuth();
  const institutionMode = institutionDashboardMode(user?.tenant?.institutionType, user?.tenant?.kind);
  const isEarlyChildhood = institutionMode === 'early_childhood';
  const isUniversity = institutionMode === 'university' || institutionMode === 'institute';
  const isTraining = institutionMode === 'training';
  const isMixed = institutionMode === 'mixed';
  const learnerLabel = isEarlyChildhood ? 'Enfants' : isUniversity ? 'Étudiants' : isTraining ? 'Apprenants' : isMixed ? 'Enfants & étudiants' : 'Enfants';
  const feeLabel = isEarlyChildhood ? 'Frais & repas' : isUniversity ? 'Frais académiques' : isTraining ? 'Frais de formation' : 'Frais de scolarité';
  const { data, isLoading, isFetching, refetch, isError } = useQuery({
    queryKey: ['dashboard', 'parent'],
    queryFn: () => get<ParentDashboardData>('/dashboard'),
  });
  const hasService = (service: string) => dashboardServiceEnabled(data?.enabledServices, service);
  const shortcuts = SHORTCUTS
    .filter((shortcut) => institutionRouteVisible(institutionMode, shortcut.to))
    .filter((shortcut) => dashboardRouteEnabled(data?.enabledServices, shortcut.to))
    .map((shortcut) => ({ ...shortcut, label: institutionNavigationLabel(institutionMode, shortcut.label) }));

  const dateLocale = language === 'fr' ? 'fr-FR' : language;
  const todayDate = new Date();
  const today = new Intl.DateTimeFormat(dateLocale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).format(todayDate);
  const todayWeekday = new Intl.DateTimeFormat(dateLocale, { weekday: 'long' }).format(todayDate);
  const kpis = data?.kpis;
  const children = data?.children ?? [];
  const attendanceValues = children.map((child) => child.attendanceRate).filter((rate): rate is number => rate !== null);
  const attendanceAverage = attendanceValues.length
    ? Math.round(attendanceValues.reduce((sum, rate) => sum + rate, 0) / attendanceValues.length)
    : null;
  const dashboardTitle = institutionMode === 'school' || institutionMode === 'mixed'
    ? t('Tableau de bord')
    : t('Tableau de bord — {type}', { type: institutionNavigationLabel(institutionMode,
      institutionMode === 'early_childhood' ? 'Accueil & enfants'
        : isUniversity ? (institutionMode === 'university' ? 'Université' : 'Institut')
          : 'Formation') });
  const nextDue = (data?.upcomingDues ?? [])
    .filter((due) => due.dueDate)
    .sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0];

  // Ne jamais présenter des zéros ou un état « à jour » lorsque l'API
  // n'a pas encore répondu ou que son chargement a échoué.
  if (!data && (isLoading || isError)) return <>
    <PageHeader title={dashboardTitle} subtitle={t("Suivi de votre famille")} />
    <Card className="card-pad">{isError ? <EmptyState icon={AlertTriangle}
      title={t("Les données n’ont pas pu être chargées")} description={t("Vérifiez votre connexion puis réessayez.")}
      action={<Button variant="primary" onClick={() => refetch()}>{t("Réessayer")}</Button>} />
      : <TableSkeleton rows={4} cols={3} />}</Card>
  </>;

  return (
    <>
      <PageHeader
        title={dashboardTitle}
        subtitle={`${today.charAt(0).toUpperCase()}${today.slice(1)} · ${t(data?.term ?? 'Trimestre en cours')}`}
        actions={<div className="row gap-8 wrap">
          <Link to="/ecoles" className="btn btn-secondary"><UserPlus size={15} /> {t('Demander l’inscription d’un enfant')}</Link>
          <Button icon={RefreshCw} loading={isFetching} onClick={() => refetch()}>{t("Actualiser")}</Button>
        </div>}
      />

      <div className="callout info" style={{ marginBottom: 16 }}>
        <UserPlus size={17} />
        <div>
          <strong>{t('Ajouter un enfant à mon espace')}</strong>
          <p className="small" style={{ margin: '4px 0 0' }}>
            {t('Choisissez son établissement dans l’annuaire et envoyez la demande avec la même adresse e-mail que ce compte. Après acceptation et inscription par l’établissement, sa fiche sera rattachée automatiquement à votre espace, sans remplacer votre mot de passe.')}
          </p>
        </div>
      </div>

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

      <section className="hello-card">
        <h2>{t(greeting())}, {user?.name.split(' ')[0]} 👋</h2>
        <p>{t(isEarlyChildhood
          ? 'Suivez l’accueil, les présences, les repas et les informations transmises pour vos enfants.'
          : isUniversity
            ? 'Suivez les études supérieures, les résultats, les échéances et les informations de vos étudiants.'
            : isTraining
              ? 'Suivez la formation, les évaluations, les échéances et les informations de vos apprenants.'
              : 'La scolarité de vos enfants en un coup d’œil : résultats, présences et paiements.')}</p>
        <div className="hello-stats">
          <div>
            <div className="v">{kpis?.children ?? 0}</div>
            <div className="l">{t(learnerLabel)} {t('inscrits')}</div>
          </div>
          {!isEarlyChildhood && hasService('notes') && <div>
            <div className="v">
              {formatAverage(kpis?.average ?? null)}
              <span style={{ fontSize: 12, color: '#8dc2b8' }}>/20</span>
            </div>
            <div className="l">{t(isUniversity ? 'Moyenne académique' : 'Moyenne générale')}</div>
          </div>}
          {isEarlyChildhood && hasService('presences') && <div>
            <div className="v">{attendanceAverage === null ? '—' : `${attendanceAverage}%`}</div>
            <div className="l">{t('Assiduité récente')}</div>
          </div>}
          {hasService('paiements') && <div>
            <div className="v">{formatMoney(kpis?.pending ?? 0, true)}</div>
            <div className="l">{t('Reste à régler · {type}', { type: feeLabel })}</div>
          </div>}
          {hasService('paiements') && nextDue && (
            <div>
              <div className="v">{formatDate(nextDue.dueDate)}</div>
              <div className="l">{t('Prochaine échéance · {amount}', { amount: formatMoney(nextDue.amount, true) })}</div>
            </div>
          )}
        </div>
      </section>

      <div className="grid grid-4 mt-16">
        <StatCard label={t('Mes {learners}', { learners: learnerLabel.toLowerCase() })} icon={Users} loading={isLoading} value={String(kpis?.children ?? 0)}
          foot={<span>{t('Inscrits cette année')}</span>} />
        {isEarlyChildhood ? (hasService('presences') &&
          <StatCard label={t('Assiduité récente')} icon={UserCheck} tone="violet" loading={isLoading}
            value={attendanceAverage === null ? '—' : `${attendanceAverage}%`}
            foot={<span>{t('Moyenne des présences enregistrées')}</span>} />
        ) : (hasService('notes') &&
          <StatCard label={t(isUniversity ? 'Moyenne académique' : 'Moyenne')} icon={Award} tone="violet" loading={isLoading}
            value={`${formatAverage(kpis?.average ?? null)}/20`}
            foot={<Badge tone={appreciationOf(kpis?.average ?? null).tone}>{t(appreciationOf(kpis?.average ?? null).label)}</Badge>} />
        )}
        {hasService('paiements') && <>
          <StatCard label={t("Déjà réglé")} icon={Wallet} tone="info" loading={isLoading}
            value={formatMoney(kpis?.paid ?? 0, true)} foot={<span>{t(feeLabel)}</span>} />
          <StatCard label={t("Reste à régler")} icon={CalendarClock} tone="danger" loading={isLoading}
            value={formatMoney(kpis?.pending ?? 0, true)}
            foot={<span>{nextDue ? t('Échéance · {date}', { date: formatDate(nextDue.dueDate) }) : t('Aucune échéance')}</span>} />
        </>}
      </div>

      {(hasService('communication') || hasService('notes')) && (
        <div className="dash-cols mt-16">
          {hasService('communication') && <MessagesCard />}
          {hasService('notes') && <PublicationsCard />}
        </div>
      )}

      <div className="mt-16">
        <Card>
          <div className="card-head">
            <div>
              <h3>{t('Mes {learners}', { learners: learnerLabel.toLowerCase() })}</h3>
              <p className="card-sub">{t(isEarlyChildhood ? 'Présence, accueil et frais' : isTraining ? 'Progression et frais de formation' : isUniversity ? 'Progression académique et frais' : 'Situation scolaire et financière')}</p>
            </div>
            <Link to="/app/mes-enfants" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Voir les fiches")}</Link>
          </div>
          <div className="card-body stack gap-12">
            {isLoading && <TableSkeleton rows={2} cols={3} />}
            {!isLoading && !children.length && (
              <EmptyState
                icon={Users}
                title={t("Aucun enfant rattaché")}
                description={t("Contactez le secrétariat pour associer votre compte à la fiche de votre enfant.")}
              />
            )}
            {children.map((child) => {
              const total = hasService('paiements') ? (child.paid ?? 0) + (child.due ?? 0) : 0;
              const progress = total ? Math.min(100, Math.round(((child.paid ?? 0) / total) * 100)) : 0;
              return (
                <div key={child.id} className="row gap-12" style={{ padding: '10px 0', borderBottom: '1px solid #eef2f0' }}>
                  <Avatar name={`${child.firstName} ${child.lastName}`} color={child.studentType === 'etudiant' ? '#7c3aed' : '#0f766e'} />
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="strong">{child.firstName} {child.lastName}</div>
                    <div className="tiny muted">
                      {t(child.className ?? child.academicLevel ?? 'Non affecté')} · {child.matricule}
                      {hasService('presences') && child.attendanceRate !== null ? ` · ${t('Présence : {rate}%', { rate: child.attendanceRate })}` : ''}
                    </div>
                    {total > 0 && <div className="progress mt-8" style={{ maxWidth: 260 }}><span style={{ width: `${progress}%` }} /></div>}
                    <div className="row gap-8 wrap mt-6">
                      {total > 0 && <span className="tiny muted">{t('{rate}% des paiements enregistrés réglés', { rate: progress })}</span>}
                      <Link to={`/app/mes-enfants?enfant=${encodeURIComponent(child.id)}`} className="tiny strong" style={{ color: 'var(--primary-700)' }}>{t('Voir sa fiche')}</Link>
                      {!isEarlyChildhood && hasService('notes') && <Link to="/app/resultats" className="tiny strong" style={{ color: 'var(--primary-700)' }}>{t(institutionNavigationLabel(institutionMode, 'Notes'))}</Link>}
                      {hasService('paiements') && <Link to="/app/paiements" className="tiny strong" style={{ color: 'var(--primary-700)' }}>{t(institutionNavigationLabel(institutionMode, 'Paiements'))}</Link>}
                      {hasService('communication') && <Link to="/app/messages" className="tiny strong" style={{ color: 'var(--primary-700)' }}>{t("Écrire à l’école")}</Link>}
                    </div>
                  </div>
                  <div className="right">
                    {!isEarlyChildhood && hasService('notes') && <div className="strong">
                      {child.average !== null && child.average !== undefined ? `${formatAverage(child.average)}/20` : '—'}
                    </div>}
                    {(isEarlyChildhood && hasService('presences')) || hasService('paiements') ? (
                      <div className="tiny muted">
                        {hasService('paiements')
                          ? child.due > 0 ? t('{amount} à régler', { amount: formatMoney(child.due, true) }) : t('Aucun paiement en attente enregistré')
                          : child.attendanceRate !== null ? t('Présence : {rate}%', { rate: child.attendanceRate }) : '—'}
                      </div>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      </div>

      <div className="dash-cols mt-16">
        {!isEarlyChildhood && hasService('notes') && <Card>
          <div className="card-head">
            <div>
              <h3>{t(isUniversity ? 'Derniers résultats académiques' : isTraining ? 'Dernières évaluations' : 'Dernières notes')}</h3>
              <p className="card-sub">{t(data?.term ?? 'Trimestre en cours')}</p>
            </div>
            <Link to="/app/resultats" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Résultats")}</Link>
          </div>
          <div className="card-body">
            {isLoading && <TableSkeleton rows={3} cols={3} />}
            {!isLoading && !(data?.recentGrades ?? []).length && (
              <EmptyState icon={BookOpen} title={t("Aucune note publiée")} description={t("Les évaluations saisies par les enseignants apparaîtront ici.")} />
            )}
            {(data?.recentGrades ?? []).map((grade) => (
              <div className="list-row" key={grade.id}>
                <span className="stat-icon" style={{ width: 32, height: 32, borderRadius: 9 }}><Award size={15} /></span>
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="strong" style={{ fontSize: 13 }}>{grade.subject}</div>
                  <div className="tiny muted">
                    {grade.studentName}
                    {grade.evaluatedAt ? ` · ${formatDate(grade.evaluatedAt, true)}` : ''}
                    {grade.coefficient > 1 ? ` · ${t('Coefficient : {coefficient}', { coefficient: grade.coefficient })}` : ''}
                  </div>
                </div>
                <div className="right">
                  <div className="strong nowrap">{formatAverage(grade.score)}/{grade.maxScore}</div>
                  <div className="tiny muted">{t(grade.term)}</div>
                </div>
              </div>
            ))}
          </div>
        </Card>}

        <div className="stack gap-16">
          {hasService('paiements') && <Card>
            <div className="card-head">
              <div>
                <h3>{t("Échéances à venir")}</h3>
                <p className="card-sub">{t("Vos prochains règlements")}</p>
              </div>
              <Link to="/app/paiements" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Paiements")}</Link>
            </div>
            <div className="card-body" style={{ paddingTop: 10 }}>
              {isLoading && <TableSkeleton rows={3} cols={3} />}
              {!isLoading && !(data?.upcomingDues ?? []).length && (
                <EmptyState icon={CalendarClock} title={t("Aucune échéance")} description={t("Aucune échéance à venir n’est enregistrée.")} />
              )}
              {(data?.upcomingDues ?? []).slice(0, 4).map((due) => {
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
                      <Badge tone={late ? 'danger' : 'warning'}>
                        {late ? t('En retard') : days === null ? t('À venir') : t('dans {days} j', { days })}
                      </Badge>
                    </div>
                  </div>
                );
              })}
            </div>
          </Card>}

          {hasService('communication') && <Card>
            <div className="card-head">
              <div>
                <h3>{t("Annonces")}</h3>
                <p className="card-sub">{t("Messages de l’école")}</p>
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
                <EmptyState icon={Megaphone} title={t("Aucune annonce")} description={t("Les communications de l’école apparaîtront ici.")} />
              )}
            </div>
          </Card>}
        </div>
      </div>

      {(hasService('emploi_du_temps') || hasService('presences')) && <div className="dash-cols mt-16">
        {hasService('emploi_du_temps') && <Card>
          <div className="card-head">
            <div>
              <h3>{t("Emploi du temps du jour")}</h3>
              <p className="card-sub">{todayWeekday.charAt(0).toUpperCase() + todayWeekday.slice(1)} · {t('cours de vos enfants')}</p>
            </div>
            <Link to="/app/mes-enfants" className="small strong" style={{ color: 'var(--primary-700)' }}>{t("Fiches")}</Link>
          </div>
          <div className="card-body">
            {isLoading && <TableSkeleton rows={3} cols={3} />}
            {!isLoading && !(data?.today?.schedule ?? []).length && (
              <EmptyState icon={CalendarClock} title={t("Aucun cours programmé aujourd’hui")} description={t("Les séances de la semaine s’affichent ici les jours de classe.")} />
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
                    {session.teacherName ? ` · ${session.teacherName}` : ''}
                  </div>
                </div>
                <Badge tone="neutral">{t(session.kind)}</Badge>
              </div>
            ))}
          </div>
        </Card>}

        {hasService('presences') && <Card>
          <div className="card-head">
            <div>
              <h3>{t("Assiduité récente")}</h3>
              <p className="card-sub">{t("Absences, retards et demandes d’assistance")}</p>
            </div>
            <Link to="/app/assistance" className="small strong" style={{ color: 'var(--primary-700)' }}>
              {t("Assistance")}{(data?.openSupportTickets ?? 0) > 0 ? ` (${data?.openSupportTickets})` : ''}
            </Link>
          </div>
          <div className="card-body">
            {isLoading && <TableSkeleton rows={3} cols={3} />}
            {!isLoading && !(data?.recentAttendance ?? []).length && (
              <EmptyState icon={UserCheck} title={t("Aucune absence signalée")} description={t("Vos enfants ont été assidus sur les derniers relevés.")} />
            )}
            {(data?.recentAttendance ?? []).map((item) => (
              <div className="list-row" key={item.id}>
                <Avatar name={item.studentName} size="sm" color={item.status === 'absent' ? '#bf3527' : '#c98a1a'} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="strong truncate" style={{ fontSize: 12.5 }}>{item.studentName}</div>
                  <div className="tiny muted">
                    {formatDate(item.date)}{item.session ? ` · ${item.session}` : ''}{item.className ? ` · ${item.className}` : ''}
                  </div>
                </div>
                <Badge tone={item.status === 'absent' ? 'danger' : item.status === 'retard' ? 'warning' : 'info'}>
                  {t(item.status === 'absent' ? 'Absent' : item.status === 'retard' ? 'Retard' : 'Excusé')}
                </Badge>
              </div>
            ))}
            <div className="row gap-8 wrap mt-16">
              <Link to="/app/assistance"><Button size="sm" variant="secondary" icon={LifeBuoy}>{t("Contacter le support")}</Button></Link>
              {hasService('communication') && <Link to="/app/messages"><Button size="sm" variant="ghost" icon={MessagesSquare}>{t('Sécurité / Direction')}</Button></Link>}
            </div>
          </div>
        </Card>}
      </div>}

      <div className="tiny muted mt-16">
        {t('Connecté en tant que {role}', { role: t('Parent') })} · {user?.email}
        {data?.school ? ` · ${data.school.name}` : ''}
        {' · '}
        <UserCheck size={11} style={{ verticalAlign: -1 }} /> {t('Seules les données de vos enfants sont visibles.')}
      </div>
    </>
  );
}
