import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard } from 'lucide-react';
import { ApiError, get, post } from '../../lib/api';
import { Badge, Button, Card, Field, Input, SectionHead, Select } from '../../components/ui';
import type { Invoice } from './types';
import { MonerailsCoverage } from '../../components/monerails-coverage';
import { useAuth } from '../../lib/auth';
import { formatDateTime, formatNumber } from '../../lib/format';

type OnlinePayment = { reference: string; amount: number; currency: string; status: string; provider: string;
  createdAt: string; studentName: string; invoiceReference: string; planName: string | null };

/** Seules les factures des enfants rattachés au parent sont renvoyées par l'API. */
export function FamilyInvoices() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { user } = useAuth();
  const [invoiceId, setInvoiceId] = useState('');
  const [amount, setAmount] = useState('');
  const [phone, setPhone] = useState('');
  const [confirming, setConfirming] = useState(false);
  const [message, setMessage] = useState('');
  const queryClient = useQueryClient();
  const invoices = useQuery({ queryKey: ['family-invoices'], queryFn: () => get<{ items: Invoice[] }>('/finance/invoices') });
  const history = useQuery({ queryKey: ['family-online-payments'], queryFn: () => get<{ items: OnlinePayment[] }>('/finance/family/payment-intents') });
  const due = (invoices.data?.items ?? []).filter((invoice) => invoice.balanceMinor > 0 && invoice.status !== 'annulee');
  const selected = due.find((invoice) => invoice.id === invoiceId);
  const factor = 10 ** (selected?.decimals ?? 0);
  const numericAmount = Number(amount);
  const amountMinor = Math.round(numericAmount * factor);
  const validAmount = !!selected && Number.isFinite(numericAmount) && numericAmount > 0
    && Math.abs(numericAmount * factor - amountMinor) < 0.000001 && amountMinor <= selected.balanceMinor;
  const checkout = useMutation({
    mutationFn: () => post<{ intent: { checkoutUrl: string | null; message: string; reference: string } }>(
      `/finance/invoices/${encodeURIComponent(invoiceId)}/checkout`, { msisdn: phone.trim(), amountMinor }),
    onSuccess: ({ intent }) => {
      queryClient.invalidateQueries({ queryKey: ['family-invoices'] });
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
      setConfirming(false);
      if (intent.checkoutUrl) window.location.assign(intent.checkoutUrl);
      else setMessage(`${intent.reference} : ${intent.message} Le paiement reste en attente de confirmation du prestataire.`);
    },
    onError: (error) => {
      setConfirming(false);
      setMessage(error instanceof ApiError ? error.message : 'Impossible de démarrer le paiement.');
      queryClient.invalidateQueries({ queryKey: ['family-online-payments'] });
    },
  });
  const changeInvoice = (id: string) => { setInvoiceId(id); setAmount(''); setConfirming(false); setMessage(''); };
  return <Card className="mb-16">
    <SectionHead title="Payer les frais en ligne" action={<CreditCard size={18} />} />
    <p className="muted-xs">Choisissez la facture de votre enfant. Le paiement est affecté à cette facture et confirmé uniquement après retour du prestataire.</p>
    {invoices.isLoading && <p>Chargement des factures…</p>}
    {invoices.isError && <p>Impossible de charger les factures. <Button onClick={() => invoices.refetch()}>{__snaT("Réessayer")}</Button></p>}
    {!invoices.isLoading && !invoices.isError && !due.length && <p className="muted-xs">Aucune facture à régler.</p>}
    {due.length > 0 && <div className="stack gap-12">
      <Field label="Enfant et frais à régler">
        <Select value={invoiceId} onChange={(event) => changeInvoice(event.target.value)}>
          <option value="">Choisir une facture</option>
          {due.map((invoice) => <option value={invoice.id} key={invoice.id}>{invoice.studentName} · {invoice.planName || 'Frais scolaires'} · {invoice.reference} · reste {formatNumber(invoice.balance)} {invoice.currency}</option>)}
        </Select>
      </Field>
      {selected && <>
        <MonerailsCoverage schoolCountry={user?.tenant?.countryCode} />
        <Field label={`Montant à payer (${selected.currency})`} hint={`Solde de cette facture : ${formatNumber(selected.balance)} ${selected.currency}. Un paiement partiel est possible.`}>
          <Input type="number" min="0" step={1 / factor} max={selected.balance} value={amount} onChange={(event) => { setAmount(event.target.value); setConfirming(false); }} />
        </Field>
        <Field label="Numéro Mobile Money à débiter (avec indicatif)">
          <Input type="tel" autoComplete="tel" value={phone} onChange={(event) => { setPhone(event.target.value); setConfirming(false); }} placeholder="+242…" />
        </Field>
        {!confirming ? <Button variant="primary" icon={CreditCard} disabled={!validAmount || phone.trim().length < 6} onClick={() => { setMessage(''); setConfirming(true); }}>Vérifier le paiement</Button> : <div className="callout info" role="status">
          <div><strong>Vérifiez avant de confirmer</strong>
            <p>{selected.studentName} · {selected.planName || 'Frais scolaires'} · facture {selected.reference}</p>
            <p>{formatNumber(numericAmount)} {selected.currency} · numéro {phone.trim()}</p>
            <p className="small">Vérifiez et confirmez le numéro à débiter sur la page sécurisée ou auprès de votre opérateur : il peut vous demander une confirmation supplémentaire. Ne recommencez pas si le paiement reste en attente.</p>
            <div className="row gap-8 wrap"><Button onClick={() => setConfirming(false)} disabled={checkout.isPending}>{__snaT("Modifier")}</Button><Button variant="primary" loading={checkout.isPending} disabled={checkout.isPending || !validAmount} onClick={() => checkout.mutate()}>Confirmer le paiement</Button></div>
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
      <div><strong>{item.studentName} · {formatNumber(item.amount)} {item.currency}</strong><div className="muted-xs">{item.planName || 'Frais scolaires'} · {item.invoiceReference} · {item.reference} · {formatDateTime(item.createdAt)}</div></div>
      <Badge tone={item.status === 'paye' ? 'success' : item.status === 'echec' ? 'danger' : 'warning'}>{item.status === 'paye' ? 'Confirmé' : item.status === 'echec' ? 'Échec' : 'En attente'}</Badge>
    </div>)}</div>
  </Card>;
}
