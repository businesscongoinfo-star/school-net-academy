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
import {
  convertIndicativeCurrency, detectMobileMoneyCountry, isPlausibleMobileMoneyPhone,
  type MobileMoneyPhoneCountry,
} from '../../lib/mobile-money';

type CollectionAction = { type: 'customer_approval' | 'otp' | 'redirect'; message: string | null; ussdCode: string | null; url: string | null };
type OnlinePayment = { reference: string; amount: number; principalAmount: number; surchargeAmount: number;
  operator: string | null; currency: string; status: string; provider: string; createdAt: string;
  collectionStatus: string | null; nextAction: CollectionAction | null; checkoutUrl: string | null;
  providerMessage: string | null; payerCountry: string | null;
  studentName: string; invoiceReference: string; planName: string | null };
type PaymentQuote = { principalMinor: number; totalMinor: number; surchargeMinor: number;
  collectionFeeMinor: number; payoutFeeMinor: number; operator: string; operatorLabel: string; currency: string };
type PaymentOperator = { code: string; label: string; collectionBps: number; payoutBps: number; source: string };
type PaymentOptions = { country: string; currency: string; onlineCollection: boolean; operators: PaymentOperator[];
  phoneCountries: MobileMoneyPhoneCountry[]; fxBaseCurrency: string; fxRates: Record<string, number>; fxRateKind: 'indicative' | string };
type PaymentCheck = { ok: boolean; state: 'paye' | 'echec' | 'en_attente'; alreadyConfirmed?: boolean;
  collectionStatus?: string; nextAction?: CollectionAction | null; checkoutUrl?: string | null; message?: string };

function formatIndicativeMoney(amount: number, currency: string) {
  return `${new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 2 }).format(amount)} ${currency}`;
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
  const [studentId, setStudentId] = useState('');
  const [invoiceId, setInvoiceId] = useState('');
  const [operator, setOperator] = useState('');
  const [phone, setPhone] = useState('');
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
  const payerCountry = detectMobileMoneyCountry(
    phone, paymentOptions.data?.country, paymentOptions.data?.phoneCountries ?? [],
  );
  const validPhone = isPlausibleMobileMoneyPhone(phone) && !!payerCountry;
  const phoneMatchesSchool = payerCountry?.code === paymentOptions.data?.country;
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
  const localEstimate = validAmount && selected && payerCountry && paymentOptions.data?.fxRates
    ? convertIndicativeCurrency(numericAmount, selected.currency, payerCountry.currency, paymentOptions.data.fxRates)
    : null;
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
        : result.message || (result.state === 'echec'
          ? `Le paiement ${reference} n’a pas été confirmé par Monerails. Vous pouvez sélectionner à nouveau la facture.`
          : `Le paiement ${reference} est encore en attente chez Monerails. Ne recommencez pas : vérifiez à nouveau dans quelques instants.`));
      queryClient.invalidateQueries({ queryKey: ['family-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
    },
    onError: (error) => setMessage(error instanceof ApiError ? error.message : 'Vérification du paiement impossible pour le moment.'),
  });

  const checkout = useMutation({
    mutationFn: () => post<{ intent: { status: string; collectionStatus: string; message: string;
      reference: string; nextAction: CollectionAction | null } }>(
      `/finance/invoices/${encodeURIComponent(invoiceId)}/checkout`, { amountMinor, operator, msisdn: phone }),
    onSuccess: ({ intent }) => {
      queryClient.invalidateQueries({ queryKey: ['family-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
      setConfirming(false);
      setPhone('');
      setMessage(`${intent.reference} : ${intent.message}`);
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
    setPhone('');
    setAmount('');
    setConfirming(false);
    setMessage('');
  };
  const changeInvoice = (id: string) => {
    const invoice = childInvoices.find((item) => item.id === id);
    setInvoiceId(id);
    setPhone('');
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
        <Field label="4. Numéro Mobile Money du payeur" hint="Saisissez-le pour chaque paiement. Format international (+indicatif pays) recommandé; le numéro n’est pas repris du profil.">
          <Input type="tel" autoComplete="off" inputMode="tel" value={phone}
            onChange={(event) => { setPhone(event.target.value); setConfirming(false); }} placeholder="+242 06 000 00 00" />
        </Field>
        {phone.trim() && payerCountry && <p className="muted-xs">Pays détecté : {payerCountry.name} (+{payerCountry.dial}) · devise locale {payerCountry.currency}.</p>}
        {phone.trim() && !payerCountry && <p className="callout warning">Pays du numéro non reconnu. Utilisez un numéro Mobile Money d’un pays pris en charge au format international.</p>}
        {localEstimate !== null && payerCountry && selected && <p className="callout info">
          Estimation indicative des frais scolaires : <strong>{formatIndicativeMoney(localEstimate, payerCountry.currency)}</strong>.
          Taux indicatif de la plateforme uniquement; la facture, le montant réellement demandé par Monerails et la comptabilité restent en {selected.currency}.
        </p>}
        {payerCountry && paymentOptions.data?.country && !phoneMatchesSchool && <p className="callout warning">
          Le numéro est au {payerCountry.name} ({payerCountry.currency}), tandis que la collecte tarifée est configurée pour l’établissement au {paymentOptions.data.country} ({paymentOptions.data.currency}).
          L’estimation affichée ne change pas la devise réellement débitée : aucune demande ne sera envoyée pour ce numéro. Utilisez un numéro du pays de l’établissement ou un autre moyen de règlement.
        </p>}
        <Field label={`5. Montant des frais scolaires (${selected.currency})`} hint={`Solde de cette facture : ${formatNumber(selected.balance)} ${selected.currency}. Paiement partiel possible.`}>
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
        <p className="muted-xs">La demande sera envoyée à Monerails avec le numéro et l’opérateur indiqués. Confirmez le paiement sur votre téléphone (PIN ou code SMS selon l’opérateur); le solde baisse seulement après confirmation serveur.</p>
        {!confirming ? <Button variant="primary" icon={CreditCard}
          disabled={!validAmount || !validPhone || !phoneMatchesSchool || !quote.data || paymentOptions.isLoading
            || paymentOptions.data?.onlineCollection === false}
          onClick={() => { setMessage(''); setConfirming(true); }}>Vérifier le paiement</Button> : <div className="callout info" role="status">
          <div><strong>Vérifiez avant d’envoyer la demande</strong>
            <p>{selected.studentName} · {selected.planName || selected.itemLabel || 'Frais scolaires'} · facture {selected.reference}</p>
            <p>Numéro : {phone} · {payerCountry?.name} · {operator}</p>
            <p>Principal : {formatNumber(numericAmount)} {selected.currency}</p>
            <p>Total demandé par Monerails : {formatNumber((quote.data?.totalMinor ?? 0) / factor)} {selected.currency}</p>
            <p className="small">Monerails sollicitera le portefeuille lié à ce numéro. Le solde ne sera réduit qu’après confirmation officielle de la collecte par Monerails.</p>
            <div className="row gap-8 wrap"><Button onClick={() => setConfirming(false)} disabled={checkout.isPending}>{__snaT("Modifier")}</Button><Button variant="primary" loading={checkout.isPending}
              disabled={checkout.isPending || !validAmount || !validPhone || !phoneMatchesSchool || !quote.data
                || paymentOptions.isLoading || paymentOptions.data?.onlineCollection === false}
              onClick={() => checkout.mutate()}>Envoyer la demande Mobile Money</Button></div>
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
