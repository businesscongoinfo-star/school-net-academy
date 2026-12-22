import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Banknote, CheckCircle2, Download, Percent, Plus, ReceiptText, SearchX,
  Smartphone, TrendingUp, Wallet, XCircle,
} from 'lucide-react';
import { get, post, qs, ApiError } from '../../lib/api';
import { formatDate, formatMoney } from '../../lib/format';
import { datedFilename, downloadCsv } from '../../lib/csv';
import { useAuth } from '../../lib/auth';
import { hasStaffPermission } from '../../lib/staff-permissions';
import {
  Badge, Button, Card, EmptyState, Field, Input, SearchInput, Select, StatCard, TableSkeleton,
} from '../../components/ui';
import { ConfirmDialog, Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import {
  INVOICE_STATUS, type Discount, type FeePlan, type Invoice, type InvoiceItem,
  type InvoicePayment, type InvoiceStats, type MomoIntent,
} from './types';
import { StaticText } from '../../components/static-text';


const METHODS = ['Espèces', 'Mobile Money', 'Virement bancaire', 'Chèque', 'Carte bancaire'];

const formatCurrency = (amount: number, currency: string) =>
  currency === 'XAF' ? formatMoney(amount) : `${new Intl.NumberFormat('fr-FR').format(amount)} ${currency}`;

/** Entier en unités mineures → montant affichable. */
const fromMinorUi = (minor: number, currency: string) => (currency === 'XAF' ? minor : minor / 100);

export function OverviewTab({ stats, currency }: { stats?: InvoiceStats; currency: string }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canManageFinance = hasStaffPermission(user, 'finance.manage');

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [overdueOnly, setOverdueOnly] = useState(false);
  const [openInvoice, setOpenInvoice] = useState<string | null>(null);
  const [assignOpen, setAssignOpen] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [momoOpen, setMomoOpen] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<Invoice | null>(null);

  const invoices = useQuery({
    queryKey: ['finance', 'invoices', { search, statusFilter, overdueOnly }],
    queryFn: () => get<{ items: Invoice[]; stats: InvoiceStats }>(
      `/finance/invoices${qs({ search, status: statusFilter, overdue: overdueOnly ? '1' : '' })}`,
    ),
  });

  const detail = useQuery({
    queryKey: ['finance', 'invoice', openInvoice],
    queryFn: () => get<{ invoice: Invoice; items: InvoiceItem[]; payments: InvoicePayment[] }>(
      `/finance/invoices/${openInvoice}`,
    ),
    enabled: Boolean(openInvoice),
  });

  const plans = useQuery({
    queryKey: ['finance', 'fee-plans'],
    queryFn: () => get<{ items: FeePlan[] }>('/finance/fee-plans?status=actif'),
    enabled: assignOpen,
  });
  const discounts = useQuery({
    queryKey: ['finance', 'discounts'],
    queryFn: () => get<{ items: Discount[] }>('/finance/discounts'),
    enabled: assignOpen,
  });
  const students = useQuery({
    queryKey: ['students'],
    queryFn: () => get<{ items: { id: string; firstName: string; lastName: string; className: string | null; matricule: string }[] }>('/students?limit=500'),
    enabled: assignOpen,
  });

  const items = invoices.data?.items ?? [];
  const data = stats ?? invoices.data?.stats;

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['finance'] });
    queryClient.invalidateQueries({ queryKey: ['payments'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };

  /* ------------------------------ mutations ------------------------------ */
  const [assignForm, setAssignForm] = useState({ studentId: '', planId: '', discountId: '', firstDueDate: '' });
  const [assignError, setAssignError] = useState<string | null>(null);
  const createInvoice = useMutation({
    mutationFn: () => post<{ invoice: Invoice }>('/finance/invoices', {
      studentId: assignForm.studentId,
      planId: assignForm.planId,
      discountId: assignForm.discountId || null,
      firstDueDate: assignForm.firstDueDate || undefined,
    }),
    onSuccess: (result) => {
      toast.success('Facture créée', `${result.invoice.reference} · ${formatMoney(result.invoice.net)}`);
      setAssignOpen(false);
      setAssignForm({ studentId: '', planId: '', discountId: '', firstDueDate: '' });
      invalidate();
      setOpenInvoice(result.invoice.id);
    },
    onError: (error: ApiError) => setAssignError(error.message),
  });

  const [payForm, setPayForm] = useState({ amount: '', method: 'Espèces', note: '', paidAt: '' });
  const [payError, setPayError] = useState<string | null>(null);
  const pay = useMutation({
    mutationFn: () => post<{ receipt: { number: string }; invoice: Invoice }>('/finance/payments', {
      invoiceId: openInvoice,
      amount: Number(payForm.amount),
      method: payForm.method,
      note: payForm.note || null,
      paidAt: payForm.paidAt || undefined,
    }),
    onSuccess: (result) => {
      toast.success('Encaissement enregistré', `Reçu ${result.receipt.number} · solde ${formatMoney(result.invoice.balance)}`);
      setPayOpen(false);
      setPayForm({ amount: '', method: 'Espèces', note: '', paidAt: '' });
      invalidate();
      queryClient.invalidateQueries({ queryKey: ['finance', 'invoice', openInvoice] });
    },
    onError: (error: ApiError) => setPayError(error.message),
  });

  const [momoForm, setMomoForm] = useState({ amount: '', operator: '' });
  const [momoError, setMomoError] = useState<string | null>(null);
  const momoOptions = useQuery({
    queryKey: ['finance', 'payment-operators'],
    queryFn: () => get<{ operators: { code: string; label: string; collectionBps: number; payoutBps: number }[] }>('/finance/payment-operators'),
    enabled: momoOpen,
  });
  const momoOperatorOptions = momoOptions.data?.operators ?? [];
  useEffect(() => {
    if (momoOperatorOptions.length && !momoOperatorOptions.some((item) => item.code === momoForm.operator)) {
      setMomoForm((current) => ({ ...current, operator: momoOperatorOptions[0].code }));
    }
  }, [momoOperatorOptions, momoForm.operator]);
  const momoFactor = 10 ** (detail.data?.invoice.decimals ?? 0);
  const momoPrincipalMinor = momoForm.amount
    ? Math.round(Number(momoForm.amount) * momoFactor)
    : Number(detail.data?.invoice.balanceMinor ?? 0);
  const momoAmountValid = Boolean(detail.data && Number.isSafeInteger(momoPrincipalMinor) && momoPrincipalMinor > 0
    && momoPrincipalMinor <= detail.data.invoice.balanceMinor
    && (!momoForm.amount || Math.abs(Number(momoForm.amount) * momoFactor - momoPrincipalMinor) < 0.000001));
  const momoQuote = useQuery({
    queryKey: ['finance', 'momo-quote', openInvoice, momoPrincipalMinor, momoForm.operator],
    queryFn: () => get<{ quote: { principalMinor: number; totalMinor: number; surchargeMinor: number;
      collectionFeeMinor: number; payoutFeeMinor: number; operatorLabel: string } }>(`/finance/family/payment-quote?${new URLSearchParams({
      invoiceId: openInvoice ?? '', amountMinor: String(momoPrincipalMinor), operator: momoForm.operator,
    })}`).then((result) => result.quote),
    enabled: Boolean(momoOpen && detail.data && momoAmountValid && momoForm.operator),
    staleTime: 30_000,
  });
  const momo = useMutation({
    mutationFn: () => post<{ intent: MomoIntent & { message?: string; mode?: string; checkoutUrl?: string | null; quote?: unknown } }>('/finance/momo/intents', {
      invoiceId: openInvoice,
      provider: 'monerails',
      operator: momoForm.operator,
      amountMinor: momoPrincipalMinor,
    }),
    onSuccess: (result) => {
      const intent = result.intent;
      /* Monerails héberge le paiement ; sa confirmation revient par webhook signé. */
      if (intent.checkoutUrl) {
        window.open(intent.checkoutUrl, '_blank', 'noopener,noreferrer');
      }
      toast.success(
        intent.mode === 'simulation' ? 'Demande simulée' : 'Demande envoyée à Monerails',
        `${intent.reference} · ${intent.message ?? ''}`,
      );
      setMomoOpen(false);
      setMomoForm({ amount: '', operator: momoForm.operator });
      queryClient.invalidateQueries({ queryKey: ['finance', 'momo'] });
      queryClient.invalidateQueries({ queryKey: ['finance', 'invoice', openInvoice] });
    },
    onError: (error: ApiError) => setMomoError(error.message),
  });

  const cancel = useMutation({
    mutationFn: (id: string) => post(`/finance/invoices/${id}/cancel`, {}),
    onSuccess: () => {
      toast.success('Facture annulée');
      setCancelTarget(null);
      invalidate();
    },
    onError: (error: ApiError) => toast.error('Annulation impossible', error.message),
  });

  const exportCsv = () => {
    const count = downloadCsv(datedFilename('factures'), items, [
      { header: 'Référence', value: (row: Invoice) => row.reference },
      { header: 'Élève', value: (row: Invoice) => row.studentName ?? '' },
      { header: 'Classe', value: (row: Invoice) => row.className ?? '' },
      { header: 'Plan', value: (row: Invoice) => row.planName ?? '' },
      { header: 'Remise', value: (row: Invoice) => row.discount ?? 0 },
      { header: 'Net', value: (row: Invoice) => row.net },
      { header: 'Payé', value: (row: Invoice) => row.paid },
      { header: 'Solde', value: (row: Invoice) => row.balance },
      { header: 'Échéance', value: (row: Invoice) => row.dueDate ?? '' },
      { header: 'Statut', value: (row: Invoice) => INVOICE_STATUS[row.status]?.label ?? row.status },
    ]);
    toast.success('Export CSV prêt', `${count} facture(s).`);
  };

  const nextDue = useMemo(
    () => items.filter((row) => row.balanceMinor > 0 && row.dueDate).sort((a, b) => String(a.dueDate).localeCompare(String(b.dueDate)))[0] ?? null,
    [items],
  );

  return (
    <>
      <div className="stat-grid mb-16">
        <StatCard label="Facturé" value={formatCurrency(data?.net ?? 0, currency)} icon={ReceiptText} tone="primary"
          foot={`${data?.total ?? 0} facture(s)`} loading={invoices.isLoading} />
        <StatCard label={<StaticText source={"Encaissé"} />} value={formatCurrency(data?.paid ?? 0, currency)} icon={Wallet} tone="info"
          foot={`Taux de recouvrement ${data?.tauxRecouvrement ?? 0} %`} loading={invoices.isLoading} />
        <StatCard label={__snaT("Solde à recouvrer")} value={formatCurrency(data?.balance ?? 0, currency)} icon={AlertTriangle} tone="amber"
          foot={nextDue ? `Prochaine échéance : ${formatDate(nextDue.dueDate)}` : 'Aucune échéance en attente'} loading={invoices.isLoading} />
        <StatCard label={__snaT("En retard")} value={data?.enRetard ?? 0} icon={TrendingUp} tone="danger"
          foot={`${data?.partielles ?? 0} paiement(s) partiel(s) en cours`} loading={invoices.isLoading} />
      </div>

      <Card>
        <div className="table-toolbar">
          <SearchInput value={search} onChange={setSearch} placeholder="Rechercher une facture, un élève…" />
          <div className="row gap-8">
            <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="">{<StaticText source={"Tous les statuts"} />}</option>
              {Object.entries(INVOICE_STATUS).map(([value, meta]) => (
                <option key={value} value={value}>{__snaT(meta.label)}</option>
              ))}
            </Select>
            <Button variant={overdueOnly ? 'primary' : 'secondary'} onClick={() => setOverdueOnly((value) => !value)}>{<StaticText source={"En retard"} />}</Button>
            <Button icon={Download} onClick={exportCsv} disabled={!items.length}>{__snaT("Exporter")}</Button>
            {canManageFinance && (
              <Button variant="primary" icon={Plus} onClick={() => setAssignOpen(true)}>Nouvelle facture</Button>
            )}
          </div>
        </div>

        {invoices.isLoading ? (
          <TableSkeleton rows={6} cols={6} />
        ) : invoices.isError ? (
          <EmptyState icon={XCircle} title="Impossible de charger les factures" description="Réessayez dans un instant." />
        ) : !items.length ? (
          <EmptyState
            icon={SearchX}
            title="Aucune facture"
            description={canManageFinance ? 'Créez un plan de frais puis affectez-le à un élève pour générer son échéancier.' : 'Aucune facture ne concerne vos enfants.'}
            action={canManageFinance ? <Button variant="primary" icon={Plus} onClick={() => setAssignOpen(true)}>Créer une facture</Button> : undefined}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT("Référence")}</th>
                  <th>{__snaT("Élève")}</th>
                  <th>Plan</th>
                  <th className="num">Net</th>
                  <th className="num">{<StaticText source={"Payé"} />}</th>
                  <th className="num">{__snaT("Solde")}</th>
                  <th>Échéance</th>
                  <th>{__snaT("Statut")}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((row) => {
                  const meta = INVOICE_STATUS[row.status] ?? { label: row.status, tone: 'neutral' as const };
                  const late = row.balanceMinor > 0 && row.dueDate && row.dueDate < new Date().toISOString().slice(0, 10);
                  return (
                    <tr key={row.id}>
                      <td>
                        <button type="button" className="link" onClick={() => setOpenInvoice(row.id)}>{row.reference}</button>
                        {row.discountName && <div className="muted-xs">{row.discountName}</div>}
                      </td>
                      <td>
                        <div className="cell-main">{row.studentName}</div>
                        <div className="muted-xs">{row.className ?? '—'} · {row.matricule ?? '—'}</div>
                      </td>
                      <td>{row.planName ?? '—'}</td>
                      <td className="num">{formatCurrency(row.net, row.currency)}</td>
                      <td className="num">{formatCurrency(row.paid, row.currency)}</td>
                      <td className="num">{formatCurrency(row.balance, row.currency)}</td>
                      <td>{formatDate(row.dueDate)}</td>
                      <td>
                        <Badge tone={late ? 'danger' : meta.tone}>{__snaT(late ? 'En retard' : meta.label)}</Badge>
                      </td>
                      <td className="num">
                        <div className="row gap-6" style={{ justifyContent: 'flex-end' }}>
                          {canManageFinance && row.balanceMinor > 0 && row.status !== 'annulee' && (
                            <>
                              <Button size="sm" variant="soft" icon={Banknote}
                                onClick={() => { setOpenInvoice(row.id); setPayOpen(true); setPayError(null); }}>{<StaticText source={"Encaisser"} />}</Button>
                              <Button size="sm" variant="ghost" icon={Smartphone}
                                onClick={() => { setOpenInvoice(row.id); setMomoOpen(true); setMomoError(null); }}>
                                Mobile money
                              </Button>
                            </>
                          )}
                          {canManageFinance && row.status !== 'annulee' && row.paidMinor === 0 && (
                            <Button size="sm" variant="ghost" icon={XCircle} onClick={() => setCancelTarget(row)}>{<StaticText source={"Annuler"} />}</Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* --------------------------- Détail facture --------------------------- */}
      <Modal
        open={Boolean(openInvoice)}
        onClose={() => setOpenInvoice(null)}
        wide
        title={detail.data ? `Facture ${detail.data.invoice.reference}` : 'Facture'}
        description={detail.data ? `${detail.data.invoice.studentName} · ${detail.data.invoice.className ?? 'sans classe'}` : undefined}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setOpenInvoice(null)}>{__snaT("Fermer")}</Button>
            {canManageFinance && detail.data && detail.data.invoice.balanceMinor > 0 && detail.data.invoice.status !== 'annulee' && (
              <>
                <Button icon={Smartphone} onClick={() => { setMomoOpen(true); setMomoError(null); }}>Paiement en ligne</Button>
                <Button variant="primary" icon={Banknote} onClick={() => { setPayOpen(true); setPayError(null); }}>{__snaT("Encaisser")}</Button>
              </>
            )}
          </>
        )}
      >
        {detail.isLoading ? (
          <TableSkeleton rows={4} cols={4} />
        ) : detail.data ? (
          <>
            <div className="grid-3 mb-16">
              <div>
                <div className="muted-xs">Net à payer</div>
                <strong>{formatCurrency(detail.data.invoice.net, detail.data.invoice.currency)}</strong>
              </div>
              <div>
                <div className="muted-xs">{__snaT("Déjà réglé")}</div>
                <strong>{formatCurrency(detail.data.invoice.paid, detail.data.invoice.currency)}</strong>
              </div>
              <div>
                <div className="muted-xs">{__snaT("Solde")}</div>
                <strong>{formatCurrency(detail.data.invoice.balance, detail.data.invoice.currency)}</strong>
              </div>
            </div>
            {detail.data.invoice.discountMinor > 0 && (
              <p className="muted-xs mb-12" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                <Percent size={13} />
                Brut {formatCurrency(detail.data.invoice.gross, detail.data.invoice.currency)} − remise {formatCurrency(detail.data.invoice.discount, detail.data.invoice.currency)}
                {detail.data.invoice.discountName ? ` (${detail.data.invoice.discountName})` : ''}
              </p>
            )}

            <h4 className="mb-8">Échéancier</h4>
            <div className="table-wrap mb-16">
              <table className="table">
                <thead>
                  <tr><th>Échéance</th><th>{__snaT("Date")}</th><th className="num">{__snaT("Montant")}</th><th className="num">Réglé</th><th /></tr>
                </thead>
                <tbody>
                  {detail.data.items.map((item) => (
                    <tr key={item.id}>
                      <td>{item.label}</td>
                      <td>{formatDate(item.dueDate)}</td>
                      <td className="num">{formatCurrency(fromMinorUi(item.amountMinor, detail.data!.invoice.currency), detail.data!.invoice.currency)}</td>
                      <td className="num">{formatCurrency(fromMinorUi(item.paidMinor, detail.data!.invoice.currency), detail.data!.invoice.currency)}</td>
                      <td className="num">
                        {item.settled
                          ? <Badge tone="success">{<StaticText source={"Réglée"} />}</Badge>
                          : <Badge tone="warning">{<StaticText source={"En attente"} />}</Badge>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <h4 className="mb-8">{__snaT("Encaissements")}</h4>
            {!detail.data.payments.length ? (
              <p className="muted-xs">Aucun encaissement enregistré.</p>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr><th>{__snaT("Reçu")}</th><th>{__snaT("Moyen")}</th><th className="num">{__snaT("Montant")}</th><th>{__snaT("Date")}</th><th>{__snaT("Statut")}</th></tr>
                  </thead>
                  <tbody>
                    {detail.data.payments.map((payment) => (
                      <tr key={payment.id}>
                        <td>{payment.reference}</td>
                        <td>{payment.method}</td>
                        <td className="num">{formatCurrency(payment.amount, detail.data!.invoice.currency)}</td>
                        <td>{formatDate(payment.paidAt ?? payment.createdAt)}</td>
                        <td><Badge tone={payment.status === 'rembourse' ? 'neutral' : 'success'}>{payment.status === 'rembourse' ? 'Remboursé' : 'Payé'}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        ) : null}
      </Modal>

      {/* --------------------------- Nouvelle facture -------------------------- */}
      <Modal
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        title="Nouvelle facture"
        description="Affectez un plan de frais à un élève : l’échéancier est généré automatiquement."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setAssignOpen(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              loading={createInvoice.isPending}
              onClick={() => {
                setAssignError(null);
                if (!assignForm.studentId) return setAssignError('Sélectionnez un élève.');
                if (!assignForm.planId) return setAssignError('Sélectionnez un plan de frais.');
                createInvoice.mutate();
              }}
            >
              Créer la facture
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          <Field label={__snaT("Élève")} htmlFor="fStudent" className="span-2">
            <Select id="fStudent" value={assignForm.studentId}
              onChange={(event) => setAssignForm({ ...assignForm, studentId: event.target.value })}>
              <option value="">{<StaticText source={"Sélectionner un élève…"} />}</option>
              {(students.data?.items ?? []).map((student) => (
                <option key={student.id} value={student.id}>
                  {student.firstName} {student.lastName} · {student.className ?? 'non affecté'} · {student.matricule}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Plan de frais" htmlFor="fPlan" className="span-2">
            <Select id="fPlan" value={assignForm.planId}
              onChange={(event) => setAssignForm({ ...assignForm, planId: event.target.value })}>
              <option value="">Sélectionner un plan…</option>
              {(plans.data?.items ?? []).map((plan) => (
                <option key={plan.id} value={plan.id}>
                  {plan.name} · {plan.year} · {formatMoney(plan.total)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Remise / bourse (optionnel)" htmlFor="fDiscount">
            <Select id="fDiscount" value={assignForm.discountId}
              onChange={(event) => setAssignForm({ ...assignForm, discountId: event.target.value })}>
              <option value="">{<StaticText source={"Aucune"} />}</option>
              {(discounts.data?.items ?? []).filter((item) => item.status === 'actif').map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} ({item.kind === 'pourcentage' ? `${(item.value / 100).toFixed(2).replace('.', ',')} %` : formatMoney(item.value)})
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Première échéance" htmlFor="fDue">
            <Input id="fDue" type="date" value={assignForm.firstDueDate}
              onChange={(event) => setAssignForm({ ...assignForm, firstDueDate: event.target.value })} />
          </Field>
          {assignError && (
            <div className="form-alert span-2">
              {assignError}
            </div>
          )}
        </div>
      </Modal>

      {/* ------------------------------ Encaissement --------------------------- */}
      <Modal
        open={payOpen}
        onClose={() => setPayOpen(false)}
        title="Encaisser un paiement" data-sna-i18n-title={"Encaisser un paiement"}
        description={detail.data ? `Solde restant : ${formatCurrency(detail.data.invoice.balance, detail.data.invoice.currency)}` : undefined}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setPayOpen(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              loading={pay.isPending}
              onClick={() => {
                setPayError(null);
                if (!payForm.amount || Number(payForm.amount) <= 0) return setPayError('Saisissez un montant.');
                pay.mutate();
              }}
            >
              Valider et générer le reçu
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          <Field label={`Montant (${currency})`} htmlFor="payAmount">
            <Input id="payAmount" type="number" min={0} step={500} value={payForm.amount}
              onChange={(event) => setPayForm({ ...payForm, amount: event.target.value })} placeholder="50000" />
          </Field>
          <Field label={__snaT("Moyen de paiement")} htmlFor="payMethod">
            <Select id="payMethod" value={payForm.method}
              onChange={(event) => setPayForm({ ...payForm, method: event.target.value })}>
              {METHODS.map((method) => <option key={method} value={method}>{__snaT(method)}</option>)}
            </Select>
          </Field>
          <Field label="Date d’encaissement" htmlFor="payDate">
            <Input id="payDate" type="date" value={payForm.paidAt}
              onChange={(event) => setPayForm({ ...payForm, paidAt: event.target.value })} />
          </Field>
          <Field label="Note (optionnel)" htmlFor="payNote">
            <Input id="payNote" value={payForm.note} maxLength={300}
              onChange={(event) => setPayForm({ ...payForm, note: event.target.value })} placeholder="Chèque n°…" />
          </Field>
          {payError && (
            <div className="form-alert span-2">
              {payError}
            </div>
          )}
        </div>
      </Modal>

      {/* ------------------------------- Mobile money -------------------------- */}
      <Modal
        open={momoOpen}
        onClose={() => setMomoOpen(false)}
        title="Demande de paiement en ligne"
        description="Le reçu est généré automatiquement à la confirmation de Monerails."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setMomoOpen(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              loading={momo.isPending}
              disabled={momo.isPending || !momoAmountValid || !momoForm.operator || !momoQuote.data}
              onClick={() => {
                setMomoError(null);
                momo.mutate();
              }}
            >{<StaticText source={"Envoyer la demande"} />}</Button>
          </>
        )}
      >
        <div className="form-grid">
          <Field label="Prestataire" className="span-2">
            <strong>Monerails — session sécurisée, opérateur choisi avant le devis</strong>
          </Field>
          <Field label={<StaticText source={"Opérateur Mobile Money"} />} className="span-2">
            <Select value={momoForm.operator} disabled={!momoOperatorOptions.length}
              onChange={(event) => setMomoForm({ ...momoForm, operator: event.target.value })}>
              {momoOperatorOptions.length
                ? momoOperatorOptions.map((item) => <option key={item.code} value={item.code}>{item.label}{<StaticText source={" · collecte "} />}{item.collectionBps / 100} %</option>)
                : <option value="">Aucun tarif public vérifié pour ce pays</option>}
            </Select>
          </Field>
          <Field label={`Principal scolaire (${detail.data?.invoice.currency ?? currency}, vide = solde)`} htmlFor="momoAmount" className="span-2">
            <Input id="momoAmount" type="number" min={0} step={1 / momoFactor}
              max={detail.data?.invoice.balance ?? undefined} value={momoForm.amount}
              onChange={(event) => setMomoForm({ ...momoForm, amount: event.target.value })}
              placeholder={String(detail.data?.invoice.balance ?? '')} />
          </Field>
          {momoAmountValid && momoQuote.isLoading && <p className="muted-xs span-2">Calcul des frais Monerails…</p>}
          {momoAmountValid && momoQuote.isError && <p className="callout warning span-2">Aucun devis de frais vérifié : le checkout reste bloqué.</p>}
          {momoQuote.data && detail.data && <div className="callout info span-2">
            <strong>Total à régler par la famille</strong>
            <p>Principal : {formatCurrency(fromMinorUi(momoQuote.data.principalMinor, detail.data.invoice.currency), detail.data.invoice.currency)}</p>
            <p>Frais réseau collecte + retrait : {formatCurrency(fromMinorUi(momoQuote.data.surchargeMinor, detail.data.invoice.currency), detail.data.invoice.currency)}</p>
            <p className="strong">Total Monerails : {formatCurrency(fromMinorUi(momoQuote.data.totalMinor, detail.data.invoice.currency), detail.data.invoice.currency)}</p>
            <p className="muted-xs">{momoQuote.data.operatorLabel}{<StaticText source={" · collecte "} />}{formatCurrency(fromMinorUi(momoQuote.data.collectionFeeMinor, detail.data.invoice.currency), detail.data.invoice.currency)} · réserve payout {formatCurrency(fromMinorUi(momoQuote.data.payoutFeeMinor, detail.data.invoice.currency), detail.data.invoice.currency)}.</p>
          </div>}
          {momoError && <div className="form-alert span-2">{momoError}</div>}
          <p className="muted-xs span-2" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
            <CheckCircle2 size={14} />
            La famille paie le total affiché sur la page Monerails. Sans clé API, la demande reste en simulation et n’est pas créditée dans le solde retirable.
          </p>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(cancelTarget)}
        onClose={() => setCancelTarget(null)}
        onConfirm={() => cancelTarget && cancel.mutate(cancelTarget.id)}
        loading={cancel.isPending}
        title="Annuler cette facture ?"
        description={cancelTarget ? `${cancelTarget.reference} — ${cancelTarget.studentName}. L’annulation est définitive et journalisée.` : undefined}
        confirmLabel="Annuler la facture"
      />
    </>
  );
}
