import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { Headphones, MessageSquare, Plus, Send } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, patch, post } from '../../lib/api';
import {
  Badge, Button, Card, EmptyState, Field, Input, Select, StatCard, TableSkeleton, Textarea,
} from '../../components/ui';
import { Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import { formatDateTime, formatNumber, relativeTime } from '../../lib/format';
import type { SupportTicket, SupportTicketsResponse, TenantSummary } from '../../lib/types';
import { StaticText } from '../../components/static-text';


const STATUS_LABEL: Record<string, string> = {
  ouvert: 'Ouvert', en_cours: 'En cours', en_attente: 'En attente', resolu: 'Résolu', ferme: 'Fermé',
};
const STATUS_TONE: Record<string, 'info' | 'primary' | 'warning' | 'success' | 'neutral'> = {
  ouvert: 'info', en_cours: 'primary', en_attente: 'warning', resolu: 'success', ferme: 'neutral',
};
const PRIORITY_TONE: Record<string, 'neutral' | 'info' | 'warning' | 'danger'> = {
  basse: 'neutral', normale: 'info', haute: 'warning', urgente: 'danger',
};
const PRIORITY_LABEL: Record<string, string> = {
  basse: 'Basse', normale: 'Normale', haute: 'Haute', urgente: 'Urgente',
};
const CATEGORY_LABEL: Record<string, string> = {
  technique: 'Problème technique', acces: 'Compte & accès', facturation: 'Facturation & paiements',
  formation: 'Aide & prise en main', donnees: 'Données & corrections', autre: 'Autre demande',
};
const AUTHOR_KIND_LABEL: Record<string, string> = {
  agent: 'Équipe School Net', ecole: 'Direction de l’école', parent: 'Famille / Parent',
};

/** Support : tickets d'assistance rattachés à un établissement. */
export function SupportTab({ canWrite }: { canWrite: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('');
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [reply, setReply] = useState('');
  const [form, setForm] = useState({
    tenantId: '', subject: '', category: 'technique', priority: 'normale', message: '',
  });

  const tickets = useQuery({
    queryKey: ['platform', 'tickets', status, search],
    queryFn: () => get<SupportTicketsResponse>(
      `/platform/tickets${status ? `?status=${status}` : ''}${search ? `${status ? '&' : '?'}search=${encodeURIComponent(search)}` : ''}`,
    ),
  });

  const tenants = useQuery({
    queryKey: ['platform', 'tenants', 'support'],
    queryFn: () => get<{ items: TenantSummary[] }>('/platform/tenants'),
  });

  const detail = useQuery({
    queryKey: ['platform', 'ticket', openId],
    queryFn: () => get<{ ticket: SupportTicket }>(`/platform/tickets/${openId}`),
    enabled: Boolean(openId),
  });

  const invalidate = () => queryClient.invalidateQueries({ queryKey: ['platform', 'tickets'] });

  const create = useMutation({
    mutationFn: () => post<{ ticket: SupportTicket }>('/platform/tickets', {
      tenantId: form.tenantId || null,
      subject: form.subject,
      category: form.category,
      priority: form.priority,
      message: form.message || null,
    }),
    onSuccess: (data) => {
      success(`Ticket ${data.ticket.reference} ouvert.`);
      setCreating(false);
      setForm({ tenantId: '', subject: '', category: 'technique', priority: 'normale', message: '' });
      invalidate();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Création impossible.'),
  });

  const sendMessage = useMutation({
    mutationFn: () => post<{ ticket: SupportTicket }>(`/platform/tickets/${openId}/messages`, { body: reply }),
    onSuccess: (data) => {
      queryClient.setQueryData(['platform', 'ticket', openId], data);
      setReply('');
      invalidate();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Envoi impossible.'),
  });

  const changeStatus = useMutation({
    mutationFn: (payload: { id: string; status?: string; priority?: string }) =>
      patch<{ ticket: SupportTicket }>(`/platform/tickets/${payload.id}`, {
        status: payload.status, priority: payload.priority,
      }),
    onSuccess: () => { success('Ticket mis à jour.'); invalidate(); queryClient.invalidateQueries({ queryKey: ['platform', 'ticket', openId] }); },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Mise à jour impossible.'),
  });

  const items = tickets.data?.items ?? [];
  const stats = tickets.data?.stats;

  return (
    <div className="stack gap-20">
      <div className="grid grid-4">
        <StatCard label="Tickets" value={formatNumber(stats?.total ?? 0)} icon={Headphones} foot={<StaticText source="{count} résolu(s)" values={{ count: stats?.resolus ?? 0 }} />} />
        <StatCard label="Ouverts" value={formatNumber(stats?.ouverts ?? 0)} icon={MessageSquare} tone="primary" foot="À traiter" />
        <StatCard label={__snaT("En cours")} value={formatNumber(stats?.enCours ?? 0)} icon={MessageSquare} foot="Pris en charge" />
        <StatCard label="Urgents" value={formatNumber(stats?.urgents ?? 0)} icon={Headphones} foot="Priorité haute ou urgente" />
      </div>

      <div className="row gap-10 wrap" style={{ alignItems: 'end' }}>
        <label className="field grow" style={{ minWidth: 240 }}>
          <span className="label">{__snaT("Rechercher")}</span>
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Référence, objet, école…"
          />
        </label>
        <label className="field" style={{ minWidth: 180 }}>
          <span className="label">{__snaT("Statut")}</span>
          <Select value={status} onChange={(event) => setStatus(event.target.value)}>
            <option value="">{<StaticText source={"Tous les statuts"} />}</option>
            {Object.entries(STATUS_LABEL).map(([value, label]) => (
              <option key={value} value={value}>{__snaT(label)}</option>
            ))}
          </Select>
        </label>
        <Button icon={Plus} onClick={() => setCreating(true)} disabled={!canWrite}>Nouveau ticket</Button>
      </div>

      <Card className="card-pad">
        {tickets.isLoading && <TableSkeleton rows={5} cols={4} />}
        {!tickets.isLoading && !items.length && (
          <EmptyState
            title="Aucun ticket"
            description="Les demandes d’assistance des établissements apparaîtront ici."
            icon={Headphones}
          />
        )}
        {!!items.length && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT("Référence")}</th>
                  <th>{__snaT("Objet")}</th>
                  <th>École</th>
                  <th>{__snaT("Priorité")}</th>
                  <th>{__snaT("Statut")}</th>
                  <th>Dernier message</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((ticket) => (
                  <tr key={ticket.id}>
                    <td className="mono small">{ticket.reference}</td>
                    <td>
                      <strong>{ticket.subject}</strong>
                      <div className="tiny muted">
                        {ticket.messageCount ?? 0} message(s)
                        {ticket.requesterName ? ` · ${ticket.requesterName}` : ''}
                        {ticket.requesterRole === 'parent' ? ' (parent)' : ''}
                      </div>
                    </td>
                    <td className="small">{ticket.tenantName ?? '—'}</td>
                    <td><Badge tone={PRIORITY_TONE[ticket.priority] ?? 'neutral'}>{PRIORITY_LABEL[ticket.priority] ? __snaT(PRIORITY_LABEL[ticket.priority]) : ticket.priority}</Badge></td>
                    <td><Badge tone={STATUS_TONE[ticket.status]} dot>{__snaT(STATUS_LABEL[ticket.status] ?? ticket.status)}</Badge></td>
                    <td className="tiny muted">{ticket.lastMessageAt ? relativeTime(ticket.lastMessageAt) : relativeTime(ticket.updatedAt)}</td>
                    <td>
                      <Button size="sm" variant="ghost" onClick={() => { setOpenId(ticket.id); setReply(''); }}>{<StaticText source={"Ouvrir"} />}</Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="Nouveau ticket d’assistance"
        description="Le ticket est rattaché à l’établissement choisi et visible par son équipe."
        footer={
          <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
            <Button variant="secondary" onClick={() => setCreating(false)}>{__snaT("Annuler")}</Button>
            <Button loading={create.isPending} onClick={() => create.mutate()} disabled={form.subject.trim().length < 4}>
              Créer le ticket
            </Button>
          </div>
        }
      >
        <div className="stack gap-12">
          <Field label="Établissement concerné">
            <Select value={form.tenantId} onChange={(event) => setForm({ ...form, tenantId: event.target.value })}>
              <option value="">Plateforme (aucune école)</option>
              {(tenants.data?.items ?? []).map((tenant) => (
                <option key={tenant.id} value={tenant.id}>{tenant.name}</option>
              ))}
            </Select>
          </Field>
          <Field label={__snaT("Objet")}>
            <Input
              value={form.subject}
              onChange={(event) => setForm({ ...form, subject: event.target.value })}
              placeholder="Ex. : bulletins non générés en 3ème A"
            />
          </Field>
          <div className="grid grid-2">
            <Field label={__snaT("Catégorie")}>
              <Select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>
                {Object.entries(CATEGORY_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>{__snaT(label)}</option>
                ))}
              </Select>
            </Field>
            <Field label={__snaT("Priorité")}>
              <Select value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value })}>
                {Object.entries(PRIORITY_LABEL).map(([value, label]) => (
                  <option key={value} value={value}>{__snaT(label)}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Message initial" hint="Facultatif : vous pourrez répondre depuis le fil.">
            <Textarea
              rows={4}
              value={form.message}
              onChange={(event) => setForm({ ...form, message: event.target.value })}
              placeholder="Décrivez le problème rencontré…"
            />
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(openId)}
        onClose={() => setOpenId(null)}
        title={detail.data?.ticket.subject ?? 'Ticket'}
        description={detail.data ? `${detail.data.ticket.reference} · ${detail.data.ticket.tenantName ?? 'plateforme'}` : undefined}
        wide
        footer={
          <div className="row gap-8" style={{ justifyContent: 'space-between', width: '100%' }}>
            <div className="row gap-6 wrap">
              {Object.keys(STATUS_LABEL).map((value) => (
                <Button
                  key={value}
                  size="sm"
                  variant={detail.data?.ticket.status === value ? 'primary' : 'ghost'}
                  disabled={!canWrite || changeStatus.isPending}
                  onClick={() => openId && changeStatus.mutate({ id: openId, status: value })}
                >
                  {__snaT(STATUS_LABEL[value])}
                </Button>
              ))}
            </div>
            <Button variant="secondary" onClick={() => setOpenId(null)}>{__snaT("Fermer")}</Button>
          </div>
        }
      >
        {!detail.data && <TableSkeleton rows={4} cols={2} />}
        {detail.data && (
          <div className="stack gap-12">
            <div className="stack gap-10" style={{ maxHeight: 320, overflowY: 'auto' }}>
              {(detail.data.ticket.messages ?? []).map((message) => (
                <div
                  key={message.id}
                  className="stack gap-4"
                  style={{
                    padding: '10px 12px',
                    borderRadius: 12,
                    background: message.authorKind === 'agent' ? 'var(--surface-2)' : 'var(--surface)',
                    border: '1px solid var(--line)',
                  }}
                >
                  <div className="row gap-8" style={{ justifyContent: 'space-between' }}>
                    <strong className="small">{message.authorName ?? '—'}</strong>
                    <span className="tiny muted">{formatDateTime(message.createdAt)}</span>
                  </div>
                  <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{message.body}</p>
                  <span className="tiny muted">
                    {AUTHOR_KIND_LABEL[message.authorKind]
                      ? __snaT(AUTHOR_KIND_LABEL[message.authorKind])
                      : message.authorKind}
                  </span>
                </div>
              ))}
              {!(detail.data.ticket.messages ?? []).length && (
                <p className="small muted">Aucun message pour le moment.</p>
              )}
            </div>
            <Field label={<StaticText source={"Répondre"} />}>
              <Textarea
                rows={3}
                value={reply}
                onChange={(event) => setReply(event.target.value)}
                placeholder="Votre réponse à l’établissement…"
              />
            </Field>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button
                icon={Send}
                loading={sendMessage.isPending}
                disabled={!canWrite || reply.trim().length === 0}
                onClick={() => sendMessage.mutate()}
              >{<StaticText source={"Envoyer"} />}</Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
