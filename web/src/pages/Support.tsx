import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
/**
 * Assistance — vue de l'école et des familles.
 *
 * Un parent ou la direction ouvre un ticket d'assistance, suit les réponses de
 * l'équipe de l'école et de l'équipe School Net Academy, et poursuit la
 * conversation. Chaque réponse déclenche une notification dans l'espace, un
 * e-mail et (côté famille) un SMS.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Headphones, LifeBuoy, MessageSquare, MessagesSquare, Plus, Send, ShieldQuestion,
} from 'lucide-react';
import { get, post, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDateTime, relativeTime } from '../lib/format';
import {
  Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, StatCard, TableSkeleton, Textarea,
} from '../components/ui';
import { Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import type { Tone } from '../components/tone';
import { StaticText } from '../components/static-text';


type TicketStatus = 'ouvert' | 'en_cours' | 'en_attente' | 'resolu' | 'ferme';

type Ticket = {
  id: string;
  reference: string;
  subject: string;
  category: string;
  priority: string;
  status: TicketStatus;
  requesterName?: string | null;
  requesterRole?: string | null;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  messageCount: number;
};

type TicketMessage = {
  id: string;
  authorName: string;
  authorKind: 'ecole' | 'agent' | 'parent';
  body: string;
  createdAt: string;
};

type TicketDetail = Ticket & { messages: TicketMessage[] };

const STATUS: Record<TicketStatus, { label: string; tone: Tone }> = {
  ouvert: { label: 'Ouvert', tone: 'info' },
  en_cours: { label: 'En cours', tone: 'primary' },
  en_attente: { label: 'En attente', tone: 'warning' },
  resolu: { label: 'Résolu', tone: 'success' },
  ferme: { label: 'Fermé', tone: 'neutral' },
};

const CATEGORIES = [
  { id: 'technique', label: 'Problème technique' },
  { id: 'acces', label: 'Compte & accès' },
  { id: 'facturation', label: 'Facturation & paiements' },
  { id: 'formation', label: 'Aide & prise en main' },
  { id: 'donnees', label: 'Données & corrections' },
  { id: 'autre', label: 'Autre demande' },
];

const PRIORITIES = [
  { id: 'basse', label: 'Basse' },
  { id: 'normale', label: 'Normale' },
  { id: 'haute', label: 'Haute' },
  { id: 'urgente', label: 'Urgente' },
];

const AUTHOR_KIND_LABEL: Record<TicketMessage['authorKind'], string> = {
  agent: 'Équipe School Net',
  ecole: 'Direction de l’école',
  parent: 'Famille / Parent',
};

export function Support() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { user } = useAuth();
  const isParent = user?.role === 'parent';
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [form, setForm] = useState({
    subject: '',
    category: isParent ? 'acces' : 'technique',
    priority: 'normale',
    message: '',
  });
  const [reply, setReply] = useState('');

  const list = useQuery({
    queryKey: ['support', 'tickets'],
    queryFn: () => get<{ items: Ticket[]; stats: { total: number; ouverts: number; enCours: number; resolus: number } }>('/support/tickets'),
  });

  const detail = useQuery({
    queryKey: ['support', 'ticket', selected],
    queryFn: () => get<{ ticket: TicketDetail }>(`/support/tickets/${selected}`),
    enabled: Boolean(selected),
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['support'] });
    queryClient.invalidateQueries({ queryKey: ['notifications'] });
  };

  const create = useMutation({
    mutationFn: () => post<{ ticket: Ticket }>('/support/tickets', form).then((result) => result.ticket),
    onSuccess: (ticket) => {
      success(`Ticket ${ticket.reference} ouvert : le support vous répond ici, par e-mail et SMS.`);
      setCreating(false);
      setForm({ subject: '', category: isParent ? 'acces' : 'technique', priority: 'normale', message: '' });
      setSelected(ticket.id);
      invalidate();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Création impossible.'),
  });

  const send = useMutation({
    mutationFn: () => post(`/support/tickets/${selected}/messages`, { body: reply }),
    onSuccess: () => {
      setReply('');
      success(isParent ? 'Message envoyé au support.' : 'Réponse envoyée.');
      invalidate();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Envoi impossible.'),
  });

  const items = list.data?.items ?? [];
  const ticket = detail.data?.ticket;

  return (
    <div className="stack gap-18">
      <PageHeader
        title={__snaT("Assistance")}
        subtitle={isParent
          ? 'Contactez le support de votre école et l’assistance School Net Academy. Les réponses arrivent ici, par e-mail et par SMS.'
          : 'Demandes d’assistance de votre établissement et tickets ouverts par les familles.'}
        actions={(
          <div className="row gap-8 wrap">
            <Link to="/app/messages">
              <Button variant="secondary" icon={MessagesSquare}>Messagerie de l’école</Button>
            </Link>
            <Button variant="primary" icon={Plus} onClick={() => setCreating(true)}>
              Ouvrir un ticket
            </Button>
          </div>
        )}
      />

      {isParent && (
        <div className="callout info row gap-12" style={{ alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap' }}>
          <div className="row gap-10" style={{ alignItems: 'center' }}>
            <MessagesSquare size={18} />
            <span className="small">
              Pour discuter avec les enseignants, la vie scolaire ou signaler un sujet de <strong>sécurité</strong>, ouvrez directement la messagerie interne.
            </span>
          </div>
          <Link to="/app/messages">
            <Button size="sm" variant="secondary">Écrire à l’école / Sécurité</Button>
          </Link>
        </div>
      )}

      <div className="grid grid-4">
        <StatCard label="Tickets" value={list.data?.stats.total ?? 0} icon={LifeBuoy} />
        <StatCard label="Ouverts" value={list.data?.stats.ouverts ?? 0} icon={ShieldQuestion} tone="info" />
        <StatCard label={__snaT("En cours")} value={list.data?.stats.enCours ?? 0} icon={MessageSquare} tone="primary" />
        <StatCard label="Résolus" value={list.data?.stats.resolus ?? 0} icon={Headphones} tone="primary" />
      </div>

      <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: 'minmax(0, 1fr) minmax(0, 1.35fr)', alignItems: 'start' }}>
        <Card>
          <div className="card-head">
            <h3>{isParent ? 'Mes demandes d’assistance' : 'Demandes de l’école & des parents'}</h3>
            <Badge tone="neutral">{items.length}</Badge>
          </div>
          {list.isLoading ? (
            <div className="card-body"><TableSkeleton rows={4} cols={2} /></div>
          ) : !items.length ? (
            <div className="card-body">
              <EmptyState
                title="Aucune demande"
                description={isParent
                  ? 'Ouvrez un ticket pour joindre le support de l’école et l’équipe School Net Academy.'
                  : 'Ouvrez un ticket : notre équipe vous accompagne sur la configuration, la facturation ou la formation.'}
                icon={LifeBuoy}
              />
            </div>
          ) : (
            <div className="card-body stack gap-8">
              {items.map((item) => {
                const status = STATUS[item.status] ?? { label: item.status, tone: 'neutral' as Tone };
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`support-row${selected === item.id ? ' active' : ''}`}
                    onClick={() => setSelected(item.id)}
                  >
                    <div className="grow">
                      <div className="row gap-6 wrap" style={{ alignItems: 'center' }}>
                        <strong>{item.subject}</strong>
                        {!isParent && item.requesterRole === 'parent' && (
                          <Badge tone="warning">{<StaticText source={"Parent"} />}</Badge>
                        )}
                      </div>
                      <div className="tiny muted">
                        {item.reference}
                        {!isParent && item.requesterName ? ` · ${item.requesterName}` : ''}
                        {' · '}{__snaT(CATEGORIES.find((c) => c.id === item.category)?.label ?? item.category)}
                        {' · '}{item.messageCount} message{item.messageCount > 1 ? 's' : ''}
                      </div>
                    </div>
                    <div className="stack gap-4 right">
                      <Badge tone={status.tone} dot>{__snaT(status.label)}</Badge>
                      <span className="tiny muted">{relativeTime(item.updatedAt)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </Card>

        <Card>
          {!selected ? (
            <div className="card-body">
              <EmptyState
                title="Sélectionnez une demande"
                description="Le fil de discussion et les réponses du support s'affichent ici."
                icon={MessageSquare}
              />
            </div>
          ) : detail.isLoading ? (
            <div className="card-body"><TableSkeleton rows={4} cols={1} /></div>
          ) : !ticket ? (
            <div className="card-body"><EmptyState title="Demande introuvable" description="Rafraîchissez la liste." icon={LifeBuoy} /></div>
          ) : (
            <>
              <div className="card-head">
                <div>
                  <h3>{ticket.subject}</h3>
                  <div className="tiny muted">
                    {ticket.reference}
                    {ticket.requesterName ? ` · par ${ticket.requesterName}` : ''}
                    {' · '}ouverte {formatDateTime(ticket.createdAt)}
                  </div>
                </div>
                <Badge tone={(STATUS[ticket.status] ?? { tone: 'neutral' as Tone }).tone} dot>
                  {__snaT((STATUS[ticket.status] ?? { label: ticket.status }).label)}
                </Badge>
              </div>
              <div className="card-body stack gap-12">
                {(ticket.messages ?? []).map((message) => (
                  <div key={message.id} className={`support-msg ${message.authorKind}`}>
                    <div className="support-msg-head">
                      <strong>{message.authorName}</strong>
                      <span className="tiny muted">
                        {__snaT(AUTHOR_KIND_LABEL[message.authorKind] ?? 'Établissement')}
                        {' · '}{formatDateTime(message.createdAt)}
                      </span>
                    </div>
                    <p className="small" style={{ whiteSpace: 'pre-wrap' }}>{message.body}</p>
                  </div>
                ))}

                {ticket.status !== 'ferme' && (
                  <div className="stack gap-8">
                    <Textarea
                      placeholder="Votre message…"
                      rows={3}
                      value={reply}
                      onChange={(event) => setReply(event.target.value)}
                    />
                    <div className="row gap-8">
                      <div className="grow" />
                      <Button
                        variant="primary"
                        icon={Send}
                        loading={send.isPending}
                        disabled={!reply.trim()}
                        onClick={() => send.mutate()}
                      >{<StaticText source={"Répondre"} />}</Button>
                    </div>
                  </div>
                )}
                {ticket.status === 'ferme' && (
                  <p className="small muted">Cette demande est fermée. Ouvrez-en une nouvelle si le sujet revient.</p>
                )}
              </div>
            </>
          )}
        </Card>
      </div>

      <Modal
        open={creating}
        onClose={() => setCreating(false)}
        title="Ouvrir une demande d'assistance"
        footer={(
          <div className="row gap-8">
            <div className="grow" />
            <Button variant="secondary" onClick={() => setCreating(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              icon={Send}
              loading={create.isPending}
              disabled={form.subject.trim().length < 4 || form.message.trim().length < 5}
              onClick={() => create.mutate()}
            >{<StaticText source={"Envoyer la demande"} />}</Button>
          </div>
        )}
      >
        <div className="stack gap-12">
          <Field label={__snaT("Objet")} hint="Résumez votre demande en une phrase.">
            <Input
              value={form.subject}
              placeholder={isParent
                ? 'Ex. : difficulté d’accès aux bulletins ou problème de paiement'
                : 'Ex. : les bulletins du 1er trimestre ne s’impriment pas'}
              onChange={(event) => setForm({ ...form, subject: event.target.value })}
            />
          </Field>
          <div className="grid grid-2">
            <Field label={__snaT("Catégorie")}>
              <Select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>
                {CATEGORIES.map((category) => (
                  <option key={category.id} value={category.id}>{__snaT(category.label)}</option>
                ))}
              </Select>
            </Field>
            <Field label={__snaT("Priorité")}>
              <Select value={form.priority} onChange={(event) => setForm({ ...form, priority: event.target.value })}>
                {PRIORITIES.map((priority) => (
                  <option key={priority.id} value={priority.id}>{__snaT(priority.label)}</option>
                ))}
              </Select>
            </Field>
          </div>
          <Field label="Votre message" hint="Décrivez ce que vous faisiez et ce qui se passe.">
            <Textarea
              rows={5}
              value={form.message}
              onChange={(event) => setForm({ ...form, message: event.target.value })}
            />
          </Field>
        </div>
      </Modal>
    </div>
  );
}

export default Support;
