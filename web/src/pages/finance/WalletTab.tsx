import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDownToLine, ArrowRight, Banknote, Info, Landmark, Mail, RefreshCw, ShieldCheck, Wallet as WalletIcon } from 'lucide-react';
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
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const requestFormRef = useRef<HTMLDivElement>(null);
  const [form, setForm] = useState({ amount: '', recipientName: '', operator: '', destination: '', note: '' });
  const [emailChallenge, setEmailChallenge] = useState<{ ticket: string; emailHint: string; emailProvider: string | null } | null>(null);
  const [emailCode, setEmailCode] = useState('');

  const wallet = useQuery({
    queryKey: ['finance', 'wallet', form.operator],
    queryFn: () => get<{
      wallet: Wallet; policy: { minMinor: number }; payoutOptions: { code: string; label: string; payoutBps: number; source: string }[];
      decimals: number; country: { code: string; name: string; dial: string; operators: string[] } | null;
      target: { ok: boolean; reason?: string; country?: string };
    }>(`/finance/wallet${form.operator ? `?operator=${encodeURIComponent(form.operator)}` : ''}`),
  });

  const payoutOptions = wallet.data?.payoutOptions ?? [];
  const payoutReady = Boolean(wallet.data?.target.ok && payoutOptions.length);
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

  const withdrawalPayload = () => ({
    amountMinor: amount,
    method: 'mobile_money' as const,
    recipientName: form.recipientName.trim(),
    operator: form.operator,
    destination: form.destination.trim(),
    note: form.note.trim() || null,
  });
  const sendCode = useMutation({
    mutationFn: () => post<{ ticket: string; emailHint: string; emailProvider?: string | null }>('/finance/withdrawals/challenge', withdrawalPayload()),
    onSuccess: (result) => {
      const emailProvider = result.emailProvider ?? null;
      setEmailChallenge({ ticket: result.ticket, emailHint: result.emailHint, emailProvider });
      setEmailCode('');
      success('Envoi du code accepté', __snaT('Le fournisseur {provider} a accepté l’envoi à {email}, sans confirmer sa réception. Vérifiez la boîte de réception, les indésirables et l’adresse liée à votre compte.', {
        provider: emailProvider ?? '—', email: result.emailHint,
      }));
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Envoi du code impossible.'),
  });
  const request = useMutation({
    mutationFn: () => {
      if (!emailChallenge) throw new Error('Demandez d’abord un code de confirmation par e-mail.');
      return post<{ withdrawal: Withdrawal; wallet: Wallet }>('/finance/withdrawals', {
        ...withdrawalPayload(), ticket: emailChallenge.ticket, code: emailCode.trim(),
      });
    },
    onSuccess: (result) => {
      const payout = result.withdrawal;
      setEmailChallenge(null);
      setEmailCode('');
      if (payout.status === 'refusee') {
        toastError('Payout refusé par Monerails', payout.note ?? payout.failureCode ?? payout.reference);
        requestFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      } else {
        success(payout.status === 'payee' ? 'Retrait payé' : 'Retrait envoyé à Monerails',
          `${payout.reference} · bénéficiaire ${formatNumber(payout.netMinor / factor)} ${payout.currency} · frais ${formatNumber(payout.feeMinor / factor)} ${payout.currency}.`);
        setForm({ amount: '', recipientName: '', operator: form.operator, destination: '', note: '' });
      }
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

      <section className={`wallet-provider-card${payoutReady ? ' is-ready' : ' is-warning'}`} aria-label="État des retraits Monerails">
        <div className="wallet-provider-head">
          <span className="wallet-provider-icon"><Info size={18} /></span>
          <div className="wallet-provider-copy">
            <strong>Monerails{wallet.data?.country?.name ? ` · ${wallet.data.country.name}` : ''}</strong>
            <p>{payoutReady
              ? 'Clé API, webhook et tarif de retrait disponibles.'
              : wallet.data?.target.reason || 'Aucun tarif vérifié pour ce pays et cette devise.'}</p>
          </div>
          <Badge tone={payoutReady ? 'success' : 'warning'}>{payoutReady ? 'Prêt' : 'À vérifier'}</Badge>
        </div>
        {wallet.data?.country && (
          <div className="wallet-provider-meta">
            <div><span>Opérateurs</span><strong>{wallet.data.country.operators.join(' · ')}</strong></div>
            <div><span>Frais de retrait vérifiés</span><strong>{payoutOptions.map((item) => `${item.label} ${item.payoutBps / 100} %`).join(' · ') || 'Aucun barème'}</strong></div>
          </div>
        )}
        <details className="wallet-provider-details">
          <summary>Conditions du retrait et rapprochement</summary>
          <div className="wallet-provider-details-content">
            <p>Le retrait est envoyé à Monerails après réservation. Il requiert une clé API ayant le rôle Owner, Finance ou Approver, un compte professionnel, les payouts activés pour ce pays, un solde prestataire suffisant et le webhook signé.</p>
            <p>Le solde retirable ne comprend que les encaissements Monerails confirmés et rapprochés; les montants et frais des retraits en cours restent réservés.</p>
            {data.unreconciledMinor > 0 && <p className="wallet-provider-alert"><strong>À rapprocher :</strong> {money(data.unreconciledMinor)} {currency} sans frais/net confirmé ne sont pas retirable.</p>}
            {!payoutOptions.length && <p className="wallet-provider-alert">Aucun tarif public vérifié : le payout automatique est bloqué plutôt que d’inventer un taux.</p>}
          </div>
        </details>
      </section>
      <div className="wallet-toolbar">
        <Link className="wallet-payments-link" to="/app/paiements">Voir tous les paiements de l’établissement <ArrowRight size={15} /></Link>
      </div>
      <div className="wallet-layout">
        <Card className="wallet-card">
          <SectionHead title="Retirer vers Mobile Money" action={<ArrowDownToLine size={16} />} />
          <p className="wallet-card-intro">
            Indiquez le montant que l’établissement doit recevoir. Les frais Monerails sont débités en plus. Minimum : <strong>{money(policy.minMinor)} {currency}</strong>.
          </p>
          <div ref={requestFormRef} className="form-grid wallet-payout-form">
            <Field label="Montant à recevoir" hint={`Disponible estimé : ${money(data.availableMinor)} ${currency}`}>
              <Input type="number" min={policy.minMinor / factor} max={data.availableMinor / factor} step={1 / factor}
                value={form.amount} onChange={(event) => setForm({ ...form, amount: event.target.value })}
                disabled={Boolean(emailChallenge)} placeholder={String(policy.minMinor / factor)} />
            </Field>
            <Field label="Opérateur bénéficiaire">
              <Select value={form.operator} onChange={(event) => setForm({ ...form, operator: event.target.value })} disabled={!payoutOptions.length || Boolean(emailChallenge)}>
                {payoutOptions.map((item) => <option key={item.code} value={item.code}>{item.label} · {item.payoutBps / 100} %</option>)}
              </Select>
            </Field>
            <Field label="Nom du bénéficiaire" className="span-2">
              <Input value={form.recipientName} maxLength={80} disabled={Boolean(emailChallenge)} onChange={(event) => setForm({ ...form, recipientName: event.target.value })} placeholder="Nom figurant sur le compte Mobile Money" />
            </Field>
            <Field label="Numéro Mobile Money (international)" className="span-2"
              hint={wallet.data?.country?.code === 'CG' ? 'Au Congo-Brazzaville, conservez le 0 national après +242.' : undefined}>
              <Input value={form.destination} disabled={Boolean(emailChallenge)} onChange={(event) => setForm({ ...form, destination: event.target.value })}
                placeholder={wallet.data?.country?.code === 'CG' ? '+242 0…' : `+${wallet.data?.country?.dial ?? ''} …`} />
            </Field>
            <Field label="Note (facultatif)" className="span-2">
              <Input value={form.note} disabled={Boolean(emailChallenge)} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="Retrait de la période" />
            </Field>
          </div>
          {amount > 0 && (
            <div className="wallet-quote" aria-live="polite">
              <div><span>Vous recevez</span><strong>{money(amount)} {currency}</strong></div>
              <div><span>Frais Monerails estimés</span><strong>{money(fee)} {currency}</strong></div>
              <div><span>Total débité</span><strong>{money(amount + fee)} {currency}</strong></div>
            </div>
          )}
          {emailChallenge && (
            <div className="callout info" style={{ margin: '16px 0' }}>
              <Mail size={16} />
              <div className="grow">
                <strong>Confirmez le retrait par e-mail</strong>
                <p className="small">{__snaT('Le fournisseur {provider} a accepté l’envoi à {email}, sans confirmer sa réception. Vérifiez la boîte de réception, les indésirables et l’adresse liée à votre compte.', {
                  provider: emailChallenge.emailProvider ?? '—', email: emailChallenge.emailHint,
                })} {__snaT('Le code reste lié au montant, au bénéficiaire et au numéro saisis.')}</p>
              </div>
            </div>
          )}
          {emailChallenge && (
            <Field label="Code de confirmation" htmlFor="withdrawal-email-code">
              <div className="input-with-icon">
                <ShieldCheck size={15} />
                <Input id="withdrawal-email-code" inputMode="numeric" autoComplete="one-time-code"
                  value={emailCode} onChange={(event) => setEmailCode(event.target.value.replace(/\D/g, '').slice(0, 6))}
                  placeholder="123456" maxLength={6} autoFocus />
              </div>
            </Field>
          )}
          {!emailChallenge ? (
            <Button
              variant="primary" icon={Mail} block loading={sendCode.isPending}
              disabled={!payoutOptions.length || !form.operator || !validAmount || amount < policy.minMinor
                || amount > data.availableMinor || form.recipientName.trim().length < 2 || form.destination.trim().length < 6}
              onClick={() => sendCode.mutate()}
            >
              Envoyer un code de confirmation par e-mail
            </Button>
          ) : (
            <div className="row gap-8 wrap">
              <Button variant="ghost" disabled={request.isPending || sendCode.isPending} onClick={() => {
                setEmailChallenge(null); setEmailCode('');
              }}>Modifier les détails</Button>
              <Button variant="secondary" icon={Mail} loading={sendCode.isPending}
                disabled={request.isPending} onClick={() => sendCode.mutate()}>
                Renvoyer le code
              </Button>
              <Button variant="primary" icon={Landmark} loading={request.isPending} disabled={emailCode.trim().length !== 6}
                onClick={() => request.mutate()}>
                Confirmer et envoyer le payout
              </Button>
            </div>
          )}
        </Card>

        <Card className="wallet-card wallet-history-card">
          <SectionHead title="Mes retraits" action={<span className="wallet-card-count">{data.withdrawals.length} demande(s)</span>} />
          {data.withdrawals.length ? (
            <div className="wallet-withdrawal-list" aria-label="Historique des retraits">
              {data.withdrawals.map((item) => (
                <article key={item.id} className="wallet-withdrawal-row">
                  <div className="wallet-withdrawal-top">
                    <div>
                      <div className="wallet-withdrawal-amount">{money(item.amountMinor)} {item.currency}</div>
                      <div className="wallet-withdrawal-reference">{item.reference} · {formatDateTime(item.createdAt)}</div>
                    </div>
                    <Badge tone={STATUS[item.status]?.tone ?? 'neutral'}>
                      {__snaT(item.provider === 'monerails' && item.status === 'demandee' ? 'En cours' : STATUS[item.status]?.label ?? item.status)}
                    </Badge>
                  </div>
                  <div className="wallet-withdrawal-recipient">
                    {item.provider === 'monerails' ? <>
                      <strong>{item.recipientName ?? 'Bénéficiaire'}</strong>
                      <span>{item.operator ?? 'Mobile Money'}</span>
                      <bdi dir="ltr">{item.destination}</bdi>
                    </> : <>
                      <span>{item.method === 'mobile_money' ? 'Mobile Money' : 'Banque'}</span>
                      <bdi dir="ltr">{item.destination}</bdi>
                    </>}
                  </div>
                  <div className="wallet-withdrawal-fees">
                    {item.provider === 'monerails' ? <>
                      <span>Reçoit <strong>{money(item.netMinor)} {item.currency}</strong></span>
                      <span>Frais <strong>{money(item.feeMinor)} {item.currency}</strong></span>
                    </> : <span>Net <strong>{money(item.netMinor)} {item.currency}</strong></span>}
                  </div>
                  {item.note && <p className={`wallet-withdrawal-note${item.status === 'refusee' ? ' is-failure' : ''}`}>
                    {item.status === 'refusee' && <strong>Motif du refus</strong>}
                    <span>{item.note}</span>
                  </p>}
                  {(item.provider === 'monerails' && (item.status === 'demandee' || item.status === 'refusee')) && (
                    <div className="wallet-withdrawal-actions">
                      {item.status === 'demandee' && <Button size="sm" icon={RefreshCw}
                        loading={refreshPayout.isPending && refreshPayout.variables === item.id}
                        disabled={refreshPayout.isPending} onClick={() => refreshPayout.mutate(item.id)}>Vérifier le statut</Button>}
                      {item.status === 'refusee' && <Button size="sm" icon={RefreshCw}
                        disabled={request.isPending} onClick={() => {
                          setForm({ amount: String(item.amountMinor / factor), recipientName: item.recipientName ?? '',
                            operator: item.operator ?? payoutOptions[0]?.code ?? '', destination: '', note: '' });
                          requestFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }}>Corriger et réessayer</Button>}
                    </div>
                  )}
                </article>
              ))}
            </div>
          ) : (
            <EmptyState icon={Banknote} title="Aucun retrait" description="Vos demandes de retrait apparaîtront ici." />
          )}

          <div className="wallet-activity-section">
            <SectionHead title="Mouvements récents" action={<span className="wallet-card-count">8 derniers</span>} />
            {data.movements.length ? (
              <div className="wallet-movement-list">
                {data.movements.slice(0, 8).map((movement) => (
                  <div key={`${movement.kind}-${movement.id}`} className="wallet-movement-row">
                    <div className="wallet-movement-copy">
                      <strong>{movement.label}</strong>
                      <span>{movement.reference} · {formatDateTime(movement.at)}{movement.studentName ? ` · ${movement.studentName}` : ''}{movement.planName ? ` · ${movement.planName}` : ''}{movement.invoiceReference ? ` · facture ${movement.invoiceReference}` : ''}{movement.provider ? ` · ${movement.provider}` : ''}</span>
                    </div>
                    <span className={`wallet-movement-amount${movement.amountMinor < 0 ? ' is-negative' : ''}`}>
                      {movement.amountMinor >= 0 ? '+' : '−'}{money(Math.abs(movement.amountMinor))} {movement.currency}
                    </span>
                  </div>
                ))}
              </div>
            ) : <p className="wallet-empty-movements">Aucun encaissement en ligne pour l’instant.</p>}
          </div>
        </Card>
      </div>
    </div>
  );
}
