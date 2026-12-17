import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, BookOpenCheck, CreditCard, Pencil, Percent, Plus, Trash2, X } from 'lucide-react';
import { del, get, patch, post, qs, ApiError } from '../../lib/api';
import { formatDate, formatMoney } from '../../lib/format';
import {
  Badge, Button, Card, EmptyState, Field, IconButton, Input, SearchInput, Select, StatCard, TableSkeleton, Textarea,
} from '../../components/ui';
import { ConfirmDialog, Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import type { FeePlan, FinanceSettings } from './types';
import { StaticText } from '../../components/static-text';


type LineForm = { label: string; amount: string; dueOffsetDays: string };

const blankLine = (): LineForm => ({ label: '', amount: '', dueOffsetDays: '0' });

const DEFAULT_LINES: LineForm[] = [
  { label: 'Inscription', amount: '', dueOffsetDays: '0' },
  { label: 'Tranche 1', amount: '', dueOffsetDays: '0' },
  { label: 'Tranche 2', amount: '', dueOffsetDays: '90' },
  { label: 'Tranche 3', amount: '', dueOffsetDays: '180' },
];

export function PlansTab({ settings }: { settings: FinanceSettings | null }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const queryClient = useQueryClient();
  const toast = useToast();
  const currency = settings?.currency ?? 'XAF';

  const [search, setSearch] = useState('');
  const [yearFilter, setYearFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<FeePlan | null>(null);
  const [toDelete, setToDelete] = useState<FeePlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    name: '', year: '2025-2026', level: '', classId: '', firstDueDate: new Date().toISOString().slice(0, 10),
    installments: '3', notes: '', status: 'actif' as 'actif' | 'archive',
  });
  const [lines, setLines] = useState<LineForm[]>(DEFAULT_LINES);

  const plans = useQuery({
    queryKey: ['finance', 'fee-plans', { search, yearFilter, statusFilter }],
    queryFn: () => get<{ items: FeePlan[]; stats: { total: number; actifs: number; montantTotalMinor: number; factures: number }; years: string[] }>(
      `/finance/fee-plans${qs({ year: yearFilter, status: statusFilter })}`,
    ),
  });

  const items = (plans.data?.items ?? []).filter((plan) =>
    !search || plan.name.toLowerCase().includes(search.toLowerCase()) || (plan.level ?? '').toLowerCase().includes(search.toLowerCase()),
  );

  const total = lines.reduce((sum, line) => sum + (Number(line.amount) || 0), 0);

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        name: form.name,
        year: form.year,
        level: form.level || null,
        classId: form.classId || null,
        installments: Number(form.installments) || 3,
        firstDueDate: form.firstDueDate || undefined,
        status: form.status,
        notes: form.notes || null,
        items: lines
          .filter((line) => line.label.trim() && Number(line.amount) > 0)
          .map((line) => ({ label: line.label.trim(), amount: Number(line.amount), dueOffsetDays: Number(line.dueOffsetDays) || 0 })),
      };
      return editing
        ? patch<{ plan: FeePlan }>(`/finance/fee-plans/${editing.id}`, payload)
        : post<{ plan: FeePlan }>('/finance/fee-plans', payload);
    },
    onSuccess: (result) => {
      toast.success(editing ? 'Plan modifié' : 'Plan créé', `${result.plan.name} · ${formatMoney(result.plan.total)}`);
      closeForm();
      queryClient.invalidateQueries({ queryKey: ['finance'] });
    },
    onError: (mutationError: ApiError) => setError(mutationError.message),
  });

  const remove = useMutation({
    mutationFn: (id: string) => del(`/finance/fee-plans/${id}`),
    onSuccess: () => {
      toast.success('Plan supprimé');
      setToDelete(null);
      queryClient.invalidateQueries({ queryKey: ['finance'] });
    },
    onError: (mutationError: ApiError) => toast.error('Suppression impossible', mutationError.message),
  });

  function closeForm() {
    setFormOpen(false);
    setEditing(null);
    setError(null);
    setLines(DEFAULT_LINES);
    setForm({
      name: '', year: '2025-2026', level: '', classId: '', firstDueDate: new Date().toISOString().slice(0, 10),
      installments: '3', notes: '', status: 'actif',
    });
  }

  function openCreate() {
    closeForm();
    setFormOpen(true);
  }

  function openEdit(plan: FeePlan) {
    setEditing(plan);
    setError(null);
    setForm({
      name: plan.name, year: plan.year, level: plan.level ?? '', classId: plan.classId ?? '',
      firstDueDate: plan.firstDueDate ?? '', installments: String(plan.installments),
      notes: plan.notes ?? '', status: plan.status,
    });
    setLines(plan.items.length
      ? plan.items.map((item) => ({ label: item.label, amount: String(item.amount), dueOffsetDays: String(item.dueOffsetDays) }))
      : DEFAULT_LINES);
    setFormOpen(true);
  }

  return (
    <>
      <div className="stat-grid mb-16">
        <StatCard label="Plans actifs" value={plans.data?.stats.actifs ?? 0} icon={BookOpenCheck} tone="primary"
          foot={`${plans.data?.stats.total ?? 0} plan(s) au total`} loading={plans.isLoading} />
        <StatCard label="Montant moyen par élève"
          value={plans.data?.stats.actifs
            ? formatMoney(Math.round((plans.data.stats.montantTotalMinor / plans.data.stats.actifs) || 0))
            : '—'}
          icon={Percent} tone="violet" foot="Tous plans actifs confondus" loading={plans.isLoading} />
        <StatCard label="Factures générées" value={plans.data?.stats.factures ?? 0} icon={CreditCard} tone="info"
          foot="Échéanciers issus de ces plans" loading={plans.isLoading} />
      </div>

      <Card>
        <div className="table-toolbar">
          <SearchInput value={search} onChange={setSearch} placeholder="Rechercher un plan, un niveau…" />
          <div className="row gap-8">
            <Select value={yearFilter} onChange={(event) => setYearFilter(event.target.value)}>
              <option value="">Toutes les années</option>
              {(plans.data?.years ?? []).map((year) => <option key={year} value={year}>{year}</option>)}
            </Select>
            <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="">{<StaticText source={"Tous"} />}</option>
              <option value="actif">Actifs</option>
              <option value="archive">Archivés</option>
            </Select>
            <Button variant="primary" icon={Plus} onClick={openCreate}>Nouveau plan</Button>
          </div>
        </div>

        {plans.isLoading ? (
          <TableSkeleton rows={4} cols={5} />
        ) : !items.length ? (
          <EmptyState
            icon={BookOpenCheck}
            title="Aucun plan de frais"
            description="Un plan décrit les frais d’une classe ou d’un niveau : inscription, tranches de scolarité, cantine, transport."
            action={<Button variant="primary" icon={Plus} onClick={openCreate}>Créer un plan</Button>}
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Plan</th><th>{<StaticText source={"Année"} />}</th><th>{__snaT("Niveau")}</th><th className="num">{__snaT("Total")}</th>
                  <th className="num">Échéances</th><th className="num">Factures</th><th>{__snaT("Statut")}</th><th />
                </tr>
              </thead>
              <tbody>
                {items.map((plan) => (
                  <tr key={plan.id}>
                    <td>
                      <div className="cell-main">{plan.name}</div>
                      {plan.items.length > 0 && (
                        <div className="muted-xs">{plan.items.map((item) => item.label).join(' · ')}</div>
                      )}
                    </td>
                    <td>{plan.year}</td>
                    <td>{plan.level ?? plan.className ?? '—'}</td>
                    <td className="num">{formatMoney(plan.total)}</td>
                    <td className="num">{plan.items.length || plan.installments}</td>
                    <td className="num">{plan.invoiceCount}</td>
                    <td><Badge tone={plan.status === 'actif' ? 'success' : 'neutral'}>{plan.status === 'actif' ? 'Actif' : 'Archivé'}</Badge></td>
                    <td className="num">
                      <div className="row gap-6" style={{ justifyContent: 'flex-end' }}>
                        <IconButton icon={Pencil} label="Modifier" onClick={() => openEdit(plan)} />
                        {plan.invoiceCount > 0
                          ? <IconButton icon={Archive} label="Archiver" onClick={() => openEdit(plan)} />
                          : <IconButton icon={Trash2} label="Supprimer" tone="danger" onClick={() => setToDelete(plan)} />}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={formOpen}
        onClose={closeForm}
        wide
        title={editing ? 'Modifier le plan de frais' : 'Nouveau plan de frais'}
        description="Chaque ligne devient une échéance de la facture. Le décalage est exprimé en jours depuis la première échéance."
        footer={(
          <>
            <Button variant="ghost" onClick={closeForm}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              loading={save.isPending}
              onClick={() => {
                setError(null);
                if (form.name.trim().length < 3) return setError('Le nom du plan est requis.');
                if (!lines.some((line) => line.label.trim() && Number(line.amount) > 0)) {
                  return setError('Ajoutez au moins une ligne avec un montant.');
                }
                save.mutate();
              }}
            >
              {editing ? 'Enregistrer' : 'Créer le plan'}
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          <Field label="Nom du plan" htmlFor="planName" className="span-2">
            <Input id="planName" value={form.name} placeholder="Scolarité 6e — 2025-2026"
              onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </Field>
          <Field label={__snaT("Année scolaire")} htmlFor="planYear">
            <Input id="planYear" value={form.year} placeholder="2025-2026"
              onChange={(event) => setForm({ ...form, year: event.target.value })} />
          </Field>
          <Field label="Niveau / classe" htmlFor="planLevel">
            <Input id="planLevel" value={form.level} placeholder="6e, Terminale, Licence 1…"
              onChange={(event) => setForm({ ...form, level: event.target.value })} />
          </Field>
          <Field label="Première échéance" htmlFor="planDue">
            <Input id="planDue" type="date" value={form.firstDueDate}
              onChange={(event) => setForm({ ...form, firstDueDate: event.target.value })} />
          </Field>
          <Field label="Échéances par défaut" htmlFor="planInst">
            <Input id="planInst" type="number" min={1} max={24} value={form.installments}
              onChange={(event) => setForm({ ...form, installments: event.target.value })} />
          </Field>

          <div className="span-2">
            <div className="section-head">
              <h2>Lignes de frais</h2>
              <Button size="sm" icon={Plus} onClick={() => setLines([...lines, blankLine()])}>Ajouter une ligne</Button>
            </div>
            {lines.map((line, index) => (
              <div key={index} className="row gap-8 mb-8" style={{ alignItems: 'flex-end' }}>
                <div style={{ flex: 2 }}>
                  <label className="label" htmlFor={`lineLabel${index}`}>Libellé</label>
                  <Input id={`lineLabel${index}`} value={line.label} placeholder="Tranche 1"
                    onChange={(event) => setLines(lines.map((item, i) => (i === index ? { ...item, label: event.target.value } : item)))} />
                </div>
                <div style={{ flex: 1 }}>
                  <label className="label" htmlFor={`lineAmount${index}`}>{<StaticText source={"Montant"} />}</label>
                  <Input id={`lineAmount${index}`} type="number" min={0} step={500} value={line.amount} placeholder="90000"
                    onChange={(event) => setLines(lines.map((item, i) => (i === index ? { ...item, amount: event.target.value } : item)))} />
                </div>
                <div style={{ flex: 1 }}>
                  <label className="label" htmlFor={`lineOffset${index}`}>Décalage (jours)</label>
                  <Input id={`lineOffset${index}`} type="number" min={0} max={720} value={line.dueOffsetDays}
                    onChange={(event) => setLines(lines.map((item, i) => (i === index ? { ...item, dueOffsetDays: event.target.value } : item)))} />
                </div>
                <IconButton icon={X} label="Retirer la ligne" onClick={() => setLines(lines.filter((_, i) => i !== index))} />
              </div>
            ))}
            <div className="row gap-8" style={{ justifyContent: 'space-between' }}>
              <span className="muted-xs">{lines.length} ligne(s)</span>
              <strong>{<StaticText source={"Total : "} />}{formatMoney(total)}</strong>
            </div>
          </div>

          <Field label={__snaT("Notes internes")} htmlFor="planNotes" className="span-2">
            <Textarea id="planNotes" rows={2} value={form.notes} maxLength={600}
              onChange={(event) => setForm({ ...form, notes: event.target.value })} />
          </Field>
          <Field label={__snaT("Statut")} htmlFor="planStatus">
            <Select id="planStatus" value={form.status}
              onChange={(event) => setForm({ ...form, status: event.target.value as 'actif' | 'archive' })}>
              <option value="actif">{<StaticText source={"Actif"} />}</option>
              <option value="archive">{<StaticText source={"Archivé"} />}</option>
            </Select>
          </Field>
          {error && (
            <div className="form-alert span-2">
              {error}
            </div>
          )}
          <p className="muted-xs span-2">
            Devise : {currency} — montants entiers. La date d’échéance de la facture correspond à la dernière ligne.
          </p>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && remove.mutate(toDelete.id)}
        loading={remove.isPending}
        title="Supprimer ce plan ?"
        description={toDelete ? `${toDelete.name} — ${toDelete.year}. Seuls les plans sans facture peuvent être supprimés.` : undefined}
        confirmLabel="Supprimer"
      />
    </>
  );
}

/** Aperçu compact d'un plan, réutilisé dans les écrans de facturation. */
export function planSummary(plan: FeePlan) {
  return `${plan.name} · ${plan.year} · ${formatMoney(plan.total)} · ${plan.items.length || plan.installments} échéance(s) — ${formatDate(plan.firstDueDate)}`;
}
