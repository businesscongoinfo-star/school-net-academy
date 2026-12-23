import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  UserPlus, ShieldCheck, KeyRound, UserX, UserCheck, Copy, Check, Users, Search,
  Mail, Crown, Info, RefreshCw, MessageCircle, Link2, Trash2,
} from 'lucide-react';
import { del, get, patch, post, ApiError } from '../lib/api';
import { relativeTime } from '../lib/format';
import {
  Avatar, Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, StatCard, TableSkeleton, Textarea,
} from '../components/ui';
import { Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { useAuth } from '../lib/auth';
import { StaticText } from '../components/static-text';


/**
 * Équipe de l'établissement.
 *
 * La direction crée les accès de son personnel, choisit le rôle de chacun,
 * suspend ou retire un départ, et régénère un mot de passe. Le retrait neutralise
 * le compte sans effacer les historiques scolaires qui lui sont rattachés.
 */
type Member = {
  id: string; name: string; email: string; phone: string | null; title: string | null;
  role: string; staffRole: string | null; staffRoleLabel: string;
  modules: string[] | null; status: 'actif' | 'suspendu';
  avatarColor: string | null; lastLoginAt: string | null; createdAt: string; isOwner: boolean;
};

type RoleMeta = {
  id: string; label: string; description: string; scope: string;
  modules: string[]; accountRole: string;
};

type TeamResponse = {
  school: { id: string; name: string } | null;
  ownerId: string | null;
  items: Member[];
  roles: RoleMeta[];
  summary: { total: number; active: number; suspended: number; seatLimit: number };
  mail?: MailState;
  loginUrl?: string;
};

type TeamJoinRequest = {
  id: string; userId: string; requestedRole: 'teacher' | 'staff';
  childName: string | null; studentCode: string | null; subject: string | null;
  requestedTitle: string | null; verifiedAt: string; createdAt: string;
  name: string; email: string; phone: string | null;
};

type TeamJoinResponse = {
  school: { id: string; name: string } | null;
  items: TeamJoinRequest[];
  roles: RoleMeta[];
};

type MailState = {
  configured: boolean;
  provider: string | null;
  from: string | null;
  lastError: string | null;
  advice: string;
  canDeliver: boolean;
  shareChannel: 'email' | 'whatsapp';
};

type Credentials = {
  email: string; password: string; name?: string;
  mustChange?: boolean; loginUrl?: string; phone?: string | null;
  delivery?: { emailStatus?: string; error?: string | null };
};

/** Lien WhatsApp prérempli : le canal réellement utilisé par les écoles. */
function whatsappLink(text: string, phone?: string | null) {
  let digits = String(phone ?? '').replace(/\D/g, '');
  // Numéro local congolais (0XXXXXXXXX) → indicatif +242.
  if (digits.length === 9 && digits.startsWith('0')) digits = `242${digits.slice(1)}`;
  return `https://wa.me/${digits.length >= 8 ? digits : ''}?text=${encodeURIComponent(text)}`;
}

const MODULE_LABEL: Record<string, string> = {
  '*': 'Tous les domaines',
  students: 'Élèves', classes: 'Classes', teachers: 'Enseignants', attendance: 'Présences',
  grades: 'Notes', courses: 'Cours', timetable: 'Emploi du temps', library: 'Bibliothèque',
  payments: 'Paiements', finance: 'Finance', admissions: 'Inscriptions',
  announcements: 'Annonces', residences: 'Résidences', cards: 'Cartes',
  analytics: 'Rapports', team: 'Équipe', canteen: 'Cantine', university: 'Université',
  export: 'Export',
};

export function Team() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === 'admin';

  const [search, setSearch] = useState('');
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', email: '', phone: '', title: '', staffRole: 'censeur', password: '' });
  const [formError, setFormError] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<Credentials | null>(null);
  const [copied, setCopied] = useState(false);
  const [accessLink, setAccessLink] = useState<{ member: Member; link: string; expiresAt: string } | null>(null);
  const [toDelete, setToDelete] = useState<Member | null>(null);
  const [joinRoles, setJoinRoles] = useState<Record<string, string>>({});
  const [joinSubjects, setJoinSubjects] = useState<Record<string, string>>({});
  const [rejectingJoinRequest, setRejectingJoinRequest] = useState<TeamJoinRequest | null>(null);
  const [joinRejectNote, setJoinRejectNote] = useState('');

  const { data, isLoading, isError, error: queryError, refetch, isFetching } = useQuery({
    queryKey: ['team'],
    queryFn: () => get<TeamResponse>('/team'),
    retry: 1,
  });
  const joinRequestsQuery = useQuery({
    queryKey: ['team-join-requests'],
    queryFn: () => get<TeamJoinResponse>('/team/join-requests'),
    enabled: isAdmin,
    retry: 1,
  });
  const apiError = isError ? (queryError as ApiError) : null;

  const roles = data?.roles ?? [];
  const joinRequests = joinRequestsQuery.data?.items ?? [];
  function roleOptionsFor(request: TeamJoinRequest) {
    const accountRole = request.requestedRole === 'teacher' ? 'teacher' : 'staff';
    return (joinRequestsQuery.data?.roles ?? []).filter((role) => role.accountRole === accountRole);
  }
  const members = useMemo(() => {
    const term = search.trim().toLowerCase();
    const rows = data?.items ?? [];
    if (!term) return rows;
    return rows.filter((row) =>
      row.name.toLowerCase().includes(term)
      || row.email.toLowerCase().includes(term)
      || (row.staffRoleLabel ?? '').toLowerCase().includes(term));
  }, [data, search]);

  const create = useMutation({
    mutationFn: () => post<{ member: Member; credentials: Credentials; access?: { delivery?: Credentials['delivery'] } }>('/team', {
      name: form.name.trim(),
      email: form.email.trim().toLowerCase(),
      phone: form.phone.trim() || null,
      title: form.title.trim() || null,
      staffRole: form.staffRole,
      ...(form.password.trim() ? { password: form.password.trim() } : {}),
    }),
    onSuccess: (result) => {
      setCredentials({ ...result.credentials, phone: result.member.phone ?? form.phone, delivery: result.access?.delivery });
      setAdding(false);
      setForm({ name: '', email: '', phone: '', title: '', staffRole: 'censeur', password: '' });
      setFormError(null);
      queryClient.invalidateQueries({ queryKey: ['team'] });
      toast.success('Accès créé', `${result.member.name} peut se connecter avec son adresse.`);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const approveJoinRequest = useMutation({
    mutationFn: ({ requestId, staffRole, subject }: { requestId: string; staffRole: string; subject: string }) =>
      post<{ member: Member; staffRole: string; schoolName: string | null }>(`/team/join-requests/${requestId}/approve`, {
        staffRole, subject: subject.trim() || null,
      }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['team'] });
      queryClient.invalidateQueries({ queryKey: ['team-join-requests'] });
      toast.success(__snaT('Demande approuvée'), `${result.member.name} · ${result.member.staffRoleLabel}`);
    },
    onError: (error: ApiError) => toast.error(__snaT('Approbation impossible'), error.message),
  });

  const rejectJoinRequest = useMutation({
    mutationFn: ({ requestId, note }: { requestId: string; note: string }) =>
      post<{ ok: boolean }>(`/team/join-requests/${requestId}/reject`, { note: note.trim() || null }),
    onSuccess: () => {
      setRejectingJoinRequest(null);
      setJoinRejectNote('');
      queryClient.invalidateQueries({ queryKey: ['team-join-requests'] });
      toast.success(__snaT('Demande refusée'), __snaT('Aucun accès à l’établissement n’a été ouvert.'));
    },
    onError: (error: ApiError) => toast.error(__snaT('Refus impossible'), error.message),
  });

  const update = useMutation({
    mutationFn: (payload: { id: string; body: Record<string, unknown> }) => patch(`/team/${payload.id}`, payload.body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['team'] });
      toast.success('Membre mis à jour', 'Le changement prend effet immédiatement.');
    },
    onError: (error: ApiError) => toast.error('Modification impossible', error.message),
  });

  const deleteMember = useMutation({
    mutationFn: (id: string) => del<{ ok: boolean; historyRetained: boolean }>(`/team/${id}`),
    onSuccess: () => {
      setToDelete(null);
      queryClient.invalidateQueries({ queryKey: ['team'] });
      toast.success(__snaT('Accès retiré'), __snaT('Les droits sont révoqués et l’historique reste conservé.'));
    },
    onError: (error: ApiError) => toast.error('Suppression impossible', error.message),
  });

  const resetPassword = useMutation({
    mutationFn: (id: string) => post<{ member: Member; credentials: Credentials; access?: { delivery?: Credentials['delivery'] } }>(`/team/${id}/password`),
    onSuccess: (result) => {
      setCredentials({ ...result.credentials, phone: result.member?.phone ?? null, delivery: result.access?.delivery });
      setCopied(false);
      queryClient.invalidateQueries({ queryKey: ['team'] });
    },
    onError: (error: ApiError) => toast.error('Réinitialisation impossible', error.message),
  });

  /** Message prêt à envoyer (WhatsApp, SMS, e-mail) — l'e-mail n'est pas requis. */
  function credentialsMessage() {
    if (!credentials) return '';
    const school = data?.school?.name ?? 'votre établissement';
    const login = credentials.loginUrl ?? data?.loginUrl ?? `${window.location.origin}/connexion`;
    return [
      `Bonjour ${credentials.name ?? ''}`.trim() + ',',
      `votre accès à School Net Academy — ${school} — est prêt.`,
      '',
      `Adresse : ${credentials.email}`,
      `${credentials.mustChange === false ? 'Mot de passe' : 'Mot de passe provisoire'} : ${credentials.password}`,
      `Connexion : ${login}`,
      '',
      ...(credentials.mustChange === false ? [] : [__snaT('Le mot de passe provisoire doit être remplacé lors de la première connexion, avant l’accès au portail.')]),
    ].join('\n');
  }

  const createLink = useMutation({
    mutationFn: (id: string) => post<{ member: Member; link: string; expiresAt: string }>(`/team/${id}/access-link`),
    onSuccess: (result) => {
      setAccessLink(result);
      setCopied(false);
      queryClient.invalidateQueries({ queryKey: ['team'] });
    },
    onError: (error: ApiError) => toast.error('Lien impossible', error.message),
  });

  async function copyLink() {
    if (!accessLink) return;
    try {
      await navigator.clipboard.writeText(linkMessage(accessLink));
      setCopied(true);
      toast.success('Lien copié', 'Transmettez-le au membre : il choisira son mot de passe.');
    } catch {
      toast.error('Copie impossible', 'Sélectionnez le lien affiché à l’écran.');
    }
  }

  async function copyCredentials() {
    if (!credentials) return;
    try {
      await navigator.clipboard.writeText(credentialsMessage());
      setCopied(true);
      toast.success('Message copié', 'Collez-le dans WhatsApp, un SMS ou un e-mail.');
    } catch {
      toast.error('Copie impossible', 'Notez les identifiants affichés à l’écran.');
    }
  }

  function linkMessage(payload: { member: Member; link: string; expiresAt: string }) {
    const school = data?.school?.name ?? 'votre établissement';
    const expiry = new Date(payload.expiresAt).toLocaleDateString('fr-FR');
    return [
      `Bonjour ${payload.member.name},`,
      `voici votre lien d'accès à School Net Academy — ${school}.`,
      '',
      payload.link,
      '',
      `Ouvrez-le et choisissez votre mot de passe avant le ${expiry} (lien personnel, usage unique).`,
    ].join('\n');
  }

  const mail = data?.mail ?? null;
  const mailBroken = Boolean(mail && mail.canDeliver === false);

  const summary = data?.summary ?? { total: 0, active: 0, suspended: 0, seatLimit: 0 };
  const seatLimitReached = summary.seatLimit < 999 && summary.active >= summary.seatLimit;
  const seatsRemaining = summary.seatLimit >= 999 ? null : Math.max(0, summary.seatLimit - summary.active);
  const selectedRole = roles.find((role) => role.id === form.staffRole) ?? null;

  return (
    <>
      <PageHeader
        title={__snaT("Équipe & accès")}
        subtitle="Créez un accès par membre du personnel, attribuez son rôle et gardez le contrôle."
        actions={(
          <>
            <Button icon={RefreshCw} variant="ghost" onClick={() => refetch()} loading={isFetching}>{<StaticText source={"Actualiser"} />}</Button>
            {isAdmin && (
              <Button
                icon={UserPlus}
                variant="primary"
                disabled={!roles.length}
                onClick={() => { setAdding(true); setFormError(null); }}
              >
                Ajouter un membre
              </Button>
            )}
          </>
        )}
      />

      {apiError && (
        <Card className="card-pad" style={{ marginBottom: 16, borderColor: 'var(--warning, #f59e0b)' }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="empty-icon" style={{ margin: 0 }}><Info size={18} /></span>
            <div className="grow">
              <strong>L'équipe ne peut pas être chargée</strong>
              <p className="small" style={{ marginTop: 4 }}>
                {apiError.message}{apiError.status ? ` (code ${apiError.status})` : ''}
              </p>
              <p className="tiny muted" style={{ marginTop: 4 }}>
                {apiError.status === 404
                  ? 'La version du serveur ne connaît pas encore cette page : rechargez (Ctrl+Shift+R).'
                  : apiError.status === 403
                    ? 'Seule la direction de l’établissement peut consulter et gérer l’équipe.'
                    : apiError.status === 401
                      ? 'Reconnectez-vous : votre compte et vos données sont conservés.'
                      : 'Vos données ne sont pas en cause ; réessayez dans un instant.'}
              </p>
            </div>
            <Button variant="ghost" icon={RefreshCw} onClick={() => refetch()} loading={isFetching}>{<StaticText source={"Réessayer"} />}</Button>
          </div>
        </Card>
      )}

      {mailBroken && !apiError && (
        <Card className="card-pad" style={{ marginBottom: 16 }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="empty-icon" style={{ margin: 0 }}><Mail size={18} /></span>
            <div className="grow">
              <strong>Les e-mails ne partent pas encore</strong>
              <p className="small" style={{ marginTop: 4 }}>
                {mail?.advice
                  || "L'adresse d'expédition n'est pas reconnue par le fournisseur d'e-mails."}
                {' '}Ce n'est pas bloquant : les identifiants d'un accès s'affichent ici une seule fois,
                avec un bouton <strong>WhatsApp</strong> et une copie du message prêt à envoyer.
              </p>
              <p className="tiny muted" style={{ marginTop: 4 }}>
                Un mot de passe perdu se régénère à tout moment pour chaque membre : personne ne reste bloqué.
              </p>
            </div>
          </div>
        </Card>
      )}

      <div className="grid grid-3">
        <StatCard label="Membres de l'équipe" value={summary.total} icon={Users} />
        <StatCard label="Accès actifs" value={summary.active} icon={ShieldCheck} tone="primary" />
        <StatCard label="Accès suspendus" value={summary.suspended} icon={UserX} tone="amber" />
      </div>

      {data && (
        <Card className="card-pad" style={{ marginTop: 16 }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
            <span className="empty-icon" style={{ margin: 0 }}><Users size={18} /></span>
            <div className="grow">
              <strong>
                <StaticText
                  source="Comptes d’équipe actifs : {used} / {limit}"
                  values={{ used: summary.active, limit: summary.seatLimit >= 999 ? __snaT('illimité') : summary.seatLimit }}
                />
              </strong>
              <p className="small muted" style={{ marginTop: 4 }}>
                {summary.seatLimit >= 999
                  ? <StaticText source="Votre établissement peut créer un nombre illimité de comptes d’équipe." />
                  : <StaticText
                    source="{remaining} place(s) restante(s). Ce quota concerne la direction, le personnel et les enseignants; les comptes parents et élèves ne sont pas comptés."
                    values={{ remaining: seatsRemaining ?? 0 }}
                  />}
              </p>
              {isAdmin && seatLimitReached && (
                <p className="tiny muted" style={{ marginTop: 4 }}>
                  <StaticText source="La limite est atteinte. Contactez le super-administrateur pour augmenter le nombre de comptes autorisés." />
                </p>
              )}
            </div>
            {seatLimitReached && <Badge tone="danger"><StaticText source="Limite atteinte" /></Badge>}
          </div>
        </Card>
      )}

      {isAdmin && (
        <Card className="card-pad" style={{ marginTop: 16 }}>
          <div className="row gap-10" style={{ justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: 14 }}>
            <div>
              <h3>{__snaT('Demandes d’accès à l’équipe')}</h3>
              <p className="card-sub">{__snaT('Vérifiez l’adresse, choisissez le rôle approprié et approuvez chaque accès manuellement.')}</p>
            </div>
            <Badge tone={joinRequests.length ? 'warning' : 'success'}>{joinRequests.length} {__snaT('à examiner')}</Badge>
          </div>
          {joinRequestsQuery.isLoading ? <TableSkeleton rows={3} cols={3} /> : joinRequestsQuery.isError ? (
            <EmptyState icon={Info} title={__snaT('Demandes indisponibles')} description={__snaT('Actualisez la page ou réessayez dans un instant.')} />
          ) : joinRequests.length === 0 ? (
            <EmptyState icon={ShieldCheck} title={__snaT('Aucune demande en attente')}
              description={__snaT('Les demandes des enseignants et du personnel apparaîtront après confirmation de leur adresse e-mail.')} />
          ) : (
            <div className="stack gap-12">
              {joinRequests.map((request) => {
                const availableRoles = roleOptionsFor(request);
                const selectedRole = joinRoles[request.id] ?? availableRoles[0]?.id ?? '';
                const selectedMeta = availableRoles.find((role) => role.id === selectedRole);
                const subject = joinSubjects[request.id] ?? request.subject ?? '';
                return (
                  <div key={request.id} className="card-pad" style={{ border: '1px solid var(--line, #e5e7eb)', borderRadius: 12 }}>
                    <div className="row gap-10" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
                      <Avatar name={request.name} color="#0f766e" size="sm" />
                      <div className="grow" style={{ minWidth: 200 }}>
                        <strong>{request.name}</strong>
                        <div className="small muted">{request.email}{request.phone ? ` · ${request.phone}` : ''}</div>
                        <div className="tiny muted">{__snaT('E-mail confirmé')} · {relativeTime(request.verifiedAt)}</div>
                      </div>
                      <Badge tone="success">{__snaT(request.requestedRole === 'teacher' ? 'Enseignant' : 'Personnel')}</Badge>
                    </div>
                    {request.subject && <p className="small muted" style={{ marginTop: 10 }}>{__snaT('Matière déclarée')}: {request.subject}</p>}
                    {request.requestedTitle && <p className="small muted" style={{ marginTop: 10 }}>{__snaT('Poste demandé')}: {request.requestedTitle}</p>}
                    <div className="form-grid" style={{ marginTop: 12 }}>
                      <Field label={__snaT('Rôle attribué par la direction')} required>
                        <Select value={selectedRole} onChange={(event) => setJoinRoles((current) => ({ ...current, [request.id]: event.target.value }))} required>
                          <option value="">{__snaT('Choisir un rôle')}</option>
                          {availableRoles.map((role) => <option key={role.id} value={role.id}>{role.label}</option>)}
                        </Select>
                      </Field>
                      {request.requestedRole === 'teacher' && (
                        <Field label={__snaT('Matière ou discipline')} required>
                          <Input value={subject} onChange={(event) => setJoinSubjects((current) => ({ ...current, [request.id]: event.target.value }))} maxLength={80} required />
                        </Field>
                      )}
                    </div>
                    {!availableRoles.length && <p className="error-text">{__snaT('Aucun rôle compatible avec cette demande dans cet établissement.')}</p>}
                    <p className="tiny muted" style={{ marginTop: 8 }}>
                      {__snaT('L’approbation active le compte et applique uniquement le rôle sélectionné. Aucun rôle de direction n’est attribuable depuis une demande publique.')}
                      {selectedMeta ? ` ${selectedMeta.label} · ${selectedMeta.scope}` : ''}
                    </p>
                    <div className="row gap-8" style={{ justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 12 }}>
                      <Button variant="danger" icon={UserX} disabled={rejectJoinRequest.isPending}
                        onClick={() => { setRejectingJoinRequest(request); setJoinRejectNote(''); }}>
                        {__snaT('Refuser la demande')}
                      </Button>
                      <Button variant="primary" icon={UserCheck}
                        loading={approveJoinRequest.isPending && approveJoinRequest.variables?.requestId === request.id}
                        disabled={!selectedRole || (request.requestedRole === 'teacher' && !subject.trim()) || approveJoinRequest.isPending}
                        onClick={() => approveJoinRequest.mutate({ requestId: request.id, staffRole: selectedRole, subject })}>
                        {__snaT('Approuver et activer l’accès')}
                      </Button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
      )}

      {credentials && (
        <Card className="card-pad" style={{ marginTop: 16 }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="empty-icon" style={{ margin: 0 }}><KeyRound size={18} /></span>
            <div className="grow">
              <strong>Identifiants d'accès — affichés une seule fois</strong>
              <p className="small muted" style={{ marginTop: 4 }}>
                Le membre se connecte sur la page de connexion avec cette adresse et ce mot de passe,
                puis arrive directement dans son espace.{' '}
                {credentials.mustChange !== false && <StaticText source="Le mot de passe provisoire doit être remplacé lors de la première connexion, avant l’accès au portail." />}
              </p>
              <div className="row gap-8" style={{ marginTop: 10, flexWrap: 'wrap' }}>
                <span className="pill-soft"><Mail size={13} /> {credentials.email}</span>
                <span className="pill-soft"><KeyRound size={13} /> {credentials.password}</span>
              </div>
              <p className="tiny muted" style={{ marginTop: 8 }}>
                {credentials.delivery?.emailStatus === 'envoye'
                  ? <StaticText source="E-mail envoyé à {email}." values={{ email: credentials.email }} />
                  : credentials.delivery?.emailStatus === 'en_attente'
                    ? <StaticText source="E-mail en attente de traitement." />
                    : credentials.delivery?.emailStatus === 'echec' || mailBroken
                      ? <StaticText source="E-mail non confirmé : remettez les identifiants au parent par un autre canal." />
                      : 'Transmettez ces informations au membre : elles ne seront plus affichées ensuite.'}
              </p>
              {credentials.delivery?.error && <p className="tiny muted" style={{ marginTop: 4 }}>{credentials.delivery.error}</p>}
            </div>
            <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
              <Button icon={copied ? Check : Copy} onClick={copyCredentials}>
                {copied ? 'Copié' : 'Copier le message'}
              </Button>
              <Button
                icon={MessageCircle}
                variant="ghost"
                onClick={() => window.open(whatsappLink(credentialsMessage(), credentials.phone), '_blank', 'noopener')}
              >
                WhatsApp
              </Button>
              <Button variant="ghost" onClick={() => setCredentials(null)}>{__snaT("Fermer")}</Button>
            </div>
          </div>
        </Card>
      )}

      {accessLink && (
        <Card className="card-pad" style={{ marginTop: 16 }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="empty-icon" style={{ margin: 0 }}><Link2 size={18} /></span>
            <div className="grow">
              <strong>Lien d'accès pour {accessLink.member.name}</strong>
              <p className="small muted" style={{ marginTop: 4 }}>
                Le membre ouvre ce lien et choisit lui-même son mot de passe. Valable jusqu'au{' '}
                {new Date(accessLink.expiresAt).toLocaleDateString('fr-FR')}, à usage unique — et
                vous pouvez en générer un nouveau à tout moment.
              </p>
              <code className="tiny" style={{ display: 'block', marginTop: 8, wordBreak: 'break-all' }}>
                {accessLink.link}
              </code>
            </div>
            <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
              <Button icon={copied ? Check : Copy} onClick={copyLink}>
                {copied ? 'Copié' : 'Copier le message'}
              </Button>
              <Button
                icon={MessageCircle}
                variant="ghost"
                onClick={() => window.open(whatsappLink(linkMessage(accessLink), accessLink.member.phone), '_blank', 'noopener')}
              >
                WhatsApp
              </Button>
              <Button variant="ghost" onClick={() => setAccessLink(null)}>{__snaT("Fermer")}</Button>
            </div>
          </div>
        </Card>
      )}

      <div className="grid grid-2" style={{ marginTop: 16, alignItems: 'start' }}>
        <Card>
          <div className="card-head">
            <div>
              <h3>Membres</h3>
              <p className="card-sub">Chacun ne voit que les domaines de son rôle.</p>
            </div>
          </div>
          <div className="table-toolbar">
            <div className="row gap-8" style={{ flex: 1 }}>
              <Search size={15} className="muted" />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Rechercher un nom, une adresse, un rôle…"
              />
            </div>
          </div>
          {isLoading ? (
            <div className="card-body"><TableSkeleton rows={4} /></div>
          ) : isError ? (
            <div className="card-body">
              <EmptyState icon={Info} title="Équipe indisponible" description="Réessayez dans un instant." />
            </div>
          ) : members.length === 0 ? (
            <div className="card-body">
              <EmptyState
                icon={UserPlus}
                title="Aucun membre pour l'instant"
                description="Ajoutez votre censeur, votre comptable, votre bibliothécaire ou votre responsable de cantine."
                action={isAdmin ? <Button icon={UserPlus} variant="primary" onClick={() => setAdding(true)}>Ajouter un membre</Button> : undefined}
              />
            </div>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Membre</th>
                    <th>{__snaT("Rôle")}</th>
                    <th>Accès</th>
                    <th style={{ width: 220 }}>{__snaT("Actions")}</th>
                  </tr>
                </thead>
                <tbody>
                  {members.map((member) => (
                    <tr key={member.id}>
                      <td>
                        <div className="row gap-10">
                          <Avatar name={member.name} color={member.avatarColor ?? '#0f766e'} size="sm" />
                          <div>
                            <div className="row gap-6">
                              <strong>{member.name}</strong>
                              {member.isOwner && <Crown size={13} className="muted" />}
                            </div>
                            <div className="tiny muted">{member.email}</div>
                            {member.phone && <div className="tiny muted">{member.phone}</div>}
                          </div>
                        </div>
                      </td>
                      <td>
                        {isAdmin && !member.isOwner && member.id !== user?.id ? (
                          <Select
                            value={member.staffRole ?? ''}
                            onChange={(event) => update.mutate({ id: member.id, body: { staffRole: event.target.value } })}
                            style={{ minWidth: 180 }}
                          >
                            {!member.staffRole && <option value="">{member.staffRoleLabel}</option>}
                            {roles.map((role) => (
                              <option key={role.id} value={role.id}>{role.label}</option>
                            ))}
                          </Select>
                        ) : (
                          <Badge tone="primary">{member.staffRoleLabel}</Badge>
                        )}
                        {member.modules && member.modules.length > 0 && (
                          <div className="tiny muted" style={{ marginTop: 4, maxWidth: 240 }}>
                            {member.modules.includes('*')
                              ? __snaT('Tous les domaines')
                              : member.modules.slice(0, 4).map((code) => __snaT(MODULE_LABEL[code] ?? code)).join(' · ')}
                          </div>
                        )}
                      </td>
                      <td>
                        {member.status === 'actif'
                          ? <Badge tone="success">{<StaticText source={"Actif"} />}</Badge>
                          : <Badge tone="danger">{<StaticText source={"Suspendu"} />}</Badge>}
                        <div className="tiny muted" style={{ marginTop: 4 }}>
                          {member.lastLoginAt ? `Dernière connexion ${relativeTime(member.lastLoginAt)}` : 'Jamais connecté'}
                        </div>
                      </td>
                      <td>
                        {isAdmin && (
                          <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={KeyRound}
                              onClick={() => resetPassword.mutate(member.id)}
                              loading={resetPassword.isPending && resetPassword.variables === member.id}
                            >{<StaticText source={"Mot de passe"} />}</Button>
                            {member.status === 'actif' && (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={Link2}
                                onClick={() => createLink.mutate(member.id)}
                                loading={createLink.isPending && createLink.variables === member.id}
                              >
                                Lien d'accès
                              </Button>
                            )}
                            {member.status === 'actif' ? (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={UserX}
                                disabled={member.isOwner || member.id === user?.id}
                                onClick={() => update.mutate({ id: member.id, body: { status: 'suspendu' } })}
                              >
                                Suspendre
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="ghost"
                                icon={UserCheck}
                                onClick={() => update.mutate({ id: member.id, body: { status: 'actif' } })}
                              >
                                Réactiver
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="danger"
                              icon={Trash2}
                              disabled={member.isOwner || member.id === user?.id || deleteMember.isPending}
                              onClick={() => setToDelete(member)}
                            >
                              <StaticText source="Supprimer" />
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="card-body">
            <p className="tiny muted">
              <StaticText source="Un départ peut être suspendu ou retiré de l’équipe. Le retrait neutralise le rôle et l’accès, mais conserve les notes, présences, dossiers et traces d’audit liés à l’établissement." />
            </p>
          </div>
        </Card>

        <Card>
          <div className="card-head">
            <div>
              <h3>Rôles et accès</h3>
              <p className="card-sub">Ce que chaque rôle ouvre dans l'école.</p>
            </div>
          </div>
          <div className="card-body stack">
            {roles.map((role) => (
              <div key={role.id} className="row gap-10" style={{ alignItems: 'flex-start' }}>
                <Badge tone={role.id === 'direction' ? 'primary' : 'neutral'}>{role.scope}</Badge>
                <div className="grow">
                  <strong className="small">{role.label}</strong>
                  <p className="tiny muted">{role.description}</p>
                  <div className="row gap-6" style={{ flexWrap: 'wrap', marginTop: 4 }}>
                    {role.modules.slice(0, 8).map((code) => (
                      <span key={code} className="pill-soft tiny">{__snaT(MODULE_LABEL[code] ?? code)}</span>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Modal
        open={adding}
        onClose={() => setAdding(false)}
        title="Ajouter un membre de l'équipe"
        description="Un accès personnel, limité aux domaines de son rôle."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setAdding(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              icon={UserPlus}
              loading={create.isPending}
              onClick={() => create.mutate()}
            >
              Créer l'accès
            </Button>
          </>
        )}
      >
        <div className="stack">
          <div className="form-grid">
            <Field label={__snaT("Nom complet")} required>
              <Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Ex. Alice Nkodia" />
            </Field>
            <Field label={__snaT("Adresse e-mail")} hint="Sert d'identifiant de connexion." required>
              <Input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="alice@mon-ecole.cg" />
            </Field>
            <Field label={__snaT("Rôle")}>
              <Select value={form.staffRole} onChange={(event) => setForm({ ...form, staffRole: event.target.value })}>
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>{role.label}</option>
                ))}
              </Select>
            </Field>
            <Field label={__snaT("Téléphone")}>
              <Input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+242 …" />
            </Field>
            <Field label="Fonction affichée" hint="Laissez vide pour utiliser le rôle.">
              <Input value={form.title} onChange={(event) => setForm({ ...form, title: event.target.value })} placeholder={selectedRole?.label ?? ''} />
            </Field>
            <Field label={__snaT("Mot de passe")} hint="Vide = provisoire, généré et affiché une seule fois.">
              <Input
                type="text"
                value={form.password}
                onChange={(event) => setForm({ ...form, password: event.target.value })}
                placeholder="Au moins 8 caractères"
              />
            </Field>
          </div>
          {selectedRole && (
            <div className="callout">
              <Info size={16} />
              <div>
                <strong>{selectedRole.label}</strong>
                <p className="small">{selectedRole.description}</p>
                <div className="row gap-6" style={{ flexWrap: 'wrap', marginTop: 6 }}>
                  {selectedRole.modules.map((code) => (
                    <span key={code} className="pill-soft tiny">{__snaT(MODULE_LABEL[code] ?? code)}</span>
                  ))}
                </div>
              </div>
            </div>
          )}
          {formError && <div className="callout" style={{ borderColor: 'var(--danger)' }}><Info size={16} /><p className="small">{formError}</p></div>}
          <p className="tiny muted">
            L'e-mail de bienvenue part automatiquement si l'envoi est configuré ; les identifiants
            s'affichent de toute façon à l'écran, une seule fois.
          </p>
        </div>
      </Modal>

      <Modal
        open={Boolean(toDelete)}
        onClose={() => { if (!deleteMember.isPending) setToDelete(null); }}
        title={<StaticText source="Retirer définitivement l’accès" />}
        description={toDelete ? `${toDelete.name} — ${toDelete.staffRoleLabel}` : undefined}
        footer={(
          <>
            <Button variant="ghost" disabled={deleteMember.isPending} onClick={() => setToDelete(null)}><StaticText source="Annuler" /></Button>
            <Button
              variant="danger"
              icon={Trash2}
              loading={deleteMember.isPending}
              onClick={() => { if (toDelete) deleteMember.mutate(toDelete.id); }}
            >
              <StaticText source="Retirer l’accès" />
            </Button>
          </>
        )}
      >
        <div className="callout" style={{ borderColor: 'var(--danger)' }}>
          <Info size={16} />
          <div>
            <strong><StaticText source="Cette action est irréversible." /></strong>
            <p className="small">
              <StaticText source="L’accès de connexion, le rôle et les coordonnées du compte seront neutralisés, et les sessions révoquées. Le nom historique, les notes, présences, congés, achats et traces d’audit restent conservés." />
            </p>
            <p className="small">
              <StaticText source="Pour un enseignant, la fiche historique reste en place et passe au statut « Parti »." />
            </p>
            <p className="tiny muted">
              <StaticText source="Le propriétaire et votre propre compte ne peuvent pas être retirés." />
            </p>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(rejectingJoinRequest)}
        onClose={() => { if (!rejectJoinRequest.isPending) { setRejectingJoinRequest(null); setJoinRejectNote(''); } }}
        title={__snaT('Refuser la demande d’accès')}
        description={rejectingJoinRequest ? `${rejectingJoinRequest.name} · ${rejectingJoinRequest.email}` : undefined}
        footer={(
          <>
            <Button variant="ghost" disabled={rejectJoinRequest.isPending}
              onClick={() => { setRejectingJoinRequest(null); setJoinRejectNote(''); }}>{__snaT('Annuler')}</Button>
            <Button variant="danger" icon={UserX} loading={rejectJoinRequest.isPending}
              onClick={() => rejectingJoinRequest && rejectJoinRequest.mutate({ requestId: rejectingJoinRequest.id, note: joinRejectNote })}>
              {__snaT('Confirmer le refus')}
            </Button>
          </>
        )}
      >
        <div className="stack gap-12">
          <p className="small muted">{__snaT('L’adresse a été confirmée. Le refus maintient le compte bloqué et ne crée aucune fiche d’équipe.')}</p>
          <Field label={__snaT('Motif communiqué (facultatif)')}>
            <Textarea value={joinRejectNote} onChange={(event) => setJoinRejectNote(event.target.value)} maxLength={400} rows={3} />
          </Field>
        </div>
      </Modal>
    </>
  );
}
