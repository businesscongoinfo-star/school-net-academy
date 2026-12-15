import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { CreditCard, RefreshCw } from 'lucide-react';
import { ApiError, get, post } from '../../lib/api';
import { Badge, Button, Card, Field, Input, SectionHead, Select } from '../../components/ui';
import type { Invoice } from './types';
import { MonerailsCoverage } from '../../components/monerails-coverage';
import { useAuth } from '../../lib/auth';
import { formatDateTime, formatNumber } from '../../lib/format';

type OnlinePayment = { reference: string; amount: number; principalAmount: number; surchargeAmount: number;
  operator: string | null; currency: string; status: string; provider: string; createdAt: string;
  studentName: string; invoiceReference: string; planName: string | null };
type PaymentQuote = { principalMinor: number; totalMinor: number; surchargeMinor: number;
  collectionFeeMinor: number; payoutFeeMinor: number; operator: string; operatorLabel: string; currency: string };
type PaymentOperator = { code: string; label: string; collectionBps: number; payoutBps: number; source: string };
type PaymentCheck = { ok: boolean; state: 'paye' | 'echec' | 'en_attente'; alreadyConfirmed?: boolean };

/** Seules les factures des enfants rattachés au parent sont renvoyées par l'API. */
export function FamilyInvoices() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const returnState = searchParams.get('paiement');
  const returnReference = searchParams.get('ref');
  const handledReturn = useRef('');
  const [studentId, setStudentId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [operator, setOperator] = useState('');
  const [amount, setAmount] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState('');
  const queryClient = useQueryClient();
  const invoices = useQuery({ queryKey: ['family-invoices'], queryFn: () => get<{ items: Invoice[] }>('/finance/invoices') });
  const history = useQuery({ queryKey: ['family-online-payments'], queryFn: () => get<{ items: OnlinePayment[] }>('/finance/family/payment-intents') });
  const paymentOptions = useQuery({
    queryKey: ['finance', 'payment-operators'],
    queryFn: () => get<{ country: string; currency: string; onlineCollection: boolean; operators: PaymentOperator[] }>('/finance/payment-operators'),
  });
  const availableOperators = paymentOptions.data?.operators ?? [];
  useEffect(() => {
    if (availableOperators.length && !availableOperators.some((item) => item.code === operator)) {
      setOperator(availableOperators[0].code);
    }
  }, [availableOperators, operator]);
  const due = (invoices.data?.items ?? []).filter((invoice) => invoice.balanceMinor > 0 && invoice.status !== 'annulee');
  const children = Array.from(new Map(due.map((invoice) => [invoice.studentId, {
    id: invoice.studentId, name: invoice.studentName ?? 'Enfant',
  }])).values());
  const childInvoices = due.filter((invoice) => invoice.studentId === studentId);
  const selected = childInvoices.find((invoice) => invoice.id === invoiceId);
  const factor = 10 ** (selected?.decimals ?? 0);
  const numericAmount = Number(amount);
  const amountMinor = Math.round(numericAmount * factor);
  const validAmount = !!selected && Number.isFinite(numericAmount) && numericAmount > 0
    && Math.abs(numericAmount * factor - amountMinor) < 0.000001 && amountMinor <= selected.balanceMinor;
  const quote = useQuery({
    queryKey: ['family-payment-quote', invoiceId, amountMinor, operator],
    enabled: Boolean(selected && validAmount && operator),
    queryFn: () => get<{ quote: PaymentQuote }>(`/finance/family/payment-quote?${new URLSearchParams({
      invoiceId, amountMinor: String(amountMinor), operator,
    })}`).then((result) => result.quote),
    staleTime: 30_000,
  });

  const verify = useMutation({
    mutationFn: (reference: string) => post<PaymentCheck>(
      `/finance/family/payment-intents/${encodeURIComponent(reference)}/confirm`, {}),
    onSuccess: (result, reference) => {
      setMessage(result.state === 'paye'
        ? `Paiement ${reference} confirmé. La facture et le portefeuille de l’école sont à jour.`
        : result.state === 'echec'
          ? `Le paiement ${reference} n’a pas été confirmé par Monerails. Vous pouvez sélectionner à nouveau la facture.`
          : `Le paiement ${reference} est encore en attente chez Monerails. Ne recommencez pas : vérifiez à nouveau dans quelques instants.`);
      queryClient.invalidateQueries({ queryKey: ['family-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
    },
    onError: (error) => setMessage(error instanceof ApiError ? error.message : 'Vérification du paiement impossible pour le moment.'),
  });

  const checkout = useMutation({
    mutationFn: () => post<{ intent: { checkoutUrl: string | null; message: string; reference: string } }>(
      `/finance/invoices/${encodeURIComponent(invoiceId)}/checkout`, { amountMinor, operator }),
    onSuccess: ({ intent }) => {
      queryClient.invalidateQueries({ queryKey: ['family-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
      setConfirming(false);
      if (intent.checkoutUrl) {
        setMessage('Ouverture de la page sécurisée Monerails…');
        window.location.assign(intent.checkoutUrl);
      } else setMessage(`${intent.reference} : ${intent.message} Le paiement attend la confirmation du prestataire.`);
    },
    onError: (error) => {
      setConfirming(false);
      setMessage(error instanceof ApiError ? error.message : 'Impossible de démarrer le paiement.');
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
    },
  });

  useEffect(() => {
    if (!returnState || !returnReference || handledReturn.current === returnReference) return;
    handledReturn.current = returnReference;
    const clean = new URLSearchParams(searchParams);
    clean.delete('paiement');
    clean.delete('ref');
    setSearchParams(clean, { replace: true });
    if (returnState === 'reussi') {
      setMessage('Retour de paiement reçu. Vérification sécurisée auprès de Monerails…');
      verify.mutate(returnReference);
    } else if (returnState === 'annule') {
      setMessage('Paiement annulé : aucun règlement ne sera enregistré. Vous pouvez réessayer depuis la facture.');
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
    }
  }, [returnState, returnReference, searchParams, setSearchParams, verify.mutate, queryClient]);

  const changeStudent = (id: string) => {
    setStudentId(id);
    setInvoiceId('');
    setAmount('');
    setConfirming(false);
    setMessage('');
  };
  const changeInvoice = (id: string) => {
    const invoice = childInvoices.find((item) => item.id === id);
    setInvoiceId(id);
    setAmount(invoice ? String(invoice.balance) : '');
    setConfirming(false);
    setMessage('');
  };

  return <Card className="mb-16">
    <SectionHead title="Payer les frais en ligne" action={<CreditCard size={18} />} />
    <p className="muted-xs">Sélectionnez d’abord votre enfant, puis sa facture. Le montant proposé est le solde complet; vous pouvez le réduire pour un paiement partiel. Après confirmation chez Monerails, le paiement apparaît dans l’historique et le portefeuille de l’école.</p>
    {invoices.isLoading && <p>Chargement des factures…</p>}
    {invoices.isError && <p>Impossible de charger les factures. <Button onClick={() => invoices.refetch()}>{__snaT("Réessayer")}</Button></p>}
    {!invoices.isLoading && !invoices.isError && !due.length && <p className="muted-xs">Aucune facture à régler. Si vous attendez des frais de scolarité, demandez à l’école de créer la facture et d’activer l’encaissement en ligne.</p>}
    {due.length > 0 && <div className="stack gap-12">
      <Field label="1. Choisir l’enfant">
        <Select value={studentId} onChange={(event) => changeStudent(event.target.value)}>
          <option value="">Choisir un enfant</option>
          {children.map((child) => <option value={child.id} key={child.id}>{child.name}</option>)}
        </Select>
      </Field>
      {studentId && <Field label="2. Choisir la facture">
        <Select value={invoiceId} onChange={(event) => changeInvoice(event.target.value)}>
          <option value="">Choisir une facture</option>
          {childInvoices.map((invoice) => <option value={invoice.id} key={invoice.id}>{invoice.planName || invoice.itemLabel || 'Frais scolaires'} · {invoice.reference} · reste {formatNumber(invoice.balance)} {invoice.currency}</option>)}
        </Select>
      </Field>}
      {selected && <>
        <MonerailsCoverage schoolCountry={user?.tenant?.countryCode} />
        {paymentOptions.data?.onlineCollection === false && <p className="callout warning">L’établissement n’a pas activé l’encaissement en ligne. Contactez-le pour régler cette facture par un autre moyen.</p>}
        <Field label="3. Choisir l’opérateur Mobile Money">
          <Select value={operator} disabled={!availableOperators.length} onChange={(event) => { setOperator(event.target.value); setConfirming(false); }}>
            {availableOperators.length
              ? availableOperators.map((item) => <option key={item.code} value={item.code}>{item.label} · collecte {item.collectionBps / 100} %</option>)
              : <option value="">Aucun tarif public vérifié pour le pays</option>}
          </Select>
        </Field>
        <Field label={`4. Montant des frais scolaires (${selected.currency})`} hint={`Solde de cette facture : ${formatNumber(selected.balance)} ${selected.currency}. Paiement partiel possible.`}>
          <Input type="number" min="0" step={1 / factor} max={selected.balance} value={amount} onChange={(event) => { setAmount(event.target.value); setConfirming(false); }} />
        </Field>
        {selected && !paymentOptions.isLoading && !availableOperators.length && <p className="callout warning">Aucun tarif public Monerails vérifié pour {paymentOptions.data?.country || user?.tenant?.countryCode || 'ce pays'} / {paymentOptions.data?.currency || selected.currency}. Le checkout est bloqué afin de ne pas inventer un frais.</p>}
        {validAmount && quote.isLoading && <p className="muted-xs">Calcul des frais Monerails…</p>}
        {validAmount && quote.isError && <p className="callout warning">Impossible de calculer des frais vérifiés pour ce pays et cet opérateur. Le checkout en ligne n’est pas ouvert.</p>}
        {quote.data && <div className="callout info">
          <strong>Montant total avant redirection</strong>
          <p>Frais scolaires : {formatNumber(quote.data.principalMinor / factor)} {selected.currency}</p>
          <p>Frais réseau de collecte et de retrait estimés : {formatNumber(quote.data.surchargeMinor / factor)} {selected.currency}</p>
          <p className="strong">Total à régler chez Monerails : {formatNumber(quote.data.totalMinor / factor)} {selected.currency}</p>
          <p className="muted-xs">Tarif public {quote.data.operatorLabel} · frais de collecte {formatNumber(quote.data.collectionFeeMinor / factor)} · réserve de retrait {formatNumber(quote.data.payoutFeeMinor / factor)} {selected.currency}. Le montant final est confirmé par Monerails.</p>
        </div>}
        <p className="muted-xs">La session hébergée Monerails sera limitée à l’opérateur choisi. Le total et les frais estimés sont affichés ici avant la redirection.</p>
        {!confirming ? <Button variant="primary" icon={CreditCard} disabled={!validAmount || !quote.data || paymentOptions.data?.onlineCollection === false} onClick={() => { setMessage(''); setConfirming(true); }}>Vérifier le paiement</Button> : <div className="callout info" role="status">
          <div><strong>Vérifiez avant de confirmer</strong>
            <p>{selected.studentName} · {selected.planName || selected.itemLabel || 'Frais scolaires'} · facture {selected.reference}</p>
            <p>Principal : {formatNumber(numericAmount)} {selected.currency}</p>
            <p>Total demandé par Monerails : {formatNumber((quote.data?.totalMinor ?? 0) / factor)} {selected.currency}</p>
            <p className="small">Aucun paiement n’est confirmé par le navigateur. Monerails et son webhook sécurisé confirmeront le règlement. Ne recommencez pas si la page indique que le paiement est en attente.</p>
            <div className="row gap-8 wrap"><Button onClick={() => setConfirming(false)} disabled={checkout.isPending}>{__snaT("Modifier")}</Button><Button variant="primary" loading={checkout.isPending} disabled={checkout.isPending || !validAmount || !quote.data || paymentOptions.data?.onlineCollection === false} onClick={() => checkout.mutate()}>Ouvrir Monerails et payer</Button></div>
          </div>
        </div>}
      </>}
    </div>}
    {message && <p role="status">{message}</p>}
    <SectionHead title="Historique des paiements en ligne" />
    {history.isLoading && <p className="muted-xs">Chargement…</p>}
    {history.isError && <p>Historique indisponible. <Button onClick={() => history.refetch()}>{__snaT("Réessayer")}</Button></p>}
    {!history.isLoading && !history.isError && !history.data?.items.length && <p className="muted-xs">Aucune demande de paiement en ligne.</p>}
    <div className="stack gap-8">{history.data?.items.map((item) => <div className="row gap-10 wrap" key={item.reference} style={{ justifyContent: 'space-between' }}>
      <div><strong>{item.studentName} · total {formatNumber(item.amount)} {item.currency}</strong><div className="muted-xs">Principal {formatNumber(item.principalAmount)} + frais {formatNumber(item.surchargeAmount)} · {item.operator ?? 'Monerails'} · {item.planName || 'Frais scolaires'} · {item.invoiceReference} · {item.reference} · {formatDateTime(item.createdAt)}</div></div>
      <div className="row gap-8">
        <Badge tone={item.status === 'paye' ? 'success' : item.status === 'echec' ? 'danger' : 'warning'}>{item.status === 'paye' ? 'Confirmé' : item.status === 'echec' ? 'Échec' : 'En attente'}</Badge>
        {item.status === 'en_attente' && <Button size="sm" icon={RefreshCw} loading={verify.isPending && verify.variables === item.reference}
          disabled={verify.isPending} onClick={() => verify.mutate(item.reference)}>Vérifier</Button>}
      </div>
    </div>)}</div>
  </Card>;
}
