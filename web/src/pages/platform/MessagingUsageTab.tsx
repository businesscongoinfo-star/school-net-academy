import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState, useEffect } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Gauge, MessageSquare, Mail, ChevronRight, X, Inbox, Download, Pencil, AlertTriangle, Receipt } from 'lucide-react';
import { ApiError, get, put, qs } from '../../lib/api';
import { Badge, Button, Card, EmptyState, Field, IconButton, Input, StatCard, TableSkeleton, Tabs } from '../../components/ui';
import { Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import type { Tone } from '../../components/tone';
import { formatNumber, formatDateTime } from '../../lib/format';
import { downloadCsv, datedFilename } from '../../lib/csv';

/**
 * Consommation des messages par établissement (super-administration).
 *
 * Lecture seule : combien de SMS et d'e-mails chaque établissement a envoyés
 * aujourd'hui, ce mois, cette année, au total et sur une plage de dates choisie,
 * afin de piloter et facturer les services. Export CSV, filtre par dates et
 * courbe d'évolution sur 12 mois. Aucun contenu de message n'est exposé ;
 * l'historique masque les destinataires. Les périodes sont calculées en UTC.
 */

type Usage = { day: number; month: number; year: number; total: number; failed: number; range: number };
type Rate = { sms: number; email: number };
type Billing = { enabled: boolean; currency: string; sms: number; email: number; perPlan: Record<string, { sms?: number; email?: number }> };
type Establishment = {
  tenantId: string | null;
  name: string | null;
  status: string | null;
  plan: string | null;
  quota: number | null;
  rate: Rate;
  sms: Usage;
  email: Usage;
  totalSent: number;
};
type UsageResponse = {
  generatedAt: string;
  period: { day: string; month: string; year: string };
  range: { from: string; to: string } | null;
  establishments: Establishment[];
  totals: { sms: Usage; email: Usage };
  billing: Billing;
};
type BillingConfig = { billing: Billing; plans: { id: string; name: string }[] };
type LogItem = {
  id: string; channel: 'sms' | 'email'; recipient: string;
  label: string | null; status: string; createdAt: string; sentAt: string | null;
};
type LogResponse = { tenantId: string; name: string | null; items: LogItem[] };
type MonthPoint = { month: string; sms: number; email: number };
type MonthlyResponse = { tenantId: string | null; months: MonthPoint[] };

type Period = 'day' | 'month' | 'year' | 'total' | 'range';
type Translate = (text: string, values?: Readonly<Record<string, string | number>>) => string;

export function MessagingUsageTab({ canManageQuota = false, canManageBilling = false }: { canManageQuota?: boolean; canManageBilling?: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT: Translate = (text, values) => translateStaticUI(__snaLanguage, text, values);
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const [period, setPeriod] = useState<Period>('month');
  const [selected, setSelected] = useState<Establishment | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [quotaEdit, setQuotaEdit] = useState<Establishment | null>(null);
  const [quotaValue, setQuotaValue] = useState('');
  const [billingOpen, setBillingOpen] = useState(false);
  const rangeActive = Boolean(from && to);

  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'messaging-usage', from, to],
    queryFn: () => get<UsageResponse>(`/platform/messaging-usage${qs({ from: rangeActive ? from : '', to: rangeActive ? to : '' })}`),
  });

  const saveQuota = useMutation({
    mutationFn: (payload: { tenantId: string; quota: number | null }) =>
      put<{ ok: boolean }>(`/platform/messaging-usage/${encodeURIComponent(payload.tenantId)}/quota`, { quota: payload.quota }),
    onSuccess: () => {
      success(__snaT('Quota mis à jour.'));
      setQuotaEdit(null);
      queryClient.invalidateQueries({ queryKey: ['platform', 'messaging-usage'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Mise à jour impossible.')),
  });

  const billingOn = data?.billing?.enabled ?? false;
  const currency = data?.billing?.currency ?? 'FCFA';
  const costOf = (row: Establishment, p: Period) => Math.round(row.sms[p] * row.rate.sms + row.email[p] * row.rate.email);
  const formatMoney = (amount: number) => `${formatNumber(amount)} ${currency}`;

  const monthUsed = (row: Establishment) => row.sms.month + row.email.month;
  const quotaRatio = (row: Establishment) => (row.quota && row.quota > 0 ? monthUsed(row) / row.quota : 0);
  const openQuotaEditor = (row: Establishment) => {
    setQuotaEdit(row);
    setQuotaValue(row.quota != null ? String(row.quota) : '');
  };
  const { data: monthly } = useQuery({
    queryKey: ['platform', 'messaging-usage-monthly'],
    queryFn: () => get<MonthlyResponse>('/platform/messaging-usage-monthly'),
  });

  const periodLabel: Record<Period, string> = {
    day: __snaT('Aujourd’hui'), month: __snaT('Ce mois'), year: __snaT('Cette année'),
    total: __snaT('Total'), range: __snaT('Plage'),
  };
  const effectivePeriod: Period = period === 'range' && !rangeActive ? 'month' : period;

  const rows = data?.establishments ?? [];
  const sorted = [...rows].sort((a, b) => (b.sms[effectivePeriod] + b.email[effectivePeriod]) - (a.sms[effectivePeriod] + a.email[effectivePeriod]));
  const grandTotal = (channel: 'sms' | 'email', p: Period) => data?.totals[channel][p] ?? 0;
  const overQuota = rows.filter((r) => r.quota && r.quota > 0 && monthUsed(r) >= r.quota);
  const totalCost = (p: Period) => rows.reduce((sum, r) => sum + costOf(r, p), 0);

  const periodOptions: { value: Period; label: string }[] = [
    { value: 'day', label: periodLabel.day },
    { value: 'month', label: periodLabel.month },
    { value: 'year', label: periodLabel.year },
    { value: 'total', label: periodLabel.total },
    ...(rangeActive ? [{ value: 'range' as Period, label: periodLabel.range }] : []),
  ];

  const exportCsv = () => {
    downloadCsv(
      datedFilename('consommation-messages'),
      sorted,
      [
        { header: __snaT('Établissement'), value: (r) => r.name || __snaT('Plateforme (sans établissement)') },
        { header: __snaT('Statut'), value: (r) => r.status ?? '' },
        { header: `${__snaT('SMS')} · ${__snaT('Aujourd’hui')}`, value: (r) => r.sms.day },
        { header: `${__snaT('SMS')} · ${__snaT('Ce mois')}`, value: (r) => r.sms.month },
        { header: `${__snaT('SMS')} · ${__snaT('Cette année')}`, value: (r) => r.sms.year },
        { header: `${__snaT('SMS')} · ${__snaT('Total')}`, value: (r) => r.sms.total },
        { header: `${__snaT('SMS')} · ${__snaT('Échecs')}`, value: (r) => r.sms.failed },
        { header: `${__snaT('E-mails')} · ${__snaT('Aujourd’hui')}`, value: (r) => r.email.day },
        { header: `${__snaT('E-mails')} · ${__snaT('Ce mois')}`, value: (r) => r.email.month },
        { header: `${__snaT('E-mails')} · ${__snaT('Cette année')}`, value: (r) => r.email.year },
        { header: `${__snaT('E-mails')} · ${__snaT('Total')}`, value: (r) => r.email.total },
        { header: `${__snaT('E-mails')} · ${__snaT('Échecs')}`, value: (r) => r.email.failed },
        ...(rangeActive ? [
          { header: `${__snaT('SMS')} · ${__snaT('Plage')} (${from}→${to})`, value: (r: Establishment) => r.sms.range },
          { header: `${__snaT('E-mails')} · ${__snaT('Plage')} (${from}→${to})`, value: (r: Establishment) => r.email.range },
        ] : []),
        ...(billingOn ? [
          { header: `${__snaT('Tarif SMS')} (${currency})`, value: (r: Establishment) => r.rate.sms },
          { header: `${__snaT('Tarif e-mail')} (${currency})`, value: (r: Establishment) => r.rate.email },
          { header: `${__snaT('Coût estimé')} · ${periodLabel[effectivePeriod]} (${currency})`, value: (r: Establishment) => costOf(r, effectivePeriod) },
        ] : []),
      ],
    );
  };

  return (
    <div className="stack gap-20">
      <div className="plat-section-head">
        <div>
          <h2 className="row gap-8" style={{ alignItems: 'center' }}><Gauge size={20} /> {__snaT('Consommation des messages')}</h2>
          <p className="small muted">{__snaT('Suivez, par établissement, les SMS et e-mails envoyés par jour, par mois et par année. Les échecs sont comptés à part et aucun contenu de message n’est affiché.')}</p>
        </div>
      </div>

      {overQuota.length > 0 && (
        <div className="usage-alert" role="status">
          <AlertTriangle size={18} aria-hidden="true" />
          <div>
            <strong>{__snaT('{count} établissement(s) au-dessus de leur quota mensuel.', { count: overQuota.length })}</strong>
            <div className="small">{overQuota.slice(0, 6).map((r) => `${r.name || __snaT('Plateforme (sans établissement)')} (${formatNumber(monthUsed(r))}/${formatNumber(r.quota ?? 0)})`).join(' · ')}</div>
          </div>
        </div>
      )}

      <div className="grid grid-4">
        <StatCard label={`${__snaT('SMS')} · ${__snaT('Aujourd’hui')}`} value={formatNumber(grandTotal('sms', 'day'))} icon={MessageSquare} loading={isLoading} foot={__snaT('{count} ce mois', { count: formatNumber(grandTotal('sms', 'month')) })} />
        <StatCard label={`${__snaT('SMS')} · ${__snaT('Cette année')}`} value={formatNumber(grandTotal('sms', 'year'))} icon={MessageSquare} tone="info" loading={isLoading} foot={__snaT('{count} au total', { count: formatNumber(grandTotal('sms', 'total')) })} />
        <StatCard label={`${__snaT('E-mails')} · ${__snaT('Aujourd’hui')}`} value={formatNumber(grandTotal('email', 'day'))} icon={Mail} tone="violet" loading={isLoading} foot={__snaT('{count} ce mois', { count: formatNumber(grandTotal('email', 'month')) })} />
        <StatCard label={`${__snaT('E-mails')} · ${__snaT('Cette année')}`} value={formatNumber(grandTotal('email', 'year'))} icon={Mail} tone="violet" loading={isLoading} foot={__snaT('{count} au total', { count: formatNumber(grandTotal('email', 'total')) })} />
      </div>

      {billingOn && (
        <div className="usage-billing-banner">
          <Receipt size={18} aria-hidden="true" />
          <div>
            <strong>{__snaT('Coût estimé des messages')}</strong>
            <div className="small">{__snaT('Ce mois : {month} · Cette année : {year}', { month: formatMoney(totalCost('month')), year: formatMoney(totalCost('year')) })}</div>
          </div>
        </div>
      )}

      {monthly && (monthly.months.some((m) => m.sms + m.email > 0)) && (
        <Card>
          <h3 style={{ marginTop: 0 }}>{__snaT('Évolution (12 derniers mois)')}</h3>
          <MonthlyChart data={monthly.months} __snaT={__snaT} />
        </Card>
      )}

      <Card>
        <div className="row gap-12" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', marginBottom: 12 }}>
          <h3 style={{ margin: 0 }}>{__snaT('Par établissement')}</h3>
          <div className="row gap-12" style={{ alignItems: 'flex-end', flexWrap: 'wrap' }}>
            <Field label={__snaT('Du')} className="field-inline"><Input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label={__snaT('Au')} className="field-inline"><Input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></Field>
            {rangeActive && <Button variant="ghost" icon={X} onClick={() => { setFrom(''); setTo(''); if (period === 'range') setPeriod('month'); }}>{__snaT('Effacer')}</Button>}
            {canManageBilling && <Button variant="ghost" icon={Receipt} onClick={() => setBillingOpen(true)}>{__snaT('Tarifs des messages')}</Button>}
            <Button variant="secondary" icon={Download} onClick={exportCsv} disabled={sorted.length === 0}>{__snaT('Exporter (CSV)')}</Button>
          </div>
        </div>
        <div className="row" style={{ justifyContent: 'flex-end', marginBottom: 12 }}>
          <Tabs<Period> translateLabels={false} value={effectivePeriod} onChange={setPeriod} options={periodOptions} />
        </div>

        {isLoading ? <TableSkeleton rows={6} /> : sorted.length === 0 ? (
          <EmptyState icon={Inbox} title={__snaT('Aucun message envoyé')} description={__snaT('Dès qu’un établissement enverra des SMS ou des e-mails, sa consommation apparaîtra ici.')} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT('Établissement')}</th>
                  <th className="num">{`${__snaT('SMS')} · ${periodLabel[effectivePeriod]}`}</th>
                  <th className="num">{`${__snaT('E-mails')} · ${periodLabel[effectivePeriod]}`}</th>
                  <th className="num">{__snaT('Total messages')}</th>
                  {billingOn && <th className="num">{`${__snaT('Coût estimé')} · ${periodLabel[effectivePeriod]}`}</th>}
                  <th className="num">{__snaT('Échecs')}</th>
                  <th className="num">{__snaT('Quota (mois)')}</th>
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
                      <td className="num">{formatNumber(row.sms[effectivePeriod])}</td>
                      <td className="num">{formatNumber(row.email[effectivePeriod])}</td>
                      <td className="num"><strong>{formatNumber(row.sms[effectivePeriod] + row.email[effectivePeriod])}</strong></td>
                      {billingOn && <td className="num">{costOf(row, effectivePeriod) > 0 ? formatMoney(costOf(row, effectivePeriod)) : '—'}</td>}
                      <td className="num">{failed > 0 ? <span style={{ color: 'var(--danger)' }}>{formatNumber(failed)}</span> : '—'}</td>
                      <td className="num" onClick={(e) => { if (canManageQuota && row.tenantId) { e.stopPropagation(); openQuotaEditor(row); } }}>
                        {row.quota && row.quota > 0 ? (
                          <span className={`quota-chip${quotaRatio(row) >= 1 ? ' over' : quotaRatio(row) >= 0.8 ? ' near' : ''}`}>
                            {formatNumber(monthUsed(row))} / {formatNumber(row.quota)}
                          </span>
                        ) : <span className="muted">—</span>}
                        {canManageQuota && row.tenantId && <IconButton icon={Pencil} label={__snaT('Modifier le quota')} size={14} onClick={(e) => { e.stopPropagation(); openQuotaEditor(row); }} />}
                      </td>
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

      {billingOpen && canManageBilling && <BillingModal onClose={() => setBillingOpen(false)} __snaT={__snaT} />}

      {selected && <HistoryPanel establishment={selected} onClose={() => setSelected(null)} __snaT={__snaT} />}

      {quotaEdit && (
        <Modal open onClose={() => setQuotaEdit(null)} title={__snaT('Quota mensuel de messages')}>
          <div className="stack gap-16">
            <p className="small muted">{__snaT('Plafond mensuel de messages (SMS + e-mails) pour {name}. Laissez vide pour aucun plafond. Au dépassement, les propriétaires reçoivent une alerte.', { name: quotaEdit.name || __snaT('Plateforme (sans établissement)') })}</p>
            <Field label={__snaT('Quota (messages par mois)')} htmlFor="quota-input">
              <Input id="quota-input" type="number" min={0} step={1} value={quotaValue}
                placeholder={__snaT('Aucun plafond')}
                onChange={(e) => setQuotaValue(e.target.value)} />
            </Field>
            <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setQuotaEdit(null)}>{__snaT('Annuler')}</Button>
              <Button variant="primary" loading={saveQuota.isPending}
                onClick={() => quotaEdit.tenantId && saveQuota.mutate({ tenantId: quotaEdit.tenantId, quota: quotaValue.trim() === '' ? null : Number(quotaValue) })}>
                {__snaT('Enregistrer')}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}

/**
 * Réglage de la tarification à l'usage des messages : un tarif par SMS et par
 * e-mail, avec un tarif par offre facultatif qui prime sur le tarif par défaut.
 */
function BillingModal({ onClose, __snaT }: { onClose: () => void; __snaT: Translate }) {
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'message-billing'],
    queryFn: () => get<BillingConfig>('/platform/message-billing'),
  });

  const [enabled, setEnabled] = useState(false);
  const [currency, setCurrency] = useState('FCFA');
  const [sms, setSms] = useState('');
  const [email, setEmail] = useState('');
  const [perPlan, setPerPlan] = useState<Record<string, { sms: string; email: string }>>({});
  const [seeded, setSeeded] = useState(false);

  useEffect(() => {
    if (!data || seeded) return;
    const b = data.billing;
    setEnabled(b.enabled);
    setCurrency(b.currency);
    setSms(b.sms ? String(b.sms) : '');
    setEmail(b.email ? String(b.email) : '');
    const pp: Record<string, { sms: string; email: string }> = {};
    for (const [id, r] of Object.entries(b.perPlan || {})) pp[id] = { sms: r.sms != null ? String(r.sms) : '', email: r.email != null ? String(r.email) : '' };
    setPerPlan(pp);
    setSeeded(true);
  }, [data, seeded]);

  const setPlanRate = (planId: string, field: 'sms' | 'email', value: string) =>
    setPerPlan((prev) => {
      const current = prev[planId] ?? { sms: '', email: '' };
      return { ...prev, [planId]: { ...current, [field]: value } };
    });

  const save = useMutation({
    mutationFn: () => {
      const cleanPerPlan: Record<string, { sms?: number; email?: number }> = {};
      for (const [id, r] of Object.entries(perPlan)) {
        const entry: { sms?: number; email?: number } = {};
        if (r.sms.trim() !== '') entry.sms = Number(r.sms);
        if (r.email.trim() !== '') entry.email = Number(r.email);
        if (Object.keys(entry).length) cleanPerPlan[id] = entry;
      }
      return put<{ ok: boolean }>('/platform/message-billing', {
        enabled, currency: currency.trim() || 'FCFA',
        sms: sms.trim() === '' ? 0 : Number(sms),
        email: email.trim() === '' ? 0 : Number(email),
        perPlan: cleanPerPlan,
      });
    },
    onSuccess: () => {
      success(__snaT('Tarifs enregistrés.'));
      queryClient.invalidateQueries({ queryKey: ['platform', 'messaging-usage'] });
      queryClient.invalidateQueries({ queryKey: ['platform', 'message-billing'] });
      onClose();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Mise à jour impossible.')),
  });

  return (
    <Modal open onClose={onClose} title={__snaT('Tarifs des messages')} wide>
      {isLoading ? <TableSkeleton rows={4} /> : (
        <div className="stack gap-16">
          <p className="small muted">{__snaT('Définissez un tarif par SMS et par e-mail pour estimer le coût des messages consommés par chaque établissement. Un tarif par offre, s’il est renseigné, prime sur le tarif par défaut.')}</p>
          <label className="row gap-8" style={{ alignItems: 'center' }}>
            <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
            <span>{__snaT('Activer la facturation à l’usage des messages')}</span>
          </label>
          <div className="grid grid-3">
            <Field label={__snaT('Devise')} htmlFor="bill-currency"><Input id="bill-currency" value={currency} maxLength={8} onChange={(e) => setCurrency(e.target.value)} /></Field>
            <Field label={__snaT('Tarif SMS (par défaut)')} htmlFor="bill-sms"><Input id="bill-sms" type="number" min={0} step="0.01" value={sms} placeholder="0" onChange={(e) => setSms(e.target.value)} /></Field>
            <Field label={__snaT('Tarif e-mail (par défaut)')} htmlFor="bill-email"><Input id="bill-email" type="number" min={0} step="0.01" value={email} placeholder="0" onChange={(e) => setEmail(e.target.value)} /></Field>
          </div>
          {data && data.plans.length > 0 && (
            <div>
              <h4 style={{ margin: '4px 0 8px' }}>{__snaT('Tarifs par offre (facultatif)')}</h4>
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>{__snaT('Offre')}</th>
                      <th className="num">{__snaT('Tarif SMS')}</th>
                      <th className="num">{__snaT('Tarif e-mail')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.plans.map((plan) => (
                      <tr key={plan.id}>
                        <td>{plan.name}</td>
                        <td className="num"><Input type="number" min={0} step="0.01" value={perPlan[plan.id]?.sms ?? ''} placeholder={sms || '0'} onChange={(e) => setPlanRate(plan.id, 'sms', e.target.value)} /></td>
                        <td className="num"><Input type="number" min={0} step="0.01" value={perPlan[plan.id]?.email ?? ''} placeholder={email || '0'} onChange={(e) => setPlanRate(plan.id, 'email', e.target.value)} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
          <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={onClose}>{__snaT('Annuler')}</Button>
            <Button variant="primary" loading={save.isPending} onClick={() => save.mutate()}>{__snaT('Enregistrer')}</Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Graphique à barres groupées (SMS + e-mails) sur 12 mois, en SVG accessible. */
function MonthlyChart({ data, __snaT }: { data: MonthPoint[]; __snaT: Translate }) {
  const W = 760, H = 200, padL = 36, padB = 26, padT = 10, padR = 8;
  const max = Math.max(1, ...data.map((m) => Math.max(m.sms, m.email)));
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const groupW = plotW / data.length;
  const barW = Math.max(3, Math.min(14, (groupW - 6) / 2));
  const yFor = (v: number) => padT + plotH - (v / max) * plotH;
  const monthShort = (m: string) => {
    const [, mm] = m.split('-');
    return ['jan', 'fév', 'mar', 'avr', 'mai', 'jui', 'jui', 'aoû', 'sep', 'oct', 'nov', 'déc'][Number(mm) - 1] ?? mm;
  };
  const ticks = [0, Math.round(max / 2), max];

  return (
    <div>
      <div className="row gap-16 small muted" style={{ marginBottom: 6 }}>
        <span className="row gap-6" style={{ alignItems: 'center' }}><span style={{ width: 10, height: 10, borderRadius: 2, background: 'var(--accent)' }} /> {__snaT('SMS')}</span>
        <span className="row gap-6" style={{ alignItems: 'center' }}><span style={{ width: 10, height: 10, borderRadius: 2, background: 'var(--violet)' }} /> {__snaT('E-mails')}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={__snaT('Évolution (12 derniers mois)')} style={{ maxWidth: '100%' }}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={padL} x2={W - padR} y1={yFor(t)} y2={yFor(t)} stroke="var(--border)" strokeWidth="1" />
            <text x={padL - 6} y={yFor(t) + 3} textAnchor="end" fontSize="9" fill="var(--ink-400)">{t}</text>
          </g>
        ))}
        {data.map((m, i) => {
          const gx = padL + i * groupW + (groupW - barW * 2 - 2) / 2;
          return (
            <g key={m.month}>
              <rect x={gx} y={yFor(m.sms)} width={barW} height={Math.max(0, padT + plotH - yFor(m.sms))} fill="var(--accent)" rx="1">
                <title>{`${m.month} · ${__snaT('SMS')}: ${m.sms}`}</title>
              </rect>
              <rect x={gx + barW + 2} y={yFor(m.email)} width={barW} height={Math.max(0, padT + plotH - yFor(m.email))} fill="var(--violet)" rx="1">
                <title>{`${m.month} · ${__snaT('E-mails')}: ${m.email}`}</title>
              </rect>
              <text x={padL + i * groupW + groupW / 2} y={H - 8} textAnchor="middle" fontSize="9" fill="var(--ink-400)">{monthShort(m.month)}</text>
            </g>
          );
        })}
      </svg>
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
  const { data: monthly } = useQuery({
    queryKey: ['platform', 'messaging-usage-monthly', id],
    queryFn: () => get<MonthlyResponse>(`/platform/messaging-usage-monthly${qs({ tenantId: id })}`),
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
      {monthly && monthly.months.some((m) => m.sms + m.email > 0) && (
        <div style={{ marginBottom: 16 }}><MonthlyChart data={monthly.months} __snaT={__snaT} /></div>
      )}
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
