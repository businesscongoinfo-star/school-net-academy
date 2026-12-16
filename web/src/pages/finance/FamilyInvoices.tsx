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

type CollectionAction = { type: 'customer_approval' | 'otp' | 'redirect'; message: string | null; ussdCode: string | null; url: string | null };
type OnlinePayment = { reference: string; amount: number; principalAmount: number; surchargeAmount: number;
  operator: string | null; currency: string; status: string; provider: string; createdAt: string;
  collectionStatus: string | null; nextAction: CollectionAction | null; checkoutUrl: string | null;
  providerMessage: string | null;
  studentName: string; invoiceReference: string; planName: string | null };
type PaymentQuote = { principalMinor: number; totalMinor: number; surchargeMinor: number;
  collectionFeeMinor: number; payoutFeeMinor: number; operator: string; operatorLabel: string; currency: string };
type PaymentOperator = { code: string; label: string; collectionBps: number; payoutBps: number; source: string };
type PaymentOptions = { country: string; currency: string; onlineCollection: boolean; operators: PaymentOperator[] };
type PaymentCheck = { ok: boolean; state: 'paye' | 'echec' | 'en_attente'; alreadyConfirmed?: boolean;
  collectionStatus?: string; nextAction?: CollectionAction | null; checkoutUrl?: string | null; message?: string };

function secureHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

function verifiedMonerailsCheckoutUrl(value: unknown): string | null {
  const url = secureHttpsUrl(value);
  if (!url) return null;
  const parsed = new URL(url);
  const hostname = parsed.hostname.toLowerCase();
  const monerailsHost = hostname === 'monerails.com' || hostname.endsWith('.monerails.com');
  return monerailsHost && (!parsed.port || parsed.port === '443') ? url : null;
}

/** Seules les factures des enfants rattachés au parent sont renvoyées par l'API. */
export function FamilyInvoices() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { user } = useAuth();
  const [searchParams, setSearchParams] = useSearchParams();
  const returnState = searchParams.get('paiement');
  const returnReference = searchParams.get('ref');
  const handledReturn = useRef('');
  const pendingCheckoutWindow = useRef<Window | null>(null);
  const openNextActionAfterVerify = useRef(false);
  const [studentId, setStudentId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [operator, setOperator] = useState('');
  const [amount, setAmount] = useState('');
  const [otpValues, setOtpValues] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState('');
  const queryClient = useQueryClient();
  const invoices = useQuery({ queryKey: ['family-invoices'], queryFn: () => get<{ items: Invoice[] }>('/finance/invoices') });
  const history = useQuery({ queryKey: ['family-online-payments'], queryFn: () => get<{ items: OnlinePayment[] }>('/finance/family/payment-intents') });
  const paymentOptions = useQuery({
    queryKey: ['finance', 'payment-operators'],
    queryFn: () => get<PaymentOptions>('/finance/payment-operators'),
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
  const selectedPending = selected
    ? history.data?.items.find((item) => item.invoiceReference === selected.reference && item.status === 'en_attente') ?? null
    : null;
  const pendingActionUrl = selectedPending?.checkoutUrl
    ?? (selectedPending?.nextAction?.type === 'redirect' ? selectedPending.nextAction.url : null);
  const pendingCanRecoverCheckout = Boolean(selectedPending && selectedPending.collectionStatus == null
    && !selectedPending.nextAction?.url);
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
      const hostedUrl = verifiedMonerailsCheckoutUrl(result.checkoutUrl);
      const redirectUrl = hostedUrl ?? (result.nextAction?.type === 'redirect'
        ? secureHttpsUrl(result.nextAction.url) : null);
      const popup = pendingCheckoutWindow.current;
      if (popup) {
        if (result.state === 'en_attente' && redirectUrl) popup.location.replace(redirectUrl);
        else popup.close();
        pendingCheckoutWindow.current = null;
      } else if (openNextActionAfterVerify.current && result.state === 'en_attente' && redirectUrl) {
        window.location.assign(redirectUrl);
      }
      openNextActionAfterVerify.current = false;
      setMessage(result.state === 'paye'
        ? `Paiement ${reference} confirmé. La facture et le portefeuille de l’école sont à jour.`
        : result.message || (result.state === 'echec'
          ? `Le paiement ${reference} n’a pas été confirmé par Monerails. Vous pouvez sélectionner à nouveau la facture.`
          : `Le paiement ${reference} est encore en attente chez Monerails. Ne recommencez pas : vérifiez à nouveau dans quelques instants.`));
      queryClient.invalidateQueries({ queryKey: ['family-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
    },
    onError: (error) => {
      pendingCheckoutWindow.current?.close();
      pendingCheckoutWindow.current = null;
      openNextActionAfterVerify.current = false;
      setMessage(error instanceof ApiError ? error.message : 'Vérification du paiement impossible pour le moment.');
    },
  });

  const verifyPendingPayment = (reference: string, openHostedPage = false) => {
    if (openHostedPage) {
      const popup = window.open('about:blank', '_blank');
      if (popup) {
        popup.opener = null;
        pendingCheckoutWindow.current = popup;
      } else {
        openNextActionAfterVerify.current = true;
        setMessage('Le navigateur a bloqué la fenêtre de paiement. Si une étape sécurisée est disponible, elle s’ouvrira dans cette page.');
      }
    }
    verify.mutate(reference);
  };

  const checkout = useMutation({
    mutationFn: () => post<{ intent: { status: string; message: string;
      reference: string; checkoutUrl: string | null } }>(
      `/finance/invoices/${encodeURIComponent(invoiceId)}/checkout-session`, { amountMinor, operator }),
    onSuccess: ({ intent }) => {
      queryClient.invalidateQueries({ queryKey: ['family-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
      setConfirming(false);
      const hostedUrl = verifiedMonerailsCheckoutUrl(intent.checkoutUrl);
      if (hostedUrl) {
        setMessage(`${intent.reference} : ouverture de la page sécurisée Monerails…`);
        window.location.assign(hostedUrl);
        return;
      }
      setMessage(intent.checkoutUrl
        ? `${intent.reference} : URL de paiement refusée car elle ne correspond pas à un hôte Monerails HTTPS vérifié. Aucune page n’a été ouverte.`
        : `${intent.reference} : ${intent.message}`);
    },
    onError: (error) => {
      setConfirming(false);
      setMessage(error instanceof ApiError ? error.message : 'Impossible de démarrer le paiement.');
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
    },
  });

  const authorize = useMutation({
    mutationFn: ({ reference, otp }: { reference: string; otp: string }) => post<PaymentCheck>(
      `/finance/family/payment-intents/${encodeURIComponent(reference)}/authorize`, { otp }),
    onSuccess: (result, variables) => {
      setOtpValues((current) => ({ ...current, [variables.reference]: '' }));
      setMessage(result.state === 'paye' ? `Paiement ${variables.reference} confirmé. Le solde de la facture est à jour.`
        : result.message || `Code transmis à Monerails pour ${variables.reference}. Vérifiez à nouveau son statut.`);
      queryClient.invalidateQueries({ queryKey: ['family-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
    },
    onError: (error) => setMessage(error instanceof ApiError ? error.message : 'Code Monerails non vérifié.'),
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
        {paymentOptions.isError && <p className="callout warning">Impossible de charger les opérateurs et les paramètres de paiement de l’établissement. Réessayez dans un instant.</p>}
        {!paymentOptions.isLoading && !availableOperators.length && <p className="callout warning">Aucun tarif public Monerails vérifié pour {paymentOptions.data?.country || user?.tenant?.countryCode || 'ce pays'} / {paymentOptions.data?.currency || selected.currency}. Le paiement en ligne est bloqué afin de ne pas inventer un frais.</p>}
        {validAmount && quote.isLoading && <p className="muted-xs">Calcul des frais Monerails…</p>}
        {validAmount && quote.isError && <p className="callout warning">Impossible de calculer des frais vérifiés pour ce pays et cet opérateur. Le paiement en ligne n’est pas ouvert.</p>}
        {quote.data && <div className="callout info">
          <strong>Montant total demandé à Monerails</strong>
          <p>Frais scolaires : {formatNumber(quote.data.principalMinor / factor)} {selected.currency}</p>
          <p>Frais réseau de collecte et de retrait estimés : {formatNumber(quote.data.surchargeMinor / factor)} {selected.currency}</p>
          <p className="strong">Total à régler : {formatNumber(quote.data.totalMinor / factor)} {selected.currency}</p>
          <p className="muted-xs">Tarif public {quote.data.operatorLabel} · collecte estimée {formatNumber(quote.data.collectionFeeMinor / factor)} · réserve de retrait {formatNumber(quote.data.payoutFeeMinor / factor)} {selected.currency}. Les frais finaux sont confirmés par Monerails.</p>
        </div>}
        <p className="muted-xs">Après confirmation, Monerails ouvrira sa page de paiement sécurisée où le parent choisira ou autorisera le moyen de paiement. Le solde de la facture ne baisse qu’après rapprochement serveur de la session.</p>
        {history.isLoading && <p className="muted-xs">Vérification des paiements déjà en attente…</p>}
        {history.isError && <p className="callout warning">L’historique des paiements est indisponible. Réessayez-le avant de créer une nouvelle demande, afin d’éviter un double débit. <Button size="sm" onClick={() => history.refetch()}>{__snaT("Réessayer")}</Button></p>}
        {selectedPending ? <div className="callout warning" role="status">
          <strong>Une demande Monerails attend déjà une réponse pour cette facture.</strong>
          <p>{selectedPending.reference} · total {formatNumber(selectedPending.amount)} {selectedPending.currency}. Ne créez pas une deuxième demande pour cette facture.</p>
          {selectedPending.nextAction?.message && <p>{selectedPending.nextAction.message}</p>}
          {pendingActionUrl
            ? <a className="btn btn-secondary btn-sm" href={pendingActionUrl} target="_blank" rel="noopener noreferrer">Ouvrir la page Monerails</a>
            : <Button variant="primary" size="sm" icon={RefreshCw}
                loading={verify.isPending && verify.variables === selectedPending.reference}
                disabled={verify.isPending || authorize.isPending}
                onClick={() => verifyPendingPayment(selectedPending.reference, pendingCanRecoverCheckout)}>
                {pendingCanRecoverCheckout ? 'Récupérer et ouvrir Monerails' : 'Vérifier chez Monerails'}
              </Button>}
        </div> : !confirming ? <Button variant="primary" icon={CreditCard}
          disabled={!validAmount || !quote.data || paymentOptions.isLoading
            || history.isLoading || history.isError || paymentOptions.data?.onlineCollection === false}
          onClick={() => { setMessage(''); setConfirming(true); }}>Vérifier les détails</Button> : <div className="callout info" role="status">
          <div><strong>Vérifiez avant d’envoyer la demande</strong>
            <p>{selected.studentName} · {selected.planName || selected.itemLabel || 'Frais scolaires'} · facture {selected.reference}</p>
            <p>Opérateur choisi : {operator} · pays de l’établissement : {paymentOptions.data?.country}</p>
            <p>Principal : {formatNumber(numericAmount)} {selected.currency}</p>
            <p>Total demandé par Monerails : {formatNumber((quote.data?.totalMinor ?? 0) / factor)} {selected.currency}</p>
            <p className="small">Après confirmation, vous serez redirigé vers la page sécurisée hébergée par Monerails pour saisir votre numéro et autoriser le paiement. Le solde ne sera réduit qu’après confirmation officielle de Monerails.</p>
            <div className="row gap-8 wrap"><Button onClick={() => setConfirming(false)} disabled={checkout.isPending}>{__snaT("Modifier")}</Button><Button variant="primary" loading={checkout.isPending}
              disabled={checkout.isPending || !validAmount || !quote.data
                || paymentOptions.isLoading || history.isLoading || history.isError || paymentOptions.data?.onlineCollection === false}
              onClick={() => checkout.mutate()}>Confirmer chez Monerails</Button></div>
          </div>
        </div>}
      </>}
    </div>}
    {message && <p role="status">{message}</p>}
    <SectionHead title="Historique des paiements en ligne" />
    {history.isLoading && <p className="muted-xs">Chargement…</p>}
    {history.isError && <p>Historique indisponible. <Button onClick={() => history.refetch()}>{__snaT("Réessayer")}</Button></p>}
    {!history.isLoading && !history.isError && !history.data?.items.length && <p className="muted-xs">Aucune demande de paiement en ligne.</p>}
    <div className="stack gap-8">{history.data?.items.map((item) => <div className="stack gap-8" key={item.reference}>
      <div className="row gap-10 wrap" style={{ justifyContent: 'space-between' }}>
        <div><strong>{item.studentName} · total {formatNumber(item.amount)} {item.currency}</strong><div className="muted-xs">Principal {formatNumber(item.principalAmount)} + frais {formatNumber(item.surchargeAmount)} · {item.operator ?? 'Monerails'} · {item.planName || 'Frais scolaires'} · {item.invoiceReference} · {item.reference} · {formatDateTime(item.createdAt)}</div></div>
        <div className="row gap-8">
          <Badge tone={item.status === 'paye' ? 'success' : item.status === 'echec' ? 'danger' : 'warning'}>{item.status === 'paye' ? 'Confirmé' : item.status === 'echec' ? 'Échec' : item.collectionStatus === 'requires_otp' ? 'Code requis' : 'En attente'}</Badge>
          {item.status === 'en_attente' && item.checkoutUrl && <a className="btn btn-secondary btn-sm"
            href={item.checkoutUrl} target="_blank" rel="noopener noreferrer">Reprendre le paiement</a>}
          {item.status === 'en_attente' && <Button size="sm" icon={RefreshCw} loading={verify.isPending && verify.variables === item.reference}
            disabled={verify.isPending || authorize.isPending} onClick={() => verify.mutate(item.reference)}>Vérifier</Button>}
        </div>
      </div>
      {item.status === 'en_attente' && item.nextAction?.message && <p className="muted-xs">{item.nextAction.message}</p>}
      {item.status === 'en_attente' && item.nextAction?.ussdCode && <p className="muted-xs">Si vous n’avez pas reçu la demande ou le code, composez : <strong>{item.nextAction.ussdCode}</strong>.</p>}
      {item.status === 'en_attente' && item.nextAction?.type === 'redirect' && item.nextAction.url && <a href={item.nextAction.url} target="_blank" rel="noreferrer">Ouvrir l’étape sécurisée Monerails</a>}
      {item.status === 'en_attente' && (item.collectionStatus === 'requires_otp' || item.nextAction?.type === 'otp') && <div className="row gap-8 wrap">
        <Field label="Code Monerails (4 à 8 chiffres)">
          <Input value={otpValues[item.reference] ?? ''} inputMode="numeric" autoComplete="one-time-code" maxLength={8}
            onChange={(event) => setOtpValues((current) => ({ ...current, [item.reference]: event.target.value.replace(/\D/g, '').slice(0, 8) }))} />
        </Field>
        <Button variant="primary" loading={authorize.isPending && authorize.variables?.reference === item.reference}
          disabled={authorize.isPending || !/^\d{4,8}$/.test(otpValues[item.reference] ?? '')}
          onClick={() => authorize.mutate({ reference: item.reference, otp: otpValues[item.reference] ?? '' })}>Valider le code</Button>
      </div>}
      {item.status === 'echec' && (item.providerMessage || item.nextAction?.message) && <p className="callout danger">{item.providerMessage || item.nextAction?.message}</p>}
    </div>)}</div>
  </Card>;
}
