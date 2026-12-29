import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock3, CreditCard, FileCheck2, FileText, LockKeyhole, ReceiptText, RefreshCw, ShieldCheck } from 'lucide-react';
import { ApiError, get, post } from '../../lib/api';
import { Badge, Button, Card, Field, Input, Select } from '../../components/ui';
import type { Invoice } from './types';
import { MonerailsCoverage } from '../../components/monerails-coverage';
import { OptgatewayPaymentPanel } from './OptgatewayPaymentPanel';
import { preserveAuthForNextNavigation, useAuth } from '../../lib/auth';
import { formatDateTime, formatNumber } from '../../lib/format';
import { StaticText } from '../../components/static-text';
import { formatReceiptAmount, ReceiptDocument, type ReceiptDocumentData } from '../../components/ReceiptDocument';


type FamilyReceipt = {
  id: string; receiptNumber: string; invoiceReference: string | null; itemLabel: string;
  studentName: string | null; schoolName: string; amountMinor: number; feeMinor: number;
  totalMinor: number; currency: string; method: string | null; status: string;
  issuedAt: string | null; verificationToken: string;
};
type CollectionAction = { type: 'customer_approval' | 'otp' | 'redirect'; message: string | null; ussdCode: string | null; url: string | null };
type OnlinePayment = { reference: string; amount: number; principalAmount: number; surchargeAmount: number;
  operator: string | null; currency: string; status: string; provider: string; createdAt: string;
  collectionStatus: string | null; nextAction: CollectionAction | null; checkoutUrl: string | null;
  providerMessage: string | null; legacyAbandoned?: boolean;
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
  const [confirmingLegacyClosure, setConfirmingLegacyClosure] = useState('');
  const [message, setMessage] = useState('');
  const [openReceiptId, setOpenReceiptId] = useState<string | null>(null);
  const queryClient = useQueryClient();
  const invoices = useQuery({ queryKey: ['family-invoices'], queryFn: () => get<{ items: Invoice[] }>('/finance/invoices') });
  const history = useQuery({ queryKey: ['family-online-payments'], queryFn: () => get<{ items: OnlinePayment[] }>('/finance/family/payment-intents') });
  const receipts = useQuery({ queryKey: ['family-receipts'], queryFn: () => get<{ items: FamilyReceipt[] }>('/finance/family/receipts') });
  const receiptNumberParam = searchParams.get('recu');
  useEffect(() => {
    if (!receiptNumberParam || !receipts.data) return;
    const match = receipts.data.items.find((item) => item.receiptNumber === receiptNumberParam);
    if (!match) return;
    setOpenReceiptId(match.id);
    const clean = new URLSearchParams(searchParams);
    clean.delete('recu');
    setSearchParams(clean, { replace: true });
  }, [receiptNumberParam, receipts.data, searchParams, setSearchParams]);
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
  const selectedPendingIsLegacy = Boolean(selectedPending && selectedPending.provider !== 'monerails');
  const pendingActionUrl = selectedPending?.provider === 'monerails'
    ? selectedPending.checkoutUrl ?? (selectedPending.nextAction?.type === 'redirect' ? selectedPending.nextAction.url : null)
    : null;
  const pendingCanRecoverCheckout = Boolean(selectedPending?.provider === 'monerails'
    && selectedPending.collectionStatus == null && !selectedPending.nextAction?.url);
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
  const activeStep = selected ? 3 : studentId ? 2 : 1;
  const summaryPrincipal = selectedPending ? selectedPending.principalAmount
    : quote.data ? quote.data.principalMinor / factor : validAmount ? amountMinor / factor : null;
  const summaryFees = selectedPending ? selectedPending.surchargeAmount
    : quote.data ? quote.data.surchargeMinor / factor : null;
  const summaryTotal = selectedPending ? selectedPending.amount
    : quote.data ? quote.data.totalMinor / factor : null;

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
        preserveAuthForNextNavigation();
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
      queryClient.invalidateQueries({ queryKey: ['family-receipts'] });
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
        preserveAuthForNextNavigation();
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

  const abandonLegacyIntent = useMutation({
    mutationFn: (reference: string) => post<{ ok: boolean; message: string }>(
      `/finance/family/payment-intents/${encodeURIComponent(reference)}/abandon`, { confirmNoDebit: true }),
    onSuccess: (result) => {
      setConfirmingLegacyClosure('');
      setConfirming(false);
      setMessage(result.message);
      queryClient.invalidateQueries({ queryKey: ['family-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
    },
    onError: (error) => setMessage(error instanceof ApiError
      ? error.message : 'Impossible de clôturer cette ancienne demande pour le moment.'),
  });

  useEffect(() => {
    if (!returnState || !returnReference || handledReturn.current === returnReference) return;
    // Retour OPT Gateway (référence OPT-) : pris en charge par le panneau OPT Gateway.
    if (returnReference.startsWith('OPT-')) return;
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
    setConfirmingLegacyClosure('');
    setMessage('');
  };
  const changeInvoice = (id: string) => {
    const invoice = childInvoices.find((item) => item.id === id);
    setInvoiceId(id);
    setAmount(invoice ? String(invoice.balance) : '');
    setConfirming(false);
    setConfirmingLegacyClosure('');
    setMessage('');
  };

  // RDC : frais scolaires réglés uniquement par OPT Gateway (carte ou mobile money).
  if (String(user?.tenant?.countryCode ?? '').toUpperCase() === 'CD') {
    return <Card className="mb-16 family-payment-card">
      <header className="family-payment-hero">
        <div className="family-payment-hero-main">
          <span className="family-payment-hero-mark"><CreditCard size={23} /></span>
          <div className="family-payment-hero-copy">
            <div className="family-payment-eyebrow"><span>Espace famille</span><i /> Paiement en ligne</div>
            <h2>Règlement des frais scolaires</h2>
            <p>Choisissez le moyen de paiement pour chaque facture. Le solde n’est modifié qu’après confirmation par OPT Gateway.</p>
          </div>
        </div>
        <div className="family-payment-secure-pill">
          <span><ShieldCheck size={18} /></span>
          <div><strong>Paiement sécurisé</strong><small>Propulsé par OPT Gateway</small></div>
        </div>
      </header>
      <div className="family-payment-content">
        {invoices.isLoading && <div className="family-payment-loading" role="status"><span className="spinner" />Chargement de vos factures…</div>}
        {invoices.isError && <div className="family-payment-alert is-warning" role="alert">
          <FileText size={18} /><div><strong>Vos factures sont momentanément indisponibles.</strong><span>Réessayez dans un instant.</span></div>
          <Button size="sm" onClick={() => invoices.refetch()}>{__snaT("Réessayer")}</Button>
        </div>}
        {!invoices.isLoading && !invoices.isError && !due.length && <div className="family-payment-empty">
          <span className="family-payment-empty-mark"><CheckCircle2 size={24} /></span>
          <div><strong>Aucune facture à régler</strong><p>Vos factures en attente apparaîtront ici.</p></div>
        </div>}
        {due.map((invoice) => <OptgatewayPaymentPanel key={invoice.id} invoice={invoice} />)}
      </div>
    </Card>;
  }

  return <Card className="mb-16 family-payment-card">
    <header className="family-payment-hero">
      <div className="family-payment-hero-main">
        <span className="family-payment-hero-mark"><CreditCard size={23} /></span>
        <div className="family-payment-hero-copy">
          <div className="family-payment-eyebrow"><span>Espace famille</span><i /> Paiement en ligne</div>
          <h2>Règlement des frais scolaires</h2>
          <p>Choisissez une facture, vérifiez le montant, puis autorisez le paiement sur la page sécurisée Monerails.</p>
        </div>
      </div>
      <div className="family-payment-secure-pill">
        <span><ShieldCheck size={18} /></span>
        <div><strong>Checkout sécurisé</strong><small>Propulsé par Monerails</small></div>
      </div>
    </header>

    <div className="family-payment-content">
      {message && <div className="family-payment-feedback" role="status"><ShieldCheck size={17} /><p>{message}</p></div>}
      {invoices.isLoading && <div className="family-payment-loading" role="status"><span className="spinner" />Chargement de vos factures…</div>}
      {invoices.isError && <div className="family-payment-alert is-warning" role="alert">
        <FileText size={18} /><div><strong>Vos factures sont momentanément indisponibles.</strong><span>Réessayez dans un instant.</span></div>
        <Button size="sm" onClick={() => invoices.refetch()}>{__snaT("Réessayer")}</Button>
      </div>}
      {!invoices.isLoading && !invoices.isError && !due.length && <div className="family-payment-empty">
        <span className="family-payment-empty-mark"><CheckCircle2 size={24} /></span>
        <div><strong>Aucune facture à régler</strong><p>Vos factures en attente apparaîtront ici. Si vous attendiez des frais de scolarité, contactez l’établissement.</p></div>
      </div>}

      {due.length > 0 && <div className="family-payment-workspace">
        <div className="family-payment-workspace-top">
          <div className="family-payment-stepper" role="list" aria-label="Étapes du paiement">
            {[
              { number: 1, label: 'Enfant', done: Boolean(studentId) },
              { number: 2, label: 'Facture', done: Boolean(selected) },
              { number: 3, label: 'Paiement', done: false },
            ].map((step) => {
              const current = activeStep === step.number;
              return <div className={`family-payment-step${current ? ' is-current' : ''}${step.done ? ' is-complete' : ''}`}
                role="listitem" aria-current={current ? 'step' : undefined} key={step.number}>
                <span className="family-payment-step-number">{step.done ? <CheckCircle2 size={16} /> : step.number}</span>
                <span>{step.label}</span>
              </div>;
            })}
          </div>
          <span className="family-payment-due-count"><FileText size={14} />{due.length} facture{due.length > 1 ? 's' : ''}{<StaticText source={" à régler"} />}</span>
        </div>

        <div className="family-payment-layout">
          <div className="family-payment-main">
            <section className="family-payment-panel">
              <div className="family-payment-panel-heading">
                <span className="family-payment-panel-number">01</span>
                <div><h3>Choisissez l’enfant et sa facture</h3><p>Le solde et les détails de la facture seront affichés avant votre départ vers Monerails.</p></div>
              </div>
              <div className="family-payment-fields-grid">
                <Field label="Enfant" hint="Sélectionnez l’enfant concerné.">
                  <Select value={studentId} onChange={(event) => changeStudent(event.target.value)}>
                    <option value="">Choisir un enfant</option>
                    {children.map((child) => <option value={child.id} key={child.id}>{child.name}</option>)}
                  </Select>
                </Field>
                <Field label="Facture" hint={studentId ? 'Choisissez la facture à régler.' : 'Choisissez d’abord un enfant.'}>
                  <Select value={invoiceId} disabled={!studentId} onChange={(event) => changeInvoice(event.target.value)}>
                    <option value="">{studentId ? 'Choisir une facture' : 'En attente de l’enfant'}</option>
                    {childInvoices.map((invoice) => <option value={invoice.id} key={invoice.id}>
                      {invoice.planName || invoice.itemLabel || 'Frais scolaires'} · {invoice.reference} · reste {formatNumber(invoice.balance)} {invoice.currency}
                    </option>)}
                  </Select>
                </Field>
              </div>
            </section>

            {selected && <section className="family-payment-panel">
              <div className="family-payment-panel-heading">
                <span className="family-payment-panel-number">02</span>
                <div><h3>Définissez votre paiement</h3><p>Le montant peut être partiel. Le tarif affiché est calculé avant d’ouvrir Checkout.</p></div>
              </div>
              <div className="family-payment-fields-grid">
                <Field label={<StaticText source={"Réseau Mobile Money"} />} hint={paymentOptions.data?.country ? `Réseaux disponibles au ${paymentOptions.data.country}.` : 'Réseaux disponibles selon le pays de l’établissement.'}>
                  <Select value={operator} disabled={!availableOperators.length}
                    onChange={(event) => { setOperator(event.target.value); setConfirming(false); }}>
                    {availableOperators.length
                      ? availableOperators.map((item) => <option key={item.code} value={item.code}>{item.label}{<StaticText source={" · collecte "} />}{item.collectionBps / 100} %</option>)
                      : <option value="">{paymentOptions.isLoading ? 'Chargement des réseaux…' : 'Aucun tarif public vérifié'}</option>}
                  </Select>
                </Field>
                <Field label={`Montant des frais scolaires (${selected.currency})`}
                  hint={`Solde disponible : ${formatNumber(selected.balance)} ${selected.currency}.`}>
                  <div className="family-payment-amount-wrap">
                    <Input type="number" min="0" step={1 / factor} max={selected.balance} value={amount}
                      aria-label={`Montant des frais scolaires en ${selected.currency}`}
                      onChange={(event) => { setAmount(event.target.value); setConfirming(false); }} />
                    <span>{selected.currency}</span>
                  </div>
                </Field>
              </div>
            </section>}

            {selected && paymentOptions.isError && <div className="family-payment-alert is-warning" role="alert">
              <ShieldCheck size={18} /><div><strong>Impossible de charger les réseaux de paiement.</strong><span>Réessayez avant de créer une demande.</span></div>
            </div>}
            {!paymentOptions.isLoading && !paymentOptions.isError && selected && !availableOperators.length &&
              <div className="family-payment-alert is-warning" role="alert">
                <ShieldCheck size={18} /><div><strong>Aucun tarif Monerails vérifié pour ce pays.</strong>
                  <span>Le paiement est bloqué afin de ne pas inventer de frais ({paymentOptions.data?.country || user?.tenant?.countryCode || 'pays inconnu'} / {paymentOptions.data?.currency || selected.currency}).</span></div>
              </div>}
            {selected && paymentOptions.data?.onlineCollection === false &&
              <div className="family-payment-alert is-warning" role="alert">
                <LockKeyhole size={18} /><div><strong>L’encaissement en ligne n’est pas activé.</strong><span>Contactez l’établissement pour choisir un autre mode de règlement.</span></div>
              </div>}
            {validAmount && quote.isError && <div className="family-payment-alert is-warning" role="alert">
              <FileText size={18} /><div><strong>Le montant des frais n’a pas pu être calculé.</strong><span>Aucun lien de paiement ne sera ouvert tant que le tarif n’est pas vérifié.</span></div>
            </div>}
            {selected && history.isLoading && <div className="family-payment-inline-note"><span className="spinner" />Vérification d’une demande déjà en attente…</div>}
            {selected && history.isError && <div className="family-payment-alert is-warning" role="alert">
              <Clock3 size={18} /><div><strong>L’historique des paiements est indisponible.</strong><span>Rechargez-le pour éviter de créer une demande en double.</span></div>
              <Button size="sm" onClick={() => history.refetch()}>{__snaT("Réessayer")}</Button>
            </div>}

            {selectedPending && <div className={`family-payment-pending${selectedPendingIsLegacy ? ' is-legacy' : ''}`} role="status">
              <span className="family-payment-pending-icon"><Clock3 size={19} /></span>
              <div className="family-payment-pending-copy">
                <strong>{selectedPendingIsLegacy ? 'Une ancienne demande bloque cette facture' : 'Un paiement est déjà en attente'}</strong>
                <span>{selectedPending.reference} · total {formatNumber(selectedPending.amount)} {selectedPending.currency}</span>
                {selectedPendingIsLegacy
                  ? <span>Cette demande utilise un ancien prestataire et ne peut plus être vérifiée ici. Consultez votre compte Mobile Money avant de réessayer.</span>
                  : selectedPending.nextAction?.message && <span>{selectedPending.nextAction.message}</span>}
                <small>{selectedPendingIsLegacy
                  ? 'Ne clôturez cette demande que si aucun débit ni autorisation n’est en cours.'
                  : 'Ne créez pas une seconde demande pour cette facture.'}</small>
              </div>
              <div className={`family-payment-pending-action${selectedPendingIsLegacy ? ' is-legacy' : ''}`}>
                {selectedPendingIsLegacy ? confirmingLegacyClosure === selectedPending.reference
                  ? <div className="family-payment-legacy-confirmation" role="alert">
                    <div><strong>Avant de recommencer, vérifiez le débit.</strong>
                      <p>La clôture libère la facture, mais n’annule ni ne rembourse un débit déjà effectué. Confirmez seulement après avoir vérifié que l’ancienne demande n’est plus en cours.</p></div>
                    <div className="family-payment-legacy-confirmation-actions">
                      <Button size="sm" onClick={() => setConfirmingLegacyClosure('')} disabled={abandonLegacyIntent.isPending}>{__snaT("Retour")}</Button>
                      <Button variant="primary" size="sm" icon={CheckCircle2}
                        loading={abandonLegacyIntent.isPending && abandonLegacyIntent.variables === selectedPending.reference}
                        disabled={abandonLegacyIntent.isPending || verify.isPending || authorize.isPending}
                        onClick={() => abandonLegacyIntent.mutate(selectedPending.reference)}>Confirmer, débloquer la facture</Button>
                    </div>
                  </div>
                  : <Button variant="primary" size="sm" icon={RefreshCw}
                    disabled={abandonLegacyIntent.isPending || verify.isPending || authorize.isPending}
                    onClick={() => setConfirmingLegacyClosure(selectedPending.reference)}>J’ai vérifié, débloquer la facture</Button>
                  : pendingActionUrl
                    ? <a className="btn btn-secondary btn-sm" href={pendingActionUrl} target="_blank" rel="noopener noreferrer"><ArrowRight size={15} />Ouvrir Monerails</a>
                    : <Button variant="primary" size="sm" icon={RefreshCw}
                        loading={verify.isPending && verify.variables === selectedPending.reference}
                        disabled={verify.isPending || authorize.isPending}
                        onClick={() => verifyPendingPayment(selectedPending.reference, pendingCanRecoverCheckout)}>
                        {pendingCanRecoverCheckout ? 'Reprendre la session' : 'Vérifier le statut'}
                      </Button>}
              </div>
            </div>}

            {selected && !selectedPending && !confirming && <div className="family-payment-action-row">
              <span><ShieldCheck size={16} />Vous vérifierez le total avant de quitter cette page.</span>
              <Button variant="primary" icon={ArrowRight}
                disabled={!validAmount || !quote.data || paymentOptions.isLoading || history.isLoading || history.isError
                  || paymentOptions.data?.onlineCollection === false}
                onClick={() => { setMessage(''); setConfirming(true); }}>Vérifier le récapitulatif</Button>
            </div>}
            {selected && !selectedPending && confirming && <div className="family-payment-confirmation" role="status">
              <span className="family-payment-confirmation-icon"><CheckCircle2 size={21} /></span>
              <div className="family-payment-confirmation-copy">
                <strong>Vérifiez avant d’ouvrir Monerails</strong>
                <span>{selected.studentName} · {selected.planName || selected.itemLabel || 'Frais scolaires'} · facture {selected.reference}</span>
                <span>{operator} · principal {formatNumber(numericAmount)} {selected.currency}
                  {quote.data ? ` · total ${formatNumber(quote.data.totalMinor / factor)} ${selected.currency}` : ''}</span>
                <small>Monerails vous demandera votre numéro et votre autorisation. La facture ne sera marquée payée qu’après vérification serveur.</small>
              </div>
              <div className="family-payment-confirmation-actions">
                <Button onClick={() => setConfirming(false)} disabled={checkout.isPending}>{__snaT("Modifier")}</Button>
                <Button variant="primary" icon={ArrowRight} loading={checkout.isPending}
                  disabled={checkout.isPending || !validAmount || !quote.data || paymentOptions.isLoading
                    || history.isLoading || history.isError || paymentOptions.data?.onlineCollection === false}
                  onClick={() => checkout.mutate()}>Confirmer chez Monerails</Button>
              </div>
            </div>}
            <OptgatewayPaymentPanel invoice={selected && !selectedPending && selected.balanceMinor > 0 ? selected : null} />
          </div>

          <aside className="family-payment-sidebar" aria-label="Récapitulatif du paiement">
            <div className="family-payment-summary-card">
              <div className="family-payment-summary-heading">
                <span className="family-payment-summary-mark"><ReceiptText size={18} /></span>
                <div><small>RÉCAPITULATIF</small><strong>Votre règlement</strong></div>
              </div>
              {selected ? <>
                <div className="family-payment-invoice-preview">
                  <span>{selected.planName || selected.itemLabel || 'Frais scolaires'}</span>
                  <strong>{selected.studentName}</strong>
                  <small>Facture {selected.reference}</small>
                </div>
                <div className="family-payment-summary-lines">
                  <div><span>{<StaticText source={"Solde restant"} />}</span><strong>{formatNumber(selected.balance)} {selected.currency}</strong></div>
                  <div><span>Frais scolaires</span><strong>{summaryPrincipal !== null ? `${formatNumber(summaryPrincipal)} ${selected.currency}` : '—'}</strong></div>
                  <div><span>Frais réseau estimés</span><strong>{summaryFees !== null ? `${formatNumber(summaryFees)} ${selected.currency}` : quote.isLoading && validAmount ? 'Calcul…' : '—'}</strong></div>
                  <div className="is-total"><span>Total chez Monerails</span>
                    <strong>{summaryTotal !== null ? `${formatNumber(summaryTotal)} ${selected.currency}` : quote.isLoading && validAmount ? 'Calcul…' : '—'}</strong></div>
                </div>
                {summaryPrincipal !== null && <p className="family-payment-after-note">
                  Si ce paiement est confirmé, le solde scolaire estimé sera {formatNumber(Math.max(0, selected.balance - summaryPrincipal))} {selected.currency}.
                </p>}
              </> : <div className="family-payment-summary-empty">
                <span><FileText size={21} /></span><strong>Votre facture apparaîtra ici</strong>
                <small>Choisissez un enfant et une facture pour voir le détail du règlement.</small>
              </div>}
              <div className="family-payment-trust-note">
                <ShieldCheck size={17} /><span><strong>Aucun solde modifié avant confirmation</strong><small>Le paiement est rapproché côté serveur.</small></span>
              </div>
              <MonerailsCoverage schoolCountry={user?.tenant?.countryCode} openByDefault={false} />
            </div>
          </aside>
        </div>
      </div>}

      <section className="family-payment-history">
        <div className="family-payment-history-heading">
          <div><span className="family-payment-history-eyebrow">SUIVI</span><h3>Historique des paiements en ligne</h3>
            <p>Retrouvez vos demandes Monerails et reprenez une session en attente.</p></div>
          <Button size="sm" icon={RefreshCw} onClick={() => history.refetch()} disabled={history.isFetching}>{<StaticText source={"Actualiser"} />}</Button>
        </div>
        {history.isLoading && <div className="family-payment-loading is-compact"><span className="spinner" />Chargement de l’historique…</div>}
        {history.isError && <div className="family-payment-alert is-warning" role="alert">
          <Clock3 size={18} /><div><strong>Historique indisponible.</strong><span>Réessayez pour vérifier ou reprendre vos paiements.</span></div>
          <Button size="sm" onClick={() => history.refetch()}>{__snaT("Réessayer")}</Button>
        </div>}
        {!history.isLoading && !history.isError && !history.data?.items.length && <div className="family-payment-history-empty">Aucune demande de paiement pour le moment.</div>}
        <div className="family-payment-history-list">{history.data?.items.map((item) => <article className="family-payment-history-item" key={item.reference}>
          <span className={`family-payment-history-status-icon ${item.status === 'paye' ? 'is-paid' : item.legacyAbandoned ? 'is-closed' : item.status === 'echec' ? 'is-failed' : 'is-pending'}`}>
            {item.status === 'paye' || item.legacyAbandoned ? <CheckCircle2 size={18} /> : item.status === 'echec' ? <FileText size={18} /> : <Clock3 size={18} />}
          </span>
          <div className="family-payment-history-main">
            <div className="family-payment-history-title-row">
              <div><strong>{item.studentName} · {item.planName || 'Frais scolaires'}</strong>
                <span>Facture {item.invoiceReference} · réf. {item.reference}</span></div>
              <Badge tone={item.status === 'paye' || item.legacyAbandoned ? 'success' : item.status === 'echec' ? 'danger' : 'warning'}>
                {item.status === 'paye' ? 'Confirmé' : item.legacyAbandoned ? 'Clôturée — non payée' : item.status === 'echec' ? 'Échec' : item.collectionStatus === 'requires_otp' ? 'Code requis' : 'En attente'}
              </Badge>
            </div>
            <div className="family-payment-history-meta">
              <span>{item.operator ?? 'Monerails'} · {formatDateTime(item.createdAt)}</span>
              <strong>{formatNumber(item.amount)} {item.currency}</strong>
            </div>
            {item.status === 'en_attente' && item.nextAction?.message && <p className="family-payment-history-message">{item.nextAction.message}</p>}
            {item.status === 'en_attente' && item.nextAction?.ussdCode && <p className="family-payment-history-message">Code USSD de secours : <strong>{item.nextAction.ussdCode}</strong></p>}
            {item.status === 'en_attente' && item.nextAction?.type === 'redirect' && item.nextAction.url &&
              <a className="family-payment-inline-link" href={item.nextAction.url} target="_blank" rel="noopener noreferrer">Ouvrir l’étape sécurisée Monerails <ArrowRight size={14} /></a>}
            {item.status === 'en_attente' && (item.collectionStatus === 'requires_otp' || item.nextAction?.type === 'otp') && <div className="family-payment-otp">
              <Field label="Code Monerails (4 à 8 chiffres)">
                <Input value={otpValues[item.reference] ?? ''} inputMode="numeric" autoComplete="one-time-code" maxLength={8}
                  onChange={(event) => setOtpValues((current) => ({ ...current, [item.reference]: event.target.value.replace(/\D/g, '').slice(0, 8) }))} />
              </Field>
              <Button variant="primary" size="sm" icon={CheckCircle2} loading={authorize.isPending && authorize.variables?.reference === item.reference}
                disabled={authorize.isPending || !/^\d{4,8}$/.test(otpValues[item.reference] ?? '')}
                onClick={() => authorize.mutate({ reference: item.reference, otp: otpValues[item.reference] ?? '' })}>Valider le code</Button>
            </div>}
            {item.legacyAbandoned && <p className="family-payment-history-message">Demande clôturée après vérification du parent : aucun paiement n’a été enregistré. Le paiement de la facture peut être recommencé.</p>}
            {!item.legacyAbandoned && item.status === 'echec' && (item.providerMessage || item.nextAction?.message) &&
              <p className="family-payment-history-message is-error">{item.providerMessage || item.nextAction?.message}</p>}
          </div>
          <div className="family-payment-history-actions">
            {item.status === 'en_attente' && item.checkoutUrl && <a className="btn btn-secondary btn-sm"
              href={item.checkoutUrl} target="_blank" rel="noopener noreferrer"><ArrowRight size={14} />{<StaticText source={"Reprendre"} />}</a>}
            {item.status === 'en_attente' && <Button size="sm" icon={RefreshCw} loading={verify.isPending && verify.variables === item.reference}
              disabled={verify.isPending || authorize.isPending} onClick={() => verify.mutate(item.reference)}>Vérifier</Button>}
          </div>
        </article>)}</div>
      </section>

      <section className="family-receipts" aria-labelledby="family-receipts-title">
        <div className="family-payment-history-heading">
          <div><span className="family-payment-history-eyebrow">JUSTIFICATIFS</span><h3 id="family-receipts-title">Mes reçus de paiement</h3>
            <p>Chaque reçu apparaît après confirmation du paiement et peut être imprimé ou enregistré en PDF.</p></div>
          <Button size="sm" icon={RefreshCw} onClick={() => receipts.refetch()} disabled={receipts.isFetching}>{__snaT("Actualiser")}</Button>
        </div>
        {receipts.isLoading && <div className="family-payment-loading is-compact"><span className="spinner" />Chargement de vos reçus…</div>}
        {receipts.isError && <div className="family-payment-alert is-warning" role="alert">
          <FileText size={18} /><div><strong>Vos reçus sont momentanément indisponibles.</strong><span>Réessayez pour charger les justificatifs.</span></div>
          <Button size="sm" onClick={() => receipts.refetch()}>{__snaT("Réessayer")}</Button>
        </div>}
        {!receipts.isLoading && !receipts.isError && !receipts.data?.items.length && <div className="family-payment-history-empty">Vos reçus confirmés apparaîtront ici.</div>}
        <div className="family-receipt-list">{receipts.data?.items.map((receipt) => {
          const isOpen = openReceiptId === receipt.id;
          const documentData: ReceiptDocumentData = {
            number: receipt.receiptNumber, kind: 'fee', label: receipt.itemLabel,
            studentName: receipt.studentName, invoiceReference: receipt.invoiceReference,
            amountMinor: receipt.amountMinor, feeMinor: receipt.feeMinor, totalMinor: receipt.totalMinor,
            currency: receipt.currency, method: receipt.method, status: receipt.status,
            issuedAt: receipt.issuedAt, schoolName: receipt.schoolName,
            verificationToken: receipt.verificationToken,
          };
          return <article className="family-receipt-entry" id={`family-receipt-${receipt.id}`} key={receipt.id}>
            <div className="family-receipt-summary">
              <span className={`family-payment-history-status-icon ${receipt.status === 'rembourse' ? 'is-failed' : 'is-paid'}`}>
                <FileCheck2 size={18} />
              </span>
              <div className="family-receipt-summary-main"><strong>{receipt.receiptNumber} · {receipt.itemLabel}</strong>
                <span>{receipt.studentName} · {formatDateTime(receipt.issuedAt)} · {formatReceiptAmount(receipt.totalMinor, receipt.currency)}</span>
              </div>
              <Badge tone={receipt.status === 'rembourse' ? 'danger' : 'success'}>{receipt.status === 'rembourse' ? 'Remboursé' : 'Payé'}</Badge>
              <Button size="sm" variant={isOpen ? 'secondary' : 'primary'} icon={FileCheck2}
                aria-expanded={isOpen} onClick={() => setOpenReceiptId(isOpen ? null : receipt.id)}>
                {isOpen ? 'Masquer le reçu' : 'Voir / imprimer le reçu'}
              </Button>
            </div>
            {isOpen && <ReceiptDocument receipt={documentData} />}
          </article>;
        })}</div>
      </section>
    </div>
  </Card>;
}
