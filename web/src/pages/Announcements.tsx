import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, Pencil, Trash2, Megaphone, Send, EyeOff, SearchX, AlertTriangle, Bell, Users, Copy } from 'lucide-react';
import { del, get, patch, post, qs, ApiError } from '../lib/api';
import { useDebounced } from '../lib/use-debounced';
import type { Announcement } from '../lib/types';
import { AUDIENCE, labelOf, toneOf } from '../lib/labels';
import { formatDate, relativeTime } from '../lib/format';
import {
  Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, SearchInput, Select,
  StatCard, TableSkeleton, Tabs, Textarea,
} from '../components/ui';
import { ConfirmDialog, Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { StaticText } from '../components/static-text';


type AnnouncementCategory = 'annonce' | 'communique';
type FormState = { title: string; body: string; category: AnnouncementCategory; audience: string; status: string };
const CATEGORY_LABEL: Record<AnnouncementCategory, string> = {
  annonce: 'Annonce',
  communique: 'Communiqué',
};
const emptyForm: FormState = { title: '', body: '', category: 'annonce', audience: 'tous', status: 'publie' };

export function Announcements() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const toast = useToast();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState('');
  const searchTerm = useDebounced(search.trim());
  const [filter, setFilter] = useState<'toutes' | 'publie' | 'brouillon'>('toutes');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Announcement | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Announcement | null>(null);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['announcements', { search: searchTerm }],
    queryFn: () => get<{ items: Announcement[]; canManage: boolean; stats: Record<string, number> }>(`/announcements${qs({ search: searchTerm })}`),
  });

  const canManage = Boolean(data?.canManage);

  const items = useMemo(() => data?.items ?? [], [data]);
  const filtered = useMemo(() => (
    filter === 'toutes' ? items : items.filter((item) => item.status === filter)
  ), [items, filter]);
  const stats = data?.stats ?? {};

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError(null);
    setFormOpen(true);
  }

  /**
   * Rejouer une communication existante (rentrée, réunion, rappel de paiement) :
   * le texte et l'audience sont repris, l'annonce repart en brouillon pour être
   * relue et datée avant publication.
   */
  function openDuplicate(announcement: Announcement) {
    setEditing(null);
    setForm({
      title: announcement.title,
      body: announcement.body,
      category: announcement.category ?? 'annonce',
      audience: announcement.audience,
      status: 'brouillon',
    });
    setFormError(null);
    setFormOpen(true);
    toast.info('Copie prête à relire', 'Ajustez le texte puis publiez : rien n’est envoyé avant.');
  }

  function openEdit(announcement: Announcement) {
    setEditing(announcement);
    setForm({
      title: announcement.title,
      body: announcement.body,
      category: announcement.category ?? 'annonce',
      audience: announcement.audience,
      status: announcement.status,
    });
    setFormError(null);
    setFormOpen(true);
  }

  const saveMutation = useMutation({
    mutationFn: (payload: FormState) => (
      editing ? patch(`/announcements/${editing.id}`, payload) : post('/announcements', payload)
    ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['announcements'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(editing ? 'Annonce mise à jour' : 'Annonce publiée', form.title);
      setFormOpen(false);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'publie' | 'brouillon' }) => patch(`/announcements/${id}`, { status }),
    onMutate: async ({ id, status }) => {
      await queryClient.cancelQueries({ queryKey: ['announcements'] });
      const snapshot = queryClient.getQueriesData<{ items: Announcement[] }>({ queryKey: ['announcements'] });
      queryClient.setQueriesData<{ items: Announcement[] }>({ queryKey: ['announcements'] }, (old) => old ? {
        ...old, items: old.items.map((item) => item.id === id ? { ...item, status } : item),
      } : old);
      return { snapshot };
    },
    onError: (error: ApiError, _vars, context) => {
      context?.snapshot.forEach(([key, value]) => queryClient.setQueryData(key, value));
      toast.error('Mise à jour impossible', error.message);
    },
    onSuccess: (_data, vars) => toast.success(vars.status === 'publie' ? 'Annonce publiée' : 'Annonce repassée en brouillon'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['announcements'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => del(`/announcements/${id}`),
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: ['announcements'] });
      const snapshot = queryClient.getQueriesData<{ items: Announcement[] }>({ queryKey: ['announcements'] });
      queryClient.setQueriesData<{ items: Announcement[] }>({ queryKey: ['announcements'] }, (old) => old ? {
        ...old, items: old.items.filter((item) => item.id !== id),
      } : old);
      return { snapshot };
    },
    onError: (error: ApiError, _id, context) => {
      context?.snapshot.forEach(([key, value]) => queryClient.setQueryData(key, value));
      toast.error('Suppression impossible', error.message);
    },
    onSuccess: () => toast.success('Annonce supprimée'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['announcements'] });
      setToDelete(null);
    },
  });

  function submit() {
    if (form.title.trim().length < 4) { setFormError("Le titre doit contenir au moins 4 caractères."); return; }
    if (form.body.trim().length < 10) { setFormError('Le message doit contenir au moins 10 caractères.'); return; }
    saveMutation.mutate(form);
  }

  return (
    <>
      <PageHeader
        title={__snaT("Annonces")}
        subtitle={canManage ? 'Communiquez avec les parents, les enseignants et les élèves.' : 'Les communications de l’école qui vous concernent.'}
        actions={canManage ? <Button variant="primary" icon={Plus} onClick={openCreate}>Nouvelle annonce</Button> : undefined}
      />

      {canManage && (
        <div className="grid grid-3">
          <StatCard label={__snaT("Annonces")} value={stats.total ?? 0} icon={Megaphone} loading={isLoading} foot={<span>Toutes audiences</span>} />
          <StatCard label="Publiées" value={stats.publies ?? 0} icon={Send} tone="info" loading={isLoading} foot={<span>Visibles par les destinataires</span>} />
          <StatCard label={__snaT("Brouillons")} value={stats.brouillons ?? 0} icon={EyeOff} tone="amber" loading={isLoading} foot={<span>À finaliser</span>} />
        </div>
      )}

      <div className="row gap-10 wrap mt-16">
        {canManage && (
          <Tabs
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'toutes', label: 'Toutes', count: items.length },
              { value: 'publie', label: 'Publiées', count: stats.publies ?? 0 },
              { value: 'brouillon', label: 'Brouillons', count: stats.brouillons ?? 0 },
            ]}
          />
        )}
        <div style={{ marginLeft: 'auto' }}>
          <SearchInput value={search} onChange={setSearch} placeholder="Rechercher une annonce…" />
        </div>
      </div>

      {isLoading && <Card className="mt-16"><TableSkeleton rows={4} cols={3} /></Card>}

      {isError && <Card className="mt-16"><EmptyState icon={AlertTriangle} title={__snaT("Chargement impossible")} action={<Button onClick={() => refetch()}>{__snaT("Réessayer")}</Button>} /></Card>}

      {!isLoading && !isError && filtered.length === 0 && (
        <Card className="mt-16">
          <EmptyState
            icon={search || filter !== 'toutes' ? SearchX : Megaphone}
            title={search || filter !== 'toutes' ? 'Aucune annonce trouvée' : 'Aucune annonce'}
            description={search || filter !== 'toutes' ? 'Essayez un autre mot-clé ou un autre onglet.' : canManage ? 'Publiez une première annonce pour informer les familles.' : 'Les communications de l’école apparaîtront ici.'}
            action={canManage && !search && filter === 'toutes' ? <Button variant="primary" icon={Plus} onClick={openCreate}>Écrire une annonce</Button> : undefined}
          />
        </Card>
      )}

      <div className="stack gap-16 mt-16">
        {filtered.map((announcement) => (
          <Card key={announcement.id} className="card-pad">
            <div className="row announcement-heading" style={{ justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
              <div className="row gap-10" style={{ alignItems: 'flex-start' }}>
                <span className="stat-icon" style={{ width: 34, height: 34, borderRadius: 10, flex: 'none' }}>
                  <Bell size={16} />
                </span>
                <div>
                  <h3 style={{ fontSize: 14.5 }}>{announcement.title}</h3>
                  <div className="row gap-8 wrap mt-4">
                    <Badge tone="primary">{__snaT(CATEGORY_LABEL[announcement.category ?? 'annonce'] ?? 'Annonce')}</Badge>
                    <Badge tone={toneOf(AUDIENCE, announcement.audience)}><Users size={11} /> {__snaT(labelOf(AUDIENCE, announcement.audience))}</Badge>
                    <Badge tone={announcement.status === 'publie' ? 'success' : 'warning'}>
                      {announcement.status === 'publie' ? 'Publiée' : 'Brouillon'}
                    </Badge>
                    <span className="tiny muted">
                      {announcement.status === 'publie'
                        ? `Publiée ${relativeTime(announcement.publishedAt)}`
                        : `Créée ${relativeTime(announcement.createdAt)}`}
                      {announcement.authorName ? ` · ${announcement.authorName}` : ''}
                    </span>
                  </div>
                </div>
              </div>
              {canManage && (
                <div className="row gap-4">
                  <IconButton
                    icon={announcement.status === 'publie' ? EyeOff : Send}
                    label={announcement.status === 'publie' ? 'Dépublier' : 'Publier'}
                    onClick={() => statusMutation.mutate({ id: announcement.id, status: announcement.status === 'publie' ? 'brouillon' : 'publie' })}
                  />
                  <IconButton icon={Copy} label="Dupliquer" onClick={() => openDuplicate(announcement)} />
                  <IconButton icon={Pencil} label="Modifier" onClick={() => openEdit(announcement)} />
                  <IconButton icon={Trash2} label="Supprimer" tone="danger" onClick={() => setToDelete(announcement)} />
                </div>
              )}
            </div>
            <p className="small" style={{ marginTop: 12, color: 'var(--ink-500)', lineHeight: 1.65, whiteSpace: 'pre-line' }}>
              {announcement.body}
            </p>
            {announcement.status === 'publie' && announcement.publishedAt && (
              <div className="tiny muted mt-8">Publiée le {formatDate(announcement.publishedAt, true)}</div>
            )}
          </Card>
        ))}
      </div>

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? "Modifier l'annonce" : 'Nouvelle annonce'}
        description="Choisissez l'audience et publiez immédiatement ou enregistrez en brouillon."
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)}>{__snaT("Annuler")}</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>
              {form.status === 'brouillon' ? 'Enregistrer le brouillon' : 'Publier l’annonce'}
            </Button>
          </>
        )}
      >
        <div className="stack gap-16">
          {formError && (
            <div className="form-alert">
              {formError}
            </div>
          )}
          <Field label={__snaT("Titre")} htmlFor="anTitle">
            <Input id="anTitle" value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder="Réunion parents — Trimestre 2" />
          </Field>
          <Field label={<StaticText source={"Message"} />} htmlFor="anBody">
            <Textarea id="anBody" rows={6} value={form.body} onChange={(event) => setForm({ ...form, body: event.target.value })} placeholder="Détaillez l'information à communiquer…" />
          </Field>
          <div className="form-grid">
            <Field label={__snaT("Type de communication")} htmlFor="anCategory">
              <Select id="anCategory" value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value as AnnouncementCategory })}>
                <option value="annonce">{__snaT("Annonce")}</option>
                <option value="communique">{__snaT("Communiqué")}</option>
              </Select>
            </Field>
            <Field label={__snaT("Audience")} htmlFor="anAudience">
              <Select id="anAudience" value={form.audience} onChange={(event) => setForm({ ...form, audience: event.target.value })}>
                {Object.entries(AUDIENCE).map(([key, value]) => <option key={key} value={key}>{value.label}</option>)}
              </Select>
            </Field>
            <Field label={__snaT("Statut")} htmlFor="anStatus">
              <Select id="anStatus" value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}>
                <option value="publie">Publier maintenant</option>
                <option value="brouillon">Enregistrer en brouillon</option>
              </Select>
            </Field>
          </div>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        loading={deleteMutation.isPending}
        title="Supprimer l'annonce"
        description={toDelete ? `« ${toDelete.title} » sera définitivement supprimée.` : ''}
        confirmLabel="Supprimer"
      />
    </>
  );
}
