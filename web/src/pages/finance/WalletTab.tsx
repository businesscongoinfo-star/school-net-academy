import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, Banknote, Info, Landmark, RefreshCw, Wallet as WalletIcon } from 'lucide-react';
import { ApiError, get, post } from '../../lib/api';
import { Badge, Button, Card, EmptyState, Field, Input, Select, SectionHead, StatCard, TableSkeleton } from '../../components/ui';
import { useToast } from '../../components/toast';
import { formatDateTime, formatNumber } from '../../lib/format';
import type { Wallet, Withdrawal } from './types';
import { StaticText } from '../../components/static-text';


const STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  demandee: { label: 'Demandé', tone: 'warning' },
  validee: { label: 'Validé', tone: 'warning' },
  payee: { label: 'Payé', tone: 'success' },
  refusee: { label: 'Refusé', tone: 'danger' },
};

/**
 * Encaissements en ligne & retraits.
 *
 * L'école voit ce qu'elle a encaissé (frais d'inscription, factures payées en
 * ligne), envoie un retrait vers Mobile Money par Monerails, et suit le statut
 * du réseau. Le frais de payout public est couvert au paiement par la famille.
 */
export function WalletTab({ onlineCollection, onEnable }: { onlineCollection: boolean; onEnable: () => void }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const [form, setForm] = useState({ amount: '', recipientName: '', operator: '', destination: '', note: '' });

  const wallet = useQuery({
    queryKey: ['finance', 'wallet', form.operator],
    queryFn: () => get<{
      wallet: Wallet; policy: { minMinor: number }; payoutOptions: { code: string; label: string; payoutBps: number; source: string }[];
      decimals: number; country: { name: string; dial: string; operators: string[] } | null;
      target: { ok: boolean; reason?: string; country?: string };
    }>(`/finance/wallet${form.operator ? `?operator=${encodeURIComponent(form.operator)}` : ''}`),
  });

  const payoutOptions = wallet.data?.payoutOptions ?? [];
  useEffect(() => {
    if (payoutOptions.length && !payoutOptions.some((item) => item.code === form.operator)) {
      setForm((current) => ({ ...current, operator: payoutOptions[0].code }));
    }
  }, [payoutOptions, form.operator]);
  const data = wallet.data?.wallet;
  const policy = wallet.data?.policy ?? data?.policy ?? { minMinor: 0 };
  const factor = 10 ** (wallet.data?.decimals ?? 0);
  const amountMajor = Number(form.amount) || 0;
  const amount = Math.round(amountMajor * factor);
  const validAmount = Number.isFinite(amountMajor) && amount > 0 && Math.abs(amountMajor * factor - amount) < 0.000001;
  const fee = useMemo(() => Math.ceil((amount * (data?.payoutFeeBps ?? 0)) / 10_000), [amount, data?.payoutFeeBps]);

  const request = useMutation({
    mutationFn: () => post<{ withdrawal: Withdrawal; wallet: Wallet }>('/finance/withdrawals', {
      amountMinor: amount,
      method: 'mobile_money',
      recipientName: form.recipientName.trim(),
      operator: form.operator,
      destination: form.destination.trim(),
      note: form.note || null,
    }),
    onSuccess: (result) => {
      const payout = result.withdrawal;
      if (payout.status === 'refusee') {
        toastError('Payout refusé par Monerails', payout.note ?? payout.failureCode ?? payout.reference);
      } else {
        success(payout.status === 'payee' ? 'Retrait payé' : 'Retrait envoyé à Monerails',
          `${payout.reference} · bénéficiaire ${formatNumber(payout.netMinor / factor)} ${payout.currency} · frais ${formatNumber(payout.feeMinor / factor)} ${payout.currency}.`);
      }
      setForm({ amount: '', recipientName: '', operator: form.operator, destination: '', note: '' });
      queryClient.invalidateQueries({ queryKey: ['finance', 'wallet'] });
      queryClient.invalidateQueries({ queryKey: ['finance', 'withdrawals'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Demande impossible.'),
  });
  const refreshPayout = useMutation({
    mutationFn: (id: string) => post<{ withdrawal: Withdrawal }>(`/finance/withdrawals/${encodeURIComponent(id)}/refresh`, {}),
    onSuccess: ({ withdrawal: payout }) => {
      if (payout.status === 'refusee') toastError('Payout refusé par Monerails', payout.note ?? payout.failureCode ?? payout.reference);
      else success(payout.status === 'payee' ? 'Payout confirmé' : 'Payout toujours en cours', payout.reference);
      queryClient.invalidateQueries({ queryKey: ['finance', 'wallet'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Vérification Monerails impossible.'),
  });

  if (wallet.isError) return <div className="callout danger">Impossible de charger les encaissements. <Button onClick={() => wallet.refetch()}>{__snaT("Réessayer")}</Button></div>;

  if (wallet.isLoading || !data) {
    return <TableSkeleton rows={4} cols={3} />;
  }

  const currency = data.currency;
  const money = (minor: number) => formatNumber(minor / factor);

  return (
    <div className="stack gap-16">
      <div className="grid grid-3">
        <StatCard label={__snaT("Encaissé en ligne")} value={`${money(data.creditsMinor)} ${currency}`} icon={WalletIcon} />
        <StatCard label="Payouts réservés" value={`${money(data.reservedMinor)} ${currency}`} icon={ArrowDownToLine} />
        <StatCard label={<StaticText source={"Solde retirable estimé"} />} value={`${money(data.availableMinor)} ${currency}`} icon={Banknote} />
      </div>

      {!onlineCollection && (
        <div className="callout info">
          <Info size={16} />
          <div className="grow">
            <strong>Encaissement en ligne désactivé</strong>
            <p className="small">
              Les familles peuvent régler les frais scolaires en ligne dès que vous l’activez. Le crédit est inscrit
              après la confirmation sécurisée de Monerails; les paiements manuels restent disponibles dans l’historique.
            </p>
          </div>
          <Button variant="primary" onClick={onEnable}>Activer l’encaissement en ligne</Button>
        </div>
      )}

      <div className="callout info"><Info size={16} /><div>
        <strong>Disponibilité Monerails {wallet.data?.country?.name ? `· ${wallet.data.country.name}` : ''}</strong>
        <p className="small">{wallet.data?.target.ok ? 'Clé API et secret webhook configurés.' : wallet.data?.target.reason}</p>
        {wallet.data?.country && <p className="small">Opérateurs Mobile Money du pays : {wallet.data.country.operators.join(', ')}. Tarifs publics vérifiés pour le retrait : {payoutOptions.map((item) => `${item.label} (${item.payoutBps / 100} %)` ).join(' · ') || 'aucun'}.</p>}
        <p className="small">Le solde retirable est limité aux encaissements Monerails dont le frais/net a été rapproché. Les paiements sans frais confirmés restent signalés comme non rapprochés et ne sont pas considérés comme retirable.</p>
        <p className="small">À la demande, le serveur envoie immédiatement un payout à Monerails. Cela exige une clé ayant le rôle Owner, Finance ou Approver, un compte professionnel et les payouts activés pour ce pays, un solde Monerails suffisant et le webhook signé. Les refus de l’API sont conservés dans l’historique; les états finaux viennent du webhook de Monerails.</p>
        {data.unreconciledMinor > 0 && <p className="small"><strong>À rapprocher :</strong> {money(data.unreconciledMinor)} {currency} sans frais/net confirmé ne sont pas retirable.</p>}
        {!payoutOptions.length && <p className="small"><strong>Aucun tarif public vérifié pour ce pays/devise :</strong> le payout automatique est bloqué plutôt que d’inventer un taux.</p>}
      </div></div>
      <Link to="/app/paiements">Voir tous les paiements de l’établissement →</Link>
      <div className="grid-2" style={{ alignItems: 'start' }}>
        <Card>
          <SectionHead title="Retirer vers Mobile Money" action={<ArrowDownToLine size={16} />} />
          <p className="muted-xs" style={{ marginTop: -4 }}>
            Le montant demandé est celui reçu par l’école; le frais Monerails publié est débité en plus et a été couvert par le payeur. Minimum {money(policy.minMinor)} {currency}.
          </p>
          <div className="form-grid">
            <Field label="Montant à recevoir" hint={`Disponible estimé : ${money(data.availableMinor)} ${currency}`}>
              <Input type="number" min={0} step={1 / factor} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} placeholder="50000" />
            </Field>
            <Field label="Opérateur bénéficiaire">
              <Select value={form.operator} onChange={(event) => setForm({ ...form, operator: event.target.value })} disabled={!payoutOptions.length}>
                {payoutOptions.map((item) => <option key={item.code} value={item.code}>{item.label} · {item.payoutBps / 100} %</option>)}
              </Select>
            </Field>
            <Field label="Nom du bénéficiaire" className="span-2">
              <Input value={form.recipientName} maxLength={80} onChange={(event) => setForm({ ...form, recipientName: event.target.value })} placeholder="Nom figurant sur le compte Mobile Money" />
            </Field>
            <Field label="Numéro Mobile Money (international)" className="span-2">
              <Input value={form.destination} onChange={(event) => setForm({ ...form, destination: event.target.value })} placeholder={`+${wallet.data?.country?.dial ?? ''} …`} />
            </Field>
            <Field label="Note (facultatif)" className="span-2">
              <Input value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="Retrait de la période" />
            </Field>
          </div>
          {amount > 0 && (
            <p className="muted-xs">
              Vous recevez : <strong>{money(amount)} {currency}</strong> · frais Monerails estimés : {money(fee)} {currency} · débit total du solde prestataire : {money(amount + fee)} {currency}.
            </p>
          )}
          <Button
            variant="primary"
            icon={Landmark}
            loading={request.isPending}
            disabled={!payoutOptions.length || !form.operator || !validAmount || amount < policy.minMinor
              || amount > data.availableMinor || form.recipientName.trim().length < 2 || form.destination.trim().length < 6}
            onClick={() => request.mutate()}
          >
            Envoyer le payout maintenant
          </Button>
        </Card>

        <Card>
          <SectionHead title="Mes retraits" action={<Banknote size={16} />} />
          {data.withdrawals.length ? (
            <div className="stack-12">
              {data.withdrawals.map((item) => (
                <div key={item.id} className="row gap-10" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div className="cell-main">{money(item.amountMinor)} {item.currency}</div>
                    <div className="muted-xs">
                      {item.reference} · {item.provider === 'monerails'
                        ? `${item.recipientName ?? 'Bénéficiaire'} · ${item.operator ?? 'Mobile Money'} ${item.destination} · reçoit ${money(item.netMinor)} ${item.currency} · frais ${money(item.feeMinor)} ${item.currency}`
                        : `net ${money(item.netMinor)} ${item.currency} · ${item.method === 'mobile_money' ? 'Mobile Money' : 'Banque'} ${item.destination}`}
                      {' · '}{formatDateTime(item.createdAt)}{item.note ? ` · ${item.note}` : ''}
                    </div>
                  </div>
                  <div className="row gap-8">
                    {item.provider === 'monerails' && item.status === 'demandee' && <Button size="sm" icon={RefreshCw}
                      loading={refreshPayout.isPending && refreshPayout.variables === item.id}
                      disabled={refreshPayout.isPending} onClick={() => refreshPayout.mutate(item.id)}>Vérifier</Button>}
                    <Badge tone={STATUS[item.status]?.tone ?? 'neutral'}>
                      {item.provider === 'monerails' && item.status === 'demandee' ? 'En cours Monerails' : STATUS[item.status]?.label ?? item.status}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState icon={Banknote} title="Aucun retrait" description="Vos demandes de retrait apparaîtront ici." />
          )}

          <SectionHead title="Mouvements récents (60 maximum)" />
          <div className="stack-8">
            {data.movements.map((movement) => (
              <div key={`${movement.kind}-${movement.id}`} className="row gap-10" style={{ justifyContent: 'space-between' }}>
                <div>
                  <div className="cell-main">{movement.label}</div>
                  <div className="muted-xs">{movement.reference} · {formatDateTime(movement.at)}{movement.studentName ? ` · ${movement.studentName}` : ''}{movement.planName ? ` · ${movement.planName}` : ''}{movement.invoiceReference ? ` · facture ${movement.invoiceReference}` : ''}{movement.provider ? ` · ${movement.provider}` : ''}</div>
                </div>
                <span className={movement.amountMinor >= 0 ? 'strong' : 'muted'}>
                  {movement.amountMinor >= 0 ? '+' : '−'}{money(Math.abs(movement.amountMinor))} {movement.currency}
                </span>
              </div>
            ))}
            {!data.movements.length && <p className="muted-xs">Aucun encaissement en ligne pour l’instant.</p>}
          </div>
        </Card>
      </div>
    </div>
  );
}
