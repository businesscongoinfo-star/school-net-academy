import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Banknote, CheckCircle2, Download, Percent, Plus, ReceiptText, SearchX,
  Smartphone, TrendingUp, Wallet, XCircle,
} from 'lucide-react';
import { get, post, qs, ApiError } from '../../lib/api';
import { formatDate, formatMoney } from '../../lib/format';
import { datedFilename, downloadCsv } from '../../lib/csv';
import { useAuth } from '../../lib/auth';
import {
  Badge, Button, Card, EmptyState, Field, Input, SearchInput, Select, StatCard, TableSkeleton,
} from '../../components/ui';
import { ConfirmDialog, Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import {
  INVOICE_STATUS, type Discount, type FeePlan, type Invoice, type InvoiceItem,
  type InvoicePayment, type InvoiceStats, type MomoIntent,
} from './types';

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
  const isAdmin = user?.role === 'admin';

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

  const [momoForm, setMomoForm] = useState({ provider: 'mtn', msisdn: '', amount: '' });
  const [momoError, setMomoError] = useState<string | null>(null);
  const momo = useMutation({
    mutationFn: () => post<{ intent: MomoIntent & { message?: string; mode?: string; checkoutUrl?: string | null } }>('/finance/momo/intents', {
      invoiceId: openInvoice,
      provider: momoForm.provider,
      msisdn: momoForm.msisdn,
      amountMinor: momoForm.amount ? Number(momoForm.amount) : undefined,
    }),
    onSuccess: (result) => {
      const intent = result.intent;
      /*
       * Monerails : on ouvre la page de paiement hébergée dans un nouvel onglet.
       * Le parent y choisit son opérateur (MTN, Orange, Airtel…) et valide sur
       * son téléphone ; le paiement est confirmé par le webhook signé.
       */
      if (intent.checkoutUrl) {
        window.open(intent.checkoutUrl, '_blank', 'noopener,noreferrer');
      }
      toast.success(
        intent.mode === 'simulation' ? 'Demande simulée' : 'Demande envoyée à l’opérateur',
        `${intent.reference} · ${intent.message ?? ''}`,
      );
      setMomoOpen(false);
      setMomoForm({ provider: 'mtn', msisdn: '', amount: '' });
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
        <StatCard label="Encaissé" value={formatCurrency(data?.paid ?? 0, currency)} icon={Wallet} tone="info"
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
              <option value="">Tous les statuts</option>
              {Object.entries(INVOICE_STATUS).map(([value, meta]) => (
                <option key={value} value={value}>{meta.label}</option>
              ))}
            </Select>
            <Button variant={overdueOnly ? 'primary' : 'secondary'} onClick={() => setOverdueOnly((value) => !value)}>
              En retard
            </Button>
            <Button icon={Download} onClick={exportCsv} disabled={!items.length}>{__snaT("Exporter")}</Button>
            {isAdmin && (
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
            description={isAdmin ? 'Créez un plan de frais puis affectez-le à un élève pour générer son échéancier.' : 'Aucune facture ne concerne vos enfants.'}
            action={isAdmin ? <Button variant="primary" icon={Plus} onClick={() => setAssignOpen(true)}>Créer une facture</Button> : undefined}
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
                  <th className="num">Payé</th>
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
                        <Badge tone={late ? 'danger' : meta.tone}>{late ? 'En retard' : meta.label}</Badge>
                      </td>
                      <td className="num">
                        <div className="row gap-6" style={{ justifyContent: 'flex-end' }}>
                          {isAdmin && row.balanceMinor > 0 && row.status !== 'annulee' && (
                            <>
                              <Button size="sm" variant="soft" icon={Banknote}
                                onClick={() => { setOpenInvoice(row.id); setPayOpen(true); setPayError(null); }}>
                                Encaisser
                              </Button>
                              <Button size="sm" variant="ghost" icon={Smartphone}
                                onClick={() => { setOpenInvoice(row.id); setMomoOpen(true); setMomoError(null); }}>
                                Mobile money
                              </Button>
                            </>
                          )}
                          {isAdmin && row.status !== 'annulee' && row.paidMinor === 0 && (
                            <Button size="sm" variant="ghost" icon={XCircle} onClick={() => setCancelTarget(row)}>Annuler</Button>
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
            {isAdmin && detail.data && detail.data.invoice.balanceMinor > 0 && detail.data.invoice.status !== 'annulee' && (
              <>
                <Button icon={Smartphone} onClick={() => { setMomoOpen(true); setMomoError(null); }}>Mobile money</Button>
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
                          ? <Badge tone="success">Réglée</Badge>
                          : <Badge tone="warning">En attente</Badge>}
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
                    <tr><th>{__snaT("Reçu")}</th><th>{__snaT("Moyen")}</th><th className="num">{__snaT("Montant")}</th><th>{__snaT("Date")}</th></tr>
                  </thead>
                  <tbody>
                    {detail.data.payments.map((payment) => (
                      <tr key={payment.id}>
                        <td>{payment.reference}</td>
                        <td>{payment.method}</td>
                        <td className="num">{formatCurrency(payment.amount, detail.data!.invoice.currency)}</td>
                        <td>{formatDate(payment.paidAt ?? payment.createdAt)}</td>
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
              <option value="">Sélectionner un élève…</option>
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
              <option value="">Aucune</option>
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
        title="Encaisser un paiement"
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
              {METHODS.map((method) => <option key={method} value={method}>{method}</option>)}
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
        title="Demande de paiement Mobile Money"
        description="Le reçu est généré automatiquement à la confirmation de l’opérateur."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setMomoOpen(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              loading={momo.isPending}
              onClick={() => {
                setMomoError(null);
                if (!momoForm.msisdn.trim()) return setMomoError('Saisissez le numéro Mobile Money.');
                momo.mutate();
              }}
            >
              Envoyer la demande
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          <Field label={__snaT("Opérateur")} htmlFor="momoProvider">
            <Select id="momoProvider" value={momoForm.provider}
              onChange={(event) => setMomoForm({ ...momoForm, provider: event.target.value })}>
              <option value="monerails">Monerails — page de paiement (recommandé)</option>
              <option value="mtn">MTN Mobile Money</option>
              <option value="airtel">Airtel Money</option>
              <option value="orange">Orange Money</option>
            </Select>
          </Field>
          <Field label="Numéro du payeur" htmlFor="momoMsisdn">
            <Input id="momoMsisdn" value={momoForm.msisdn} placeholder="+242 06 512 44 18"
              onChange={(event) => setMomoForm({ ...momoForm, msisdn: event.target.value })} />
          </Field>
          <Field label={`Montant (${currency}, vide = solde)`} htmlFor="momoAmount" className="span-2">
            <Input id="momoAmount" type="number" min={0} step={500} value={momoForm.amount}
              onChange={(event) => setMomoForm({ ...momoForm, amount: event.target.value })} />
          </Field>
          {momoError && (
            <div className="form-alert span-2">
              {momoError}
            </div>
          )}
          <p className="muted-xs span-2" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
            <CheckCircle2 size={14} />
            Avec <strong>Monerails</strong>, une page de paiement s’ouvre : le parent choisit son opérateur
            et valide sur son téléphone. Sans clé configurée, la demande reste en simulation et se confirme
            depuis l’onglet « Relances &amp; Mobile Money ».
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
