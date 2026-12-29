import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Banknote, Check, Globe2, Landmark, RefreshCw, Save, ShieldCheck, Wallet, X,
} from 'lucide-react';
import { ApiError, get, post, put } from '../../lib/api';
import {
  Badge, Button, Card, EmptyState, Field, Input, Select, SectionHead, StatCard, TableSkeleton,
} from '../../components/ui';
import { useToast } from '../../components/toast';
import { formatDate, formatNumber } from '../../lib/format';
import { StaticText } from '../../components/static-text';
import { PaymentGatewaysCard, type Gateway, type GatewayAdapter } from './PaymentGatewaysCard';


type CountryRow = {
  code: string; name: string; currency: string; dial: string; operators: string[];
  enabled: boolean; note: string | null; ready: boolean;
  gatewayId: string | null; methods: { mobile_money: boolean; card: boolean };
  providers: { id: string; label: string; ready: boolean; implemented?: boolean }[];
};

type Provider = { id: string; label: string; hasKey: boolean; keyHint: string | null; hasWebhookSecret: boolean; ready: boolean };

type Withdrawal = {
  id: string; reference: string; amountMinor: number; feeMinor: number; netMinor: number;
  currency: string; method: string; destination: string; status: string; provider: string | null;
  operator: string | null; recipientName: string | null; failureCode: string | null;
  createdAt: string; schoolName?: string | null; note?: string | null;
};

type Network = {
  countries: CountryRow[];
  providers: Provider[];
  gateways: Gateway[];
  adapters: GatewayAdapter[];
  withdrawal: { minMinor: number };
  fxRate: { cdfPerUsd: number; setAt: string | null } | null;
};

const WITHDRAWAL_STATUS: Record<string, string> = {
  demandee: 'Demandée', validee: 'Validée', payee: 'Payée', refusee: 'Refusée',
};

/** Paiements en ligne Monerails, pays autorisés et retraits des établissements. */
export function PaymentsTab({ canWrite, canConfigure, currency = 'XAF' }: { canWrite: boolean; canConfigure: boolean; currency?: string }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const [minimum, setMinimum] = useState('');
  const [fxInput, setFxInput] = useState('');

  const network = useQuery({
    queryKey: ['platform', 'payment-network'],
    queryFn: () => get<Network>('/platform/payment-network'),
  });
  const withdrawals = useQuery({
    queryKey: ['platform', 'withdrawals'],
    queryFn: () => get<{ items: Withdrawal[]; policy: { minMinor: number } }>('/platform/withdrawals'),
  });

  const toggleCountry = useMutation({
    mutationFn: (row: CountryRow) => put(`/platform/payment-network/country`, { code: row.code, enabled: !row.enabled }),
    onSuccess: (_data, row) => {
      success(`${row.name} : paiement en ligne ${row.enabled ? 'fermé' : 'ouvert'}.`);
      queryClient.invalidateQueries({ queryKey: ['platform', 'payment-network'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Modification impossible.'),
  });

  /** Passerelle préférée ou moyens autorisés d'un pays (les autres réglages sont conservés). */
  const updateCountryRule = useMutation({
    mutationFn: ({ row, patch }: { row: CountryRow; patch: { gatewayId?: string | null; methods?: { mobile_money: boolean; card: boolean } } }) =>
      put(`/platform/payment-network/country`, { code: row.code, ...patch }),
    onSuccess: () => {
      success('Règle du pays enregistrée.');
      queryClient.invalidateQueries({ queryKey: ['platform', 'payment-network'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Modification impossible.'),
  });

  const savePolicy = useMutation({
    mutationFn: () => put('/platform/payment-network/withdrawal', { minMinor: Number(minimum) }),
    onSuccess: () => {
      success('Minimum de retrait enregistré.');
      setMinimum('');
      queryClient.invalidateQueries({ queryKey: ['platform', 'withdrawals'] });
      queryClient.invalidateQueries({ queryKey: ['platform', 'payment-network'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Enregistrement impossible.'),
  });

  const saveFxRate = useMutation({
    mutationFn: () => put('/platform/payment-network/fx-rate', { cdfPerUsd: Number(fxInput) }),
    onSuccess: () => {
      success('Taux CDF/USD enregistré.');
      setFxInput('');
      queryClient.invalidateQueries({ queryKey: ['platform', 'payment-network'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Enregistrement impossible.'),
  });

  const decide = useMutation({
    mutationFn: ({ id, decision }: { id: string; decision: 'valider' | 'payer' | 'refuser' }) =>
      post(`/platform/withdrawals/${id}/decide`, { decision }),
    onSuccess: () => {
      success('Décision enregistrée.');
      queryClient.invalidateQueries({ queryKey: ['platform', 'withdrawals'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Décision impossible.'),
  });

  const countries = network.data?.countries ?? [];
  const open = useMemo(() => countries.filter((row) => row.enabled).length, [countries]);
  const pending = (withdrawals.data?.items ?? []).filter((item) => ['demandee', 'validee'].includes(item.status));
  const monerails = network.data?.providers[0];
  const minimumNumber = minimum.trim() ? Number(minimum) : null;
  const minimumValid = minimumNumber !== null && Number.isInteger(minimumNumber)
    && minimumNumber >= 0 && minimumNumber <= 10_000_000;
  const minimumChanged = minimumNumber !== null && minimumNumber !== network.data?.withdrawal.minMinor;
  const fxNumber = fxInput.trim() ? Number(fxInput) : null;
  const fxValid = fxNumber !== null && Number.isInteger(fxNumber) && fxNumber >= 100 && fxNumber <= 10_000;
  const reloadAll = () => { void network.refetch(); void withdrawals.refetch(); };

  return (
    <div className="stack gap-16 platform-payments">
      <div className="grid grid-3 payments-summary">
        <StatCard
          label={__snaT('Pays ouverts')}
          value={network.data ? formatNumber(open) : '—'}
          icon={Globe2}
          loading={network.isLoading}
          foot={network.data ? __snaT('{count} pays configurés', { count: formatNumber(countries.length) }) : __snaT('Couverture des encaissements')}
        />
        <StatCard
          label="Paiement en ligne"
          value={network.data ? (monerails?.ready ? 'Prêt' : 'À configurer') : '—'}
          icon={Wallet}
          tone={monerails?.ready ? 'primary' : 'amber'}
          loading={network.isLoading}
          foot="Monerails · clé API et webhook signé"
        />
        <StatCard
          label={<StaticText source={"Retraits à traiter"} />}
          value={withdrawals.data ? formatNumber(pending.length) : '—'}
          icon={Banknote}
          tone={pending.length ? 'amber' : 'primary'}
          loading={withdrawals.isLoading}
          foot={__snaT(withdrawals.data ? 'Demandes en attente de décision' : 'Demandes des établissements')}
        />
      </div>

      {(network.isError || withdrawals.isError) && (
        <div className="payment-data-warning" role="alert">
          <span className="payment-data-warning-icon"><AlertTriangle size={17} /></span>
          <div className="grow">
            <strong>Chargement partiel des données</strong>
            <p>{network.isError && withdrawals.isError
              ? 'Les pays, le prestataire ou les demandes de retrait ne sont pas disponibles.'
              : network.isError
                ? 'Les informations sur les pays et le prestataire ne sont pas disponibles.'
                : 'Les demandes de retrait ne sont pas disponibles.'}</p>
          </div>
          <Button size="sm" variant="secondary" icon={RefreshCw} onClick={reloadAll}>{<StaticText source={"Réessayer"} />}</Button>
        </div>
      )}

      <Card className="payment-countries-card">
        <SectionHead
          title="Pays qui peuvent payer en ligne"
          action={<Globe2 size={16} />}
        />
        <p className="muted-xs payment-country-intro">
          {network.data
            ? <><strong>{open} pays ouvert(s) sur {countries.length}.</strong> Fermer un pays bloque toute nouvelle session de paiement
              (abonnement, frais d’inscription) pour les établissements de ce pays ; les encaissements déjà reçus restent disponibles au retrait.</>
            : 'Gérez les pays où les établissements peuvent accepter des paiements en ligne.'}
        </p>
        {network.isLoading ? (
          <TableSkeleton rows={6} cols={4} />
        ) : network.isError ? (
          <EmptyState
            icon={AlertTriangle}
            title="Pays indisponibles"
            description="Impossible de récupérer la configuration des paiements."
            action={<Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => { void network.refetch(); }}>{<StaticText source={"Réessayer"} />}</Button>}
          />
        ) : !countries.length ? (
          <EmptyState icon={Globe2} title="Aucun pays configuré" description="La liste des pays disponibles apparaîtra ici." />
        ) : (
          <div className="table-wrap payment-country-table">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT("Pays")}</th>
                  <th>{__snaT("Devise")}</th>
                  <th>Opérateurs Mobile Money</th>
                  <th>Prestataires</th>
                  <th>Passerelle préférée</th>
                  <th>Moyens</th>
                  <th>Encaissement</th>
                </tr>
              </thead>
              <tbody>
                {countries.map((row) => (
                  <tr key={row.code}>
                    <td data-label={__snaT("Pays")} className="payment-cell-country"><span className="strong">{row.name}</span> <span className="muted-xs">{row.dial}</span></td>
                    <td data-label={__snaT("Devise")}>{row.currency}</td>
                    <td data-label="Opérateurs Mobile Money" className="small muted payment-operators">{row.operators.join(' · ')}</td>
                    <td data-label="Prestataires" className="small payment-provider-badges">
                      {row.providers.length
                        ? row.providers.map((provider) => (
                          <Badge key={provider.id} tone={provider.ready ? 'success' : 'neutral'}>
                            {provider.label}
                          </Badge>
                        ))
                        : <span className="muted-xs">aucun prestataire en ligne</span>}
                    </td>
                    <td data-label="Passerelle préférée">
                      <Select
                        aria-label={`${row.name} : passerelle préférée`}
                        value={row.gatewayId ?? ''}
                        disabled={!canConfigure || updateCountryRule.isPending}
                        onChange={(event) => updateCountryRule.mutate({ row, patch: { gatewayId: event.target.value || null } })}
                        className="payment-gateway-select"
                      >
                        <option value="">Automatique (priorité)</option>
                        {(network.data?.gateways ?? [])
                          .filter((gateway) => gateway.enabled && (gateway.countries.length === 0 || gateway.countries.includes(row.code)))
                          .map((gateway) => (
                            <option key={gateway.id} value={gateway.id} disabled={!gateway.implemented}>
                              {gateway.label}{gateway.implemented ? '' : ' (à brancher)'}
                            </option>
                          ))}
                      </Select>
                    </td>
                    <td data-label="Moyens">
                      <div className="payment-method-buttons">
                        {([['mobile_money', 'Mobile Money'], ['card', 'Carte']] as const).map(([method, label]) => (
                          <Button
                            key={method}
                            size="sm"
                            variant={row.methods[method] ? 'secondary' : 'ghost'}
                            aria-pressed={row.methods[method]}
                            aria-label={`${row.name} : ${label} ${row.methods[method] ? 'autorisé' : 'refusé'}`}
                            disabled={!canConfigure || updateCountryRule.isPending}
                            onClick={() => updateCountryRule.mutate({
                              row,
                              patch: { methods: { mobile_money: method === 'mobile_money' ? !row.methods.mobile_money : row.methods.mobile_money, card: method === 'card' ? !row.methods.card : row.methods.card } },
                            })}
                          >
                            {row.methods[method] ? label : <s>{label}</s>}
                          </Button>
                        ))}
                      </div>
                    </td>
                    <td data-label="Encaissement" className="payment-cell-toggle">
                      <Button
                        size="sm"
                        variant={row.enabled ? 'secondary' : 'primary'}
                        icon={row.enabled ? Check : X}
                        aria-pressed={row.enabled}
                        aria-label={`${row.name} : paiement en ligne ${row.enabled ? 'ouvert' : 'fermé'}`}
                        disabled={!canConfigure || toggleCountry.isPending}
                        onClick={() => toggleCountry.mutate(row)}
                      >
                        {row.enabled ? 'Ouvert' : 'Fermé'}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <PaymentGatewaysCard
        gateways={network.data?.gateways ?? []}
        adapters={network.data?.adapters ?? []}
        canConfigure={canConfigure}
      />

      <div className="grid grid-2 payments-detail-grid" style={{ alignItems: 'start' }}>
        <Card className="payment-online-card">
          <SectionHead title="Paiement en ligne" action={<Wallet size={16} />} />
          <p className="muted-xs payment-card-intro">
            Monerails est la passerelle intégrée. Les passerelles ajoutées ci-dessus reçoivent un paiement selon leurs pays et leurs moyens.
            La clé API et le secret du webhook signé doivent être configurés avant d’accepter un paiement.
            Les paiements manuels de chaque école restent disponibles.
          </p>
          {network.isLoading ? (
            <div className="payment-provider-skeleton" aria-busy="true"><div className="skeleton" /><div className="skeleton" /></div>
          ) : network.isError ? (
            <div className="payment-provider-unavailable" role="status">
              <AlertTriangle size={16} />
              <span>État du prestataire indisponible.</span>
              <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => { void network.refetch(); }}>{<StaticText source={"Actualiser"} />}</Button>
            </div>
          ) : (
            <div className="payment-provider-summary">
              <div className="payment-provider-copy">
                <div className="cell-main">{monerails?.label ?? 'Monerails'}</div>
                <div className="muted-xs">
                  {__snaT('Page hébergée · {keyPart} · {webhookPart}', { keyPart: monerails?.hasKey ? __snaT('clé {hint}', { hint: monerails.keyHint ?? '' }) : __snaT('clé API absente'), webhookPart: monerails?.hasWebhookSecret ? __snaT('webhook signé configuré') : __snaT('secret webhook absent') })}
                </div>
              </div>
              <Badge tone={monerails?.ready ? 'success' : 'warning'}>
                {monerails?.ready ? 'Prêt' : monerails ? 'À configurer' : 'Non configuré'}
              </Badge>
            </div>
          )}
        </Card>

        <Card className="payment-fx-card">
          <SectionHead title={__snaT('Taux CDF / USD (RDC)')} action={<Landmark size={16} />} />
          <p className="muted-xs payment-card-intro">
            {__snaT('Ce taux, fixé par la plateforme, sert à afficher les frais en USD aux familles et à calculer le paiement en USD. Taux actuel :')}{' '}
            {network.data?.fxRate
              ? <>{__snaT('1 USD = {cdf} CDF', { cdf: formatNumber(network.data.fxRate.cdfPerUsd) })}{network.data.fxRate.setAt ? ` ${__snaT('(fixé le {date})', { date: formatDate(network.data.fxRate.setAt) })}` : ''}</>
              : __snaT('non fixé : les montants restent en CDF et le paiement en USD est désactivé')}.
          </p>
          <div className="form-grid payment-policy-form">
            <Field
              label={__snaT('CDF pour 1 USD')}
              hint={fxInput && !fxValid ? undefined : 'Nombre entier entre 100 et 10 000.'}
              error={fxInput && !fxValid ? 'Saisissez un nombre entier entre 100 et 10 000.' : undefined}
            >
              <Input type="number" min={100} max={10_000} step={1} value={fxInput}
                disabled={!canWrite || network.isLoading || network.isError}
                aria-label={__snaT('Nouveau taux CDF pour 1 USD')}
                onChange={(event) => setFxInput(event.target.value)}
                placeholder={String(network.data?.fxRate?.cdfPerUsd ?? 2800)} />
            </Field>
          </div>
          <Button variant="secondary" icon={Save} loading={saveFxRate.isPending}
            disabled={!canWrite || !fxValid || network.isLoading || network.isError}
            onClick={() => saveFxRate.mutate()}>
            {__snaT('Enregistrer le taux')}
          </Button>
        </Card>

        <Card className="payment-withdrawals-card">
          <SectionHead title="Retraits Monerails" action={<Landmark size={16} />} />
          <p className="muted-xs payment-card-intro">
            Les frais de payout suivent le barème public par pays et opérateur, couvert à la collecte par le payeur.
            Aucun taux manuel n’est appliqué. Minimum produit actuel : {network.data ? formatNumber(network.data.withdrawal.minMinor) : '—'} {currency}.
          </p>
          <div className="form-grid payment-policy-form">
            <Field
              label="Montant minimum de retrait"
              hint={minimum && !minimumValid ? undefined : 'Montant entier, en unités mineures de la devise de facturation.'}
              error={minimum && !minimumValid ? 'Saisissez un montant entier entre 0 et 10 000 000.' : undefined}
            >
              <Input type="number" min={0} max={10_000_000} step={500} value={minimum}
                disabled={!canWrite || network.isLoading || network.isError}
                aria-label="Nouveau montant minimum de retrait"
                onChange={(event) => setMinimum(event.target.value)}
                placeholder={String(network.data?.withdrawal.minMinor ?? 0)} />
            </Field>
          </div>
          <Button variant="secondary" icon={Save} loading={savePolicy.isPending}
            disabled={!canWrite || !minimumValid || !minimumChanged || network.isLoading || network.isError}
            onClick={() => savePolicy.mutate()}>
            Enregistrer le minimum
          </Button>

          <SectionHead
            title="Demandes de retrait"
            action={<Badge tone={canWrite ? 'primary' : 'neutral'}>{__snaT(canWrite ? 'Décisions autorisées' : 'Lecture seule')}</Badge>}
          />
          {withdrawals.isLoading ? (
            <TableSkeleton rows={3} cols={3} />
          ) : withdrawals.isError ? (
            <EmptyState
              icon={AlertTriangle}
              title="Demandes indisponibles"
              description="Impossible de récupérer les retraits à traiter."
              action={<Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => { void withdrawals.refetch(); }}>{<StaticText source={"Réessayer"} />}</Button>}
            />
          ) : pending.length ? (
            <div className="payment-withdrawal-list">
              {pending.map((item) => {
                const statusLabel = item.provider === 'monerails' && item.status === 'demandee'
                  ? __snaT('En cours chez Monerails')
                  : WITHDRAWAL_STATUS[item.status]
                    ? __snaT(WITHDRAWAL_STATUS[item.status])
                    : item.status;
                const statusTone = item.provider === 'monerails' ? 'info' : item.status === 'demandee' ? 'warning' : 'primary';
                return (
                  <div key={item.id} className="payment-withdrawal-row">
                    <div className="payment-withdrawal-main">
                      <div className="payment-withdrawal-title">
                        <div className="cell-main">{item.schoolName ?? 'Établissement'} · {formatNumber(item.amountMinor)} {item.currency}</div>
                        <Badge tone={statusTone}>{statusLabel}</Badge>
                      </div>
                      <div className="muted-xs payment-withdrawal-details">
                        <span className="strong">{item.reference}</span> ·{' '}
                        {item.provider === 'monerails'
                          ? `Bénéficiaire ${item.recipientName ?? '—'} · ${item.operator ?? 'Mobile Money'} ${item.destination} · frais réseau ${formatNumber(item.feeMinor)} ${item.currency}`
                          : `Net ${formatNumber(item.netMinor)} ${item.currency} (frais ${formatNumber(item.feeMinor)} ${item.currency}) · ${item.method === 'mobile_money' ? __snaT('Mobile Money') : __snaT('Banque')} ${item.destination}`}
                        {item.note ? ` · ${item.note}` : ''}
                      </div>
                    </div>
                    {item.provider !== 'monerails' && (
                      <div className="payment-withdrawal-actions">
                        {item.status === 'demandee' && (
                          <Button size="sm" variant="secondary" icon={ShieldCheck} disabled={!canWrite || decide.isPending}
                            onClick={() => decide.mutate({ id: item.id, decision: 'valider' })}>{<StaticText source={"Valider"} />}</Button>
                        )}
                        <Button size="sm" variant="primary" icon={Check} disabled={!canWrite || decide.isPending}
                          onClick={() => decide.mutate({ id: item.id, decision: 'payer' })}>
                          Marquer payé
                        </Button>
                        <Button size="sm" variant="ghost" icon={X} disabled={!canWrite || decide.isPending}
                          onClick={() => decide.mutate({ id: item.id, decision: 'refuser' })}>{<StaticText source={"Refuser"} />}</Button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState icon={Banknote} title="Aucun retrait à traiter" description="Les demandes des établissements apparaîtront ici." />
          )}
          <p className="muted-xs mt-8 payment-payout-note">
            <RefreshCw size={13} /> Les nouveaux payouts sont envoyés immédiatement à Monerails et clôturés par son webhook signé.
            Les anciennes demandes manuelles restent réservées jusqu’à la décision de l’équipe.
          </p>
        </Card>
      </div>
    </div>
  );
}
