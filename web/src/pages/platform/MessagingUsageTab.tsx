import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Gauge, MessageSquare, Mail, ChevronRight, X, Inbox } from 'lucide-react';
import { get } from '../../lib/api';
import { Badge, Button, Card, EmptyState, StatCard, TableSkeleton, Tabs } from '../../components/ui';
import type { Tone } from '../../components/tone';
import { formatNumber, formatDateTime } from '../../lib/format';

/**
 * Consommation des messages par établissement (super-administration).
 *
 * Lecture seule : combien de SMS et d'e-mails chaque établissement a envoyés
 * aujourd'hui, ce mois, cette année et au total, afin de piloter et facturer
 * les services. Aucun contenu de message n'est exposé ; l'historique masque les
 * destinataires. Les périodes sont calculées en UTC côté serveur.
 */

type Usage = { day: number; month: number; year: number; total: number; failed: number };
type Establishment = {
  tenantId: string | null;
  name: string | null;
  status: string | null;
  sms: Usage;
  email: Usage;
  totalSent: number;
};
type UsageResponse = {
  generatedAt: string;
  period: { day: string; month: string; year: string };
  establishments: Establishment[];
  totals: { sms: Usage; email: Usage };
};
type LogItem = {
  id: string; channel: 'sms' | 'email'; recipient: string;
  label: string | null; status: string; createdAt: string; sentAt: string | null;
};
type LogResponse = { tenantId: string; name: string | null; items: LogItem[] };

type Period = 'day' | 'month' | 'year' | 'total';
type Translate = (text: string, values?: Readonly<Record<string, string | number>>) => string;

export function MessagingUsageTab() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT: Translate = (text, values) => translateStaticUI(__snaLanguage, text, values);
  const [period, setPeriod] = useState<Period>('month');
  const [selected, setSelected] = useState<Establishment | null>(null);

  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'messaging-usage'],
    queryFn: () => get<UsageResponse>('/platform/messaging-usage'),
  });

  const periodLabel: Record<Period, string> = {
    day: __snaT('Aujourd’hui'), month: __snaT('Ce mois'), year: __snaT('Cette année'), total: __snaT('Total'),
  };

  const rows = data?.establishments ?? [];
  const sorted = [...rows].sort((a, b) => (b.sms[period] + b.email[period]) - (a.sms[period] + a.email[period]));
  const grandTotal = (channel: 'sms' | 'email', p: Period) => data?.totals[channel][p] ?? 0;

  return (
    <div className="stack gap-20">
      <div className="plat-section-head">
        <div>
          <h2 className="row gap-8" style={{ alignItems: 'center' }}><Gauge size={20} /> {__snaT('Consommation des messages')}</h2>
          <p className="small muted">{__snaT('Suivez, par établissement, les SMS et e-mails envoyés par jour, par mois et par année. Les échecs sont comptés à part et aucun contenu de message n’est affiché.')}</p>
        </div>
      </div>

      <div className="grid grid-4">
        <StatCard label={`${__snaT('SMS')} · ${__snaT('Aujourd’hui')}`} value={formatNumber(grandTotal('sms', 'day'))} icon={MessageSquare} loading={isLoading} foot={__snaT('{count} ce mois', { count: formatNumber(grandTotal('sms', 'month')) })} />
        <StatCard label={`${__snaT('SMS')} · ${__snaT('Cette année')}`} value={formatNumber(grandTotal('sms', 'year'))} icon={MessageSquare} tone="info" loading={isLoading} foot={__snaT('{count} au total', { count: formatNumber(grandTotal('sms', 'total')) })} />
        <StatCard label={`${__snaT('E-mails')} · ${__snaT('Aujourd’hui')}`} value={formatNumber(grandTotal('email', 'day'))} icon={Mail} tone="violet" loading={isLoading} foot={__snaT('{count} ce mois', { count: formatNumber(grandTotal('email', 'month')) })} />
        <StatCard label={`${__snaT('E-mails')} · ${__snaT('Cette année')}`} value={formatNumber(grandTotal('email', 'year'))} icon={Mail} tone="violet" loading={isLoading} foot={__snaT('{count} au total', { count: formatNumber(grandTotal('email', 'total')) })} />
      </div>

      <Card>
        <div className="row gap-12" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>{__snaT('Par établissement')}</h3>
          <Tabs<Period>
            translateLabels={false}
            value={period}
            onChange={setPeriod}
            options={[
              { value: 'day', label: periodLabel.day },
              { value: 'month', label: periodLabel.month },
              { value: 'year', label: periodLabel.year },
              { value: 'total', label: periodLabel.total },
            ]}
          />
        </div>

        {isLoading ? <TableSkeleton rows={6} /> : sorted.length === 0 ? (
          <EmptyState icon={Inbox} title={__snaT('Aucun message envoyé')} description={__snaT('Dès qu’un établissement enverra des SMS ou des e-mails, sa consommation apparaîtra ici.')} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT('Établissement')}</th>
                  <th className="num">{`${__snaT('SMS')} · ${periodLabel[period]}`}</th>
                  <th className="num">{`${__snaT('E-mails')} · ${periodLabel[period]}`}</th>
                  <th className="num">{__snaT('Total messages')}</th>
                  <th className="num">{__snaT('Échecs')}</th>
                  <th aria-hidden="true" />
                </tr>
              </thead>
              <tbody>
                {sorted.map((row) => {
                  const failed = row.sms.failed + row.email.failed;
                  return (
                    <tr key={row.tenantId ?? 'plateforme'} className="usage-row" onClick={() => setSelected(row)}
                      tabIndex={0} role="button" onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelected(row); } }}>
                      <td>
                        {row.name || __snaT('Plateforme (sans établissement)')}
                        {row.status && row.status !== 'plateforme' && <>{' '}<Badge tone="neutral">{row.status}</Badge></>}
                      </td>
                      <td className="num">{formatNumber(row.sms[period])}</td>
                      <td className="num">{formatNumber(row.email[period])}</td>
                      <td className="num"><strong>{formatNumber(row.sms[period] + row.email[period])}</strong></td>
                      <td className="num">{failed > 0 ? <span style={{ color: 'var(--danger)' }}>{formatNumber(failed)}</span> : '—'}</td>
                      <td className="num"><ChevronRight size={16} aria-hidden="true" /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {data?.generatedAt && <p className="small muted" style={{ marginTop: 10 }}>{__snaT('Périodes calculées en UTC. Mis à jour le {date}.', { date: formatDateTime(data.generatedAt) })}</p>}
      </Card>

      {selected && <HistoryPanel establishment={selected} onClose={() => setSelected(null)} __snaT={__snaT} />}
    </div>
  );
}

function HistoryPanel({ establishment, onClose, __snaT }: {
  establishment: Establishment;
  onClose: () => void;
  __snaT: Translate;
}) {
  const id = establishment.tenantId ?? 'plateforme';
  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'messaging-usage', id],
    queryFn: () => get<LogResponse>(`/platform/messaging-usage/${encodeURIComponent(id)}`),
  });

  const statusTone = (status: string): Tone => {
    if (status === 'envoye') return 'success';
    if (status === 'echec') return 'danger';
    if (status === 'simule' || status === 'en_attente') return 'warning';
    return 'neutral';
  };
  const statusLabel = (status: string) => {
    if (status === 'envoye') return __snaT('Envoyé');
    if (status === 'echec') return __snaT('Échec');
    if (status === 'simule') return __snaT('Simulé');
    if (status === 'en_attente') return __snaT('En attente');
    return status;
  };

  return (
    <Card>
      <div className="row gap-12" style={{ justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: 12 }}>
        <div>
          <h3 style={{ margin: 0 }}>{__snaT('Historique des messages')}</h3>
          <p className="small muted">{`${establishment.name || __snaT('Plateforme (sans établissement)')} · ${__snaT('80 messages les plus récents, destinataires masqués.')}`}</p>
        </div>
        <Button variant="ghost" icon={X} onClick={onClose}>{__snaT('Fermer')}</Button>
      </div>
      {isLoading ? <TableSkeleton rows={5} /> : !data || data.items.length === 0 ? (
        <EmptyState icon={Inbox} title={__snaT('Aucun message')} description={__snaT('Cet établissement n’a encore envoyé aucun message.')} />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{__snaT('Date')}</th>
                <th>{__snaT('Canal')}</th>
                <th>{__snaT('Destinataire')}</th>
                <th>{__snaT('Objet / type')}</th>
                <th>{__snaT('Statut')}</th>
              </tr>
            </thead>
            <tbody>
              {data.items.map((item) => (
                <tr key={`${item.channel}-${item.id}`}>
                  <td>{formatDateTime(item.createdAt)}</td>
                  <td>
                    <span className="row gap-6" style={{ alignItems: 'center' }}>
                      {item.channel === 'sms' ? <MessageSquare size={14} aria-hidden="true" /> : <Mail size={14} aria-hidden="true" />}
                      {item.channel === 'sms' ? __snaT('SMS') : __snaT('E-mail')}
                    </span>
                  </td>
                  <td>{item.recipient}</td>
                  <td>{item.label || '—'}</td>
                  <td><Badge tone={statusTone(item.status)}>{statusLabel(item.status)}</Badge></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
