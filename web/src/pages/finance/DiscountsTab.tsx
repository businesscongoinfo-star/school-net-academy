import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { GraduationCap, Pencil, Percent, Plus } from 'lucide-react';
import { get, patch, post, ApiError } from '../../lib/api';
import { formatMoney } from '../../lib/format';
import {
  Badge, Button, Card, EmptyState, Field, IconButton, Input, Select, StatCard, TableSkeleton, Textarea,
} from '../../components/ui';
import { Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import type { Discount } from './types';
import { StaticText } from '../../components/static-text';


type FormState = {
  name: string; kind: 'pourcentage' | 'montant'; value: string; scholarship: boolean;
  reason: string; status: 'actif' | 'archive';
};

const blank = (): FormState => ({ name: '', kind: 'pourcentage', value: '', scholarship: false, reason: '', status: 'actif' });

export function DiscountsTab({ currency }: { currency: string }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<Discount | null>(null);
  const [form, setForm] = useState<FormState>(blank());
  const [error, setError] = useState<string | null>(null);

  const discounts = useQuery({
    queryKey: ['finance', 'discounts'],
    queryFn: () => get<{ items: Discount[]; stats: { total: number; bourses: number; actives: number } }>('/finance/discounts'),
  });

  const items = discounts.data?.items ?? [];

  const save = useMutation({
    mutationFn: () => {
      const value = form.kind === 'pourcentage'
        ? Math.round((Number(form.value) || 0) * 100) // points de base : 12,5 % → 1250
        : Number(form.value) || 0;
      const payload = {
        name: form.name, kind: form.kind, value, scholarship: form.scholarship,
        reason: form.reason || null, status: form.status,
      };
      return editing
        ? patch<{ discount: Discount }>(`/finance/discounts/${editing.id}`, payload)
        : post<{ discount: Discount }>('/finance/discounts', payload);
    },
    onSuccess: (result) => {
      toast.success(editing ? 'Remise modifiée' : 'Remise créée', result.discount.name);
      setOpen(false);
      setEditing(null);
      setForm(blank());
      queryClient.invalidateQueries({ queryKey: ['finance'] });
    },
    onError: (mutationError: ApiError) => setError(mutationError.message),
  });

  function openEdit(discount: Discount) {
    setEditing(discount);
    setError(null);
    setForm({
      name: discount.name,
      kind: discount.kind,
      value: discount.kind === 'pourcentage' ? String((discount.value / 100).toFixed(2)) : String(discount.value),
      scholarship: discount.scholarship,
      reason: discount.reason ?? '',
      status: discount.status,
    });
    setOpen(true);
  }

  return (
    <>
      <div className="stat-grid mb-16">
        <StatCard label="Remises définies" value={discounts.data?.stats.total ?? 0} icon={Percent} tone="primary"
          foot={`${discounts.data?.stats.actives ?? 0} active(s)`} loading={discounts.isLoading} />
        <StatCard label="Bourses" value={discounts.data?.stats.bourses ?? 0} icon={GraduationCap} tone="violet"
          foot="Attribuées lors de la création d’une facture" loading={discounts.isLoading} />
      </div>

      <Card>
        <div className="table-toolbar">
          <span className="muted-xs">Une remise s’applique au moment de la facturation ; elle est répartie au prorata sur les échéances.</span>
          <Button variant="primary" icon={Plus} onClick={() => { setEditing(null); setForm(blank()); setError(null); setOpen(true); }}>
            Nouvelle remise
          </Button>
        </div>

        {discounts.isLoading ? (
          <TableSkeleton rows={3} cols={5} />
        ) : !items.length ? (
          <EmptyState
            icon={Percent}
            title="Aucune remise"
            description="Créez une bourse, une remise fratrie ou une exonération partielle."
            action={<Button variant="primary" icon={Plus} onClick={() => { setForm(blank()); setOpen(true); }}>Créer une remise</Button>}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr><th>Remise</th><th>{__snaT("Type")}</th><th className="num">Valeur</th><th>Motif</th><th className="num">Utilisations</th><th>{__snaT("Statut")}</th><th /></tr>
              </thead>
              <tbody>
                {items.map((discount) => (
                  <tr key={discount.id}>
                    <td>
                      <div className="cell-main">{discount.name}</div>
                      {discount.scholarship && <div className="muted-xs">Bourse</div>}
                    </td>
                    <td>{discount.kind === 'pourcentage' ? 'Pourcentage' : 'Montant fixe'}</td>
                    <td className="num">
                      {discount.kind === 'pourcentage'
                        ? `${(discount.value / 100).toFixed(2).replace('.', ',')} %`
                        : formatMoney(discount.value)}
                    </td>
                    <td>{discount.reason ?? '—'}</td>
                    <td className="num">{discount.usage}</td>
                    <td><Badge tone={discount.status === 'actif' ? 'success' : 'neutral'}>{discount.status === 'actif' ? 'Active' : 'Archivée'}</Badge></td>
                    <td className="num"><IconButton icon={Pencil} label="Modifier" onClick={() => openEdit(discount)} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={open}
        onClose={() => { setOpen(false); setEditing(null); }}
        title={editing ? 'Modifier la remise' : 'Nouvelle remise'}
        description={`Montants exprimés en ${currency}.`}
        footer={(
          <>
            <Button variant="ghost" onClick={() => { setOpen(false); setEditing(null); }}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              onClick={() => {
                setError(null);
                if (form.name.trim().length < 2) return setError('Le nom de la remise est requis.');
                if (!Number(form.value)) return setError('Indiquez une valeur.');
                if (form.kind === 'pourcentage' && Number(form.value) > 100) return setError('Le pourcentage ne peut pas dépasser 100.');
                save.mutate();
              }}
            >
              {editing ? 'Enregistrer' : 'Créer'}
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          <Field label={__snaT("Nom")} htmlFor="dName" className="span-2">
            <Input id="dName" value={form.name} placeholder="Bourse excellence, Remise fratrie…"
              onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </Field>
          <Field label={__snaT("Type")} htmlFor="dKind">
            <Select id="dKind" value={form.kind}
              onChange={(event) => setForm({ ...form, kind: event.target.value as 'pourcentage' | 'montant' })}>
              <option value="pourcentage">Pourcentage</option>
              <option value="montant">Montant fixe</option>
            </Select>
          </Field>
          <Field label={form.kind === 'pourcentage' ? 'Pourcentage (%)' : `Montant (${currency})`} htmlFor="dValue">
            <Input id="dValue" type="number" min={0} step={form.kind === 'pourcentage' ? 0.5 : 500}
              value={form.value} onChange={(event) => setForm({ ...form, value: event.target.value })} />
          </Field>
          <Field label={__snaT("Statut")} htmlFor="dStatus">
            <Select id="dStatus" value={form.status}
              onChange={(event) => setForm({ ...form, status: event.target.value as 'actif' | 'archive' })}>
              <option value="actif">{<StaticText source={"Active"} />}</option>
              <option value="archive">Archivée</option>
            </Select>
          </Field>
          <Field label="Motif / commentaire" htmlFor="dReason" className="span-2">
            <Textarea id="dReason" rows={2} maxLength={300} value={form.reason}
              onChange={(event) => setForm({ ...form, reason: event.target.value })} />
          </Field>
          <label className="row gap-8 span-2" htmlFor="dScholarship" style={{ cursor: 'pointer' }}>
            <input id="dScholarship" type="checkbox" checked={form.scholarship}
              onChange={(event) => setForm({ ...form, scholarship: event.target.checked })} />
            <span>Il s’agit d’une bourse (affichée comme telle dans les rapports)</span>
          </label>
          {error && (
            <div className="form-alert span-2">
              {error}
            </div>
          )}
        </div>
      </Modal>
    </>
  );
}
