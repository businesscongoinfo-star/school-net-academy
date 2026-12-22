import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useLanguage, translate } from '../lib/language';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Plus, Pencil, Trash2, Wallet, Clock, AlertCircle, CheckCircle2, SearchX, AlertTriangle, Banknote, Receipt, ArrowUpRight, TrendingUp, Download, Printer,
} from 'lucide-react';
import { del, get, patch, post, qs, ApiError } from '../lib/api';
import { useDebounced } from '../lib/use-debounced';
import type { Meta, Payment } from '../lib/types';
import { useAuth } from '../lib/auth';
import { hasStaffPermission } from '../lib/staff-permissions';
import { PAYMENT_STATUS, labelOf, toneOf } from '../lib/labels';
import { colorFor, formatDate, formatMoney, relativeTime, toDateInput } from '../lib/format';
import { datedFilename, downloadCsv } from '../lib/csv';
import {
  Avatar, Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, Pagination,
  SearchInput, Select, StatCard, TableSkeleton, Textarea,
} from '../components/ui';
import { ConfirmDialog, Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { FamilyInvoices } from './finance/FamilyInvoices';
import { Link } from 'react-router-dom';
import { StaticText } from '../components/static-text';


const PAGE_SIZE = 12;

type FormState = {
  studentId: string; amount: string; type: string; method: string;
  status: string; paidAt: string; dueDate: string; term: string; note: string;
};

export function Payments() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const isParent = user?.role === 'parent';
  const canManagePayments = hasStaffPermission(user, 'payments.manage')
    || hasStaffPermission(user, 'finance.manage');
  const canManageFinance = hasStaffPermission(user, 'finance.manage');

  const [search, setSearch] = useState('');
  const searchTerm = useDebounced(search.trim());
  const [statusFilter, setStatusFilter] = useState('');
  const [methodFilter, setMethodFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Payment | null>(null);
  const [form, setForm] = useState<FormState>(blankForm());
  const [formError, setFormError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Payment | null>(null);
  const [toRefund, setToRefund] = useState<Payment | null>(null);

  const meta = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });

  function blankForm(): FormState {
    return {
      studentId: '', amount: '', type: 'Scolarité', method: 'Mobile Money', status: 'paye',
      paidAt: new Date().toISOString().slice(0, 10), dueDate: '', term: '',
      note: '',
    };
  }

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['payments', { search: searchTerm, statusFilter, methodFilter, typeFilter }],
    queryFn: () => get<{ items: Payment[]; stats: Record<string, number> }>(
      `/payments${qs({ search: searchTerm, status: statusFilter, method: methodFilter, type: typeFilter })}`,
    ),
  });

  const items = useMemo(() => data?.items ?? [], [data]);
  const visible = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const stats = data?.stats ?? {};

  useEffect(() => { setPage(1); }, [search, statusFilter, methodFilter, typeFilter]);

  useEffect(() => {
    if (searchParams.get('new') === '1' && canManagePayments) {
      openCreate(searchParams.get('studentId') ?? '');
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      next.delete('studentId');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  function openCreate(studentId = '') {
    setEditing(null);
    setForm({ ...blankForm(), studentId });
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(payment: Payment) {
    setEditing(payment);
    setForm({
      studentId: payment.studentId ?? '',
      amount: String(payment.amount),
      type: payment.type,
      method: payment.method,
      status: payment.status,
      paidAt: toDateInput(payment.paidAt),
      dueDate: toDateInput(payment.dueDate),
      term: payment.term ?? '',
      note: payment.note ?? '',
    });
    setFormError(null);
    setFormOpen(true);
  }

  const saveMutation = useMutation({
    mutationFn: (payload: FormState) => {
      const normalized = {
        ...payload,
        amount: Number(payload.amount),
        paidAt: payload.paidAt || null,
        dueDate: payload.dueDate || null,
        term: payload.term.trim() || null,
        note: payload.note.trim() || null,
      };
      return editing ? patch(`/payments/${editing.id}`, normalized) : post('/payments', normalized);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(editing ? 'Paiement mis à jour' : 'Paiement enregistré', `${formatMoney(Number(form.amount) || 0)} · ${form.type}`);
      setFormOpen(false);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => patch(`/payments/${id}`, { status }),
    onMutate: async ({ id, status }) => {
      await queryClient.cancelQueries({ queryKey: ['payments'] });
      const snapshot = queryClient.getQueriesData<{ items: Payment[] }>({ queryKey: ['payments'] });
      queryClient.setQueriesData<{ items: Payment[] }>({ queryKey: ['payments'] }, (old) => old ? {
        ...old,
        items: old.items.map((payment) => payment.id === id
          ? { ...payment, status: status as Payment['status'], paidAt: status === 'paye' ? new Date().toISOString() : status === 'rembourse' ? payment.paidAt : null }
          : payment),
      } : old);
      return { snapshot };
    },
    onError: (error: ApiError, _vars, context) => {
      context?.snapshot.forEach(([key, value]) => queryClient.setQueryData(key, value));
      toast.error('Mise à jour impossible', error.message);
    },
    onSuccess: (_data, vars) => {
      setToRefund(null);
      toast.success(vars.status === 'rembourse' ? 'Remboursement enregistré' : 'Statut enregistré',
        `Paiement marqué « ${__snaT(labelOf(PAYMENT_STATUS, vars.status))} ».`);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['finance'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => del(`/payments/${id}`),
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: ['payments'] });
      const snapshot = queryClient.getQueriesData<{ items: Payment[] }>({ queryKey: ['payments'] });
      queryClient.setQueriesData<{ items: Payment[] }>({ queryKey: ['payments'] }, (old) => old ? {
        ...old, items: old.items.filter((payment) => payment.id !== id),
      } : old);
      return { snapshot };
    },
    onError: (error: ApiError, _id, context) => {
      context?.snapshot.forEach(([key, value]) => queryClient.setQueryData(key, value));
      toast.error('Suppression impossible', error.message);
    },
    onSuccess: () => toast.success('Paiement supprimé'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['payments'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setToDelete(null);
    },
  });

  function submit() {
    if (!form.studentId) { setFormError('Sélectionnez un élève.'); return; }
    const amount = Number(form.amount);
    if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount < 1 || amount > 100_000_000) {
      setFormError('Saisissez un montant entier entre 1 et 100 000 000 FCFA.');
      return;
    }
    if (form.status === 'rembourse') {
      setFormError('Utilisez l’action « Rembourser » après l’encaissement.');
      return;
    }
    saveMutation.mutate(form);
  }

  const hasFilters = Boolean(search || statusFilter || methodFilter || typeFilter);

  function exportCsv() {
    const count = downloadCsv(datedFilename('paiements'), items, [
      { header: 'Référence', value: (p) => p.reference },
      { header: 'Élève', value: (p) => p.studentName ?? [p.firstName, p.lastName].filter(Boolean).join(' ') },
      { header: 'Matricule', value: (p) => p.matricule ?? '' },
      { header: 'Classe', value: (p) => p.className ?? '' },
      { header: 'Type', value: (p) => p.type },
      { header: 'Moyen', value: (p) => p.method },
      { header: 'Statut', value: (p) => __snaT(labelOf(PAYMENT_STATUS, p.status)) },
      { header: 'Montant (FCFA)', value: (p) => p.amount },
      { header: 'Payé le', value: (p) => p.paidAt ?? '' },
      { header: 'Échéance', value: (p) => p.dueDate ?? '' },
      { header: 'Période', value: (p) => p.term ?? '' },
      { header: 'Note', value: (p) => p.note ?? '' },
    ]);
    toast.success('Export CSV prêt', `${count} paiement(s) exporté(s).`);
  }

  return (
    <>
      <PageHeader
        title={isParent ? 'Mes paiements' : 'Paiements'}
        subtitle={isParent ? 'Historique des frais de scolarité de vos enfants.' : 'Encaissements, échéances et relances de scolarité.'}
        actions={(
          <div className="row gap-8 wrap no-print">
            <Button icon={Printer} onClick={() => window.print()} title="Imprimer la liste ou l'enregistrer en PDF">{<StaticText source={"Imprimer / PDF"} />}</Button>
            <Button icon={Download} onClick={exportCsv} disabled={!items.length}>{__snaT("Exporter")}</Button>
            {canManagePayments && <Button variant="primary" icon={Plus} onClick={() => openCreate()}>Enregistrer un paiement</Button>}
          </div>
        )}
      />

      {isParent ? <FamilyInvoices /> : canManageFinance ? <div className="row gap-8 wrap mb-16"><Link to="/app/paiements-avances?onglet=encaissements"><Button icon={Wallet}>Encaissements en ligne et retraits</Button></Link><Link to="/app/paiements-avances?onglet=frais"><Button icon={Receipt}>Configurer les frais scolaires</Button></Link></div> : null}
      <div className="grid grid-4">
        <StatCard label={t("Total encaissé")} value={formatMoney(stats.encaisse, true)} icon={Wallet} loading={isLoading} foot={<span>{stats.transactions ?? 0} transactions</span>} />
        <StatCard label={t("30 derniers jours")} value={formatMoney(stats.recent, true)} icon={TrendingUp} tone="violet" loading={isLoading} foot={<><span className="trend up"><ArrowUpRight size={12} /></span><span>activité récente</span></>} />
        <StatCard label={t("En attente")} value={formatMoney(stats.enAttente, true)} icon={Clock} tone="amber" loading={isLoading} foot={<span>{__snaT("Échéances à venir")}</span>} />
        <StatCard label={t("En retard")} value={formatMoney(stats.retard, true)} icon={AlertCircle} tone="danger" loading={isLoading} foot={<span>Relances à effectuer</span>} />
      </div>

      <Card className="mt-16">
        <div className="table-toolbar no-print">
          <SearchInput value={search} onChange={setSearch} placeholder={t("Élève ou référence…")} />
          <div className="filter-bar" style={{ marginLeft: 'auto' }}>
            <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label={t("Statut")}>
              <option value="">{<StaticText source={"Tous les statuts"} />}</option>
              {Object.entries(PAYMENT_STATUS).map(([key, value]) => <option key={key} value={key}>{__snaT(value.label)}</option>)}
            </Select>
            <Select value={methodFilter} onChange={(event) => setMethodFilter(event.target.value)} aria-label={t("Moyen de paiement")}>
              <option value="">Tous les moyens</option>
              {(meta.data?.paymentMethods ?? []).map((method) => <option key={method} value={method}>{method}</option>)}
            </Select>
            <Select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} aria-label={t("Type de frais")}>
              <option value="">Tous les frais</option>
              {(meta.data?.paymentTypes ?? []).map((type) => <option key={type} value={type}>{type}</option>)}
            </Select>
          </div>
        </div>

        {isLoading && <TableSkeleton rows={7} cols={6} />}

        {isError && <EmptyState icon={AlertTriangle} title={t("Chargement impossible")} action={<Button onClick={() => refetch()}>{t("Réessayer")}</Button>} />}

        {!isLoading && !isError && visible.length === 0 && (
          <EmptyState
            icon={hasFilters ? SearchX : Receipt}
            title={hasFilters ? 'Aucun paiement ne correspond' : canManagePayments ? 'Aucun paiement enregistré' : 'Aucun paiement'}
            description={hasFilters ? 'Réinitialisez les filtres pour retrouver l’ensemble des transactions.' : canManagePayments ? 'Enregistrez un premier encaissement pour suivre la scolarité.' : isParent ? 'Les frais réglés apparaîtront ici.' : 'Aucun paiement accessible pour le moment.'}
            action={hasFilters ? (
              <Button onClick={() => { setSearch(''); setStatusFilter(''); setMethodFilter(''); setTypeFilter(''); }}>{__snaT("Réinitialiser")}</Button>
            ) : canManagePayments ? (
              <Button variant="primary" icon={Plus} onClick={() => openCreate()}>Enregistrer un paiement</Button>
            ) : undefined}
          />
        )}

        {!isLoading && !isError && visible.length > 0 && (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t("Élève")}</th>
                    <th className="hide-sm">{__snaT("Référence")}</th>
                    <th>Frais</th>
                    <th className="hide-sm">{__snaT("Moyen")}</th>
                    <th>{__snaT("Montant")}</th>
                    <th>{t("Statut")}</th>
                    <th aria-label={t("Actions")} />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((payment) => {
                    const pending = payment.status === 'en_attente' || payment.status === 'retard';
                    const protectedPayment = Boolean(payment.invoiceId || payment.receiptNumber);
                    return (
                      <tr key={payment.id}>
                        <td>
                          <div className="row-avatar">
                            <Avatar
                              name={`${payment.firstName ?? ''} ${payment.lastName ?? ''}`}
                              color={colorFor(payment.studentId ?? payment.id)}
                              size="sm"
                            />
                            <div>
                              <div className="cell-main">{payment.studentName}</div>
                              <div className="cell-sub">{payment.className ?? '—'}</div>
                            </div>
                          </div>
                        </td>
                        <td className="hide-sm">
                          <div className="small">{payment.reference}</div>
                          <div className="cell-sub">{payment.receiptNumber ? `Reçu ${payment.receiptNumber}` : payment.term ?? '—'}</div>
                        </td>
                        <td>
                          <div className="small strong" style={{ fontWeight: 500 }}>{payment.type}</div>
                          <div className="cell-sub">
                            {payment.status === 'paye' ? `Payé ${relativeTime(payment.paidAt)}` : payment.dueDate ? `Échéance ${formatDate(payment.dueDate)}` : '—'}
                          </div>
                        </td>
                        <td className="hide-sm"><span className="tag">{payment.method}</span></td>
                        <td><span className="strong nowrap">{formatMoney(payment.amount)}</span></td>
                        <td><Badge tone={toneOf(PAYMENT_STATUS, payment.status)} dot><StaticText source={labelOf(PAYMENT_STATUS, payment.status)} /></Badge></td>
                        <td>
                          <div className="actions">
                            {canManagePayments && pending && !protectedPayment && (
                              <IconButton
                                icon={CheckCircle2}
                                label="Marquer comme payé"
                                onClick={() => statusMutation.mutate({ id: payment.id, status: 'paye' })}
                              />
                            )}
                            {canManagePayments && payment.status === 'paye' && (
                              <IconButton
                                icon={Banknote}
                                label="Marquer comme remboursé"
                                onClick={() => setToRefund(payment)}
                              />
                            )}
                            {canManagePayments && !protectedPayment && payment.status !== 'rembourse' && (
                              <IconButton icon={Pencil} label={t("Modifier")} onClick={() => openEdit(payment)} />
                            )}
                            {canManagePayments && !protectedPayment && payment.status !== 'rembourse' && (
                              <IconButton icon={Trash2} label={t("Supprimer")} tone="danger" onClick={() => setToDelete(payment)} />
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pageSize={PAGE_SIZE} total={items.length} onPage={setPage} />
          </>
        )}
      </Card>

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Modifier le paiement' : 'Enregistrer un paiement'}
        description="Montants en francs CFA (XAF)."
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)}>{t("Annuler")}</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>
              {editing ? 'Enregistrer' : 'Encaisser'}
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          {formError && (
            <div className="form-alert span-2">
              {formError}
            </div>
          )}
          <Field label={t("Élève")} htmlFor="pStudent" className="span-2">
            <Select id="pStudent" value={form.studentId} onChange={(event) => setForm({ ...form, studentId: event.target.value })}>
              <option value="">{<StaticText source={"Sélectionner un élève…"} />}</option>
              {(meta.data?.students ?? []).map((student) => (
                <option key={student.id} value={student.id}>{student.name} · {student.className ?? 'Non affecté'}</option>
              ))}
            </Select>
          </Field>
          <Field label={t("Montant (FCFA)")} htmlFor="pAmount">
            <Input id="pAmount" type="number" min={1} max={100000000} step={1} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} placeholder="150000" />
          </Field>
          <Field label={t("Type de frais")} htmlFor="pType">
            <Select id="pType" value={form.type} onChange={(event) => setForm({ ...form, type: event.target.value })}>
              {(meta.data?.paymentTypes ?? []).map((type) => <option key={type} value={type}>{type}</option>)}
            </Select>
          </Field>
          <Field label={t("Moyen de paiement")} htmlFor="pMethod">
            <Select id="pMethod" value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}>
              {(meta.data?.paymentMethods ?? []).map((method) => <option key={method} value={method}>{method}</option>)}
            </Select>
          </Field>
          <Field label={t("Statut")} htmlFor="pStatus">
            <Select id="pStatus" value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}>
              {Object.entries(PAYMENT_STATUS).filter(([key]) => key !== 'rembourse').map(([key, value]) => <option key={key} value={key}>{__snaT(value.label)}</option>)}
            </Select>
          </Field>
          <Field label={t("Date de paiement")} htmlFor="pPaid" hint="Utilisée pour les encaissements.">
            <Input id="pPaid" type="date" value={form.paidAt} onChange={(event) => setForm({ ...form, paidAt: event.target.value })} />
          </Field>
          <Field label={t("Date d'échéance")} htmlFor="pDue">
            <Input id="pDue" type="date" value={form.dueDate} onChange={(event) => setForm({ ...form, dueDate: event.target.value })} />
          </Field>
          <Field label={t("Trimestre")} htmlFor="pTerm">
            <Select id="pTerm" value={form.term} onChange={(event) => setForm({ ...form, term: event.target.value })}>
              <option value="">{<StaticText source={"Non précisé"} />}</option>
              {(meta.data?.terms ?? []).map((term) => <option key={term} value={term}>{term}</option>)}
            </Select>
          </Field>
          <Field label={t("Note")} htmlFor="pNote" className="span-2">
            <Textarea id="pNote" value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="Référence Mobile Money, reçu, remarque…" />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        loading={deleteMutation.isPending}
        title="Supprimer le paiement"
        description={toDelete ? `${toDelete.reference} · ${formatMoney(toDelete.amount)} sera définitivement supprimé de l'historique.` : ''}
        confirmLabel="Supprimer"
      />

      <ConfirmDialog
        open={Boolean(toRefund)}
        onClose={() => setToRefund(null)}
        onConfirm={() => toRefund && statusMutation.mutate({ id: toRefund.id, status: 'rembourse' })}
        loading={statusMutation.isPending}
        title="Confirmer le remboursement"
        description={toRefund ? `${formatMoney(toRefund.amount)} · ${toRefund.reference}. Le reçu restera conservé. Si le paiement est rattaché à une facture, son solde et ses échéances seront recalculés.` : ''}
        confirmLabel="Rembourser"
      />
    </>
  );
}
