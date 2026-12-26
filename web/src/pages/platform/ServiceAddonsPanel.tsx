import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CreditCard, Layers, MessageSquare, Trash2 } from 'lucide-react';
import { ApiError, get, post, put } from '../../lib/api';
import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { Badge, Button, Card, Select } from '../../components/ui';
import { useToast } from '../../components/toast';
import { formatDate, formatNumber } from '../../lib/format';

type Offer = {
  id: string; name: string; standard: boolean; baseModules: string[]; extraModules: string[]; modules: string[];
  removedChannels?: string[];
};
type Catalog = { offers: Offer[]; modules: { code: string; label: string }[] };
type Addon = {
  id: string; module: string; amount: number; currency: string; method: string; periodStart: string;
  periodEnd: string | null; status: 'actif' | 'retire'; active: boolean; reason: string; createdAt: string;
  removedAt: string | null; removalReason: string | null;
};

/**
 * Services hors offre, pilotés par la super-administration.
 *  - Une offre peut recevoir des services : ils s'appliquent à tous ses abonnés, sans changer le prix.
 *  - Un établissement peut acheter un complément : montant, motif, date de fin éventuelle.
 * Les règles sont appliquées côté serveur ; l'interface ne fait que les refléter.
 */
export function ServiceAddonsPanel({ role, tenantId }: { role: string; tenantId: string }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const canOffers = ['owner', 'manager'].includes(role);
  const canAddons = ['owner', 'manager', 'finance'].includes(role);
  const canRead = canOffers || canAddons;

  const catalog = useQuery({
    queryKey: ['platform', 'service-offers'],
    queryFn: () => get<Catalog>('/platform/service-offers'),
    enabled: canRead,
    retry: false,
  });
  const moduleLabel = (code: string) => catalog.data?.modules.find((module) => module.code === code)?.label ?? code;

  // ---- Services par offre ----
  const offers = catalog.data?.offers ?? [];
  const [offerChoice, setOfferChoice] = useState('');
  const [edits, setEdits] = useState<Record<string, string[]>>({});
  const [offerReason, setOfferReason] = useState('');
  const offer = offers.find((item) => item.id === (offerChoice || offers[0]?.id)) ?? null;
  const selectedExtras = offer ? (edits[offer.id] ?? offer.extraModules) : [];
  const offerChanged = offer !== null
    && [...selectedExtras].sort().join('|') !== [...offer.extraModules].sort().join('|');

  function toggleExtra(code: string) {
    if (!offer) return;
    const next = selectedExtras.includes(code)
      ? selectedExtras.filter((item) => item !== code)
      : [...selectedExtras, code];
    setEdits((current) => ({ ...current, [offer.id]: next }));
  }

  // ---- SMS retiré de l'offre (même prix ; réservé au super administrateur) ----
  const [smsReason, setSmsReason] = useState('');
  const smsRemoved = offer?.removedChannels?.includes('sms') ?? false;
  const saveSms = useMutation({
    mutationFn: (removed: boolean) => put(`/platform/service-offers/${encodeURIComponent(offer!.id)}/channels/sms`, {
      removed,
      reason: smsReason.trim(),
    }),
    onSuccess: (_data, removed) => {
      success(__snaT(removed ? 'SMS retiré de l’offre.' : 'SMS rétabli dans l’offre.'));
      setSmsReason('');
      queryClient.invalidateQueries({ queryKey: ['platform', 'service-offers'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.')),
  });

  const saveOffer = useMutation({
    mutationFn: () => put(`/platform/service-offers/${encodeURIComponent(offer!.id)}`, {
      modules: [...offer!.baseModules, ...selectedExtras],
      reason: offerReason.trim(),
    }),
    onSuccess: () => {
      success(__snaT('Services de l’offre enregistrés.'));
      setEdits({});
      setOfferReason('');
      queryClient.invalidateQueries({ queryKey: ['platform', 'service-offers'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.')),
  });

  // ---- Compléments par établissement ----
  const addons = useQuery({
    queryKey: ['platform', 'service-addons', tenantId],
    queryFn: () => get<{ addons: Addon[] }>(`/platform/tenants/${encodeURIComponent(tenantId)}/service-addons`),
    enabled: canAddons && Boolean(tenantId),
    retry: false,
  });
  const [module, setModule] = useState('');
  const [amount, setAmount] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const [method, setMethod] = useState('manuel');
  const [addonReason, setAddonReason] = useState('');
  const [removing, setRemoving] = useState<{ id: string; reason: string } | null>(null);
  const amountValue = Number(amount);
  const formValid = Boolean(module) && amount !== '' && Number.isInteger(amountValue) && amountValue >= 0
    && addonReason.trim().length >= 5;

  const addAddon = useMutation({
    mutationFn: () => post(`/platform/tenants/${encodeURIComponent(tenantId)}/service-addons`, {
      module,
      amount: amountValue,
      periodEnd: periodEnd || null,
      method: method.trim() || 'manuel',
      reason: addonReason.trim(),
    }),
    onSuccess: () => {
      success(__snaT('Complément enregistré.'));
      setAmount('');
      setPeriodEnd('');
      setAddonReason('');
      queryClient.invalidateQueries({ queryKey: ['platform', 'service-addons', tenantId] });
      queryClient.invalidateQueries({ queryKey: ['platform', 'tenant-modules', tenantId] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.')),
  });

  const removeAddon = useMutation({
    mutationFn: (value: { id: string; reason: string }) => post(
      `/platform/tenants/${encodeURIComponent(tenantId)}/service-addons/${encodeURIComponent(value.id)}/remove`,
      { reason: value.reason.trim() },
    ),
    onSuccess: () => {
      success(__snaT('Complément retiré.'));
      setRemoving(null);
      queryClient.invalidateQueries({ queryKey: ['platform', 'service-addons', tenantId] });
      queryClient.invalidateQueries({ queryKey: ['platform', 'tenant-modules', tenantId] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.')),
  });

  if (!canRead) return null;

  return (
    <div className="stack gap-16">
      {canOffers && (
        <Card className="card-pad stack gap-12">
          <div className="row gap-8" style={{ alignItems: 'center' }}>
            <Layers size={16} /> <strong>{__snaT('Services par offre')}</strong>
          </div>
          <p className="small muted">{__snaT('Choisissez une offre pour ajuster ses services. Le prix ne change pas ; les services ajoutés s’appliquent à tous ses abonnés.')}</p>
          {catalog.isError ? <div className="callout warning">{__snaT('Impossible de charger les offres.')}</div> : (
            <>
              <label className="field" style={{ maxWidth: 360 }}>
                <Select value={offer?.id ?? ''} onChange={(event) => { setOfferChoice(event.target.value); setOfferReason(''); }}>
                  {offers.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </Select>
              </label>
              {offer && (
                <>
                  <div className="grid grid-3">
                    {catalog.data?.modules.map((item) => {
                      const included = offer.baseModules.includes(item.code);
                      const checked = included || selectedExtras.includes(item.code);
                      return (
                        <label key={item.code} className="row gap-8" style={{ alignItems: 'center' }}>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={included || saveOffer.isPending}
                            onChange={() => toggleExtra(item.code)}
                          />
                          <span>{item.label}</span>
                          {included
                            ? <Badge tone="neutral">{__snaT('Inclus dans l’offre')}</Badge>
                            : selectedExtras.includes(item.code) && <Badge tone="primary">{__snaT('Ajouté à l’offre')}</Badge>}
                        </label>
                      );
                    })}
                  </div>
                  <div className="row gap-12 wrap" style={{ alignItems: 'flex-end' }}>
                    <label className="field grow" style={{ minWidth: 260 }}>
                      {__snaT('Motif de la modification')}
                      <input className="input" value={offerReason} maxLength={300} onChange={(event) => setOfferReason(event.target.value)} />
                    </label>
                    <Button
                      variant="primary"
                      disabled={!canOffers || !offerChanged || offerReason.trim().length < 5 || saveOffer.isPending}
                      onClick={() => saveOffer.mutate()}
                    >
                      {__snaT('Enregistrer les services de l’offre')}
                    </Button>
                  </div>
                  <div className="stack gap-8" style={{ borderTop: '1px solid var(--line, #e5e7eb)', paddingTop: 12 }}>
                    <div className="row gap-8 wrap" style={{ alignItems: 'center' }}>
                      <MessageSquare size={16} aria-hidden="true" />
                      <strong>{__snaT('SMS de l’offre')}</strong>
                      {smsRemoved
                        ? <Badge tone="warning">{__snaT('SMS retiré')}</Badge>
                        : <Badge tone="neutral">{__snaT('SMS inclus')}</Badge>}
                    </div>
                    <p className="muted" style={{ margin: 0 }}>
                      {__snaT('Le prix de l’offre ne change pas. Les abonnés de cette offre ne reçoivent plus de SMS ; le courriel et les autres canaux restent actifs.')}
                    </p>
                    {canOffers && (
                      <div className="row gap-12 wrap" style={{ alignItems: 'flex-end' }}>
                        <label className="field grow" style={{ minWidth: 260 }}>
                          {__snaT('Motif du changement')}
                          <input className="input" value={smsReason} maxLength={300} onChange={(event) => setSmsReason(event.target.value)} />
                        </label>
                        <Button
                          variant={smsRemoved ? 'secondary' : 'danger'}
                          disabled={smsReason.trim().length < 5 || saveSms.isPending}
                          onClick={() => saveSms.mutate(!smsRemoved)}
                        >
                          {smsRemoved ? __snaT('Rétablir le SMS') : __snaT('Retirer le SMS de cette offre')}
                        </Button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </Card>
      )}

      {canAddons && (
        <Card className="card-pad stack gap-12">
          <div className="row gap-8" style={{ alignItems: 'center' }}>
            <CreditCard size={16} /> <strong>{__snaT('Compléments par établissement')}</strong>
          </div>
          <p className="small muted">{__snaT('Achat et fin de complément. Aucun prélèvement automatique : le paiement est enregistré par la finance.')}</p>
          {!tenantId ? <p className="small muted">{__snaT('Choisissez un établissement dans la liste ci-dessus.')}</p> : (
            <>
              {addons.isError ? <div className="callout warning">{__snaT('Impossible de charger les compléments.')}</div> : (
                (addons.data?.addons ?? []).length === 0 ? (
                  <p className="small muted">{__snaT('Aucun complément enregistré.')}</p>
                ) : (
                  <div className="stack gap-8">
                    {(addons.data?.addons ?? []).map((addon) => (
                      <div key={addon.id} className="row gap-12 wrap" style={{ alignItems: 'center' }}>
                        <div className="grow" style={{ minWidth: 240 }}>
                          <strong>{moduleLabel(addon.module)}</strong>{' '}
                          <span className="small muted">{formatNumber(addon.amount)} {addon.currency}</span>
                          <div className="tiny muted">
                            {addon.periodEnd ? __snaT('Fin le {date}', { date: formatDate(addon.periodEnd) }) : __snaT('Sans date de fin')}
                            {' · '}{addon.reason}
                          </div>
                        </div>
                        {addon.status === 'retire'
                          ? <Badge tone="neutral">{__snaT('Retiré')}</Badge>
                          : addon.active
                            ? <Badge tone="success" dot>{__snaT('Actif')}</Badge>
                            : <Badge tone="warning">{__snaT('Expiré')}</Badge>}
                        {addon.active && canAddons && (removing?.id === addon.id ? (
                          <div className="row gap-8 wrap" style={{ alignItems: 'center' }}>
                            <input
                              className="input"
                              placeholder={__snaT('Motif (5 caractères minimum)')}
                              value={removing.reason}
                              maxLength={300}
                              onChange={(event) => setRemoving({ id: addon.id, reason: event.target.value })}
                            />
                            <Button size="sm" variant="danger" icon={Trash2} disabled={removing.reason.trim().length < 5 || removeAddon.isPending} onClick={() => removeAddon.mutate(removing)}>
                              {__snaT('Confirmer le retrait')}
                            </Button>
                            <Button size="sm" variant="ghost" onClick={() => setRemoving(null)}>{__snaT('Annuler')}</Button>
                          </div>
                        ) : (
                          <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setRemoving({ id: addon.id, reason: '' })}>
                            {__snaT('Retirer')}
                          </Button>
                        ))}
                      </div>
                    ))}
                  </div>
                )
              )}

              <div className="stack gap-10" style={{ borderTop: '1px solid var(--line, #e5e7eb)', paddingTop: 12 }}>
                <strong className="small">{__snaT('Ajouter un complément')}</strong>
                <div className="row gap-12 wrap" style={{ alignItems: 'flex-end' }}>
                  <label className="field" style={{ minWidth: 220 }}>
                    {__snaT('Service')}
                    <Select value={module} onChange={(event) => setModule(event.target.value)}>
                      <option value="">—</option>
                      {catalog.data?.modules.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
                    </Select>
                  </label>
                  <label className="field" style={{ width: 150 }}>
                    {__snaT('Montant')}
                    <input className="input" type="number" min={0} step={1} value={amount} onChange={(event) => setAmount(event.target.value)} />
                  </label>
                  <label className="field" style={{ width: 170 }}>
                    {__snaT('Fin de la période (facultatif)')}
                    <input className="input" type="date" value={periodEnd} onChange={(event) => setPeriodEnd(event.target.value)} />
                  </label>
                  <label className="field" style={{ width: 150 }}>
                    {__snaT('Mode de paiement')}
                    <input className="input" value={method} maxLength={40} onChange={(event) => setMethod(event.target.value)} />
                  </label>
                </div>
                <div className="row gap-12 wrap" style={{ alignItems: 'flex-end' }}>
                  <label className="field grow" style={{ minWidth: 260 }}>
                    {__snaT('Motif (5 caractères minimum)')}
                    <input className="input" value={addonReason} maxLength={300} onChange={(event) => setAddonReason(event.target.value)} />
                  </label>
                  <Button variant="primary" disabled={!canAddons || !formValid || addAddon.isPending} onClick={() => addAddon.mutate()}>
                    {__snaT('Enregistrer l’achat')}
                  </Button>
                </div>
              </div>
            </>
          )}
        </Card>
      )}
    </div>
  );
}
