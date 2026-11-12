import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowRight, BarChart3, Download, GraduationCap, Lightbulb, Phone,
  RefreshCw, ShieldAlert, TrendingUp, Users, Wallet, UserCheck, Target,
} from 'lucide-react';
import { get } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatAverage, formatMoney, formatNumber } from '../lib/format';
import { datedFilename, downloadCsv } from '../lib/csv';
import type { AnalyticsOverview, RiskStudent } from '../lib/types';
import {
  Badge, Button, Card, EmptyState, PageHeader, ProgressBar, SectionHead, StatCard, TableSkeleton,
} from '../components/ui';
import { PresenceChart, RevenueChart, RiskBars } from '../components/charts';
import { useToast } from '../components/toast';

const RISK_TONE: Record<RiskStudent['level'], 'danger' | 'warning' | 'info' | 'neutral'> = {
  critique: 'danger',
  eleve: 'warning',
  moyen: 'info',
  faible: 'neutral',
};

const RISK_LABEL: Record<RiskStudent['level'], string> = {
  critique: 'Critique',
  eleve: 'Élevé',
  moyen: 'Modéré',
  faible: 'Faible',
};

export function Reports() {
  const { user } = useAuth();
  const toast = useToast();
  const isParent = user?.role === 'parent';

  const { data, isLoading, isError, refetch, isFetching } = useQuery({
    queryKey: ['analytics', 'overview'],
    queryFn: () => get<AnalyticsOverview>('/analytics/overview'),
    staleTime: 60_000,
  });

  const kpis = data?.kpis;
  const risk = data?.risk ?? [];

  const exportRisk = () => {
    if (!risk.length) {
      toast.info('Aucun élève à risque à exporter.');
      return;
    }
    downloadCsv(datedFilename('eleves-a-risque'), risk, [
      { header: 'Matricule', value: (row) => row.matricule },
      { header: 'Élève', value: (row) => row.name },
      { header: 'Classe', value: (row) => row.className },
      { header: 'Score de risque', value: (row) => row.score },
      { header: 'Niveau', value: (row) => RISK_LABEL[row.level] },
      { header: 'Absences (90 j)', value: (row) => row.absences },
      { header: 'Retards (90 j)', value: (row) => row.retards },
      { header: 'Impayé (FCFA)', value: (row) => Math.round(row.outstanding) },
      { header: 'Moyenne', value: (row) => row.average ?? '' },
      { header: 'Tuteur', value: (row) => row.guardianName ?? '' },
      { header: 'Téléphone', value: (row) => row.guardianPhone ?? '' },
      { header: 'Motifs', value: (row) => row.reasons.join(' · ') },
    ]);
    toast.success(`${risk.length} élève(s) exporté(s)`, 'Fichier CSV prêt à être partagé avec l’équipe.');
  };

  const insights = data?.insights ?? [];
  const series = useMemo(() => data?.series ?? [], [data]);
  const classes = data?.classes ?? [];

  if (isError) {
    return (
      <>
        <PageHeader title="Rapports & analyses" subtitle="Les indicateurs n'ont pas pu être chargés." />
        <Card>
          <EmptyState
            icon={AlertTriangle}
            title="Analyse indisponible"
            description="Vérifiez votre connexion puis relancez l'analyse."
            action={<Button variant="primary" icon={RefreshCw} onClick={() => refetch()}>Réessayer</Button>}
          />
        </Card>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Rapports & analyses"
        subtitle={`Pilotage ${data?.term ? `· ${data.term}` : ''} — 90 derniers jours${data ? ` (${data.period.from} → ${data.period.to})` : ''}`}
        actions={(
          <div className="row gap-8 wrap">
            <Button icon={RefreshCw} loading={isFetching} onClick={() => refetch()}>Actualiser</Button>
            <Button variant="primary" icon={Download} onClick={exportRisk} disabled={!risk.length}>Export élèves à risque</Button>
          </div>
        )}
      />

      <div className="grid grid-4 gap-16">
        <StatCard
          label="Effectif actif" icon={Users} tone="primary" loading={isLoading}
          value={formatNumber(kpis?.actifs ?? 0)}
          foot={<span className="small muted">{formatNumber(kpis?.effectif ?? 0)} fiches · +{kpis?.nouveaux ?? 0} sur 30 j</span>}
        />
        <StatCard
          label="Taux de présence" icon={UserCheck} tone="info" loading={isLoading}
          value={`${kpis?.presence ?? 0} %`}
          foot={<span className="small muted">{formatNumber(kpis?.presences ?? 0)} présences · {formatNumber(kpis?.absences ?? 0)} absences</span>}
        />
        <StatCard
          label="Recouvrement" icon={Wallet} tone="amber" loading={isLoading}
          value={`${kpis?.recouvrement ?? 0} %`}
          foot={<span className="small muted">{formatMoney(kpis?.encaisse ?? 0)} encaissés · {formatMoney(kpis?.impayes ?? 0)} dus</span>}
        />
        <StatCard
          label="Moyenne générale" icon={GraduationCap} tone="violet" loading={isLoading}
          value={formatAverage(kpis?.moyenne ?? null)}
          foot={<span className="small muted">{kpis?.reussite ?? 0} % ≥ 10/20 · {formatNumber(kpis?.elevesNotes ?? 0)} élèves notés</span>}
        />
      </div>

      {insights.length > 0 && (
        <div className="grid grid-2 gap-16 mt-16">
          {insights.slice(0, 4).map((insight) => (
            <Card key={insight.title} className="insight-card">
              <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
                <span className={`stat-icon ${insight.tone === 'success' ? 'primary' : insight.tone === 'danger' ? 'danger' : 'amber'}`}>
                  {insight.tone === 'success' ? <Target size={17} /> : insight.tone === 'danger' ? <ShieldAlert size={17} /> : <Lightbulb size={17} />}
                </span>
                <div className="grow">
                  <div className="card-title">{insight.title}</div>
                  <p className="small muted" style={{ margin: '4px 0 0' }}>{insight.body}</p>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <div className="grid grid-2 gap-16 mt-16">
        <Card>
          <div className="card-body">
            <SectionHead
              title="Encaissements (6 mois)"
              action={<span className="small muted">{formatMoney(kpis?.encaisse ?? 0)} au total</span>}
            />
            {isLoading ? <TableSkeleton rows={3} cols={2} /> : <RevenueChart data={series.map((row) => ({ month: row.month, total: row.encaisse }))} />}
          </div>
        </Card>
        <Card>
          <div className="card-body">
            <SectionHead
              title="Assiduité mensuelle"
              action={<Badge tone={((kpis?.presence ?? 0) >= 90 ? 'success' : (kpis?.presence ?? 0) >= 75 ? 'warning' : 'danger')}>{(kpis?.presence ?? 0)} % sur 90 j</Badge>}
            />
            {isLoading ? <TableSkeleton rows={3} cols={2} /> : <PresenceChart data={series.map((row) => ({ month: row.month, presence: row.presence }))} />}
          </div>
        </Card>
      </div>

      <div className="grid grid-2 gap-16 mt-16">
        <Card>
          <div className="card-body">
            <SectionHead title="Classes" action={<Link className="link-arrow small" to="/app/classes">Toutes les classes <ArrowRight size={13} /></Link>} />
            {isLoading ? <TableSkeleton rows={5} cols={4} /> : classes.length === 0 ? (
              <EmptyState icon={BarChart3} title="Aucune classe" description="Créez des classes pour suivre leur performance." />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th>Classe</th><th>Effectif</th><th>Moyenne</th><th>Présence</th><th>Recouvrement</th></tr>
                  </thead>
                  <tbody>
                    {classes.slice(0, 8).map((klass) => (
                      <tr key={klass.id}>
                        <td>
                          <div className="strong">{klass.name}</div>
                          <div className="small muted">{klass.level}</div>
                        </td>
                        <td className="num">{klass.actifs}</td>
                        <td className="num">{formatAverage(klass.moyenne)}</td>
                        <td>{klass.presence === null ? <span className="muted">—</span> : <Badge tone={klass.presence >= 90 ? 'success' : klass.presence >= 75 ? 'warning' : 'danger'}>{klass.presence} %</Badge>}</td>
                        <td style={{ minWidth: 120 }}>
                          {klass.recouvrement === null ? <span className="muted small">—</span> : (
                            <div className="stack gap-4">
                              <ProgressBar value={klass.recouvrement} tone={klass.recouvrement >= 80 ? 'primary' : klass.recouvrement >= 60 ? 'amber' : 'danger'} />
                              <span className="small muted">{klass.recouvrement} %</span>
                            </div>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </Card>

        <Card>
          <div className="card-body">
            <SectionHead title="Répartition des risques" action={<Badge tone="warning">{kpis?.risques ?? 0} élèves suivis</Badge>} />
            {isLoading ? <TableSkeleton rows={3} cols={2} /> : <RiskBars data={(data?.distribution ?? []).map((row) => ({ label: row.label, count: row.count, tone: row.tone }))} />}
            <div className="stack gap-8 mt-12">
              <div className="row gap-8 small muted"><TrendingUp size={14} /> Score calculé sur les absences, retards, impayés et moyennes.</div>
              {data?.bestClass && (
                <div className="row gap-8 small muted">
                  <Target size={14} /> Meilleure classe : <strong>{data.bestClass.name}</strong> ({formatAverage(data.bestClass.moyenne)})
                </div>
              )}
            </div>
          </div>
        </Card>
      </div>

      <Card className="mt-16">
        <div className="card-body">
          <SectionHead
            title="Élèves à accompagner"
            action={(
              <div className="row gap-8">
                <Badge tone="danger">{kpis?.risquesCritiques ?? 0} critiques</Badge>
                <Badge tone="warning">{risk.filter((row) => row.level === 'eleve').length} élevés</Badge>
              </div>
            )}
          />
          {isLoading ? <TableSkeleton rows={6} cols={6} /> : risk.length === 0 ? (
            <EmptyState
              icon={Target}
              title="Aucun signal d'alerte"
              description="Tous les élèves sont suivis : aucune absence répétée, aucun impayé significatif."
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Élève</th><th>Classe</th><th>Score</th><th>Motifs</th>
                    <th>Impayé</th><th>Moyenne</th><th>Tuteur</th><th />
                  </tr>
                </thead>
                <tbody>
                  {risk.slice(0, 20).map((row) => (
                    <tr key={row.studentId}>
                      <td>
                        <div className="strong">{row.name}</div>
                        <div className="small muted">{row.matricule}</div>
                      </td>
                      <td className="small">{row.className}</td>
                      <td>
                        <div className="row gap-8" style={{ alignItems: 'center' }}>
                          <strong className="num" style={{ width: 26 }}>{row.score}</strong>
                          <Badge tone={RISK_TONE[row.level]}>{RISK_LABEL[row.level]}</Badge>
                        </div>
                      </td>
                      <td className="small muted" style={{ maxWidth: 220 }}>{row.reasons.join(' · ') || '—'}</td>
                      <td className="num small">{row.outstanding > 0 ? formatMoney(row.outstanding) : '—'}</td>
                      <td className="num small">{formatAverage(row.average)}</td>
                      <td className="small">
                        {row.guardianName ?? '—'}
                        {row.guardianPhone && (
                          <a className="small muted row gap-4" href={`tel:${row.guardianPhone.replace(/\s/g, '')}`} style={{ marginTop: 2 }}>
                            <Phone size={11} /> {row.guardianPhone}
                          </a>
                        )}
                      </td>
                      <td>
                        <Link className="btn btn-ghost btn-sm" to={`/app/presences?student=${row.studentId}`}>Suivre</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {risk.length > 20 && (
            <div className="small muted mt-12">Les {risk.length - 20} autres élèves suivis sont inclus dans l’export CSV.</div>
          )}
        </div>
      </Card>

      {!isParent && (
        <Card className="mt-16">
          <div className="card-body row gap-16 wrap" style={{ alignItems: 'center' }}>
            <div className="grow">
              <div className="card-title">Aller plus loin</div>
              <p className="small muted" style={{ margin: '4px 0 0' }}>
                Relancez les familles en retard depuis Paiements, notez les présences par scan et partagez les résultats d’un trimestre.
              </p>
            </div>
            <Link className="btn btn-primary" to="/app/paiements">Paiements <ArrowRight size={14} /></Link>
            <Link className="btn btn-secondary" to="/app/presences">Présences</Link>
            <Link className="btn btn-secondary" to="/app/resultats">Résultats</Link>
          </div>
        </Card>
      )}
    </>
  );
}
