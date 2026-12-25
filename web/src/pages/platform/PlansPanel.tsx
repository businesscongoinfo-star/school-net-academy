import { useState } from 'react';
import { Archive, Eye, EyeOff, Pencil, Plus, Trash2, Type, Undo2, Wallet } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, patch, post, put } from '../../lib/api';
import { Badge, Button, Card, EmptyState, Field, Input, Select, TableSkeleton, Textarea } from '../../components/ui';
import { Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import { StaticText } from '../../components/static-text';
import { useLanguage, translate } from '../../lib/language';
import { formatCurrency } from '../../lib/countries';

export type AdminPlan = {
  id: string;
  name: string;
  tagline: string;
  priceFcfa: number;
  period: 'mois' | 'an';
  seats: number;
  trialDays: number;
  popular: boolean;
  canAddSchools: boolean;
  features: string[];
  modules: string[];
  status: 'actif' | 'archive';
  source: 'standard' | 'personnalise';
  editable: boolean;
  manualOnly: boolean;
  publication: 'auto' | 'desactivee';
  publishedOnSite: boolean;
  priceDisplay: 'affiche' | 'masque' | 'global';
  priceOnSite: boolean;
};

type PlansResponse = {
  items: AdminPlan[];
  moduleOptions: { code: string; label: string }[];
};

type PlanForm = {
  name: string;
  tagline: string;
  priceFcfa: string;
  period: 'mois' | 'an';
  seats: string;
  trialDays: string;
  popular: boolean;
  canAddSchools: boolean;
  features: string;
  modules: string[];
};

const EMPTY_FORM: PlanForm = {
  name: '', tagline: '', priceFcfa: '', period: 'mois', seats: '5', trialDays: '7',
  popular: false, canAddSchools: false, features: '', modules: [],
};

function formFromPlan(plan: AdminPlan): PlanForm {
  return {
    name: plan.name,
    tagline: plan.tagline,
    priceFcfa: String(plan.priceFcfa),
    period: plan.period,
    seats: String(plan.seats),
    trialDays: String(plan.trialDays),
    popular: plan.popular,
    canAddSchools: plan.canAddSchools,
    features: plan.features.join('\n'),
    modules: plan.modules,
  };
}

/**
 * canWrite : créer une offre et modifier le prix des offres standard (propriétaire, gestionnaire, finance).
 * isOwner : modifier, archiver ou restaurer une offre créée (propriétaire seul).
 */
export function PlansPanel({ canWrite, isOwner = false }: { canWrite: boolean; isOwner?: boolean }) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ['platform', 'plans'],
    queryFn: () => get<PlansResponse>('/platform/plans'),
  });
  const [editing, setEditing] = useState<AdminPlan | 'new' | null>(null);
  const [pricing, setPricing] = useState<AdminPlan | null>(null);
  const [details, setDetails] = useState<AdminPlan | null>(null);
  const [deleting, setDeleting] = useState<AdminPlan | null>(null);
  const plans = data?.items ?? [];
  const allHidden = plans.length > 0 && plans.every((plan) => !plan.publishedOnSite);
  const moduleLabel = (code: string) => data?.moduleOptions.find((option) => option.code === code)?.label ?? code;

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['platform', 'plans'] });
    void queryClient.invalidateQueries({ queryKey: ['platform', 'catalog'] });
    void queryClient.invalidateQueries({ queryKey: ['public', 'plan-catalog'] });
  };

  const toggle = useMutation({
    mutationFn: ({ plan, archive }: { plan: AdminPlan; archive: boolean }) =>
      post(`/platform/plans/${encodeURIComponent(plan.id)}/${archive ? 'archive' : 'restore'}`, {}),
    onSuccess: (_result, { archive }) => {
      success(archive ? __snaT('Offre archivée : elle n’est plus proposée à la vente.') : __snaT('Offre de nouveau disponible à la vente.'));
      refresh();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Action impossible.')),
  });

  // Publication sur le site public : une offre, ou toutes à la fois.
  const publishOne = useMutation({
    mutationFn: ({ plan, publication }: { plan: AdminPlan; publication: 'auto' | 'desactivee' }) =>
      put(`/platform/plans/${encodeURIComponent(plan.id)}/publication`, { publication }),
    onSuccess: (_result, { plan, publication }) => {
      success(publication === 'auto'
        ? __snaT('« {name} » est de nouveau affichée sur le site public.', { name: plan.name })
        : __snaT('« {name} » est retirée du site public.', { name: plan.name }));
      refresh();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Action impossible.')),
  });

  // Affichage du prix sur le site public, offre par offre.
  const showPrice = useMutation({
    mutationFn: ({ plan, prix }: { plan: AdminPlan; prix: 'affiche' | 'masque' }) =>
      put(`/platform/plans/${encodeURIComponent(plan.id)}/prix-public`, { prix }),
    onSuccess: (_result, { plan, prix }) => {
      success(prix === 'affiche'
        ? __snaT('Prix de « {name} » affiché sur le site public.', { name: plan.name })
        : __snaT('Prix de « {name} » masqué sur le site public.', { name: plan.name }));
      refresh();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Action impossible.')),
  });

  const publishAll = useMutation({
    mutationFn: (publication: 'auto' | 'desactivee') => put('/platform/plans/publication', { publication }),
    onSuccess: (_result, publication) => {
      success(publication === 'auto'
        ? __snaT('Offres publiées sur le site public.')
        : __snaT('Offres retirées du site public.'));
      refresh();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Action impossible.')),
  });

  return (
    <Card>
      {deleting && (
        <DeletePlanModal
          plan={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            const name = deleting.name;
            setDeleting(null);
            success(__snaT('Offre « {name} » supprimée.', { name }));
            refresh();
          }}
        />
      )}
      <div className="card-head">
        <h3>{<StaticText source={"Offres d’abonnement"} />}</h3>
        <div className="row wrap gap-8 plan-head-actions">
          <Badge tone="neutral">{plans.length}</Badge>
          {isOwner && plans.length > 0 && (
            <Button size="sm" variant="secondary" icon={allHidden ? Eye : EyeOff} loading={publishAll.isPending} disabled={publishAll.isPending}
              onClick={() => publishAll.mutate(allHidden ? 'auto' : 'desactivee')}>
              {allHidden ? __snaT('Afficher toutes les offres sur le site public') : __snaT('Retirer toutes les offres du site public')}
            </Button>
          )}
          {canWrite && (
            <Button size="sm" variant="primary" icon={Plus} onClick={() => setEditing('new')}>
              {<StaticText source={"Nouvelle offre"} />}
            </Button>
          )}
        </div>
      </div>
      <p className="small muted card-body" style={{ paddingBottom: 0 }}>
        {<StaticText source={"Le prix des offres standard se modifie avec « Modifier le prix ». Les offres créées ici sont vendues à l’inscription, à l’activation manuelle et au paiement, jusqu’à leur archivage."} />}
      </p>
      <p className="small muted card-body" style={{ paddingTop: 0, paddingBottom: 0 }}>
        {__snaT('Le site public n’affiche que les offres « Sur le site public ». Retirer une offre du site ne change ni son prix ni sa vente aux établissements.')}
      </p>
      {isLoading ? (
        <div className="card-body"><TableSkeleton rows={3} cols={6} /></div>
      ) : !plans.length ? (
        <div className="card-body"><EmptyState title={__snaT('Aucune offre')} description={__snaT('Créez une offre pour la proposer à l’inscription.')} icon={Plus} /></div>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{<StaticText source={"Offre"} />}</th>
                <th>{<StaticText source={"Prix"} />}</th>
                <th>{<StaticText source={"Comptes"} />}</th>
                <th>{<StaticText source={"Essai"} />}</th>
                <th>{<StaticText source={"Modules inclus"} />}</th>
                <th>{<StaticText source={"Statut"} />}</th>
                <th className="right">{<StaticText source={"Actions"} />}</th>
              </tr>
            </thead>
            <tbody>
              {plans.map((plan) => (
                <tr key={plan.id}>
                  <td>
                    <div className="strong">{plan.name}</div>
                    <div className="tiny muted">{plan.tagline}</div>
                    <div className="tiny">
                      <Badge tone={plan.source === 'standard' ? 'neutral' : 'info'}>
                        {plan.source === 'standard' ? __snaT('Standard') : __snaT('Personnalisée')}
                      </Badge>
                      {plan.popular && <> <Badge tone="success">{__snaT('Populaire')}</Badge></>}
                      {plan.canAddSchools && <> <Badge tone="info">{__snaT('Ajout d’établissements')}</Badge></>}
                    </div>
                  </td>
                  <td>
                    <div className="strong">{formatCurrency(plan.priceFcfa, 'XAF')}</div>
                    <div className="tiny muted">{plan.period === 'an' ? __snaT('par an') : __snaT('par mois')}</div>
                  </td>
                  <td>{plan.seats >= 999 ? __snaT('Illimité') : plan.seats}</td>
                  <td>{__snaT('{count} j', { count: plan.trialDays })}</td>
                  <td className="small">
                    {plan.modules.length ? plan.modules.map(moduleLabel).join(', ') : __snaT('Aucun module')}
                  </td>
                  <td>
                    <Badge tone={plan.status === 'actif' ? 'success' : 'neutral'}>
                      {plan.status === 'actif' ? __snaT('Vendue') : __snaT('Archivée')}
                    </Badge>
                    <div className="tiny" style={{ marginTop: 4 }}>
                      <Badge tone={plan.publishedOnSite ? 'info' : 'neutral'}>
                        {plan.publishedOnSite ? __snaT('Sur le site public') : __snaT('Masquée du site public')}
                      </Badge>
                    </div>
                    <div className="tiny" style={{ marginTop: 4 }}>
                      <Badge tone={plan.priceOnSite ? 'info' : 'neutral'}>
                        {plan.priceOnSite ? __snaT('Prix affiché') : __snaT('Prix masqué')}
                      </Badge>
                    </div>
                  </td>
                  <td className="right">
                    {(canWrite && plan.source === 'standard') || (isOwner && (plan.editable || plan.source === 'standard')) ? (
                      <div className="row wrap gap-8 plan-actions" style={{ justifyContent: 'flex-end' }}>
                        {isOwner && (
                          <Button size="sm" variant="ghost" icon={plan.publishedOnSite ? EyeOff : Eye}
                            disabled={publishOne.isPending}
                            onClick={() => publishOne.mutate({ plan, publication: plan.publishedOnSite ? 'desactivee' : 'auto' })}>
                            {plan.publishedOnSite ? __snaT('Masquer du site public') : __snaT('Publier sur le site')}
                          </Button>
                        )}
                        {isOwner && (
                          <Button size="sm" variant="ghost" icon={plan.priceOnSite ? EyeOff : Eye}
                            disabled={showPrice.isPending}
                            onClick={() => showPrice.mutate({ plan, prix: plan.priceOnSite ? 'masque' : 'affiche' })}>
                            {plan.priceOnSite ? __snaT('Masquer le prix du site') : __snaT('Afficher le prix sur le site')}
                          </Button>
                        )}
                        {canWrite && plan.source === 'standard' && (
                          <Button size="sm" variant="ghost" icon={Wallet} onClick={() => setPricing(plan)}>
                            {<StaticText source={"Modifier le prix"} />}
                          </Button>
                        )}
                        {isOwner && plan.source === 'standard' && (
                          <Button size="sm" variant="ghost" icon={Type} onClick={() => setDetails(plan)}>
                            {__snaT('Nom et détails')}
                          </Button>
                        )}
                        {isOwner && plan.editable && (
                          <>
                            <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing(plan)}>
                              {<StaticText source={"Modifier"} />}
                            </Button>
                            {plan.status === 'actif' ? (
                              <Button size="sm" variant="ghost" icon={Archive} onClick={() => toggle.mutate({ plan, archive: true })}>
                                {<StaticText source={"Archiver"} />}
                              </Button>
                            ) : (
                              <Button size="sm" variant="ghost" icon={Undo2} onClick={() => toggle.mutate({ plan, archive: false })}>
                                {<StaticText source={"Restaurer"} />}
                              </Button>
                            )}
                            <Button size="sm" variant="ghost" icon={Trash2} onClick={() => setDeleting(plan)}>
                              {<StaticText source={"Supprimer"} />}
                            </Button>
                          </>
                        )}
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {pricing && (
        <StandardPriceModal
          plan={pricing}
          onClose={() => setPricing(null)}
          onSaved={() => {
            setPricing(null);
            success(__snaT('Prix de « {name} » enregistré.', { name: pricing.name }));
            refresh();
          }}
        />
      )}

      {details && (
        <StandardDetailsModal
          plan={details}
          onClose={() => setDetails(null)}
          onSaved={() => {
            setDetails(null);
            success(__snaT('Offre « {name} » enregistrée.', { name: details.name }));
            refresh();
          }}
        />
      )}

      {editing && (
        <PlanModal
          plan={editing === 'new' ? null : editing}
          moduleOptions={data?.moduleOptions ?? []}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            success(__snaT('Offre enregistrée.'));
            refresh();
          }}
        />
      )}
    </Card>
  );
}

/** Nom, accroche et avantages d'une offre standard (super administrateur). Le prix reste dans « Modifier le prix ». */
/** Suppression définitive d'une offre créée. Le serveur refuse si l'offre est encore utilisée. */
function DeletePlanModal({ plan, onClose, onDeleted }: {
  plan: AdminPlan; onClose: () => void; onDeleted: () => void;
}) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const remove = useMutation({
    mutationFn: () => del(`/platform/plans/${encodeURIComponent(plan.id)}`, { reason: reason.trim() }),
    onSuccess: () => onDeleted(),
    onError: (err) => setFormError(err instanceof ApiError ? err.message : __snaT('Suppression impossible.')),
  });

  const submit = () => {
    setFormError(null);
    if (reason.trim().length < 5) { setFormError(__snaT('Indiquez le motif de la suppression (5 caractères minimum).')); return; }
    remove.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={__snaT('Supprimer « {name} » ?', { name: plan.name })}
      description={__snaT('Suppression définitive. Refusée si un établissement ou un abonnement utilise encore cette offre ; archivez-la dans ce cas.')}
      footer={(
        <Button variant="danger" icon={Trash2} loading={remove.isPending} disabled={remove.isPending} onClick={submit}>
          <StaticText source={"Supprimer définitivement"} />
        </Button>
      )}
    >
      <div className="stack gap-12">
        {formError && <div className="callout danger small">{formError}</div>}
        <Field label={__snaT('Motif de la suppression')} required hint={__snaT('Obligatoire, inscrit au journal d’audit.')}>
          <Textarea rows={2} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function StandardDetailsModal({ plan, onClose, onSaved }: {
  plan: AdminPlan; onClose: () => void; onSaved: () => void;
}) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const [name, setName] = useState(plan.name);
  const [tagline, setTagline] = useState(plan.tagline);
  const [features, setFeatures] = useState(plan.features.join('\n'));
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const featureList = features.split('\n').map((line) => line.trim()).filter(Boolean);

  const save = useMutation({
    mutationFn: () => patch(`/platform/plans/standard/${encodeURIComponent(plan.id)}`, {
      name: name.trim(),
      tagline: tagline.trim(),
      features: featureList,
      reason: reason.trim(),
    }),
    onSuccess: () => onSaved(),
    onError: (err) => setFormError(err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.')),
  });

  const submit = () => {
    setFormError(null);
    if (name.trim().length < 2) { setFormError(__snaT('Nom de l’offre requis.')); return; }
    if (featureList.length === 0) { setFormError(__snaT('Ajoutez au moins un avantage.')); return; }
    if (featureList.length > 10) { setFormError(__snaT('Dix avantages au maximum.')); return; }
    const unchanged = name.trim() === plan.name && tagline.trim() === plan.tagline
      && featureList.join('\n') === plan.features.join('\n');
    if (unchanged) { setFormError(__snaT('Aucune modification à enregistrer.')); return; }
    if (reason.trim().length < 5) { setFormError(__snaT('Indiquez le motif de la modification (5 caractères minimum).')); return; }
    save.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={__snaT('Nom et détails de « {name} »', { name: plan.name })}
      description={__snaT('Visible sur la page tarifs et dans les souscriptions à venir. Les abonnements existants gardent leur offre et leur montant.')}
      footer={(
        <Button variant="primary" icon={Pencil} disabled={save.isPending} onClick={submit}>
          <StaticText source={"Enregistrer"} />
        </Button>
      )}
    >
      <div className="stack gap-12">
        {formError && <div className="callout danger small">{formError}</div>}
        <Field label={__snaT('Nom de l’offre')} required>
          <Input maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label={__snaT('Accroche')} hint={__snaT('Courte phrase affichée sous le nom (80 caractères).')}>
          <Input maxLength={80} value={tagline} onChange={(event) => setTagline(event.target.value)} />
        </Field>
        <Field label={__snaT('Avantages')} required hint={__snaT('Un avantage par ligne (10 maximum).')}>
          <Textarea rows={6} value={features} onChange={(event) => setFeatures(event.target.value)} />
        </Field>
        <Field label={__snaT('Motif de la modification')} required hint={__snaT('Obligatoire, inscrit au journal d’audit.')}>
          <Textarea rows={2} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

/** Prix d'une offre standard. Les abonnements déjà souscrits gardent leur montant. */
function StandardPriceModal({ plan, onClose, onSaved }: {
  plan: AdminPlan; onClose: () => void; onSaved: () => void;
}) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const [price, setPrice] = useState(String(plan.priceFcfa));
  const [reason, setReason] = useState('');
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => patch(`/platform/plans/standard/${encodeURIComponent(plan.id)}/price`, {
      priceFcfa: Number(price),
      reason: reason.trim(),
    }),
    onSuccess: () => onSaved(),
    onError: (err) => setFormError(err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.')),
  });

  const submit = () => {
    setFormError(null);
    const amount = Number(price);
    if (price.trim() === '' || !Number.isInteger(amount) || amount < 1000) {
      setFormError(__snaT('Minimum 1 000 FCFA.'));
      return;
    }
    if (amount === plan.priceFcfa) {
      setFormError(__snaT('Aucune modification à enregistrer.'));
      return;
    }
    if (reason.trim().length < 5) {
      setFormError(__snaT('Indiquez le motif de la modification (5 caractères minimum).'));
      return;
    }
    save.mutate();
  };

  return (
    <Modal
      open
      onClose={onClose}
      title={__snaT('Modifier le prix de « {name} »', { name: plan.name })}
      description={__snaT('Le prix s’applique aux nouvelles souscriptions. Les abonnements existants gardent leur montant.')}
      footer={(
        <Button variant="primary" icon={Pencil} disabled={save.isPending} onClick={submit}>
          <StaticText source={"Enregistrer le prix"} />
        </Button>
      )}
    >
      <div className="stack gap-12">
        {formError && <div className="callout danger small">{formError}</div>}
        <Field label={__snaT('Prix (FCFA)')} required hint={__snaT('Actuel : {value1} FCFA', { value1: plan.priceFcfa.toLocaleString('fr-FR') })}>
          <Input type="number" min={1000} step={500} value={price} onChange={(event) => setPrice(event.target.value)} />
        </Field>
        <Field label={__snaT('Motif de la modification')} required hint={__snaT('Obligatoire, inscrit au journal d’audit.')}>
          <Textarea rows={2} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
      </div>
    </Modal>
  );
}

function PlanModal({
  plan, moduleOptions, onClose, onSaved,
}: {
  plan: AdminPlan | null;
  moduleOptions: { code: string; label: string }[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const __snaLanguage = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(__snaLanguage, text, values);
  const [form, setForm] = useState<PlanForm>(plan ? formFromPlan(plan) : EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);

  const save = useMutation({
    mutationFn: () => {
      const body = {
        name: form.name,
        tagline: form.tagline,
        priceFcfa: Number(form.priceFcfa),
        period: form.period,
        seats: Number(form.seats),
        trialDays: Number(form.trialDays),
        popular: form.popular,
        canAddSchools: form.canAddSchools,
        features: form.features.split('\n').map((line) => line.trim()).filter(Boolean),
        modules: form.modules,
      };
      return plan
        ? patch(`/platform/plans/${encodeURIComponent(plan.id)}`, body)
        : post('/platform/plans', body);
    },
    onSuccess: () => onSaved(),
    onError: (err) => setFormError(err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.')),
  });

  const toggleModule = (code: string) => setForm((current) => ({
    ...current,
    modules: current.modules.includes(code)
      ? current.modules.filter((item) => item !== code)
      : [...current.modules, code],
  }));

  return (
    <Modal
      open
      onClose={onClose}
      wide
      title={plan ? __snaT('Modifier « {name} »', { name: plan.name }) : __snaT('Nouvelle offre d’abonnement')}
      description={__snaT('Le prix est en FCFA. Les modules cochés sont ouverts aux établissements abonnés à cette offre.')}
      footer={(
        <Button variant="primary" icon={Pencil} disabled={save.isPending} onClick={() => { setFormError(null); save.mutate(); }}>
          {plan ? <StaticText source={"Enregistrer"} /> : <StaticText source={"Créer l’offre"} />}
        </Button>
      )}
    >
      <div className="stack gap-12">
        {formError && <div className="callout danger small">{formError}</div>}
        <div className="grid grid-2">
          <Field label={__snaT('Nom de l’offre')} required>
            <Input value={form.name} maxLength={60} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </Field>
          <Field label={__snaT('Accroche')}>
            <Input value={form.tagline} maxLength={140} onChange={(event) => setForm({ ...form, tagline: event.target.value })} />
          </Field>
          <Field label={__snaT('Prix (FCFA)')} required hint={__snaT('Minimum 1 000 FCFA.')}>
            <Input type="number" min={1000} step={500} value={form.priceFcfa} onChange={(event) => setForm({ ...form, priceFcfa: event.target.value })} />
          </Field>
          <Field label={__snaT('Période')} required>
            <Select value={form.period} onChange={(event) => setForm({ ...form, period: event.target.value as 'mois' | 'an' })}>
              <option value="mois">{__snaT('Mensuelle')}</option>
              <option value="an">{__snaT('Annuelle')}</option>
            </Select>
          </Field>
          <Field label={__snaT('Comptes d’équipe autorisés')} required hint={__snaT('Nombre de comptes actifs (direction, personnel, enseignants). 999 = illimité.')}>
            <Input type="number" min={1} max={999} value={form.seats} onChange={(event) => setForm({ ...form, seats: event.target.value })} />
          </Field>
          <Field label={__snaT('Essai gratuit (jours)')} hint={__snaT('Entre 2 et 60 jours.')}>
            <Input type="number" min={2} max={60} value={form.trialDays} onChange={(event) => setForm({ ...form, trialDays: event.target.value })} />
          </Field>
        </div>
        <Field label={__snaT('Avantages (un par ligne)')} required hint={__snaT('Jusqu’à 12 avantages affichés à l’inscription.')}>
          <Textarea rows={5} value={form.features} onChange={(event) => setForm({ ...form, features: event.target.value })} />
        </Field>
        <Field label={__snaT('Modules inclus')}>
          <div className="grid grid-2">
            {moduleOptions.map((option) => (
              <label key={option.code} className="row gap-8 small">
                <input type="checkbox" checked={form.modules.includes(option.code)} onChange={() => toggleModule(option.code)} />
                <span>{__snaT(option.label)}</span>
              </label>
            ))}
          </div>
        </Field>
        <label className="row gap-8 small">
          <input type="checkbox" checked={form.popular} onChange={(event) => setForm({ ...form, popular: event.target.checked })} />
          <span>{<StaticText source={"Mettre en avant (« populaire »)"} />}</span>
        </label>
        <label className="row gap-8 small">
          <input type="checkbox" checked={form.canAddSchools} onChange={(event) => setForm({ ...form, canAddSchools: event.target.checked })} />
          <span>{<StaticText source={"Autoriser l’ajout d’établissements (comme Pro et Université)"} />}</span>
        </label>
        {plan && (
          <p className="tiny muted">{<StaticText source={"Les modifications ne s’appliquent qu’aux nouveaux abonnements. Les établissements déjà abonnés gardent leurs services, leurs sièges et leur prix de souscription."} />}</p>
        )}
      </div>
    </Modal>
  );
}
