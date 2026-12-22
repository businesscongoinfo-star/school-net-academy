import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import {
  AlertTriangle, ArrowRight, BarChart3, Download, GraduationCap, Lightbulb, Phone,
  RefreshCw, ShieldAlert, TrendingUp, Users, Wallet, UserCheck, Target, Printer, SearchX,
} from 'lucide-react';
import { get } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatAverage, formatMoney, formatNumber } from '../lib/format';
import { datedFilename, downloadCsv } from '../lib/csv';
import { downloadElementPdf } from '../lib/report-pdf';
import type { AnalyticsOverview, RiskStudent } from '../lib/types';
import {
  Badge, Button, Card, EmptyState, PageHeader, ProgressBar, SearchInput, SectionHead, Select,
  StatCard, TableSkeleton,
} from '../components/ui';
import { PresenceChart, RevenueChart, RiskBars } from '../components/charts';
import { useToast } from '../components/toast';
import { StaticText } from '../components/static-text';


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
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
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
  const canViewFinance = data?.permissions?.canViewFinance ?? false;
  const canViewAttendance = data?.permissions?.canViewAttendance ?? false;
  const canViewGrades = data?.permissions?.canViewGrades ?? false;
  const canViewStudents = data?.permissions?.canViewStudents ?? false;
  const canViewGuardianContacts = data?.permissions?.canViewGuardianContacts ?? false;
  const availableRiskSignals = [
    canViewAttendance ? 'assiduité' : null,
    canViewFinance ? 'frais' : null,
    canViewGrades ? 'résultats' : null,
  ].filter(Boolean).join(', ');

  /* Recherche rapide : le filtre s'applique instantanément, sans nouvel appel
     réseau — la liste des élèves à accompagner est déjà chargée. */
  const [search, setSearch] = useState('');
  const [riskClass, setRiskClass] = useState('');
  const [riskLevel, setRiskLevel] = useState('');
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);
  const reportRef = useRef<HTMLDivElement>(null);

  const classNames = useMemo(
    () => Array.from(new Set(risk.map((row) => row.className).filter(Boolean))).sort((a, b) => a.localeCompare(b)),
    [risk],
  );

  const riskFiltered = useMemo(() => {
    const term = search.trim().toLowerCase();
    return risk.filter((row) => {
      if (riskClass && row.className !== riskClass) return false;
      if (riskLevel && row.level !== riskLevel) return false;
      if (!term) return true;
      return [row.name, row.matricule, row.className, row.guardianName, row.guardianPhone, row.reasons.join(' ')]
        .filter(Boolean)
        .some((value) => String(value).toLowerCase().includes(term));
    });
  }, [risk, search, riskClass, riskLevel]);

  const hasRiskFilters = Boolean(search.trim() || riskClass || riskLevel);

  const exportRisk = () => {
    if (!risk.length) {
      toast.info('Aucun élève à risque à exporter.');
      return;
    }
    const columns = [
      { header: 'Matricule', value: (row: RiskStudent) => row.matricule },
      { header: 'Élève', value: (row: RiskStudent) => row.name },
      { header: 'Classe', value: (row: RiskStudent) => row.className },
      { header: 'Score de risque', value: (row: RiskStudent) => row.score },
      { header: 'Niveau', value: (row: RiskStudent) => __snaT(RISK_LABEL[row.level]) },
      ...(canViewAttendance ? [
        { header: 'Absences (90 j)', value: (row: RiskStudent) => row.absences ?? '' },
        { header: 'Retards (90 j)', value: (row: RiskStudent) => row.retards ?? '' },
      ] : []),
      ...(canViewFinance ? [{ header: 'Impayé (FCFA)', value: (row: RiskStudent) => row.outstanding ?? '' }] : []),
      ...(canViewGrades ? [{ header: 'Moyenne', value: (row: RiskStudent) => row.average ?? '' }] : []),
      ...(canViewGuardianContacts ? [
        { header: 'Tuteur', value: (row: RiskStudent) => row.guardianName ?? '' },
        { header: 'Téléphone', value: (row: RiskStudent) => row.guardianPhone ?? '' },
      ] : []),
      { header: 'Motifs', value: (row: RiskStudent) => row.reasons.join(' · ') },
    ];
    downloadCsv(datedFilename('eleves-a-risque'), risk, columns);
    toast.success(`${risk.length} élève(s) exporté(s)`, 'Fichier CSV prêt à être partagé avec l’équipe.');
  };

  const downloadReportPdf = async () => {
    if (!reportRef.current || isDownloadingPdf) return;
    setIsDownloadingPdf(true);
    try {
      const pages = await downloadElementPdf(
        reportRef.current,
        `rapport-analyses-${new Date().toISOString().slice(0, 10)}.pdf`,
        {
          viewportWidth: 1100,
          onClone: (clonedDocument) => {
            const style = clonedDocument.createElement('style');
            style.textContent = `
              .report-document { width: 1100px !important; max-width: none !important; margin: 0 !important; padding: 0 !important; background: #fff !important; color: #14251f !important; }
              .report-document .page-head { display: none !important; }
              .report-document .print-only { display: block !important; }
              .report-document .no-print { display: none !important; }
              .report-document .card { background: #fff !important; color: #14251f !important; border: 1px solid #d8e2de !important; box-shadow: none !important; }
              .report-document .muted { color: #64746d !important; }
              .report-document .table-wrap { overflow: visible !important; }
              .report-document .report-print-head { margin: 0 0 14px; padding: 0 0 10px; border-bottom: 2px solid #0f766e; color: #14251f; }
              .report-document table.table thead th { background: #f1f6f4 !important; color: #14251f !important; }
            `;
            clonedDocument.head.appendChild(style);
          },
        },
      );
      toast.success('PDF téléchargé', `Rapport prêt · ${pages} page${pages > 1 ? 's' : ''}.`);
    } catch (error) {
      toast.error('Téléchargement impossible', error instanceof Error ? error.message : 'Réessayez dans un instant.');
    } finally {
      setIsDownloadingPdf(false);
    }
  };

  const printReport = () => {
    const root = document.documentElement;
    root.classList.add('report-print-mode');
    let fallback: number | undefined;
    const cleanup = () => {
      root.classList.remove('report-print-mode');
      window.removeEventListener('afterprint', cleanup);
      if (fallback !== undefined) window.clearTimeout(fallback);
    };
    window.addEventListener('afterprint', cleanup);
    // Certains navigateurs mobiles omettent `afterprint`; rétablir l’interface
    // après une fenêtre généreuse évite de laisser l’état d’impression actif.
    fallback = window.setTimeout(cleanup, 120_000);
    window.print();
  };

  const insights = data?.insights ?? [];
  const series = useMemo(() => data?.series ?? [], [data]);
  const classes = data?.classes ?? [];

  if (isError) {
    return (
      <>
        <PageHeader title={__snaT("Rapports & analyses")} subtitle={<StaticText source={"Les indicateurs n'ont pas pu être chargés."} />} />
        <Card>
          <EmptyState
            icon={AlertTriangle}
            title={<StaticText source={"Analyse indisponible"} />}
            description={<StaticText source={"Vérifiez votre connexion puis relancez l'analyse."} />}
            action={<Button variant="primary" icon={RefreshCw} onClick={() => refetch()}>{__snaT("Réessayer")}</Button>}
          />
        </Card>
      </>
    );
  }

  return (
    <div ref={reportRef} className="report-document">
      <PageHeader
        title={__snaT("Rapports & analyses")}
        subtitle={`Pilotage ${data?.term ? `· ${data.term}` : ''} — 90 derniers jours${data ? ` (${data.period.from} → ${data.period.to})` : ''}`}
        actions={(
          <div className="row gap-8 wrap no-print">
            <Button icon={RefreshCw} loading={isFetching} onClick={() => refetch()}>{__snaT("Actualiser")}</Button>
            <Button icon={Printer} onClick={printReport} title={__snaT("Imprimer uniquement le rapport")} data-sna-i18n-title={"Imprimer uniquement le rapport"}>{<StaticText source={"Imprimer"} />}</Button>
            <Button variant="primary" icon={Download} loading={isDownloadingPdf} disabled={isLoading} onClick={downloadReportPdf}>{<StaticText source={"Télécharger PDF"} />}</Button>
            <Button variant="secondary" icon={Download} onClick={exportRisk} disabled={!risk.length}>{<StaticText source={"Export élèves à risque"} />}</Button>
          </div>
        )}
      />

      {/* En-tête visible seulement à l'impression : le rapport papier garde son
          contexte (établissement, période, date d'édition). */}
      <div className="print-only report-print-head">
        <div className="report-print-head-main">
          <div>
            <strong className="report-print-title">{__snaT("Rapports & analyses")}</strong>
            {user?.name && <div className="small muted"><StaticText source="Préparé par" /> {user.name}</div>}
          </div>
          <div className="report-print-date">
            <span className="tiny muted"><StaticText source="Date d’édition" /></span>
            <strong>{new Date().toLocaleDateString('fr-FR', { day: '2-digit', month: 'long', year: 'numeric' })}</strong>
          </div>
        </div>
        {data?.period && (
          <div className="small muted report-print-period">
            {<StaticText source={"Période analysée : "} />}{data.period.from} → {data.period.to}{data.term ? ` · ${data.term}` : ''}
          </div>
        )}
      </div>

      <div className="grid grid-4 gap-16">
        {canViewStudents && <StatCard
          label={<StaticText source={"Effectif actif"} />} icon={Users} tone="primary" loading={isLoading}
          value={formatNumber(kpis?.actifs ?? 0)}
          foot={<span className="small muted">{formatNumber(kpis?.effectif ?? 0)}{<StaticText source={" fiches · +"} />}{kpis?.nouveaux ?? 0}{<StaticText source={" sur 30 j"} />}</span>}
        />}
        {canViewAttendance && <StatCard
          label={__snaT("Taux de présence")} icon={UserCheck} tone="info" loading={isLoading}
          value={`${kpis?.presence ?? 0} %`}
          foot={<span className="small muted">{formatNumber(kpis?.presences ?? 0)}{<StaticText source={" présences · "} />}{formatNumber(kpis?.absences ?? 0)}{<StaticText source={" absences"} />}</span>}
        />}
        {canViewFinance && <StatCard
          label={<StaticText source={"Recouvrement"} />} icon={Wallet} tone="amber" loading={isLoading}
          value={`${kpis?.recouvrement ?? 0} %`}
          foot={<span className="small muted">{formatMoney(kpis?.encaisse ?? 0)}{<StaticText source={" encaissés · "} />}{formatMoney(kpis?.impayes ?? 0)}{<StaticText source={" dus"} />}</span>}
        />}
        {canViewGrades && <StatCard
          label={__snaT("Moyenne générale")} icon={GraduationCap} tone="violet" loading={isLoading}
          value={formatAverage(kpis?.moyenne ?? null)}
          foot={<span className="small muted">{kpis?.reussite ?? 0} % ≥ 10/20 · {formatNumber(kpis?.elevesNotes ?? 0)}{<StaticText source={" élèves notés"} />}</span>}
        />}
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

      {(canViewFinance || canViewAttendance) && <div className="grid grid-2 gap-16 mt-16">
        {canViewFinance && <Card>
          <div className="card-body">
            <SectionHead
              title={<StaticText source={"Encaissements (6 mois)"} />}
              action={<span className="small muted">{formatMoney(kpis?.encaisse ?? 0)}{<StaticText source={" au total"} />}</span>}
            />
            {isLoading ? <TableSkeleton rows={3} cols={2} /> : <RevenueChart data={series.map((row) => ({ month: row.month, total: row.encaisse ?? 0 }))} />}
          </div>
        </Card>}
        {canViewAttendance && <Card>
          <div className="card-body">
            <SectionHead
              title={<StaticText source={"Assiduité mensuelle"} />}
              action={<Badge tone={((kpis?.presence ?? 0) >= 90 ? 'success' : (kpis?.presence ?? 0) >= 75 ? 'warning' : 'danger')}>{(kpis?.presence ?? 0)}{<StaticText source={" % sur 90 j"} />}</Badge>}
            />
            {isLoading ? <TableSkeleton rows={3} cols={2} /> : <PresenceChart data={series.map((row) => ({ month: row.month, presence: row.presence }))} />}
          </div>
        </Card>}
      </div>}

      {canViewStudents && <div className="grid grid-2 gap-16 mt-16">
        <Card>
          <div className="card-body">
            <SectionHead title={__snaT("Classes")} action={!isParent ? <Link className="link-arrow small" to="/app/classes">{__snaT("Toutes les classes")} <ArrowRight size={13} /></Link> : undefined} />
            {isLoading ? <TableSkeleton rows={5} cols={4} /> : classes.length === 0 ? (
              <EmptyState icon={BarChart3} title={__snaT("Aucune classe")} description={<StaticText source={"Créez des classes pour suivre leur performance."} />} />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{__snaT("Classe")}</th>
                      <th>{__snaT("Effectif")}</th>
                      {canViewGrades && <th>{__snaT("Moyenne")}</th>}
                      {canViewAttendance && <th>{<StaticText source={"Présence"} />}</th>}
                      {canViewFinance && <th>{<StaticText source={"Recouvrement"} />}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {classes.slice(0, 8).map((klass) => (
                      <tr key={klass.id}>
                        <td>
                          <div className="strong">{klass.name}</div>
                          <div className="small muted">{klass.level}</div>
                        </td>
                        <td className="num">{klass.actifs}</td>
                        {canViewGrades && <td className="num">{formatAverage(klass.moyenne)}</td>}
                        {canViewAttendance && <td>{klass.presence === null ? <span className="muted">—</span> : <Badge tone={klass.presence >= 90 ? 'success' : klass.presence >= 75 ? 'warning' : 'danger'}>{klass.presence} %</Badge>}</td>}
                        {canViewFinance && <td style={{ minWidth: 120 }}>
                          {klass.recouvrement === null ? <span className="muted small">—</span> : (
                            <div className="stack gap-4">
                              <ProgressBar value={klass.recouvrement} tone={klass.recouvrement >= 80 ? 'primary' : klass.recouvrement >= 60 ? 'amber' : 'danger'} />
                              <span className="small muted">{klass.recouvrement} %</span>
                            </div>
                          )}
                        </td>}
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
            <SectionHead title={<StaticText source={"Répartition des risques"} />} action={availableRiskSignals ? <Badge tone="warning">{kpis?.risques ?? 0}{<StaticText source={" élèves suivis"} />}</Badge> : undefined} />
            {!availableRiskSignals ? (
              <EmptyState icon={Target} title={<StaticText source={"Analyse indisponible"} />} description={<StaticText source={"Aucun indicateur de risque n’est accessible à votre profil."} />} />
            ) : isLoading ? <TableSkeleton rows={3} cols={2} /> : <RiskBars data={(data?.distribution ?? []).map((row) => ({ label: row.label, count: row.count, tone: row.tone }))} />}
            <div className="stack gap-8 mt-12">
              {availableRiskSignals && <div className="row gap-8 small muted"><TrendingUp size={14} /><StaticText source="Score calculé à partir des données accessibles :" /> {availableRiskSignals}.</div>}
              {data?.bestClass && (
                <div className="row gap-8 small muted">
                  <Target size={14} />{<StaticText source={" Meilleure classe : "} />}<strong>{data.bestClass.name}</strong> ({formatAverage(data.bestClass.moyenne)})
                </div>
              )}
            </div>
          </div>
        </Card>
      </div>}

      {canViewStudents && <Card className="mt-16">
        <div className="card-body">
          <SectionHead
            title={<StaticText source={"Élèves à accompagner"} />}
            action={(
              <div className="row gap-8">
                <Badge tone="danger">{kpis?.risquesCritiques ?? 0}{<StaticText source={" critiques"} />}</Badge>
                <Badge tone="warning">{risk.filter((row) => row.level === 'eleve').length}{<StaticText source={" élevés"} />}</Badge>
              </div>
            )}
          />
          {risk.length > 0 && (
            <div className="filters-row no-print">
              <SearchInput
                value={search}
                onChange={setSearch}
                placeholder={canViewGuardianContacts ? "Rechercher un élève, un matricule, un tuteur…" : "Rechercher un élève, un matricule…"} data-sna-i18n-placeholder={canViewGuardianContacts ? "Rechercher un élève, un matricule, un tuteur…" : "Rechercher un élève, un matricule…"}
              />
              <Select value={riskClass} onChange={(event) => setRiskClass(event.target.value)} aria-label={__snaT("Classe")}>
                <option value="">{<StaticText source={"Toutes les classes"} />}</option>
                {classNames.map((name) => <option key={name} value={name}>{name}</option>)}
              </Select>
              <Select value={riskLevel} onChange={(event) => setRiskLevel(event.target.value)} aria-label="Niveau de risque" data-sna-i18n-aria-label={"Niveau de risque"}>
                <option value="">{<StaticText source={"Tous les niveaux"} />}</option>
                {Object.entries(RISK_LABEL).map(([key, label]) => <option key={key} value={key}>{__snaT(label)}</option>)}
              </Select>
              {hasRiskFilters && (
                <Button variant="ghost" onClick={() => { setSearch(''); setRiskClass(''); setRiskLevel(''); }}>{<StaticText source={"Réinitialiser"} />}</Button>
              )}
            </div>
          )}
          {isLoading ? <TableSkeleton rows={6} cols={6} /> : !availableRiskSignals ? (
            <EmptyState
              icon={Target}
              title={<StaticText source={"Analyse indisponible"} />}
              description={<StaticText source={"Aucun indicateur de risque n’est accessible à votre profil."} />}
            />
          ) : risk.length === 0 ? (
            <EmptyState
              icon={Target}
              title={<StaticText source={"Aucun signal d'alerte"} />}
              description={<><StaticText source={"Aucun risque détecté à partir des indicateurs accessibles : "} />{availableRiskSignals}.</>}
            />
          ) : riskFiltered.length === 0 ? (
            <EmptyState
              icon={SearchX}
              title={<StaticText source={"Aucun élève ne correspond"} />}
              description={<StaticText source={"Ajustez la recherche ou réinitialisez les filtres pour retrouver la liste complète."} />}
              action={<Button onClick={() => { setSearch(''); setRiskClass(''); setRiskLevel(''); }}>{__snaT("Réinitialiser")}</Button>}
            />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{__snaT("Élève")}</th><th>{__snaT("Classe")}</th><th>{<StaticText source={"Score"} />}</th><th>{<StaticText source={"Motifs"} />}</th>
                    {canViewFinance && <th>{<StaticText source={"Impayé"} />}</th>}
                    {canViewGrades && <th>{__snaT("Moyenne")}</th>}
                    {canViewGuardianContacts && <th>{__snaT("Tuteur")}</th>}
                    {!isParent && canViewAttendance && <th className="no-print" />}
                  </tr>
                </thead>
                <tbody>
                  {riskFiltered.slice(0, 20).map((row) => (
                    <tr key={row.studentId}>
                      <td>
                        <div className="strong">{row.name}</div>
                        <div className="small muted">{row.matricule}</div>
                      </td>
                      <td className="small">{row.className}</td>
                      <td>
                        <div className="row gap-8" style={{ alignItems: 'center' }}>
                          <strong className="num" style={{ width: 26 }}>{row.score}</strong>
                          <Badge tone={RISK_TONE[row.level]}>{__snaT(RISK_LABEL[row.level])}</Badge>
                        </div>
                      </td>
                      <td className="small muted" style={{ maxWidth: 220 }}>{row.reasons.join(' · ') || '—'}</td>
                      {canViewFinance && <td className="num small">{row.outstanding !== null && row.outstanding > 0 ? formatMoney(row.outstanding) : '—'}</td>}
                      {canViewGrades && <td className="num small">{formatAverage(row.average)}</td>}
                      {canViewGuardianContacts && <td className="small">
                        {row.guardianName ?? '—'}
                        {row.guardianPhone && (
                          <a className="small muted row gap-4" href={`tel:${row.guardianPhone.replace(/\s/g, '')}`} style={{ marginTop: 2 }}>
                            <Phone size={11} /> {row.guardianPhone}
                          </a>
                        )}
                      </td>}
                      {!isParent && canViewAttendance && <td className="no-print">
                        <Link className="btn btn-ghost btn-sm" to={`/app/presences?student=${row.studentId}`}>{<StaticText source={"Suivre"} />}</Link>
                      </td>}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {riskFiltered.length > 20 && (
            <div className="small muted mt-12">
              <StaticText source="{count} autres élèves suivis sont inclus dans l’export CSV." values={{ count: riskFiltered.length - 20 }} />
            </div>
          )}
          {risk.length > 0 && hasRiskFilters && riskFiltered.length > 0 && (
            <div className="small muted mt-8 no-print">
              <StaticText source="{filtered} élève(s) sur {total} correspondent à votre recherche." values={{ filtered: riskFiltered.length, total: risk.length }} />
            </div>
          )}
        </div>
      </Card>}

      {!isParent && (canViewFinance || canViewAttendance || canViewGrades) && (
        <Card className="mt-16">
          <div className="card-body row gap-16 wrap" style={{ alignItems: 'center' }}>
            <div className="grow">
              <div className="card-title">{<StaticText source={"Aller plus loin"} />}</div>
              <p className="small muted" style={{ margin: '4px 0 0' }}>{<StaticText source={"Relancez les familles en retard depuis Paiements, notez les présences par scan et partagez les résultats d’un trimestre."} />}</p>
            </div>
            {canViewFinance && <Link className="btn btn-primary" to="/app/paiements">{__snaT("Paiements")} <ArrowRight size={14} /></Link>}
            {canViewAttendance && <Link className="btn btn-secondary" to="/app/presences">{__snaT("Présences")}</Link>}
            {canViewGrades && <Link className="btn btn-secondary" to="/app/resultats">{__snaT("Résultats")}</Link>}
          </div>
        </Card>
      )}
    </div>
  );
}
