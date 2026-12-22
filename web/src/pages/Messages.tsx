import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCheck, MessageSquarePlus, MessagesSquare, Send, ShieldAlert, LifeBuoy, Lock,
} from 'lucide-react';
import { ApiError, get, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import {
  Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, TableSkeleton, Textarea,
} from '../components/ui';
import { Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { formatDateTime } from '../lib/format';
import { clsx } from 'clsx';
import { StaticText } from '../components/static-text';


/**
 * Messagerie de l'école.
 *
 * Une famille écrit à l'école (support, scolarité, sécurité, santé, paiement) ;
 * la direction et les enseignants répondent. Chaque message prévient l'autre
 * partie — e-mail + SMS pour la famille, notification + e-mail pour l'équipe.
 */

type Category = { id: string; label: string; description?: string };

type Thread = {
  id: string; subject: string; category: string; categoryLabel: string;
  status: 'ouvert' | 'ferme'; studentId: string | null; studentName: string | null;
  createdByName: string | null; createdByRole: string | null;
  lastMessageAt: string | null; lastMessagePreview: string | null;
  staffUnread: number; parentUnread: number; messageCount: number; createdAt: string;
};

type Message = {
  id: string; body: string; authorName: string | null; authorRole: string;
  mine: boolean; createdAt: string;
};

type InboxResponse = {
  items: Thread[]; categories: Category[]; unread: number; mine: boolean;
  children: { id: string; name: string; className: string | null }[];
  desk: { name: string; role: string }[];
  stats: { total: number; ouverts: number; nonLus: number; securite: number };
};

type ThreadResponse = {
  thread: Thread; messages: Message[]; canReply: boolean; canClose: boolean; categories: Category[];
};

const ROLE_LABEL: Record<string, string> = {
  parent: 'Famille', admin: 'Direction', teacher: 'Enseignant', staff: 'Personnel',
};

const CATEGORY_TONE: Record<string, 'info' | 'warning' | 'danger' | 'success' | 'neutral'> = {
  support: 'info', scolarite: 'neutral', securite: 'danger', sante: 'warning', paiement: 'success', autre: 'neutral',
};
const CATEGORY_LABEL: Record<string, string> = {
  support: 'Support de l’école', scolarite: 'Scolarité', securite: 'Sécurité',
  sante: 'Santé', paiement: 'Paiement', autre: 'Autre demande',
};

export function Messages() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const categoryLabel = (id: string, fallback: string) => CATEGORY_LABEL[id]
    ? __snaT(CATEGORY_LABEL[id])
    : fallback;
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const toast = useToast();
  const isParent = user?.role === 'parent';

  const [selected, setSelected] = useState<string | null>(null);
  const [filter, setFilter] = useState('ouvert');
  const [composeOpen, setComposeOpen] = useState(false);
  const [form, setForm] = useState({ subject: '', category: isParent ? 'support' : 'scolarite', body: '', studentId: '' });
  const [reply, setReply] = useState('');
  const endRef = useRef<HTMLDivElement | null>(null);

  const inbox = useQuery({
    queryKey: ['messages', filter],
    queryFn: () => get<InboxResponse>(`/messages${filter ? `?status=${filter}` : ''}`),
  });

  const thread = useQuery({
    queryKey: ['message', selected],
    queryFn: () => get<ThreadResponse>(`/messages/${selected}`),
    enabled: Boolean(selected),
  });

  const categories = inbox.data?.categories ?? [];
  const items = useMemo(() => inbox.data?.items ?? [], [inbox.data]);

  useEffect(() => {
    if (!selected && items.length) setSelected(items[0].id);
  }, [items, selected]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: 'end' });
  }, [thread.data?.messages.length, selected]);

  const openThread = (id: string) => {
    setSelected(id);
    setReply('');
    queryClient.invalidateQueries({ queryKey: ['messages'] });
  };

  const create = useMutation({
    mutationFn: () => post<{ thread: Thread }>('/messages', {
      subject: form.subject.trim(),
      category: form.category,
      body: form.body.trim(),
      studentId: form.studentId || null,
    }),
    onSuccess: (result) => {
      toast.success('Message envoyé', 'L’école est prévenue par e-mail.');
      setComposeOpen(false);
      setForm({ subject: '', category: isParent ? 'support' : 'scolarite', body: '', studentId: '' });
      queryClient.invalidateQueries({ queryKey: ['messages'] });
      setSelected(result.thread.id);
    },
    onError: (error) => toast.error('Envoi impossible', error instanceof ApiError ? error.message : 'Réessayez.'),
  });

  const send = useMutation({
    mutationFn: () => post(`/messages/${selected}/messages`, { body: reply.trim() }),
    onSuccess: () => {
      setReply('');
      queryClient.invalidateQueries({ queryKey: ['message', selected] });
      queryClient.invalidateQueries({ queryKey: ['messages'] });
      toast.success('Réponse envoyée', isParent ? 'L’école est prévenue.' : 'La famille est prévenue par e-mail et SMS.');
    },
    onError: (error) => toast.error('Envoi impossible', error instanceof ApiError ? error.message : 'Réessayez.'),
  });

  const close = useMutation({
    mutationFn: () => post(`/messages/${selected}/close`, {}),
    onSuccess: () => {
      toast.success('Conversation clôturée');
      queryClient.invalidateQueries({ queryKey: ['message', selected] });
      queryClient.invalidateQueries({ queryKey: ['messages'] });
    },
  });

  const current = thread.data?.thread ?? null;
  const messages = thread.data?.messages ?? [];

  return (
    <>
      <PageHeader
        title="Messagerie de l’école"
        subtitle={isParent
          ? 'Écrivez au support, à la direction ou à la sécurité de l’école. Vous recevez la réponse par e-mail et SMS.'
          : 'Les demandes des familles : support, scolarité, sécurité, santé, paiement.'}
        actions={(
          <div className="row gap-8 wrap">
            {(isParent || user?.role === 'admin') && (
              <Link to="/app/assistance">
                <Button variant="secondary" icon={LifeBuoy}>Tickets d’assistance</Button>
              </Link>
            )}
            <Button variant="primary" icon={MessageSquarePlus} onClick={() => setComposeOpen(true)}>Nouvelle conversation</Button>
          </div>
        )}
      />

      <div className="grid grid-3" style={{ marginBottom: 16 }}>
        <Card className="card-pad">
          <div className="muted-xs">Conversations</div>
          <div className="strong" style={{ fontSize: 22 }}>{inbox.data?.stats.total ?? 0}</div>
        </Card>
        <Card className="card-pad">
          <div className="muted-xs">{__snaT("En cours")}</div>
          <div className="strong" style={{ fontSize: 22 }}>{inbox.data?.stats.ouverts ?? 0}</div>
        </Card>
        <Card className="card-pad">
          <div className="muted-xs">Non lus</div>
          <div className="strong" style={{ fontSize: 22 }}>{inbox.data?.stats.nonLus ?? 0}</div>
        </Card>
      </div>

      <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: 'minmax(260px, 340px) 1fr', gap: 16, alignItems: 'start' }}>
        <Card>
          <div className="card-head">
            <div>
              <h3>Boîte de réception</h3>
              <p className="card-sub">{isParent ? 'Vos échanges avec l’école' : 'Demandes des familles'}</p>
            </div>
          </div>
          <div className="card-body" style={{ paddingTop: 0 }}>
            <Select value={filter} onChange={(event) => setFilter(event.target.value)} aria-label="Filtrer">
              <option value="ouvert">{<StaticText source={"En cours"} />}</option>
              <option value="ferme">Clôturées</option>
              <option value="">Toutes</option>
            </Select>
          </div>
          <div className="stack-8" style={{ maxHeight: 520, overflowY: 'auto', padding: '0 12px 12px' }}>
            {inbox.isLoading && <TableSkeleton rows={4} cols={1} />}
            {!inbox.isLoading && !items.length && (
              <EmptyState
                icon={MessagesSquare}
                title="Aucune conversation"
                description={isParent ? 'Écrivez à l’école : support, scolarité ou sécurité.' : 'Les demandes des familles arriveront ici.'}
                action={<Button variant="secondary" icon={MessageSquarePlus} onClick={() => setComposeOpen(true)}>Écrire</Button>}
              />
            )}
            {items.map((item) => {
              const unread = isParent ? item.parentUnread : item.staffUnread;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => openThread(item.id)}
                  className={clsx('thread-item', selected === item.id && 'is-active', unread > 0 && 'is-unread')}
                >
                  <div className="row gap-8" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="thread-subject">{item.subject}</span>
                    {unread > 0 && <Badge tone="info" dot>{unread}</Badge>}
                  </div>
                  <div className="muted-xs">{categoryLabel(item.category, item.categoryLabel)} · {item.createdByName ?? 'Famille'}{item.studentName ? ` · ${item.studentName}` : ''}</div>
                  <div className="thread-preview">{item.lastMessagePreview}</div>
                  <div className="tiny muted">{formatDateTime(item.lastMessageAt ?? item.createdAt)}</div>
                </button>
              );
            })}
          </div>
        </Card>

        <Card>
          {!selected ? (
            <EmptyState icon={MessagesSquare} title="Choisissez une conversation" description="Sélectionnez un fil à gauche pour lire et répondre." />
          ) : thread.isLoading ? (
            <TableSkeleton rows={5} cols={1} />
          ) : current ? (
            <>
              <div className="card-head">
                <div>
                  <h3>{current.subject}</h3>
                  <p className="card-sub">
                    {categoryLabel(current.category, current.categoryLabel)}
                    {current.studentName && ` · ${current.studentName}`}
                    {current.createdByName && ` · ouvert par ${current.createdByName}`}
                    {current.status === 'ferme' && ' · clôturée'}
                  </p>
                </div>
                <div className="row gap-8">
                  <Badge tone={CATEGORY_TONE[current.category] ?? 'neutral'}>{categoryLabel(current.category, current.categoryLabel)}</Badge>
                  {thread.data?.canClose && (
                    <Button variant="ghost" icon={CheckCheck} onClick={() => close.mutate()}>Clôturer</Button>
                  )}
                </div>
              </div>
              <div className="card-body conversation" style={{ maxHeight: 460, overflowY: 'auto' }}>
                {!messages.length && <p className="muted-xs">Aucun message.</p>}
                {messages.map((message) => (
                  <div key={message.id} className={clsx('bubble', message.mine ? 'bubble-mine' : 'bubble-theirs')}>
                    <div className="bubble-meta">
                      {message.authorName ?? '—'} · {__snaT(ROLE_LABEL[message.authorRole] ?? message.authorRole)} · {formatDateTime(message.createdAt)}
                    </div>
                    <div className="bubble-body">{message.body}</div>
                  </div>
                ))}
                <div ref={endRef} />
              </div>
              {thread.data?.canReply ? (
                <div className="card-body" style={{ borderTop: '1px solid var(--border)' }}>
                  <Textarea
                    rows={3}
                    value={reply}
                    onChange={(event) => setReply(event.target.value)}
                    placeholder={isParent ? 'Votre message à l’école…' : 'Votre réponse à la famille…'}
                  />
                  <div className="row gap-8 mt-8" style={{ justifyContent: 'flex-end' }}>
                    <Button
                      variant="primary"
                      icon={Send}
                      loading={send.isPending}
                      disabled={reply.trim().length < 1}
                      onClick={() => send.mutate()}
                    >{<StaticText source={"Envoyer"} />}</Button>
                  </div>
                </div>
              ) : (
                <div className="card-body row gap-8 muted-xs" style={{ borderTop: '1px solid var(--border)' }}>
                  <Lock size={14} /> Cette conversation est close. Ouvrez-en une nouvelle si besoin.
                </div>
              )}
            </>
          ) : (
            <EmptyState icon={MessagesSquare} title="Conversation indisponible" description="Elle a peut-être été supprimée." />
          )}
        </Card>
      </div>

      <Modal
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        title={isParent ? 'Écrire à l’école' : 'Ouvrir une conversation'}
        description={isParent
          ? 'Support, scolarité, sécurité, santé ou paiement : l’école reçoit votre message immédiatement.'
          : 'La famille recevra votre message par e-mail et SMS.'}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setComposeOpen(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              icon={Send}
              loading={create.isPending}
              disabled={form.subject.trim().length < 4 || form.body.trim().length < 5}
              onClick={() => create.mutate()}
            >{<StaticText source={"Envoyer"} />}</Button>
          </>
        )}
      >
        <div className="stack-12">
          <Field label={__snaT("Objet")}>
            <Input value={form.subject} onChange={(event) => setForm({ ...form, subject: event.target.value })} placeholder="Ex. Demande d’information sur les horaires" />
          </Field>
          <Field label="Sujet">
            <Select value={form.category} onChange={(event) => setForm({ ...form, category: event.target.value })}>
              {categories.map((category) => (
                <option key={category.id} value={category.id}>{categoryLabel(category.id, category.label)}</option>
              ))}
            </Select>
          </Field>
          {isParent && (
            <Field label="Enfant concerné (facultatif)">
              <Select value={form.studentId} onChange={(event) => setForm({ ...form, studentId: event.target.value })}>
                <option value="">Toute la famille</option>
                {(inbox.data?.children ?? []).map((child) => (
                  <option key={child.id} value={child.id}>
                    {child.name}{child.className ? ` · ${child.className}` : ''}
                  </option>
                ))}
              </Select>
            </Field>
          )}
          <Field label={<StaticText source={"Message"} />}>
            <Textarea rows={5} value={form.body} onChange={(event) => setForm({ ...form, body: event.target.value })} placeholder="Décrivez votre demande…" />
          </Field>
          {form.category === 'securite' && (
            <div className="callout danger row gap-8">
              <ShieldAlert size={16} />
              <span className="small">Urgence vitale ? Appelez directement l’école. Ce message est transmis à la direction et à la vie scolaire.</span>
            </div>
          )}
          {form.category === 'support' && (
            <div className="callout info row gap-8">
              <LifeBuoy size={16} />
              <span className="small">Problème de connexion, mot de passe ou facture : le support de l’école vous répond ici.</span>
            </div>
          )}
        </div>
      </Modal>
    </>
  );
}

export default Messages;
