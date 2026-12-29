import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import { ArrowRight, CheckCircle2, CreditCard, Smartphone } from 'lucide-react';
import { ApiError, get, post } from '../../lib/api';
import { Button, Field, Input, Select } from '../../components/ui';
import { preserveAuthForNextNavigation } from '../../lib/auth';
import { formatNumber } from '../../lib/format';
import { StaticText } from '../../components/static-text';
import type { Invoice } from './types';

/**
 * Paiement d'une facture par OPT Gateway (mobile money ou carte).
 * Le navigateur ne marque jamais une facture payée : il demande au serveur de relire
 * le paiement chez OPT Gateway. Le solde n'est mis à jour que côté serveur.
 */

type Availability = { available: boolean; methods: { mobile_money?: boolean; card?: boolean };
  rate?: { cdfPerUsd: number; setAt: string | null } | null };
type OptStart = { intent: { reference: string; status: string; method: string;
  nextAction: { type: string; url: string | null } | null } };
type OptStatus = { intent: { reference: string; status: string; providerStatus?: string | null } };

const POLL_MS = 5000;
const POLL_MAX = 36; // 3 minutes

/** Adresse de paiement carte : HTTPS uniquement, hôte OPT Gateway. */
export function verifiedOptgatewayUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    const trusted = host === 'optgateway.com' || host.endsWith('.optgateway.com');
    return url.protocol === 'https:' && trusted && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}

export function OptgatewayPaymentPanel({ invoice }: { invoice: Invoice | null }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const [method, setMethod] = useState<'mobile_money' | 'card'>('mobile_money');
  const [phone, setPhone] = useState('');
  const [amount, setAmount] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [status, setStatus] = useState<{ tone: 'info' | 'ok' | 'error'; text: string } | null>(null);
  const polls = useRef(0);
  const handledReturn = useRef('');

  const availability = useQuery({
    queryKey: ['finance', 'optgateway-availability'],
    queryFn: () => get<Availability>('/finance/optgateway-availability'),
    staleTime: 60_000,
  });

  const currency = invoice?.currency ?? '';
  const factor = currency === 'USD' ? 100 : 1;
  const supported = currency === 'CDF' || currency === 'USD';
  const balanceMajor = invoice ? invoice.balanceMinor / factor : 0;
  const amountMajor = Number(amount);
  const validAmount = Number.isFinite(amountMajor) && amountMajor > 0 && amountMajor <= balanceMajor + 1e-9;
  const mobileAllowed = Boolean(availability.data?.methods.mobile_money);
  const cardAllowed = Boolean(availability.data?.methods.card);
  const phoneOk = /^\+\d{8,15}$/.test(phone.replace(/[\s\-().]/g, ''));

  useEffect(() => {
    if (!invoice) return;
    setAmount(String(invoice.balanceMinor / factor));
    setStatus(null);
  }, [invoice?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!mobileAllowed && cardAllowed) setMethod('card');
  }, [mobileAllowed, cardAllowed]);

  const refresh = useMutation({
    mutationFn: (reference: string) => post<OptStatus>(
      `/finance/optgateway-payments/${encodeURIComponent(reference)}/refresh`, {}),
    onSuccess: (result, reference) => {
      const state = result.intent.status;
      if (state === 'paye') {
        setPending(null);
        setStatus({ tone: 'ok', text: __snaT(`Paiement ${reference} confirmé. Le solde de la facture est à jour.`) });
        queryClient.invalidateQueries({ queryKey: ['family-invoices'] });
        queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
        queryClient.invalidateQueries({ queryKey: ['family-receipts'] });
      } else if (state === 'echec') {
        setPending(null);
        setStatus({ tone: 'error', text: __snaT(`Le paiement ${reference} n’a pas abouti. Vous pouvez recommencer.`) });
      }
    },
    onError: (error) => {
      setPending(null);
      setStatus({ tone: 'error', text: error instanceof ApiError ? error.message : __snaT('Vérification impossible pour le moment.') });
    },
  });

  // Attente après « Validez sur votre téléphone » ou retour de la page de carte.
  useEffect(() => {
    if (!pending) { polls.current = 0; return undefined; }
    const timer = window.setInterval(() => {
      polls.current += 1;
      if (polls.current > POLL_MAX) {
        window.clearInterval(timer);
        setPending(null);
        setStatus({ tone: 'info', text: __snaT(`Le paiement ${pending} est toujours en attente. Ne recommencez pas : vérifiez à nouveau dans quelques instants.`) });
        return;
      }
      refresh.mutate(pending);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [pending]); // eslint-disable-line react-hooks/exhaustive-deps

  // Retour de la page carte : référence OPT- dans l'adresse.
  useEffect(() => {
    const ref = searchParams.get('ref') ?? '';
    const state = searchParams.get('paiement');
    if (!ref.startsWith('OPT-') || handledReturn.current === ref) return;
    handledReturn.current = ref;
    const clean = new URLSearchParams(searchParams);
    clean.delete('paiement');
    clean.delete('ref');
    setSearchParams(clean, { replace: true });
    if (state === 'annule') {
      setStatus({ tone: 'info', text: __snaT('Paiement annulé : aucun règlement ne sera enregistré.') });
      return;
    }
    setStatus({ tone: 'info', text: __snaT('Retour de paiement reçu. Vérification auprès d’OPT Gateway…') });
    setPending(ref);
  }, [searchParams, setSearchParams]); // eslint-disable-line react-hooks/exhaustive-deps

  const start = useMutation({
    mutationFn: () => post<OptStart>(`/finance/invoices/${encodeURIComponent(invoice?.id ?? '')}/optgateway-payment`, {
      method,
      ...(method === 'mobile_money' ? { msisdn: phone.replace(/[\s\-().]/g, '') } : {}),
      amountMinor: Math.round(amountMajor * factor),
    }),
    onSuccess: ({ intent }) => {
      if (intent.method === 'card' && intent.nextAction?.type === 'redirect') {
        const url = verifiedOptgatewayUrl(intent.nextAction.url);
        if (!url) {
          setStatus({ tone: 'error', text: __snaT('Adresse de paiement refusée. Aucune page n’a été ouverte.') });
          return;
        }
        preserveAuthForNextNavigation();
        window.location.assign(url);
        return;
      }
      setPending(intent.reference);
      setStatus({ tone: 'info', text: __snaT('Demande envoyée. Validez le paiement sur votre téléphone avec votre code secret.') });
    },
    onError: (error) => setStatus({ tone: 'error', text: error instanceof ApiError ? error.message : __snaT('Impossible de démarrer le paiement.') }),
  });

  if (!availability.data?.available || !supported) return null;
  if (!invoice) {
    return status ? <div className="family-payment-confirmation" role="status"><span>{status.text}</span></div> : null;
  }

  const canStart = !start.isPending && !pending && validAmount && (method === 'card' || phoneOk);

  return (
    <section className="family-payment-panel" aria-label={__snaT('Paiement par OPT Gateway')}>
      <div className="family-payment-panel-heading">
        <span className="family-payment-panel-number">OPT</span>
        <div><h3><StaticText source={"Payer avec OPT Gateway"} /></h3>
          <p><StaticText source={"Mobile money ou carte bancaire. Le solde est mis à jour seulement après confirmation par le serveur."} /></p></div>
      </div>
      <div className="family-payment-fields-grid">
        <Field label={__snaT('Moyen de paiement')}>
          <Select value={method} onChange={(event) => setMethod(event.target.value as 'mobile_money' | 'card')} disabled={Boolean(pending)}>
            {mobileAllowed && <option value="mobile_money">{__snaT('Mobile money')}</option>}
            {cardAllowed && <option value="card">{__snaT('Carte bancaire')}</option>}
          </Select>
        </Field>
        <Field label={`${__snaT('Montant')} (${currency})`} hint={`${__snaT('Solde disponible')} : ${formatNumber(balanceMajor)} ${currency}.${
          currency === 'CDF' && availability.data?.rate ? ` ≈ ${formatNumber(Math.round((balanceMajor / availability.data.rate.cdfPerUsd) * 100) / 100)} USD (1 USD = ${formatNumber(availability.data.rate.cdfPerUsd)} CDF)` : ''}`}>
          <Input type="number" min="0" step={1 / factor} max={balanceMajor} value={amount}
            aria-label={`${__snaT('Montant')} ${currency}`} disabled={Boolean(pending)}
            onChange={(event) => setAmount(event.target.value)} />
        </Field>
        {method === 'mobile_money' && <Field label={__snaT('Numéro Mobile Money')}
          hint={__snaT('Format international, par exemple +242 06 …')}>
          <Input type="tel" inputMode="tel" autoComplete="tel" value={phone} placeholder="+242…"
            aria-invalid={phone.length > 0 && !phoneOk} disabled={Boolean(pending)}
            onChange={(event) => setPhone(event.target.value)} />
        </Field>}
      </div>
      <div className="family-payment-action-row">
        <span>{method === 'card' ? <CreditCard size={16} /> : <Smartphone size={16} />}
          <StaticText source={"Vous serez redirigé vers une page sécurisée pour la carte."} /></span>
        <Button variant="primary" icon={ArrowRight} loading={start.isPending} disabled={!canStart}
          onClick={() => start.mutate()}>{__snaT(method === 'card' ? 'Payer par carte' : 'Envoyer la demande')}</Button>
      </div>
      {status && <div className={`family-payment-confirmation${status.tone === 'error' ? ' is-error' : ''}`} role="status">
        {status.tone === 'ok' && <CheckCircle2 size={21} />}<span>{status.text}</span></div>}
    </section>
  );
}
