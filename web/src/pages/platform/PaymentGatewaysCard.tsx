import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Power, Trash2, X } from 'lucide-react';
import { ApiError, del, post, put } from '../../lib/api';
import { Badge, Button, Card, Field, Input, Select, SectionHead } from '../../components/ui';
import { useToast } from '../../components/toast';
import { StaticText } from '../../components/static-text';

export type GatewayMethod = 'mobile_money' | 'card';

export type Gateway = {
  id: string;
  label: string;
  adapter: string;
  adapterLabel: string;
  builtin: boolean;
  implemented: boolean;
  enabled: boolean;
  priority: number;
  countries: string[];
  methods: Record<GatewayMethod, boolean>;
  baseUrl: string | null;
  note: string | null;
  hasKey: boolean;
  keyHint: string | null;
  hasWebhookSecret: boolean;
  ready: boolean;
};

export type GatewayAdapter = { id: string; label: string; implemented: boolean; note: string };

const METHOD_LABEL: Record<GatewayMethod, string> = { mobile_money: 'Mobile Money', card: 'Carte' };

type FormState = {
  label: string;
  adapter: string;
  priority: string;
  countries: string;
  mobile_money: boolean;
  card: boolean;
  apiKey: string;
  webhookSecret: string;
  baseUrl: string;
  note: string;
};

const emptyForm = (adapters: GatewayAdapter[]): FormState => ({
  label: '',
  adapter: adapters.find((item) => item.id !== 'monerails')?.id ?? '',
  priority: '10',
  countries: '',
  mobile_money: true,
  card: true,
  apiKey: '',
  webhookSecret: '',
  baseUrl: '',
  note: '',
});

const formOf = (gateway: Gateway): FormState => ({
  label: gateway.label,
  adapter: gateway.adapter,
  priority: String(gateway.priority),
  countries: gateway.countries.join(', '),
  mobile_money: gateway.methods.mobile_money,
  card: gateway.methods.card,
  apiKey: '',
  webhookSecret: '',
  baseUrl: gateway.baseUrl ?? '',
  note: gateway.note ?? '',
});

/** État lisible d'une passerelle : ce qui empêche ou permet un paiement. */
function stateOf(gateway: Gateway): { label: string; tone: 'success' | 'warning' | 'neutral' } {
  if (!gateway.enabled) return { label: 'Désactivée', tone: 'neutral' };
  if (!gateway.implemented) return { label: 'À brancher', tone: 'warning' };
  if (!gateway.ready) return { label: 'À configurer', tone: 'warning' };
  return { label: 'Prête', tone: 'success' };
}

/**
 * Passerelles de paiement : Monerails (intégrée) et celles ajoutées par
 * l'administrateur. Une passerelle sans adaptateur branché ne reçoit aucun
 * paiement, même si elle est activée.
 */
export function PaymentGatewaysCard({
  gateways, adapters, canConfigure,
}: { gateways: Gateway[]; adapters: GatewayAdapter[]; canConfigure: boolean }) {
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const [editing, setEditing] = useState<string | null>(null); // id, ou « nouveau »
  const [form, setForm] = useState<FormState>(() => emptyForm(adapters));

  const reload = () => {
    void queryClient.invalidateQueries({ queryKey: ['platform', 'payment-network'] });
  };
  const fail = (fallback: string) => (err: unknown) => toastError(err instanceof ApiError ? err.message : fallback);

  const body = (state: FormState, creating: boolean) => {
    const payload: Record<string, unknown> = {
      label: state.label.trim(),
      priority: Number(state.priority) || 0,
      countries: state.countries,
      methods: { mobile_money: state.mobile_money, card: state.card },
      baseUrl: state.baseUrl.trim() || null,
      note: state.note.trim() || null,
    };
    if (creating) payload.adapter = state.adapter;
    // Un champ secret laissé vide ne réécrit rien.
    if (state.apiKey.trim()) payload.apiKey = state.apiKey.trim();
    if (state.webhookSecret.trim()) payload.webhookSecret = state.webhookSecret.trim();
    return payload;
  };

  const save = useMutation({
    mutationFn: () => {
      if (editing === 'nouveau') return post('/platform/payment-network/gateways', body(form, true));
      return put(`/platform/payment-network/gateways/${editing}`, body(form, false));
    },
    onSuccess: () => {
      success(editing === 'nouveau' ? 'Passerelle ajoutée.' : 'Passerelle enregistrée.');
      setEditing(null);
      reload();
    },
    onError: fail('Enregistrement impossible.'),
  });

  const toggle = useMutation({
    mutationFn: (gateway: Gateway) => put(`/platform/payment-network/gateways/${gateway.id}`, { enabled: !gateway.enabled }),
    onSuccess: () => reload(),
    onError: fail('Modification impossible.'),
  });

  const remove = useMutation({
    mutationFn: (gateway: Gateway) => del(`/platform/payment-network/gateways/${gateway.id}`),
    onSuccess: () => { success('Passerelle supprimée.'); reload(); },
    onError: fail('Suppression impossible.'),
  });

  const startNew = () => { setForm(emptyForm(adapters)); setEditing('nouveau'); };
  const startEdit = (gateway: Gateway) => { setForm(formOf(gateway)); setEditing(gateway.id); };
  const adapterInfo = adapters.find((item) => item.id === form.adapter);
  const formValid = form.label.trim().length > 0 && (form.mobile_money || form.card)
    && (editing !== 'nouveau' || Boolean(form.adapter))
    && form.countries.trim().length > 0;

  return (
    <Card className="payment-gateways-card">
      <SectionHead
        title={<StaticText source={'Passerelles de paiement'} />}
        action={canConfigure && editing === null ? (
          <Button size="sm" variant="secondary" icon={Plus} onClick={startNew}>
            <StaticText source={'Ajouter une passerelle'} />
          </Button>
        ) : undefined}
      />
      <p className="muted-xs">
        <StaticText source={'Une passerelle ne reçoit un paiement que si elle est activée, prête (clés), autorisée pour le pays et le moyen demandé. Monerails est intégrée ; les autres sont enregistrées pour être branchées.'} />
      </p>

      <div className="table-wrap payment-gateway-table">
        <table className="table">
          <thead>
            <tr>
              <th><StaticText source={'Passerelle'} /></th>
              <th><StaticText source={'Pays'} /></th>
              <th><StaticText source={'Moyens'} /></th>
              <th style={{ width: 90 }}><StaticText source={'Priorité'} /></th>
              <th><StaticText source={'État'} /></th>
              <th style={{ width: 150 }}><StaticText source={'Actions'} /></th>
            </tr>
          </thead>
          <tbody>
            {gateways.map((gateway) => {
              const state = stateOf(gateway);
              return (
                <tr key={gateway.id}>
                  <td className="payment-cell-name">
                    <div className="strong">{gateway.label}</div>
                    <div className="muted-xs">{gateway.adapterLabel}{gateway.keyHint ? ` · clé ${gateway.keyHint}` : ''}</div>
                  </td>
                  <td className="small" data-label={'Pays'}>
                    {gateway.countries.length ? gateway.countries.join(' · ') : <span className="muted-xs"><StaticText source={'Tous les pays'} /></span>}
                  </td>
                  <td className="small" data-label={'Moyens'}>
                    {(['mobile_money', 'card'] as GatewayMethod[]).map((method) => (
                      <span key={method} style={{ marginRight: 6, opacity: gateway.methods[method] ? 1 : 0.4 }}>
                        {gateway.methods[method] ? METHOD_LABEL[method] : <s>{METHOD_LABEL[method]}</s>}
                      </span>
                    ))}
                  </td>
                  <td className="small" data-label={'Priorité'}>{gateway.priority}</td>
                  <td data-label={'État'}><Badge tone={state.tone}>{state.label}</Badge></td>
                  <td data-label={'Actions'} className="payment-cell-actions">
                    <div className="row-actions">
                      <Button
                        size="sm"
                        variant="ghost"
                        icon={Power}
                        aria-label={`${gateway.label} : ${gateway.enabled ? 'désactiver' : 'activer'}`}
                        disabled={!canConfigure || toggle.isPending}
                        onClick={() => toggle.mutate(gateway)}
                      >
                        {gateway.enabled ? <StaticText source={'Désactiver'} /> : <StaticText source={'Activer'} />}
                      </Button>
                      {!gateway.builtin && (
                        <>
                          <Button size="sm" variant="ghost" icon={Pencil} aria-label={`Modifier ${gateway.label}`} disabled={!canConfigure} onClick={() => startEdit(gateway)} />
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={Trash2}
                            aria-label={`Supprimer ${gateway.label}`}
                            disabled={!canConfigure || remove.isPending}
                            onClick={() => { if (window.confirm(`Supprimer la passerelle « ${gateway.label} » ?`)) remove.mutate(gateway); }}
                          />
                        </>
                      )}
                    </div>
                    {gateway.builtin && (
                      <div className="muted-xs"><StaticText source={'Clés : Intégrations → Paiements'} /></div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {editing !== null && (
        <form
          className="payment-gateway-form"
          style={{ marginTop: 16, display: 'grid', gap: 12 }}
          onSubmit={(event) => { event.preventDefault(); if (formValid) save.mutate(); }}
        >
          <div className="grid grid-2">
            <Field label={<StaticText source={'Nom affiché'} />} htmlFor="gw-label" required>
              <Input id="gw-label" value={form.label} maxLength={80} onChange={(event) => setForm({ ...form, label: event.target.value })} />
            </Field>
            {editing === 'nouveau' ? (
              <Field label={<StaticText source={'Adaptateur'} />} htmlFor="gw-adapter" required hint={adapterInfo?.note}>
                <Select id="gw-adapter" value={form.adapter} onChange={(event) => setForm({ ...form, adapter: event.target.value })}>
                  {adapters.filter((item) => item.id !== 'monerails').map((item) => (
                    <option key={item.id} value={item.id}>{item.label}</option>
                  ))}
                </Select>
              </Field>
            ) : (
              <Field label={<StaticText source={'Adaptateur'} />}>
                <Input value={gateways.find((item) => item.id === editing)?.adapterLabel ?? ''} disabled readOnly />
              </Field>
            )}
          </div>

          {editing !== 'nouveau' && gateways.find((item) => item.id === editing)?.implemented === false && (
            <p className="muted-xs" role="status">
              <StaticText source={'Cette passerelle est enregistrée mais ne recevra aucun paiement tant que son adaptateur n’est pas branché au code.'} />
            </p>
          )}

          <div className="grid grid-2">
            <Field label={<StaticText source={'Priorité (0 = d’abord)'} />} htmlFor="gw-priority" hint={<StaticText source={'Plus le nombre est petit, plus la passerelle est essayée tôt.'} />}>
              <Input id="gw-priority" type="number" min={0} max={999} value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value })} />
            </Field>
            <Field label={<StaticText source={'Pays couverts'} />} htmlFor="gw-countries" hint={<StaticText source={'Codes à 2 lettres séparés par des virgules. Vide = tous les pays.'} />}>
              <Input id="gw-countries" value={form.countries} placeholder="CG, GA, CM" onChange={(event) => setForm({ ...form, countries: event.target.value })} />
            </Field>
          </div>

          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="label"><StaticText source={'Moyens proposés par cette passerelle'} /></legend>
            <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
              <label className="small"><input type="checkbox" checked={form.mobile_money} onChange={(event) => setForm({ ...form, mobile_money: event.target.checked })} /> Mobile Money</label>
              <label className="small"><input type="checkbox" checked={form.card} onChange={(event) => setForm({ ...form, card: event.target.checked })} /> <StaticText source={'Carte bancaire'} /></label>
            </div>
          </fieldset>

          <div className="grid grid-2">
            <Field label={<StaticText source={'Clé API'} />} htmlFor="gw-key" hint={editing !== 'nouveau' && gateways.find((item) => item.id === editing)?.keyHint ? <StaticText source={'Enregistrée. Laissez vide pour la conserver.'} /> : undefined}>
              <Input id="gw-key" type="password" autoComplete="off" value={form.apiKey} placeholder={gateways.find((item) => item.id === editing)?.keyHint ?? ''} onChange={(event) => setForm({ ...form, apiKey: event.target.value })} />
            </Field>
            <Field label={<StaticText source={'Secret du webhook'} />} htmlFor="gw-secret" hint={editing !== 'nouveau' && gateways.find((item) => item.id === editing)?.hasWebhookSecret ? <StaticText source={'Enregistré. Laissez vide pour le conserver.'} /> : undefined}>
              <Input id="gw-secret" type="password" autoComplete="off" value={form.webhookSecret} onChange={(event) => setForm({ ...form, webhookSecret: event.target.value })} />
            </Field>
          </div>

          <div className="grid grid-2">
            <Field label={<StaticText source={'Adresse de l’API (facultatif)'} />} htmlFor="gw-url">
              <Input id="gw-url" value={form.baseUrl} placeholder="https://" onChange={(event) => setForm({ ...form, baseUrl: event.target.value })} />
            </Field>
            <Field label={<StaticText source={'Note interne'} />} htmlFor="gw-note">
              <Input id="gw-note" value={form.note} maxLength={200} onChange={(event) => setForm({ ...form, note: event.target.value })} />
            </Field>
          </div>

          {!formValid && (
            <p className="muted-xs"><StaticText source={'Indiquez un nom, au moins un pays et au moins un moyen de paiement.'} /></p>
          )}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <Button variant="ghost" icon={X} onClick={() => setEditing(null)}>
              <StaticText source={'Annuler'} />
            </Button>
            <Button type="submit" variant="primary" disabled={!formValid || save.isPending} loading={save.isPending}>
              <StaticText source={editing === 'nouveau' ? 'Ajouter' : 'Enregistrer'} />
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}
