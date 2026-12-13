import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, Banknote, Info, Landmark, Wallet as WalletIcon } from 'lucide-react';
import { ApiError, get, post } from '../../lib/api';
import { Badge, Button, Card, EmptyState, Field, Input, Select, SectionHead, StatCard, TableSkeleton } from '../../components/ui';
import { useToast } from '../../components/toast';
import { formatDateTime, formatNumber } from '../../lib/format';
import type { Wallet, Withdrawal } from './types';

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
 * ligne), demande un retrait vers son Mobile Money ou son compte bancaire, et
 * suit l'avancement. Les frais de transfert sont retenus à la demande.
 */
export function WalletTab({ onlineCollection, onEnable }: { onlineCollection: boolean; onEnable: () => void }) {
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const [form, setForm] = useState({ amount: '', method: 'mobile_money', destination: '', note: '' });

  const wallet = useQuery({
    queryKey: ['finance', 'wallet'],
    queryFn: () => get<{ wallet: Wallet; policy: { feePercent: number; minMinor: number } }>('/finance/wallet'),
  });

  const data = wallet.data?.wallet;
  const policy = wallet.data?.policy ?? data?.policy ?? { feePercent: 0, minMinor: 0 };
  const amount = Number(form.amount) || 0;
  const fee = useMemo(() => Math.round((amount * policy.feePercent) / 100), [amount, policy.feePercent]);

  const request = useMutation({
    mutationFn: () => post<{ withdrawal: Withdrawal; wallet: Wallet }>('/finance/withdrawals', {
      amountMinor: amount,
      method: form.method,
      destination: form.destination.trim(),
      note: form.note || null,
    }),
    onSuccess: (result) => {
      success('Retrait demandé', `${result.withdrawal.reference} · ${formatNumber(result.withdrawal.netMinor)} ${result.withdrawal.currency} nets.`);
      setForm({ amount: '', method: 'mobile_money', destination: '', note: '' });
      queryClient.invalidateQueries({ queryKey: ['finance', 'wallet'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Demande impossible.'),
  });

  if (wallet.isLoading || !data) {
    return <TableSkeleton rows={4} cols={3} />;
  }

  const currency = data.currency;

  return (
    <div className="stack gap-16">
      <div className="grid grid-3">
        <StatCard label="Encaissé en ligne" value={`${formatNumber(data.creditsMinor)} ${currency}`} icon={WalletIcon} />
        <StatCard label="Retraits engagés" value={`${formatNumber(data.reservedMinor)} ${currency}`} icon={ArrowDownToLine} />
        <StatCard label="Disponible au retrait" value={`${formatNumber(data.availableMinor)} ${currency}`} icon={Banknote} />
      </div>

      {!onlineCollection && (
        <div className="callout info">
          <Info size={16} />
          <div className="grow">
            <strong>Encaissement en ligne désactivé</strong>
            <p className="small">
              Les familles peuvent régler les frais d’inscription en ligne dès que vous l’activez. L’argent arrive
              sur votre solde, que vous retirez quand vous voulez.
            </p>
          </div>
          <Button variant="primary" onClick={onEnable}>Activer l’encaissement en ligne</Button>
        </div>
      )}

      <div className="grid-2" style={{ alignItems: 'start' }}>
        <Card>
          <SectionHead title="Demander un retrait" action={<ArrowDownToLine size={16} />} />
          <p className="muted-xs" style={{ marginTop: -4 }}>
            Frais de transfert : <strong>{policy.feePercent} %</strong> · minimum{' '}
            {formatNumber(policy.minMinor)} {currency}. Le montant est réservé dès la demande.
          </p>
          <div className="form-grid">
            <Field label="Montant à retirer" hint={`Disponible : ${formatNumber(data.availableMinor)} ${currency}`}>
              <Input type="number" min={0} value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })} placeholder="50000" />
            </Field>
            <Field label="Destination">
              <Select value={form.method} onChange={(event) => setForm({ ...form, method: event.target.value })}>
                <option value="mobile_money">Mobile Money</option>
                <option value="bank">Compte bancaire</option>
              </Select>
            </Field>
            <Field label={form.method === 'mobile_money' ? 'Numéro Mobile Money' : 'Numéro de compte / IBAN'} className="span-2">
              <Input value={form.destination} onChange={(event) => setForm({ ...form, destination: event.target.value })} placeholder="+242 06 000 00 00" />
            </Field>
            <Field label="Note (facultatif)" className="span-2">
              <Input value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="Retrait mensuel" />
            </Field>
          </div>
          {amount > 0 && (
            <p className="muted-xs">
              Net versé : <strong>{formatNumber(amount - fee)} {currency}</strong> (frais {formatNumber(fee)} {currency}).
            </p>
          )}
          <Button
            variant="primary"
            icon={Landmark}
            loading={request.isPending}
            disabled={amount <= 0 || form.destination.trim().length < 6}
            onClick={() => request.mutate()}
          >
            Demander le retrait
          </Button>
        </Card>

        <Card>
          <SectionHead title="Mes retraits" action={<Banknote size={16} />} />
          {data.withdrawals.length ? (
            <div className="stack-12">
              {data.withdrawals.map((item) => (
                <div key={item.id} className="row gap-10" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div className="cell-main">{formatNumber(item.amountMinor)} {item.currency}</div>
                    <div className="muted-xs">
                      {item.reference} · net {formatNumber(item.netMinor)} {item.currency} ·{' '}
                      {item.method === 'mobile_money' ? 'Mobile Money' : 'Banque'} {item.destination} ·{' '}
                      {formatDateTime(item.createdAt)}
                    </div>
                  </div>
                  <Badge tone={STATUS[item.status]?.tone ?? 'neutral'}>{STATUS[item.status]?.label ?? item.status}</Badge>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState icon={Banknote} title="Aucun retrait" description="Vos demandes de retrait apparaîtront ici." />
          )}

          <SectionHead title="Derniers mouvements" />
          <div className="stack-8">
            {data.movements.slice(0, 8).map((movement) => (
              <div key={`${movement.kind}-${movement.id}`} className="row gap-10" style={{ justifyContent: 'space-between' }}>
                <div>
                  <div className="cell-main">{movement.label}</div>
                  <div className="muted-xs">{movement.reference} · {formatDateTime(movement.at)}</div>
                </div>
                <span className={movement.amountMinor >= 0 ? 'strong' : 'muted'}>
                  {movement.amountMinor >= 0 ? '+' : '−'}{formatNumber(Math.abs(movement.amountMinor))} {movement.currency}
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
