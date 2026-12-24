import { Activity, AlertTriangle, CheckCircle2, Cloud, Cpu, Gauge, Timer, TrendingDown } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../../lib/api';
import {
  Badge, Card, EmptyState, ProgressBar, SectionHead, StatCard, TableSkeleton,
} from '../../components/ui';
import { formatNumber, relativeTime } from '../../lib/format';
import type { MonitorResponse } from '../../lib/types';
import { StaticText } from '../../components/static-text';

const toneOf = (status: 'ok' | 'attention' | 'ko') =>
  (status === 'ok' ? 'success' : status === 'attention' ? 'warning' : 'danger') as
  'success' | 'warning' | 'danger';

const labelOf = (status: 'ok' | 'attention' | 'ko') =>
  (status === 'ok' ? 'Opérationnel' : status === 'attention' ? 'À surveiller' : 'En panne');

/**
 * Supervision technique — disponibilité, latence, erreurs, requêtes lentes.
 * Les données proviennent de /api/platform/monitor (agrégats minute par minute).
 */
export function HealthTab() {
  const { data, isLoading, refetch, isFetching } = useQuery({
    queryKey: ['platform', 'monitor'],
    queryFn: () => get<MonitorResponse>('/platform/monitor'),
    refetchInterval: 30_000,
  });

  if (isLoading || !data) {
    return (
      <div className="grid grid-4">
        {[0, 1, 2, 3].map((key) => <Card key={key} className="card-pad"><TableSkeleton rows={2} cols={2} /></Card>)}
      </div>
    );
  }

  const { probe, metrics, budgets } = data;
  const p95Ok = metrics.totals.p95Ms <= budgets.api;

  return (
    <div className="stack gap-20">
      <div className="row gap-12 wrap" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
        <div className="row gap-8" style={{ alignItems: 'center' }}>
          <Badge tone={toneOf(probe.status)} dot><StaticText source={labelOf(probe.status)} /></Badge>
          <span className="small muted">
            Vérifié {relativeTime(probe.checkedAt)} · en ligne depuis {metrics.uptime}
            {isFetching ? ' · actualisation…' : ''}
          </span>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={() => refetch()}>
          Actualiser maintenant
        </button>
      </div>

      <div className="grid grid-4">
        <StatCard
          label="Requêtes suivies"
          value={formatNumber(metrics.totals.requests)}
          icon={Activity}
          foot={<StaticText source="Fenêtre {window} · {routes} routes" values={{ window: metrics.window, routes: metrics.totals.routes }} />}
        />
        <StatCard
          label="Latence moyenne"
          value={`${metrics.totals.avgMs} ms`}
          icon={Timer}
          tone="primary"
          foot={<StaticText source="p95 {p95} ms · budget {budget} ms" values={{ p95: metrics.totals.p95Ms, budget: budgets.api }} />}
        />
        <StatCard
          label="Taux d’erreur serveur"
          value={`${metrics.totals.errorRate} %`}
          icon={metrics.totals.serverErrors ? AlertTriangle : CheckCircle2}
          foot={<StaticText source="{serverErrors} erreur(s) 5xx · {clientErrors} 4xx" values={{ serverErrors: formatNumber(metrics.totals.serverErrors), clientErrors: formatNumber(metrics.totals.clientErrors) }} />}
        />
        <StatCard
          label="Requêtes lentes"
          value={formatNumber(metrics.totals.slowRequests)}
          icon={Gauge}
          foot={<StaticText source="Seuil {slow} ms · max {max} ms" values={{ slow: metrics.totals.slowThreshold, max: metrics.totals.slowestMs }} />}
        />
      </div>

      <Card className="card-pad stack gap-12">
        <SectionHead title="État des composants" />
        <div className="grid grid-2">
          {probe.checks.map((check) => (
            <div key={check.key} className="row gap-10" style={{ alignItems: 'flex-start' }}>
              <Badge tone={toneOf(check.status)} dot>{check.label}</Badge>
              <span className="small muted grow">{check.detail}</span>
            </div>
          ))}
        </div>
        <div className="row gap-14 wrap tiny muted">
          <span className="row gap-6"><Cpu size={13} /> RSS {probe.memory.rssMb} Mo · tas {probe.memory.heapUsedMb} Mo</span>
          <span className="row gap-6"><Cloud size={13} /> Node {probe.runtime.node} · {probe.runtime.env}</span>
          <span className="row gap-6">Persistance : {data.persistence.mode}</span>
        </div>
      </Card>

      <div className="grid grid-2 gap-20">
        <Card className="card-pad stack gap-10">
          <SectionHead title="Routes les plus sollicitées" />
          {!metrics.routes.length && <EmptyState title="Pas encore de trafic" description="Les compteurs apparaissent dès les premières requêtes." icon={Activity} />}
          {metrics.routes.map((route) => (
            <div key={`${route.method}-${route.route}`} className="stack gap-4">
              <div className="row gap-8" style={{ justifyContent: 'space-between' }}>
                <span className="small mono" title={route.route}>{route.method} {route.route}</span>
                <span className="tiny muted">{formatNumber(route.count)} · {route.avgMs} ms</span>
              </div>
              <ProgressBar
                value={Math.min(100, Math.round((route.avgMs / Math.max(budgets.api, 1)) * 100))}
                tone={route.avgMs > budgets.api ? 'danger' : route.avgMs > budgets.api / 2 ? 'amber' : 'primary'}
              />
            </div>
          ))}
        </Card>

        <Card className="card-pad stack gap-10">
          <SectionHead title="Dernières erreurs" />
          {!metrics.errors.length && (
            <EmptyState title="Aucune erreur 5xx" description="La plateforme répond normalement." icon={CheckCircle2} />
          )}
          {metrics.errors.map((error, index) => (
            <div key={`${error.at}-${index}`} className="stack gap-2">
              <div className="row gap-8" style={{ justifyContent: 'space-between' }}>
                <span className="small mono">{error.method} {error.route}</span>
                <Badge tone="danger">{error.status}</Badge>
              </div>
              <span className="tiny muted">{relativeTime(error.at)} · {error.ms} ms</span>
            </div>
          ))}
        </Card>
      </div>

      <Card className="card-pad stack gap-10">
        <SectionHead title="Trafic des dernières 24 heures" />
        {!metrics.timeline.length && <p className="small muted">Aucun relevé consolidé pour le moment (agrégation chaque minute).</p>}
        <div className="row gap-4" style={{ alignItems: 'flex-end', height: 120 }}>
          {metrics.timeline.map((point) => {
            const max = Math.max(...metrics.timeline.map((item) => item.count), 1);
            return (
              <div key={point.hour} className="grow" title={`${point.hour}h — ${point.count} requêtes · ${point.avgMs} ms`}>
                <div
                  style={{
                    height: `${Math.max(6, Math.round((point.count / max) * 100))}%`,
                    borderRadius: 4,
                    background: point.errors ? 'var(--danger)' : 'var(--primary)',
                    opacity: 0.85,
                  }}
                />
              </div>
            );
          })}
        </div>
        <div className="row gap-8 tiny muted">
          <span className="row gap-4"><TrendingDown size={12} /> <StaticText source={p95Ok ? 'Latence dans le budget' : 'Latence au-dessus du budget mobile'} /></span>
          <span>· {metrics.persistedBuckets} relevés persistés</span>
        </div>
      </Card>
    </div>
  );
}
