import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useLanguage, translate } from '../../lib/language';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  ArrowRight, Award, BarChart3, Bell, BookOpen, Building2, CalendarDays, ClipboardList, CreditCard,
  GraduationCap, HeartPulse, Home, Info, Library, Megaphone, RefreshCw, School, UserCheck, Users,
  UtensilsCrossed, Wallet, AlertTriangle,
} from 'lucide-react';
import { get } from '../../lib/api';
import type { StaffDashboardData } from '../../lib/types';
import { useAuth } from '../../lib/auth';
import { formatMoney, relativeTime } from '../../lib/format';
import { Avatar, Badge, Button, Card, EmptyState, PageHeader, ProgressBar, StatCard } from '../../components/ui';
import { MessagesCard } from '../../components/school-comms';

/**
 * Tableau de bord du personnel (censeur, surveillant, secrétaire, comptable,
 * bibliothécaire, cantinier, infirmier…).
 *
 * L'écran suit exactement les domaines ouverts par le rôle choisi par la
 * direction : un bibliothécaire voit les prêts, un caissier la caisse du jour,
 * un surveillant les présences. Rien d'autre n'est affiché — et le serveur ne
 * transmet que ces blocs-là.
 */

type ModuleCard = { module: string; to: string; label: string; hint: string; icon: typeof Users };

const MODULES: ModuleCard[] = [
  { module: 'students', to: '/app/eleves', label: 'Élèves', hint: 'Fiches, contacts, dossiers', icon: Users },
  { module: 'admissions', to: '/app/inscriptions', label: 'Inscriptions', hint: 'Demandes à traiter', icon: ClipboardList },
  { module: 'classes', to: '/app/classes', label: 'Classes', hint: 'Effectifs et niveaux', icon: School },
  { module: 'attendance', to: '/app/presences', label: 'Présences', hint: 'Appel et absences', icon: UserCheck },
  { module: 'grades', to: '/app/resultats', label: 'Notes & résultats', hint: 'Saisie et bulletins', icon: Award },
  { module: 'timetable', to: '/app/emploi-du-temps', label: 'Emploi du temps', hint: 'Séances et salles', icon: CalendarDays },
  { module: 'cards', to: '/app/cartes', label: 'Cartes scolaires', hint: 'QR, code-barres, NFC', icon: CreditCard },
  { module: 'library', to: '/app/bibliotheque', label: 'Bibliothèque', hint: 'Prêts et retours', icon: Library },
  { module: 'canteen', to: '/app/cantine', label: 'Cantine', hint: 'Abonnés et repas servis', icon: UtensilsCrossed },
  { module: 'payments', to: '/app/paiements-avances', label: 'Encaissements', hint: 'Caisse et reçus', icon: Wallet },
  { module: 'finance', to: '/app/paiements-avances', label: 'Finance', hint: 'Échéanciers et soldes', icon: Wallet },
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
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const { user } = useAuth();
  const { data, isLoading, isFetching, refetch, isError } = useQuery({
    queryKey: ['dashboard', 'staff'],
    queryFn: () => get<StaffDashboardData>('/dashboard'),
  });

  const modules = data?.staffModules ?? user?.staffModules ?? [];
  const all = modules.includes('*');
  const available = MODULES.filter((entry) => all || modules.includes(entry.module));
  const extra = modules.filter((code) => code !== '*' && !MODULES.some((entry) => entry.module === code));

  const roleLabel = data?.staffRoleLabel ?? user?.staffRoleLabel ?? 'Personnel';
  const attendanceRate = data?.kpis.attendanceToday
    ? Math.round(((data.kpis.presentToday ?? 0) / data.kpis.attendanceToday) * 100)
    : null;

  return (
    <>
      <PageHeader
        title={t("Tableau de bord")}
        subtitle={`${roleLabel}${data?.school ? ` · ${data.school.name}` : ''}`}
        actions={<Button icon={RefreshCw} loading={isFetching} onClick={() => refetch()}>{t("Actualiser")}</Button>}
      />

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
          {__snaT("Votre espace")} {roleLabel.toLowerCase()} : {available.length
            ? `vous avez accès à ${available.length} domaine(s) — ${available.slice(0, 3).map((entry) => entry.label.toLowerCase()).join(', ')}${available.length > 3 ? '…' : ''}.`
            : 'aucun domaine ne vous est encore ouvert. La direction peut élargir votre accès depuis Équipe & accès.'}
        </p>
        <div className="hello-stats">
          <div>
            <div className="v">{data?.kpis.activeStudents ?? 0}</div>
            <div className="l">{__snaT("Élèves actifs")}</div>
          </div>
          <div>
            <div className="v">{attendanceRate === null ? '—' : `${attendanceRate} %`}</div>
            <div className="l">{__snaT("Présence du jour")}</div>
          </div>
          {data?.library && (
            <div>
              <div className="v">{data.library.activeLoans}</div>
              <div className="l">Prêts en cours · {data.library.lateLoans} en retard</div>
            </div>
          )}
          {data?.canteen && (
            <div>
              <div className="v">{data.canteen.servedToday}</div>
              <div className="l">{__snaT("Repas servis aujourd’hui")}</div>
            </div>
          )}
          {data?.cash && (
            <div>
              <div className="v">{formatMoney(data.cash.collectedToday, true)}</div>
              <div className="l">{__snaT("Encaissé aujourd’hui")}</div>
            </div>
          )}
        </div>
      </section>

      <div className="grid grid-4 mt-16">
        <StatCard
          label={t("Élèves de l’école")} icon={Users} loading={isLoading}
          value={String(data?.kpis.activeStudents ?? 0)}
          foot={<span>{data?.kpis.students ?? 0} inscrit(s) au total</span>}
        />
        <StatCard
          label={t("Présents aujourd’hui")} icon={UserCheck} tone="info" loading={isLoading}
          value={`${data?.kpis.presentToday ?? 0}`}
          foot={<span>{__snaT("sur")} {data?.kpis.attendanceToday ?? 0} pointage(s)</span>}
        />
        {data?.library ? (
          <StatCard
            label={t("Prêts en cours")} icon={Library} tone="violet" loading={isLoading}
            value={String(data.library.activeLoans)}
            foot={<span>{data.library.lateLoans} en retard · {data.library.available} ouvrages disponibles</span>}
          />
        ) : (
          <StatCard
            label={t("Domaines ouverts")} icon={ClipboardList} tone="violet" loading={isLoading}
            value={String(available.length)}
            foot={<span>selon votre rôle</span>}
          />
        )}
        {data?.cash ? (
          <StatCard
            label={t("Caisse du jour")} icon={Wallet} tone="amber" loading={isLoading}
            value={formatMoney(data.cash.collectedToday, true)}
            foot={<span>{formatMoney(data.cash.late, true)} en retard à recouvrer</span>}
          />
        ) : data?.canteen ? (
          <StatCard
            label={t("Repas servis")} icon={UtensilsCrossed} tone="amber" loading={isLoading}
            value={String(data.canteen.servedToday)}
            foot={<span>{data.canteen.subscribers} abonné(s) actif(s)</span>}
          />
        ) : (
          <StatCard
            label={t("Présence du jour")} icon={UserCheck} tone="amber" loading={isLoading}
            value={attendanceRate === null ? '—' : `${attendanceRate} %`}
            foot={<span>{data?.kpis.presentToday ?? 0} présent(s)</span>}
          />
        )}
      </div>

      <Card className="mt-16">
        <div className="card-head">
          <div>
            <h3>{t("Mes domaines de travail")}</h3>
            <p className="card-sub">Les écrans que votre rôle {roleLabel.toLowerCase()} vous ouvre</p>
          </div>
          <Badge tone="neutral" dot>{available.length} domaine(s)</Badge>
        </div>
        <div className="card-body">
          {!isLoading && !available.length && (
            <EmptyState
              icon={Info}
              title={__snaT("Aucun domaine ouvert")}
              description="Demandez à la direction d’ajuster votre rôle depuis Équipe & accès : chaque rôle ouvre un ensemble précis d’écrans."
            />
          )}
          <div className="dash-shortcuts">
            {available.map((entry) => (
              <Link key={entry.module} to={entry.to} className="dash-shortcut">
                <span className="dash-shortcut-icon"><entry.icon size={16} /></span>
                <span className="grow">
                  <strong>{t(entry.label)}</strong>
                  <span className="tiny muted">{t(entry.hint)}</span>
                </span>
                <ArrowRight size={14} className="dash-shortcut-arrow" />
              </Link>
            ))}
          </div>
          {extra.length > 0 && (
            <p className="tiny muted mt-16">
              Autres droits accordés : {extra.join(', ')}.
            </p>
          )}
        </div>
      </Card>

      <div className="mt-16">
        <MessagesCard compact />
      </div>

      <div className="dash-cols mt-16">
        <Card>
          <div className="card-head">
            <div>
              <h3>{t("Vie de l’école")}</h3>
              <p className="card-sub">{__snaT("Repères du jour")}</p>
            </div>
            <Link to="/app/presences" className="small strong" style={{ color: 'var(--primary-700)' }}>{__snaT("Présences")}</Link>
          </div>
          <div className="card-body stack gap-12">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <span className="small muted">{__snaT("Taux de présence du jour")}</span>
              <span className="strong">{attendanceRate === null ? '—' : `${attendanceRate}%`}</span>
            </div>
            <ProgressBar value={attendanceRate ?? 0} tone="primary" />
            <div className="row gap-16 small muted">
              <span>{data?.kpis.presentToday ?? 0} présents</span>
              <span>{Math.max(0, (data?.kpis.attendanceToday ?? 0) - (data?.kpis.presentToday ?? 0))} absents ou en retard</span>
            </div>
            <div className="dash-divider" />
            {data?.library && (
              <div className="stack gap-8">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">{__snaT("Ouvrages disponibles")}</span>
                  <span className="strong">{data.library.available}</span>
                </div>
                {(data.library.overdueItems ?? []).length > 0 && (
                  <div className="stack gap-6 mt-4">
                    <div className="tiny strong" style={{ color: 'var(--danger, #bf3527)' }}>{__snaT("Prêts en retard")}</div>
                    {(data.library.overdueItems ?? []).map((item) => (
                      <div key={item.id} className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                        <span className="truncate">{item.bookTitle} · {item.studentName}</span>
                        <Badge tone="danger">Retard</Badge>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {data?.canteen && (
              <div className="stack gap-8">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">{__snaT("Abonnés à la cantine")}</span>
                  <span className="strong">{data.canteen.subscribers}</span>
                </div>
                {(data.canteen.menus ?? []).length > 0 && (
                  <div className="stack gap-6 mt-4">
                    <div className="tiny strong muted">{__snaT("Menu du jour")}</div>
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
            {data?.admissions && (
              <div className="stack gap-8">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <span className="small muted">{__snaT("Inscriptions en attente")}</span>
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
                  <span className="tiny strong muted">{__snaT("Absences & retards du jour")}</span>
                  <Link to="/app/presences" className="tiny strong" style={{ color: 'var(--primary-700)' }}>{__snaT("Voir l’appel")}</Link>
                </div>
                {(data?.absents ?? []).slice(0, 4).map((a, idx) => (
                  <div key={idx} className="row" style={{ justifyContent: 'space-between', fontSize: 12 }}>
                    <span className="truncate">{a.firstName} {a.lastName}{a.className ? ` · ${a.className}` : ''}</span>
                    <Badge tone={a.status === 'absent' ? 'danger' : 'warning'}>{a.status === 'absent' ? 'Absent' : 'Retard'}</Badge>
                  </div>
                ))}
              </div>
            )}
            {data?.cash && (
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <span className="small muted">{__snaT("Impayés à relancer")}</span>
                <span className="strong">{formatMoney(data.cash.late, true)}</span>
              </div>
            )}
            {!data?.library && !data?.canteen && !data?.cash && !data?.admissions && !(data?.absents ?? []).length && (
              <p className="small muted" style={{ lineHeight: 1.7 }}>
                Votre rôle n’ouvre pas de suivi particulier. Les élèves et les présences restent visibles
                pour vous orienter au quotidien.
              </p>
            )}
          </div>
        </Card>

        <Card>
          <div className="card-head">
            <div>
              <h3>{t("Annonces")}</h3>
              <p className="card-sub">{__snaT("Dernières communications de l’école")}</p>
            </div>
            <Link to="/app/annonces" className="small strong" style={{ color: 'var(--primary-700)' }}>{__snaT("Voir")}</Link>
          </div>
          <div className="card-body" style={{ paddingTop: 10 }}>
            {(data?.announcements ?? []).map((announcement) => (
              <div key={announcement.id} style={{ padding: '10px 0', borderBottom: '1px solid #eef2f0' }}>
                <div className="row gap-8" style={{ marginBottom: 3 }}>
                  <Bell size={13} style={{ color: 'var(--primary)' }} />
                  <span className="strong truncate" style={{ fontSize: 12.5 }}>{announcement.title}</span>
                </div>
                <div className="tiny muted" style={{ display: '-webkit-box', WebkitLineClamp: 2, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>
                  {announcement.body}
                </div>
                <div className="tiny muted mt-4">{relativeTime(announcement.publishedAt ?? announcement.createdAt ?? null)}</div>
              </div>
            ))}
            {!isLoading && !(data?.announcements ?? []).length && (
              <EmptyState icon={Megaphone} title={t("Aucune annonce")} description={__snaT("Les communications de la direction apparaîtront ici.")} />
            )}
          </div>
        </Card>
      </div>

      <div className="row gap-8 wrap mt-16">
        <Avatar name={user?.name ?? 'Personnel'} size="sm" />
        <span className="tiny muted">
          Connecté en tant que <strong>{roleLabel}</strong> · {user?.email}
          {data?.school ? ` · ${data.school.name}` : ''}
          {' · '}
          <HeartPulse size={11} style={{ verticalAlign: -1 }} /> Seuls les domaines de votre rôle sont visibles.
        </span>
      </div>

    </>
  );
}
