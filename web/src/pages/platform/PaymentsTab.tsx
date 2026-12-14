import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Banknote, Check, Globe2, Landmark, Plus, RefreshCw, Save, ShieldCheck, Trash2, Wallet, X,
} from 'lucide-react';
import { ApiError, del, get, post, put } from '../../lib/api';
import {
  Badge, Button, Card, EmptyState, Field, Input, SectionHead, Select, TableSkeleton,
} from '../../components/ui';
import { useToast } from '../../components/toast';
import { formatMoney, formatNumber } from '../../lib/format';

type CountryRow = {
  code: string; name: string; currency: string; dial: string; operators: string[];
  enabled: boolean; note: string | null; ready: boolean;
  providers: { id: string; label: string; ready: boolean }[];
};

type Provider = {
  id: string; label: string; adapter: string; adapterLabel: string; enabled: boolean;
  priority: number; countries: string[]; note: string | null;
  hasKey: boolean; keyHint: string | null; ready: boolean; available: boolean; custom: boolean;
};

type Adapter = { id: string; label: string; kind: string; available: boolean; note: string };

type Withdrawal = {
  id: string; reference: string; amountMinor: number; feeMinor: number; netMinor: number;
  currency: string; method: string; destination: string; status: string;
  createdAt: string; schoolName?: string | null; note?: string | null;
};

type Network = {
  countries: CountryRow[];
  providers: Provider[];
  adapters: Adapter[];
  withdrawal: { feePercent: number; minMinor: number };
};

const WITHDRAWAL_STATUS: Record<string, string> = {
  demandee: 'Demandée', validee: 'Validée', payee: 'Payée', refusee: 'Refusée',
};

/**
 * Paiements & pays — ce que la plateforme pilote :
 *  - quels pays peuvent encaisser en ligne (et avec quels opérateurs) ;
 *  - les agrégateurs : Monerails en principal, puis plusieurs de secours ;
 *  - les frais de retrait et les demandes de retrait des établissements.
 */
export function PaymentsTab({ canWrite, canConfigure, currency = 'XAF' }: { canWrite: boolean; canConfigure: boolean; currency?: string }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const [form, setForm] = useState({
    label: '', adapter: 'orange', priority: '20', countries: '', apiKey: '', webhookSecret: '', note: '',
  });
  const [fee, setFee] = useState({ percent: '', min: '' });

  const network = useQuery({
    queryKey: ['platform', 'payment-network'],
    queryFn: () => get<Network>('/platform/payment-network'),
  });
  const withdrawals = useQuery({
    queryKey: ['platform', 'withdrawals'],
    queryFn: () => get<{ items: Withdrawal[]; policy: { feePercent: number; minMinor: number } }>('/platform/withdrawals'),
  });

  const toggleCountry = useMutation({
    mutationFn: (row: CountryRow) => put(`/platform/payment-network/country`, { code: row.code, enabled: !row.enabled }),
    onSuccess: (_data, row) => {
      success(`${row.name} : paiement en ligne ${row.enabled ? 'fermé' : 'ouvert'}.`);
      queryClient.invalidateQueries({ queryKey: ['platform', 'payment-network'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Modification impossible.'),
  });

  const saveProvider = useMutation({
    mutationFn: () => post<{ provider: Provider }>('/platform/payment-network/providers', {
      label: form.label || undefined,
      adapter: form.adapter,
      priority: Number(form.priority) || 50,
      countries: form.countries.split(',').map((code) => code.trim().toUpperCase()).filter((code) => code.length === 2),
      apiKey: form.apiKey || null,
      webhookSecret: form.webhookSecret || null,
      note: form.note || null,
    }),
    onSuccess: (result) => {
      success('Agrégateur enregistré', `${result.provider.label} · priorité ${result.provider.priority}.`);
      setForm({ ...form, label: '', apiKey: '', webhookSecret: '', note: '' });
      queryClient.invalidateQueries({ queryKey: ['platform', 'payment-network'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Enregistrement impossible.'),
  });

  const removeProvider = useMutation({
    mutationFn: (id: string) => del(`/platform/payment-network/providers/${id}`),
    onSuccess: () => {
      success('Agrégateur retiré.');
      queryClient.invalidateQueries({ queryKey: ['platform', 'payment-network'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Suppression impossible.'),
  });

  const savePolicy = useMutation({
    mutationFn: () => put('/platform/payment-network/withdrawal', {
      ...(fee.percent ? { feePercent: Number(fee.percent) } : {}),
      ...(fee.min ? { minMinor: Number(fee.min) } : {}),
    }),
    onSuccess: () => {
      success('Politique de retrait enregistrée.');
      setFee({ percent: '', min: '' });
      queryClient.invalidateQueries({ queryKey: ['platform', 'withdrawals'] });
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

  return (
    <div className="stack gap-16">
      <Card>
        <SectionHead
          title="Pays qui peuvent payer en ligne"
          action={<Globe2 size={16} />}
        />
        <p className="muted-xs" style={{ marginTop: -4 }}>
          {open} pays ouvert(s) sur {countries.length}. Fermer un pays bloque toute nouvelle session de paiement
          (abonnement, frais d’inscription) pour les établissements de ce pays ; les encaissements déjà reçus restent
          disponibles au retrait.
        </p>
        {network.isLoading ? (
          <TableSkeleton rows={6} cols={4} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT("Pays")}</th>
                  <th>{__snaT("Devise")}</th>
                  <th>Opérateurs Mobile Money</th>
                  <th>Agrégateurs</th>
                  <th style={{ width: 130 }}>Encaissement</th>
                </tr>
              </thead>
              <tbody>
                {countries.map((row) => (
                  <tr key={row.code}>
                    <td><span className="strong">{row.name}</span> <span className="muted-xs">{row.dial}</span></td>
                    <td>{row.currency}</td>
                    <td className="small muted">{row.operators.join(' · ')}</td>
                    <td className="small">
                      {row.providers.length
                        ? row.providers.map((provider) => (
                          <Badge key={provider.id} tone={provider.ready ? 'success' : 'neutral'}>
                            {provider.label}
                          </Badge>
                        ))
                        : <span className="muted-xs">aucun agrégateur</span>}
                    </td>
                    <td>
                      <Button
                        size="sm"
                        variant={row.enabled ? 'secondary' : 'primary'}
                        icon={row.enabled ? Check : X}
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

      <div className="grid-2" style={{ alignItems: 'start' }}>
        <Card>
          <SectionHead title="Agrégateurs de paiement" action={<Wallet size={16} />} />
          <p className="muted-xs" style={{ marginTop: -4 }}>
            Les agrégateurs sont essayés dans l’ordre de priorité : le plus petit nombre l’emporte. Un agrégateur
            « à connecter » garde ses clés, mais n’encaisse pas avant sa mise en service.
          </p>
          <div className="stack-12">
            {(network.data?.providers ?? []).map((provider) => (
              <div key={provider.id} className="row gap-12" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                <div>
                  <div className="cell-main">
                    {provider.label} <span className="muted-xs">priorité {provider.priority}</span>
                  </div>
                  <div className="muted-xs">
                    {provider.adapterLabel}
                    {provider.countries.length ? ` · ${provider.countries.join(', ')}` : ' · tous les pays'}
                    {provider.hasKey ? ` · clé ${provider.keyHint}` : ' · aucune clé'}
                  </div>
                </div>
                <div className="row gap-6" style={{ alignItems: 'center' }}>
                  <Badge tone={provider.ready ? 'success' : provider.available ? 'warning' : 'neutral'}>
                    {provider.ready ? 'Prêt' : provider.available ? 'Clé manquante' : 'À connecter'}
                  </Badge>
                  {provider.custom && canConfigure && (
                    <Button size="sm" variant="ghost" icon={Trash2} onClick={() => removeProvider.mutate(provider.id)}>
                      Retirer
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>

          {canConfigure && (
            <>
              <SectionHead title="Ajouter un agrégateur de secours" action={<Plus size={15} />} />
              <div className="form-grid">
                <Field label="Nom affiché">
                  <Input value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} placeholder="Orange Money direct" />
                </Field>
                <Field label={__snaT("Type")}>
                  <Select value={form.adapter} onChange={(event) => setForm({ ...form, adapter: event.target.value })}>
                    {(network.data?.adapters ?? []).map((adapter) => (
                      <option key={adapter.id} value={adapter.id}>
                        {adapter.label}{adapter.available ? '' : ' (à connecter)'}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label={__snaT("Priorité")} hint="0 = essayé en premier">
                  <Input type="number" min={0} max={99} value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value })} />
                </Field>
                <Field label={__snaT("Pays")} hint="Codes ISO séparés par des virgules, vide = tous">
                  <Input value={form.countries} onChange={(event) => setForm({ ...form, countries: event.target.value })} placeholder="CG, CM, GA" />
                </Field>
                <Field label="Clé API">
                  <Input type="password" value={form.apiKey} onChange={(event) => setForm({ ...form, apiKey: event.target.value })} placeholder="••••" />
                </Field>
                <Field label="Secret webhook">
                  <Input type="password" value={form.webhookSecret} onChange={(event) => setForm({ ...form, webhookSecret: event.target.value })} placeholder="whsec_…" />
                </Field>
              </div>
              <Button variant="primary" icon={Save} loading={saveProvider.isPending} onClick={() => saveProvider.mutate()}>
                Enregistrer l’agrégateur
              </Button>
            </>
          )}
        </Card>

        <Card>
          <SectionHead title="Frais de retrait" action={<Landmark size={16} />} />
          <p className="muted-xs" style={{ marginTop: -4 }}>
            Appliqués à chaque retrait d’un établissement. Actuellement :{' '}
            <strong>{network.data?.withdrawal.feePercent ?? 0} %</strong>, minimum{' '}
            {formatNumber(network.data?.withdrawal.minMinor ?? 0)} {currency}.
          </p>
          <div className="form-grid">
            <Field label="Frais de transfert (%)">
              <Input type="number" min={0} max={10} step={0.1} value={fee.percent}
                onChange={(event) => setFee({ ...fee, percent: event.target.value })}
                placeholder={String(network.data?.withdrawal.feePercent ?? 0)} />
            </Field>
            <Field label="Retrait minimum">
              <Input type="number" min={0} step={500} value={fee.min}
                onChange={(event) => setFee({ ...fee, min: event.target.value })}
                placeholder={String(network.data?.withdrawal.minMinor ?? 0)} />
            </Field>
          </div>
          <Button variant="secondary" icon={Save} loading={savePolicy.isPending} disabled={!canWrite} onClick={() => savePolicy.mutate()}>
            Mettre à jour la politique
          </Button>

          <SectionHead title="Demandes de retrait" action={<Banknote size={16} />} />
          {withdrawals.isLoading ? (
            <TableSkeleton rows={3} cols={3} />
          ) : pending.length ? (
            <div className="stack-12">
              {pending.map((item) => (
                <div key={item.id} className="row gap-10" style={{ alignItems: 'center', justifyContent: 'space-between' }}>
                  <div>
                    <div className="cell-main">{item.schoolName ?? 'Établissement'} · {formatNumber(item.amountMinor)} {item.currency}</div>
                    <div className="muted-xs">
                      {item.reference} · {WITHDRAWAL_STATUS[item.status] ?? item.status} ·{' '}
                      net {formatNumber(item.netMinor)} {item.currency} (frais {formatNumber(item.feeMinor)} {item.currency}) ·{' '}
                      {item.method === 'mobile_money' ? 'Mobile Money' : 'Banque'} {item.destination}
                    </div>
                  </div>
                  <div className="row gap-6">
                    {item.status === 'demandee' && (
                      <Button size="sm" variant="secondary" icon={ShieldCheck} disabled={!canWrite}
                        onClick={() => decide.mutate({ id: item.id, decision: 'valider' })}>
                        Valider
                      </Button>
                    )}
                    <Button size="sm" variant="primary" icon={Check} disabled={!canWrite}
                      onClick={() => decide.mutate({ id: item.id, decision: 'payer' })}>
                      Marquer payé
                    </Button>
                    <Button size="sm" variant="ghost" icon={X} disabled={!canWrite}
                      onClick={() => decide.mutate({ id: item.id, decision: 'refuser' })}>
                      Refuser
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState icon={Banknote} title="Aucun retrait en attente" description="Les demandes des établissements apparaissent ici." />
          )}
          <p className="muted-xs mt-8" style={{ display: 'flex', gap: 6, alignItems: 'flex-start' }}>
            <RefreshCw size={13} /> Le virement lui-même reste confirmé par l’équipe : le solde de l’école est
            réservé dès la demande, pour qu’un même encaissement ne soit jamais retiré deux fois.
          </p>
        </Card>
      </div>
    </div>
  );
}
