import { useState } from 'react';
import { CalendarDays, Eye, RefreshCw, TrendingUp } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../../lib/api';
import { useLanguage } from '../../lib/language';
import {
  Button, Card, EmptyState, SectionHead, StatCard, TableSkeleton,
} from '../../components/ui';
import { formatNumber, relativeTime } from '../../lib/format';
import { StaticText } from '../../components/static-text';

type ViewPeriod = 'day' | 'week' | 'month';
type ViewPoint = { period: string; views: number };
type PageViewResponse = {
  generatedAt: string;
  periods: Record<ViewPeriod, ViewPoint[]>;
};

const PERIODS: { id: ViewPeriod; label: string; count: number }[] = [
  { id: 'day', label: 'Par jour', count: 7 },
  { id: 'week', label: 'Par semaine', count: 12 },
  { id: 'month', label: 'Par mois', count: 12 },
];

function bucketLabel(period: ViewPeriod, value: string, language: string) {
  if (period === 'week') return `S${value.slice(-2)}`;
  const date = new Date(`${period === 'month' ? `${value}-01` : value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat(language === 'fr' ? 'fr-FR' : language, {
    ...(period === 'day' ? { day: 'numeric' as const } : {}),
    month: 'short',
    timeZone: 'UTC',
  }).format(date);
}

function bucketDescription(period: ViewPeriod, value: string, language: string) {
  if (period === 'week') return value;
  const date = new Date(`${period === 'month' ? `${value}-01` : value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime())) return value;
  return new Intl.DateTimeFormat(language === 'fr' ? 'fr-FR' : language, {
    ...(period === 'day' ? { day: 'numeric' as const } : {}),
    month: 'long',
    ...(period === 'month' ? { year: 'numeric' as const } : {}),
    timeZone: 'UTC',
  }).format(date);
}

/** Statistiques de vues, réservées au propriétaire super administrateur. */
export function PageViewsTab() {
  const language = useLanguage();
  const [period, setPeriod] = useState<ViewPeriod>('day');
  const { data, isLoading, isFetching, isError, refetch } = useQuery({
    queryKey: ['platform', 'page-views'],
    queryFn: () => get<PageViewResponse>('/platform/page-views'),
    refetchInterval: 60_000,
  });

  if (isError && !data) {
    return (
      <Card className="card-pad stack gap-12">
        <EmptyState
          title="Mesure des vues indisponible"
          description="Le compteur partagé ne répond pas. Réessayez dans un instant ou vérifiez sa configuration."
          icon={Eye}
        />
        <div className="row" style={{ justifyContent: 'center' }}>
          <Button variant="secondary" size="sm" onClick={() => refetch()}>
            <RefreshCw size={14} /> <StaticText source="Réessayer" />
          </Button>
        </div>
      </Card>
    );
  }

  if (isLoading || !data) {
    return (
      <div className="stack gap-20">
        <div className="grid grid-3">
          {[0, 1, 2].map((key) => <Card key={key} className="card-pad"><TableSkeleton rows={2} cols={2} /></Card>)}
        </div>
      </div>
    );
  }

  const points = data.periods[period] ?? [];
  const visible = points.slice(0, PERIODS.find((item) => item.id === period)?.count ?? 12).reverse();
  const maximum = Math.max(1, ...visible.map((point) => point.views));
  const total = visible.reduce((sum, point) => sum + point.views, 0);
  const currentDay = data.periods.day[0]?.views ?? 0;
  const currentWeek = data.periods.week[0]?.views ?? 0;
  const currentMonth = data.periods.month[0]?.views ?? 0;

  return (
    <div className="stack gap-20">
      <div className="row gap-12 wrap" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <span className="small muted">
          <StaticText source="Mis à jour" /> {relativeTime(data.generatedAt)}
          {isFetching ? <> · <StaticText source="actualisation…" /></> : null}
        </span>
        <Button variant="secondary" size="sm" onClick={() => refetch()}>
          <RefreshCw size={14} /> <StaticText source="Actualiser" />
        </Button>
      </div>

      <div className="grid grid-3">
        <StatCard label="Vues aujourd’hui" value={formatNumber(currentDay)} icon={Eye} tone="primary" />
        <StatCard label="Vues cette semaine" value={formatNumber(currentWeek)} icon={CalendarDays} />
        <StatCard label="Vues ce mois-ci" value={formatNumber(currentMonth)} icon={TrendingUp} />
      </div>

      <Card className="card-pad stack gap-16">
        <div className="row gap-12 wrap" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
          <SectionHead title="Évolution des vues" />
          <div className="row gap-6 wrap" role="group" aria-label="Période d’affichage">
            {PERIODS.map((item) => (
              <button
                key={item.id}
                type="button"
                className={`btn btn-sm ${period === item.id ? 'btn-primary' : 'btn-secondary'}`}
                aria-pressed={period === item.id}
                onClick={() => setPeriod(item.id)}
              >
                <StaticText source={item.label} />
              </button>
            ))}
          </div>
        </div>

        <div className="row gap-8 wrap small muted" style={{ justifyContent: 'space-between' }}>
          <span><StaticText source="Total affiché" /> : {formatNumber(total)}</span>
          <span>
            {period === 'day' ? <StaticText source="7 derniers jours" />
              : period === 'week' ? <StaticText source="12 dernières semaines" />
                : <StaticText source="12 derniers mois" />}
          </span>
        </div>

        {visible.length ? (
          <div style={{ overflowX: 'auto', padding: '0 0 6px' }}>
            <div
              className="row gap-6"
              role="img"
              aria-label={`Vues ${period === 'day' ? 'par jour' : period === 'week' ? 'par semaine' : 'par mois'}`}
              style={{ alignItems: 'flex-end', height: 190, minWidth: period === 'day' ? 360 : 560 }}
            >
              {visible.map((point) => {
                const height = point.views === 0 ? 3 : Math.max(6, Math.round((point.views / maximum) * 100));
                return (
                  <div
                    key={point.period}
                    className="grow"
                    title={`${bucketDescription(period, point.period, language)} — ${formatNumber(point.views)} vues`}
                    style={{ height: '100%', minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', alignItems: 'center', gap: 6 }}
                  >
                    <span className="tiny muted" style={{ fontSize: 10, whiteSpace: 'nowrap' }}>{formatNumber(point.views)}</span>
                    <div style={{ height: `${height}%`, minHeight: 4, width: '100%', maxWidth: 34, borderRadius: '5px 5px 2px 2px', background: 'var(--primary)', opacity: point.views ? 0.88 : 0.28 }} />
                    <span className="tiny muted" style={{ fontSize: 10, whiteSpace: 'nowrap' }}>{bucketLabel(period, point.period, language)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        ) : (
          <EmptyState title="Aucune vue enregistrée" description="Les totaux apparaîtront après les premières pages ouvertes." icon={Eye} />
        )}
      </Card>

      <Card className="card-pad stack gap-6">
        <SectionHead title="Mesure respectueuse de la vie privée" />
        <p className="small muted" style={{ margin: 0 }}>
          <StaticText source="Une ouverture d’une page publique de présentation, de l’annuaire ou d’inscription compte comme une vue. Les pages de connexion ou de récupération de compte, d’invitation, d’activation, de vérification et de paiement, ainsi que les autres parcours et espaces connectés, sont exclues. Les comptes de l’équipe plateforme connectés ne sont pas comptés. Les totaux UTC sont agrégés par jour, semaine et mois. Le compteur n’enregistre pas les URL ou contenus consultés, les identités de compte, les cookies de suivi ni les adresses IP; les visiteurs uniques ne sont pas estimés." />
        </p>
      </Card>
    </div>
  );
}
