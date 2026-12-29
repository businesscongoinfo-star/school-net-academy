import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Check, CheckCircle2, Copy, KeyRound, Link2, Mail, MessageCircle, Phone,
  RefreshCw, Search, ShieldCheck, Trash2, UserCheck, UserPlus, UserRound, UserX, Users,
} from 'lucide-react';
import { ApiError, del, get, patch, post } from '../lib/api';
import { relativeTime } from '../lib/format';
import { Avatar, Badge, Button, Card, EmptyState, Field, Input, PageHeader, StatCard, TableSkeleton, Textarea } from '../components/ui';
import { Modal } from '../components/overlays';
import { AccessLinkBox } from '../components/access-link';
import { useToast } from '../components/toast';
import { StaticText } from '../components/static-text';
import { useLanguage, translate } from '../lib/language';
import type { PublicLanguage } from '../lib/public-languages';


type Child = {
  id: string;
  matricule: string;
  firstName: string;
  lastName: string;
  guardianName?: string | null;
  guardianEmail?: string | null;
  guardianPhone?: string | null;
  status: string;
  className?: string | null;
  level?: string | null;
  studentType?: 'eleve' | 'etudiant';
};

type ParentAccount = {
  id: string;
  name: string;
  email: string;
  phone: string | null;
  status: 'actif' | 'suspendu';
  lastLoginAt: string | null;
  createdAt: string;
  children: Child[];
  childCount: number;
  emailDelivery: { status: string; provider: string | null; error: string | null } | null;
};

type Contact = {
  email: string;
  name: string;
  phone: string | null;
  childCount: number;
  accountConflict: boolean;
  children: Child[];
};

type ParentCredentials = {
  email: string;
  name?: string;
  phone?: string | null;
  url: string;
  expiresAt: string;
  loginUrl?: string;
};

type ParentAccess = {
  status: string;
  email: string | null;
  name: string | null;
  accessLink: { url: string; expiresAt: string } | null;
  loginUrl: string;
  emailDelivery: { status: string; provider: string | null; error: string | null } | null;
  smsDelivery?: { status: string; provider: string | null; error: string | null } | null;
  message: string | null;
};

type ParentJoinRequest = {
  id: string; userId: string; requestedRole: 'parent'; childName: string | null;
  studentCode: string | null; verifiedAt: string; createdAt: string;
  name: string; email: string; phone: string | null;
};

type ParentsResponse = {
  school: { id: string; name: string } | null;
  items: ParentAccount[];
  contacts: Contact[];
  joinRequests: ParentJoinRequest[];
  summary: { total: number; active: number; suspended: number; children: number; withoutAccount: number };
  loginUrl: string;
};

type StudentsResponse = { items: Child[] };

type ParentForm = { name: string; email: string; phone: string; studentIds: string[]; transferExisting: boolean };

const EMPTY_FORM: ParentForm = { name: '', email: '', phone: '', studentIds: [], transferExisting: false };
const validEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

function credentialMessage(credentials: ParentCredentials, school: string, language: PublicLanguage) {
  const t = (source: string, values?: Readonly<Record<string, string | number>>) => translate(language, source, values);
  const greeting = credentials.name
    ? t('Bonjour {name}', { name: credentials.name })
    : t('Bonjour');
  const expiry = new Date(credentials.expiresAt).toLocaleDateString(language === 'fr' ? 'fr-FR' : language);
  return [
    `${greeting}${credentials.name ? '' : ','}`,
    t('Votre accès parent à School Net Academy — {school} — est prêt.', { school }),
    '',
    t('Choisissez votre mot de passe via ce lien personnel : {url}', { url: credentials.url }),
    t('Le lien expire le {date} et ne peut être utilisé qu’une fois.', { date: expiry }),
    '',
    t('Adresse de connexion : {email}', { email: credentials.email }),
  ].join('\n');
}

function whatsappUrl(text: string, phone?: string | null) {
  let digits = String(phone ?? '').replace(/\D/g, '');
  if (digits.length === 9 && digits.startsWith('0')) digits = `242${digits.slice(1)}`;
  return `https://wa.me/${digits.length >= 8 ? digits : ''}?text=${encodeURIComponent(text)}`;
}

function childLabel(child: Pick<Child, 'firstName' | 'lastName' | 'className' | 'matricule'>) {
  return `${child.firstName} ${child.lastName}`;
}

export function Parents() {
  const language = useLanguage();
  const t = (source: string, values?: Readonly<Record<string, string | number>>) => translate(language, source, values);
  const toast = useToast();
  const queryClient = useQueryClient();
  const [search, setSearch] = useState('');
  const [directoryFilter, setDirectoryFilter] = useState<'all' | 'active' | 'with-children' | 'without-account'>('all');
  const [profileParent, setProfileParent] = useState<ParentAccount | null>(null);
  const contactSectionRef = useRef<HTMLDivElement>(null);
  const parentSectionRef = useRef<HTMLDivElement>(null);
  const [studentSearch, setStudentSearch] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<ParentForm>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [credentials, setCredentials] = useState<ParentCredentials | null>(null);
  const [delivery, setDelivery] = useState<ParentAccess['emailDelivery']>(null);
  const [smsDelivery, setSmsDelivery] = useState<NonNullable<ParentAccess['smsDelivery']> | null>(null);
  const [copied, setCopied] = useState(false);
  const [linkingParent, setLinkingParent] = useState<ParentAccount | null>(null);
  const [editingParent, setEditingParent] = useState<ParentAccount | null>(null);
  const [parentToRemove, setParentToRemove] = useState<ParentAccount | null>(null);
  const [editContact, setEditContact] = useState({ name: '', phone: '' });
  const [joinStudentSelections, setJoinStudentSelections] = useState<Record<string, string[]>>({});
  const [joinStudentSearch, setJoinStudentSearch] = useState<Record<string, string>>({});
  const [joinTransferApproved, setJoinTransferApproved] = useState<Record<string, boolean>>({});
  const [rejectingJoinRequest, setRejectingJoinRequest] = useState<ParentJoinRequest | null>(null);
  const [joinRejectNote, setJoinRejectNote] = useState('');

  const parentsQuery = useQuery({
    queryKey: ['parents'],
    queryFn: () => get<ParentsResponse>('/parents'),
    retry: 1,
  });
  const studentsQuery = useQuery({
    queryKey: ['parents-students'],
    queryFn: () => get<StudentsResponse>('/students'),
    retry: 1,
  });

  const data = parentsQuery.data;
  const students = studentsQuery.data?.items ?? [];
  const parents = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (data?.items ?? []).filter((parent) => {
      if (directoryFilter === 'active' && parent.status !== 'actif') return false;
      if (directoryFilter === 'with-children' && parent.children.length === 0) return false;
      if (directoryFilter === 'without-account') return false;
      return !needle || [parent.name, parent.email, parent.phone ?? '', ...parent.children.map(childLabel)]
        .some((value) => value.toLowerCase().includes(needle));
    });
  }, [data, search, directoryFilter]);
  const contacts = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (data?.contacts ?? []).filter((contact) =>
      !needle || [contact.name, contact.email, contact.phone ?? '', ...contact.children.map(childLabel)]
        .some((value) => value.toLowerCase().includes(needle)),
    );
  }, [data, search]);

  const createParent = useMutation({
    mutationFn: () => post<{ parent: ParentAccount; parentAccess: ParentAccess | null; created: boolean; linkedChildren: number }>('/parents', {
      name: form.name.trim(), email: form.email.trim().toLowerCase(), phone: form.phone.trim() || null,
      studentIds: form.studentIds, transferExisting: form.transferExisting,
    }),
    onSuccess: (result) => {
      setFormOpen(false);
      setForm(EMPTY_FORM);
      setFormError(null);
      if (result.parentAccess?.accessLink) {
        setCredentials({ ...result.parentAccess.accessLink, email: result.parent.email, name: result.parent.name, phone: result.parent.phone });
        setDelivery(result.parentAccess.emailDelivery);
        setSmsDelivery(result.parentAccess.smsDelivery ?? null);
        setCopied(false);
      } else {
        setCredentials(null);
        setDelivery(result.parentAccess?.emailDelivery ?? null);
        setSmsDelivery(null);
        const linked = t('{count} enfant(s) lié(s) au compte parent existant.', { count: result.linkedChildren });
        const emailStatus = result.parentAccess?.emailDelivery?.status;
        const notice = emailStatus === 'envoye'
          ? t('E-mail envoyé à {email}.', { email: result.parent.email })
          : emailStatus === 'en_attente'
            ? t('E-mail en attente de traitement.')
            : emailStatus === 'echec'
              ? t('E-mail non confirmé : remettez les identifiants au parent par un autre canal.')
              : '';
        toast.success(t('Rattachement validé'), [linked, notice].filter(Boolean).join(' '));
      }
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      queryClient.invalidateQueries({ queryKey: ['parents-students'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const linkChildren = useMutation({
    mutationFn: () => {
      if (!linkingParent) throw new Error(t('Compte parent manquant.'));
      return post<{ parent: ParentAccount; linkedChildren: number; emailDelivery?: { status: string; error?: string | null } | null }>(`/parents/${linkingParent.id}/children`, {
        studentIds: form.studentIds, transferExisting: form.transferExisting,
      });
    },
    onSuccess: (result) => {
      setLinkingParent(null);
      setForm(EMPTY_FORM);
      setFormError(null);
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      queryClient.invalidateQueries({ queryKey: ['parents-students'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      const linked = t('{count} enfant(s) rattaché(s) à {name}.', { count: result.linkedChildren, name: result.parent.name });
      const emailStatus = result.emailDelivery?.status;
      const notice = emailStatus === 'envoye'
        ? t('E-mail envoyé à {email}.', { email: result.parent.email })
        : emailStatus === 'en_attente'
          ? t('E-mail en attente de traitement.')
          : emailStatus === 'echec'
            ? t('E-mail non confirmé : remettez les identifiants au parent par un autre canal.')
            : '';
      toast.success(t('Association validée'), [linked, notice].filter(Boolean).join(' '));
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const updateParent = useMutation({
    mutationFn: () => {
      if (!editingParent) throw new Error(t('Compte parent manquant.'));
      return patch<{ parent: ParentAccount }>(`/parents/${editingParent.id}`, {
        name: editContact.name.trim(), phone: editContact.phone.trim() || null,
      });
    },
    onSuccess: () => {
      setEditingParent(null);
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      queryClient.invalidateQueries({ queryKey: ['parents-students'] });
      toast.success(t('Coordonnées mises à jour'), t('Le compte parent et ses fiches enfants sont synchronisés.'));
    },
    onError: (error: ApiError) => toast.error(t('Modification impossible'), error.message),
  });

  const setParentStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'actif' | 'suspendu' }) => patch(`/parents/${id}`, { status }),
    onSuccess: (_result, variables) => {
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      toast.success(variables.status === 'suspendu' ? t('Accès parent suspendu') : t('Accès parent réactivé'),
        variables.status === 'suspendu' ? t('Les sessions ouvertes sont révoquées immédiatement.') : t('Le parent peut à nouveau se connecter.'));
    },
    onError: (error: ApiError) => toast.error(t('Modification impossible'), error.message),
  });

  const removeParent = useMutation({
    mutationFn: (id: string) => del<{ ok: boolean; historyRetained: boolean; detachedChildren: number }>(`/parents/${id}`),
    onSuccess: (result) => {
      setParentToRemove(null);
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      queryClient.invalidateQueries({ queryKey: ['parents-students'] });
      toast.success(t('Compte parent retiré'),
        result.detachedChildren > 0
          ? t('Le dossier et l’historique sont conservés. {count} élève(s) ne sont plus rattachés à ce compte.', { count: result.detachedChildren })
          : t('Le dossier et l’historique sont conservés.'));
    },
    onError: (error: ApiError) => toast.error(t('Suppression impossible'), error.message),
  });

  const resetPassword = useMutation({
    mutationFn: (id: string) => post<{ parent: ParentAccount; parentAccess: ParentAccess }>(`/parents/${id}/reset-password`),
    onSuccess: (result) => {
      const link = result.parentAccess.accessLink;
      setCredentials(link ? { ...link, email: result.parent.email, name: result.parent.name, phone: result.parent.phone } : null);
      setDelivery(result.parentAccess.emailDelivery);
      setSmsDelivery(result.parentAccess.smsDelivery ?? null);
      setCopied(false);
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      toast.success(t('Nouvel accès généré'), t('Le mot de passe précédent est remplacé. Consultez les statuts e-mail et SMS ci-dessus.'));
    },
    onError: (error: ApiError) => toast.error(t('Réinitialisation impossible'), error.message),
  });

  const approveJoinRequest = useMutation({
    mutationFn: ({ requestId, studentIds, transferExisting }: {
      requestId: string; studentIds: string[]; transferExisting: boolean;
    }) => post<{ parent: ParentAccount; linkedChildren: number }>(`/parents/join-requests/${requestId}/approve`, {
      studentIds, transferExisting,
    }),
    onSuccess: (result, variables) => {
      setJoinStudentSelections((current) => ({ ...current, [variables.requestId]: [] }));
      setJoinTransferApproved((current) => ({ ...current, [variables.requestId]: false }));
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      queryClient.invalidateQueries({ queryKey: ['parents-students'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      toast.success(t('Rattachement parent validé'), t('{count} élève(s) associé(s) à {name}.', {
        count: result.linkedChildren, name: result.parent.name,
      }));
    },
    onError: (error: ApiError) => toast.error(t('Approbation impossible'), error.message),
  });

  const rejectJoinRequest = useMutation({
    mutationFn: ({ requestId, note }: { requestId: string; note: string }) =>
      post<{ ok: boolean }>(`/parents/join-requests/${requestId}/reject`, { note: note.trim() || null }),
    onSuccess: () => {
      setRejectingJoinRequest(null);
      setJoinRejectNote('');
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      toast.success(t('Demande refusée'), t('Le compte reste bloqué et aucun accès scolaire n’a été ouvert.'));
    },
    onError: (error: ApiError) => toast.error(t('Refus impossible'), error.message),
  });

  function openCreate(contact?: Contact) {
    setFormError(null);
    setForm(contact ? {
      name: contact.name,
      email: contact.email,
      phone: contact.phone ?? '',
      studentIds: contact.children.map((child) => child.id),
      transferExisting: false,
    } : EMPTY_FORM);
    setStudentSearch('');
    setLinkingParent(null);
    setFormOpen(true);
  }

  function openLink(parent: ParentAccount) {
    setFormError(null);
    setForm({ name: parent.name, email: parent.email, phone: parent.phone ?? '',
      studentIds: parent.children.map((child) => child.id), transferExisting: false });
    setStudentSearch('');
    setFormOpen(false);
    setLinkingParent(parent);
  }

  function closeForm() {
    if (createParent.isPending || linkChildren.isPending) return;
    setFormOpen(false);
    setLinkingParent(null);
    setFormError(null);
  }

  async function copyCredentials() {
    if (!credentials) return;
    try {
      await navigator.clipboard.writeText(credentialMessage(
        credentials,
        data?.school?.name ?? t('votre établissement'),
        language,
      ));
      setCopied(true);
      toast.success(t('Message copié'), t('Collez-le dans WhatsApp, un SMS ou un e-mail.'));
    } catch {
      toast.error(t('Copie impossible'), t('Sélectionnez et copiez les identifiants affichés à l’écran.'));
    }
  }

  const summary = data?.summary ?? { total: 0, active: 0, suspended: 0, children: 0, withoutAccount: 0 };
  function focusDirectory(filter: 'all' | 'active' | 'with-children' | 'without-account') {
    setSearch(''); setDirectoryFilter(filter);
    window.requestAnimationFrame(() => {
      const target = filter === 'without-account' ? contactSectionRef.current : parentSectionRef.current;
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }
  const credentialText = credentials
    ? credentialMessage(credentials, data?.school?.name ?? t('votre établissement'), language)
    : '';
  const candidateRows = students.filter((student) => {
    if (student.studentType === 'etudiant') return false;
    const term = studentSearch.trim().toLowerCase();
    return !term || [student.firstName, student.lastName, student.matricule, student.guardianName ?? '', student.guardianEmail ?? '', student.className ?? '']
      .some((value) => value.toLowerCase().includes(term));
  });
  const joinRequests = data?.joinRequests ?? [];
  function candidatesForJoinRequest(request: ParentJoinRequest) {
    const rows = students.filter((student) => student.studentType !== 'etudiant');
    const term = (joinStudentSearch[request.id] ?? '').trim().toLowerCase();
    if (term) {
      return rows.filter((student) => [student.firstName, student.lastName, student.matricule,
        student.guardianName ?? '', student.guardianEmail ?? '', student.className ?? '']
        .some((value) => value.toLowerCase().includes(term)));
    }
    const requestedName = request.childName?.trim().toLowerCase() ?? '';
    const requestedCode = request.studentCode?.trim().toLowerCase() ?? '';
    const email = request.email.trim().toLowerCase();
    return rows.filter((student) => {
      const fullName = `${student.firstName} ${student.lastName}`.trim().toLowerCase();
      return student.guardianEmail?.trim().toLowerCase() === email
        || Boolean(requestedCode && student.matricule.trim().toLowerCase() === requestedCode)
        || Boolean(requestedName && fullName.includes(requestedName));
    });
  }
  const activeModal = formOpen || Boolean(linkingParent);
  const modalLoading = createParent.isPending || linkChildren.isPending;
  const selectedContactIsValid = validEmail(form.email);
  const currentParentError = parentsQuery.error instanceof ApiError
    ? parentsQuery.error.message
    : t('Vérifiez votre connexion puis actualisez la page.');

  return (
    <>
      <PageHeader
        title={t("Parents & familles")}
        subtitle={data?.school?.name
          ? t('Comptes parent de {school} : coordonnées, enfants associés et accès.', { school: data.school.name })
          : t('Consultez les familles, rattachez leurs enfants et contrôlez leurs accès.')}
        actions={(
          <>
            <Button icon={RefreshCw} variant="ghost" onClick={() => { parentsQuery.refetch(); studentsQuery.refetch(); }} loading={parentsQuery.isFetching || studentsQuery.isFetching}>{<StaticText source={"Actualiser"} />}</Button>
            <Button icon={UserPlus} variant="primary" onClick={() => openCreate()}>{<StaticText source={"Ajouter un parent"} />}</Button>
          </>
        )}
      />

      {credentials && (
        <Card className="card-pad" style={{ marginBottom: 16, borderColor: delivery?.status === 'echec' || ['echec', 'non_envoye', 'bloque_abonnement'].includes(smsDelivery?.status ?? '') ? 'var(--warning, #f59e0b)' : undefined }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="empty-icon" style={{ margin: 0 }}><KeyRound size={18} /></span>
            <div className="grow" style={{ minWidth: 220 }}>
              <strong>{<StaticText source={"Lien d’accès parent — usage unique"} />}</strong>
              <p className="small muted" style={{ marginTop: 4 }}>
                {delivery?.status === 'envoye'
                  ? t('E-mail de bienvenue accepté par le service d’envoi.')
                  : delivery?.status === 'en_attente'
                    ? t('E-mail en attente de traitement.')
                    : t('L’e-mail n’a pas été confirmé. Vérifiez le canal ou remettez l’accès au parent.')}
                {' '}{smsDelivery?.status === 'envoye'
                  ? t('SMS des identifiants accepté par la passerelle.')
                  : smsDelivery?.status === 'en_attente'
                    ? t('SMS confidentiel chiffré en attente sur le téléphone de l’établissement.')
                    : smsDelivery?.status === 'bloque_abonnement'
                      ? t('SMS bloqué : un abonnement payé et actif est requis.')
                      : smsDelivery?.status === 'simule'
                        ? t('SMS non envoyé : la passerelle SMS n’est pas configurée ou le service est en pause.')
                        : smsDelivery?.status === 'non_envoye'
                          ? t('SMS non envoyé : aucun numéro de téléphone parent n’est renseigné.')
                          : t('SMS non confirmé : vérifiez le numéro et la passerelle.')}
              </p>
              <div className="stack gap-8" style={{ marginTop: 10 }}>
                <span className="pill-soft" style={{ alignSelf: 'flex-start' }}><Mail size={13} /> {credentials.email}</span>
                <AccessLinkBox
                  access={{ url: credentials.url, expiresAt: credentials.expiresAt }}
                  emailDelivery={delivery}
                  smsDelivery={smsDelivery}
                  recipientLabel={t('Famille')}
                />
              </div>
              {delivery?.error && <p className="tiny muted" style={{ marginTop: 6 }}><StaticText source="Détail e-mail :" />{' '}{delivery.error}</p>}
              {smsDelivery?.error && <p className="tiny muted" style={{ marginTop: 6 }}><StaticText source="Détail SMS :" />{' '}{smsDelivery.error}</p>}
            </div>
            <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
              <Button icon={copied ? Check : Copy} onClick={copyCredentials}>{t(copied ? 'Copié' : 'Copier le message')}</Button>
              <Button icon={MessageCircle} variant="ghost" onClick={() => window.open(whatsappUrl(credentialText, credentials.phone), '_blank', 'noopener')}>{<StaticText source={"WhatsApp"} />}</Button>
              <Button variant="ghost" onClick={() => { setCredentials(null); setDelivery(null); setSmsDelivery(null); }}>{t('Fermer')}</Button>
            </div>
          </div>
        </Card>
      )}

      <div className="grid grid-4" style={{ marginBottom: 16 }}>
        <StatCard label={t('Parents enregistrés')} value={summary.total} icon={Users} loading={parentsQuery.isLoading}
          onClick={() => focusDirectory('all')} onClickLabel={t('Afficher tous les dossiers parents')} />
        <StatCard label={t('Accès actifs')} value={summary.active} icon={ShieldCheck} tone="primary" loading={parentsQuery.isLoading}
          onClick={() => focusDirectory('active')} onClickLabel={t('Afficher les comptes parents actifs')} />
        <StatCard label={t('Enfants rattachés')} value={summary.children} icon={UserCheck} tone="violet" loading={parentsQuery.isLoading}
          onClick={() => focusDirectory('with-children')} onClickLabel={t('Afficher les parents avec enfants rattachés')} />
        <StatCard label={t('Familles sans compte')} value={summary.withoutAccount} icon={UserX} tone="amber" loading={parentsQuery.isLoading}
          onClick={() => focusDirectory('without-account')} onClickLabel={t('Afficher les familles sans compte')} />
      </div>

      {joinRequests.length > 0 && (
        <Card className="card-pad" style={{ marginBottom: 16 }}>
          <div className="row gap-10" style={{ justifyContent: 'space-between', flexWrap: 'wrap', marginBottom: 14 }}>
            <div>
              <h3>{t('Demandes de rattachement parent')}</h3>
              <p className="card-sub">{t('Seules les adresses confirmées apparaissent ici. Choisissez explicitement les élèves à rattacher.')}</p>
            </div>
            <Badge tone="warning">{joinRequests.length} {t('à examiner')}</Badge>
          </div>
          <div className="stack gap-12">
            {joinRequests.map((request) => {
              const selectedIds = joinStudentSelections[request.id] ?? [];
              const candidates = candidatesForJoinRequest(request);
              const searchValue = joinStudentSearch[request.id] ?? '';
              return (
                <div key={request.id} className="card-pad" style={{ border: '1px solid var(--line, #e5e7eb)', borderRadius: 12 }}>
                  <div className="row gap-10" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
                    <Avatar name={request.name} color="#1d4390" size="sm" />
                    <div className="grow" style={{ minWidth: 200 }}>
                      <strong>{request.name}</strong>
                      <div className="small muted">{request.email}{request.phone ? ` · ${request.phone}` : ''}</div>
                      <div className="tiny muted">{t('E-mail confirmé · {time}', { time: relativeTime(request.verifiedAt) })}</div>
                    </div>
                    <Badge tone="success">{t('Adresse vérifiée')}</Badge>
                  </div>
                  <div className="row gap-8 wrap" style={{ marginTop: 12 }}>
                    {request.childName && <span className="pill-soft">{t('Enfant déclaré')}: {request.childName}</span>}
                    {request.studentCode && <span className="pill-soft">{t('Matricule déclaré')}: {request.studentCode}</span>}
                  </div>
                  <div className="row gap-8" style={{ marginTop: 14 }}>
                    <Search size={15} className="muted" />
                    <Input
                      value={searchValue}
                      onChange={(event) => setJoinStudentSearch((current) => ({ ...current, [request.id]: event.target.value }))}
                      placeholder={t('Rechercher un élève par nom, matricule ou e-mail…')}
                      aria-label={t('Rechercher les élèves pour {name}', { name: request.name })}
                    />
                  </div>
                  <p className="tiny muted" style={{ margin: '8px 0' }}>
                    {t('Les correspondances proposées sont des pistes de vérification, pas un rattachement automatique.')}
                  </p>
                  {studentsQuery.isLoading ? <TableSkeleton rows={3} cols={2} /> : candidates.length === 0 ? (
                    <p className="small muted" style={{ padding: '10px 0' }}>
                      {t(searchValue ? 'Aucun élève ne correspond à cette recherche.' : 'Aucune correspondance évidente. Recherchez le dossier manuellement.')}
                    </p>
                  ) : (
                    <div className="stack gap-6" style={{ maxHeight: 220, overflowY: 'auto', padding: '2px 4px' }}>
                      {candidates.map((student) => {
                        const checked = selectedIds.includes(student.id);
                        return (
                          <label key={student.id} className="checkbox" style={{ padding: '8px 10px', border: '1px solid var(--line, #e5e7eb)', borderRadius: 10, alignItems: 'center' }}>
                            <input type="checkbox" checked={checked} onChange={() => setJoinStudentSelections((current) => {
                              const next = new Set(current[request.id] ?? []);
                              if (next.has(student.id)) next.delete(student.id); else next.add(student.id);
                              return { ...current, [request.id]: [...next] };
                            })} />
                            <span className="grow"><strong>{childLabel(student)}</strong>
                              <span className="tiny muted"> · {student.className ?? student.matricule}{student.guardianEmail ? ` · ${student.guardianEmail}` : ''}</span>
                            </span>
                            {student.status !== 'actif' && <Badge tone="warning">{t(student.status === 'suspendu' ? 'Suspendu' : student.status)}</Badge>}
                          </label>
                        );
                      })}
                    </div>
                  )}
                  <label className="checkbox" style={{ alignItems: 'flex-start', marginTop: 12 }}>
                    <input type="checkbox" checked={joinTransferApproved[request.id] ?? false}
                      onChange={(event) => setJoinTransferApproved((current) => ({ ...current, [request.id]: event.target.checked }))} />
                    <span>{t('Je confirme explicitement tout transfert d’un élève déjà rattaché à un autre tuteur, après vérification avec la famille.')}</span>
                  </label>
                  <div className="row gap-8" style={{ justifyContent: 'flex-end', flexWrap: 'wrap', marginTop: 12 }}>
                    <Button variant="danger" icon={UserX} disabled={rejectJoinRequest.isPending}
                      onClick={() => { setRejectingJoinRequest(request); setJoinRejectNote(''); }}>
                      {t('Refuser la demande')}
                    </Button>
                    <Button variant="primary" icon={UserCheck} loading={approveJoinRequest.isPending && approveJoinRequest.variables?.requestId === request.id}
                      disabled={studentsQuery.isLoading || selectedIds.length === 0 || approveJoinRequest.isPending}
                      onClick={() => approveJoinRequest.mutate({
                        requestId: request.id,
                        studentIds: selectedIds,
                        transferExisting: joinTransferApproved[request.id] ?? false,
                      })}>
                      {t('Valider les élèves sélectionnés')}
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        </Card>
      )}

      {parentsQuery.isError ? (
        <Card className="card-pad">
          <EmptyState icon={AlertTriangle} title={t("Liste des parents indisponible")} description={currentParentError}
            action={<Button variant="secondary" icon={RefreshCw} onClick={() => parentsQuery.refetch()}>{<StaticText source={"Réessayer"} />}</Button>} />
        </Card>
      ) : (
        <>
          <div ref={contactSectionRef} id="families-without-account">
          <Card style={{ marginBottom: 16 }}>
            <div className="card-head">
              <div>
                <h3>{<StaticText source={"Familles sans accès"} />}</h3>
                <p className="card-sub">{<StaticText source={"Les coordonnées viennent des fiches élèves. Créez un compte et choisissez les enfants à rattacher."} />}</p>
              </div>
              <Badge tone={contacts.length ? 'warning' : 'success'}>{contacts.length}{<StaticText source={" à traiter"} />}</Badge>
            </div>
            {parentsQuery.isLoading ? <div className="card-body"><TableSkeleton rows={3} cols={3} /></div> : contacts.length === 0 ? (
              <div className="card-body">
                <EmptyState icon={CheckCircle2} title={t("Tous les contacts ont un compte parent")}
                  description={t("Les nouveaux élèves sans adresse e-mail du tuteur restent visibles dans la liste des élèves et peuvent être rattachés après ajout de l’adresse.")} />
              </div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>{<StaticText source={"Parent / tuteur"} />}</th><th>{<StaticText source={"Enfants repérés"} />}</th><th>{<StaticText source={"État du compte"} />}</th><th style={{ width: 170 }}>{<StaticText source={"Action"} />}</th></tr></thead>
                  <tbody>
                    {contacts.map((contact) => (
                      <tr key={contact.email}>
                        <td>
                          <div className="row gap-10"><Avatar name={contact.name} color="#b45309" size="sm" /><div>
                            <strong>{contact.name}</strong><div className="tiny muted">{contact.email}</div>
                            {contact.phone && <div className="tiny muted">{contact.phone}</div>}
                          </div></div>
                        </td>
                        <td><div className="stack gap-4">{contact.children.map((child) => <span className="small" key={child.id}>{childLabel(child)} <span className="tiny muted">· {child.className ?? child.matricule}</span></span>)}</div></td>
                        <td>{contact.accountConflict
                          ? <Badge tone="danger">{<StaticText source={"Adresse déjà utilisée"} />}</Badge>
                          : validEmail(contact.email) ? <Badge tone="warning">{<StaticText source={"Accès à créer"} />}</Badge> : <Badge tone="danger">{<StaticText source={"E-mail invalide"} />}</Badge>}</td>
                        <td><Button size="sm" icon={UserPlus} variant="soft" disabled={contact.accountConflict || !validEmail(contact.email)} onClick={() => openCreate(contact)}>{<StaticText source={"Créer l’accès"} />}</Button></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          </div>

          {directoryFilter !== 'without-account' && <div ref={parentSectionRef} id="parents-directory">
          <Card>
            <div className="card-head">
              <div>
                <h3>{<StaticText source={"Comptes parents"} />}</h3>
                <p className="card-sub">{<StaticText source={"Chaque parent accède uniquement aux enfants associés à son compte."} />}</p>
              </div>
              <Badge>{t('Comptes : {count}', { count: parents.length })}</Badge>
            </div>
            <div className="table-toolbar">
              <div className="row gap-8" style={{ flex: 1 }}>
                <Search size={15} className="muted" />
                <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={t("Rechercher un parent, un téléphone ou un enfant…")} />
              </div>
            </div>
            {parentsQuery.isLoading ? <div className="card-body"><TableSkeleton rows={5} cols={4} /></div> : parents.length === 0 ? (
              <div className="card-body">
                <EmptyState icon={UserRound} title={t(search ? 'Aucun résultat' : 'Aucun compte parent')}
                  description={t(search ? 'Essayez un autre nom, une autre adresse ou un matricule.' : 'Ajoutez un parent et sélectionnez les enfants de votre établissement.')}
                  action={!search ? <Button icon={UserPlus} variant="primary" onClick={() => openCreate()}>{<StaticText source={"Ajouter un parent"} />}</Button> : undefined} />
              </div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>{<StaticText source={"Parent"} />}</th><th>{<StaticText source={"Enfants rattachés"} />}</th><th>{<StaticText source={"Connexion / e-mail"} />}</th><th>{<StaticText source={"Statut"} />}</th><th style={{ minWidth: 250 }}>{<StaticText source={"Actions"} />}</th></tr></thead>
                  <tbody>
                    {parents.map((parent) => (
                      <tr key={parent.id}>
                        <td>
                          <div className="row gap-10"><Avatar name={parent.name} color="#7c3aed" size="sm" /><div>
                            <button type="button" className="link-btn parent-name-link" onClick={() => setProfileParent(parent)}>{parent.name}</button><div className="tiny muted">{parent.email}</div>
                            {parent.phone && <div className="tiny muted">{parent.phone}</div>}
                          </div></div>
                        </td>
                        <td>
                          {parent.children.length ? <div className="stack gap-4">{parent.children.map((child) => (
                            <span key={child.id} className="small"><strong>{childLabel(child)}</strong><span className="tiny muted"> · {child.className ?? child.matricule}</span></span>
                          ))}</div> : <span className="tiny muted">{<StaticText source={"Aucun enfant rattaché"} />}</span>}
                        </td>
                        <td>
                          <div className="small">{parent.lastLoginAt
                            ? t('Dernière connexion · {time}', { time: relativeTime(parent.lastLoginAt) })
                            : t('Jamais connecté')}</div>
                          {parent.emailDelivery && <div className="tiny muted" title={parent.emailDelivery.error ?? undefined}>
                            {t('E-mail : {status}', { status: t(parent.emailDelivery.status === 'envoye'
                              ? 'Envoyé'
                              : parent.emailDelivery.status === 'en_attente'
                                ? 'En attente'
                                : parent.emailDelivery.status === 'echec' ? 'Échec' : parent.emailDelivery.status) })}
                          </div>}
                        </td>
                        <td>{parent.status === 'actif' ? <Badge tone="success">{<StaticText source={"Actif"} />}</Badge> : <Badge tone="danger">{<StaticText source={"Suspendu"} />}</Badge>}</td>
                        <td>
                          <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
                            <Button size="sm" variant="ghost" icon={Link2} onClick={() => openLink(parent)}>{<StaticText source={"Associer des enfants"} />}</Button>
                            <Button size="sm" variant="ghost" icon={UserRound} onClick={() => { setEditingParent(parent); setEditContact({ name: parent.name, phone: parent.phone ?? '' }); }}>{<StaticText source={"Coordonnées"} />}</Button>
                            <Button size="sm" variant="ghost" icon={KeyRound} disabled={parent.status !== 'actif'} loading={resetPassword.isPending && resetPassword.variables === parent.id} onClick={() => resetPassword.mutate(parent.id)}>{<StaticText source={"Nouvel accès"} />}</Button>
                            {parent.status === 'actif'
                              ? <Button size="sm" variant="ghost" icon={UserX} onClick={() => setParentStatus.mutate({ id: parent.id, status: 'suspendu' })}>{<StaticText source={"Bloquer"} />}</Button>
                              : <Button size="sm" variant="ghost" icon={UserCheck} onClick={() => setParentStatus.mutate({ id: parent.id, status: 'actif' })}>{<StaticText source={"Réactiver"} />}</Button>}
                            <Button size="sm" variant="danger" icon={Trash2} disabled={removeParent.isPending} onClick={() => setParentToRemove(parent)}>{<StaticText source={"Supprimer"} />}</Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          </div>}
        </>
      )}

      {studentsQuery.isError && !parentsQuery.isError && (
        <div className="form-alert" role="status" style={{ marginTop: 12 }}>{<StaticText source={"Impossible de charger la liste complète des élèves pour un nouveau rattachement. Actualisez la page puis réessayez."} />}</div>
      )}

      {credentials && (
        <Card className="card-pad" style={{ marginTop: 16 }}>
          <div className="row gap-10" style={{ alignItems: 'center' }}><CheckCircle2 size={16} color="var(--success, #15803d)" /><strong>{<StaticText source={"Le compte parent reste affiché dans la liste ci-dessus."} />}</strong></div>
          <p className="tiny muted" style={{ marginTop: 6 }}>{<StaticText source={"Fermez le bloc de lien après l’avoir transmis : il ne pourra plus être consulté. En cas de perte, la direction peut générer un nouveau lien."} />}</p>
        </Card>
      )}

      <Modal
        open={activeModal}
        onClose={closeForm}
        title={linkingParent
          ? t('Rattacher des enfants — {name}', { name: linkingParent.name })
          : t('Créer un accès parent')}
        description={linkingParent
          ? t('Sélectionnez un ou plusieurs élèves de votre établissement, puis validez l’association.')
          : t('Créez le compte de la famille, choisissez les enfants et validez le rattachement avant de remettre les identifiants.')}
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={closeForm} disabled={modalLoading}>{<StaticText source={"Annuler"} />}</Button>
            <Button variant="primary" icon={linkingParent ? Link2 : UserPlus} loading={modalLoading}
              disabled={studentsQuery.isLoading || studentsQuery.isError || form.studentIds.length === 0 || (!linkingParent && (!form.name.trim() || !selectedContactIsValid))}
              onClick={() => { setFormError(null); if (linkingParent) linkChildren.mutate(); else createParent.mutate(); }}>
              {t(linkingParent ? 'Valider le rattachement' : 'Créer le compte et valider')}
            </Button>
          </>
        )}
      >
        <div className="stack gap-16">
          {!linkingParent && (
            <div className="form-grid">
              <Field label={t("Nom complet du parent")} required>
                <Input autoFocus value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder={t("Ex. Alice Nkodia")} />
              </Field>
              <Field label={<StaticText source={"Adresse e-mail"} />} hint={t("Cette adresse servira d’identifiant de connexion.")} required>
                <Input type="email" autoComplete="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="parent@exemple.cg" />
              </Field>
              <Field label={<StaticText source={"Téléphone"} />} hint={t("Utilisé pour transmettre les accès par WhatsApp, si besoin.")}>
                <Input type="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+242 …" />
              </Field>
            </div>
          )}
          <div className="row gap-8" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div><strong className="small">{<StaticText source={"Enfants à rattacher"} />}</strong><p className="tiny muted">{<StaticText source={"Cochez les élèves qui doivent apparaître dans l’espace de ce parent."} />}</p></div>
            <Badge tone="primary">{t('Sélection : {count}', { count: form.studentIds.length })}</Badge>
          </div>
          <div className="row gap-8"><Search size={15} className="muted" /><Input value={studentSearch} onChange={(event) => setStudentSearch(event.target.value)} placeholder={t("Filtrer par nom, matricule, classe…")} /></div>
          {studentsQuery.isLoading ? <TableSkeleton rows={4} cols={2} /> : candidateRows.length === 0 ? (
            <EmptyState icon={Users} title={t("Aucun élève trouvé")} description={t("Modifiez le filtre ou vérifiez que les élèves sont inscrits dans cet établissement.")} />
          ) : (
            <div className="stack gap-6" style={{ maxHeight: 320, overflowY: 'auto', padding: '2px 4px' }}>
              {candidateRows.map((student) => {
                const selected = form.studentIds.includes(student.id);
                return (
                  <label key={student.id} className="checkbox" style={{ padding: '9px 10px', border: '1px solid var(--line, #e5e7eb)', borderRadius: 10, alignItems: 'center' }}>
                    <input type="checkbox" checked={selected} onChange={() => setForm((current) => ({
                      ...current,
                      studentIds: selected ? current.studentIds.filter((id) => id !== student.id) : [...current.studentIds, student.id],
                    }))} />
                    <span className="grow"><strong>{childLabel(student)}</strong><span className="tiny muted"> · {student.className ?? student.matricule}{student.guardianEmail ? ` · ${student.guardianEmail}` : ''}</span></span>
                    {student.status !== 'actif' && <Badge tone="warning">{t(student.status === 'suspendu' ? 'Suspendu' : student.status)}</Badge>}
                  </label>
                );
              })}
            </div>
          )}
          <label className="checkbox" style={{ alignItems: 'flex-start' }}>
            <input type="checkbox" checked={form.transferExisting} onChange={(event) => setForm({ ...form, transferExisting: event.target.checked })} />
            <span>{<StaticText source={"Confirmer le transfert d’un enfant déjà rattaché à un autre parent ou à une autre adresse. Ne cochez cette case qu’après vérification avec la famille."} />}</span>
          </label>
          {formError && <div className="form-alert" role="alert">{formError}</div>}
          {!linkingParent && <p className="tiny muted">{<StaticText source={"Un compte existant dans le même établissement conserve son mot de passe. Vous pouvez générer de nouveaux identifiants depuis sa fiche parent."} />}</p>}
        </div>
      </Modal>

      <Modal
        open={Boolean(parentToRemove)}
        onClose={() => { if (!removeParent.isPending) setParentToRemove(null); }}
        title={<StaticText source={"Retirer le compte parent"} />}
        description={parentToRemove ? `${parentToRemove.name}${parentToRemove.email ? ` — ${parentToRemove.email}` : ''}` : undefined}
        footer={(
          <>
            <Button variant="ghost" disabled={removeParent.isPending} onClick={() => setParentToRemove(null)}>{<StaticText source={"Annuler"} />}</Button>
            <Button variant="danger" icon={Trash2} loading={removeParent.isPending}
              onClick={() => { if (parentToRemove) removeParent.mutate(parentToRemove.id); }}>{<StaticText source={"Retirer le compte"} />}</Button>
          </>
        )}
      >
        <div className="callout" style={{ borderColor: 'var(--danger)' }}>
          <AlertTriangle size={16} />
          <div>
            <strong>{<StaticText source={"Cette action est irréversible."} />}</strong>
            <p className="small">{<StaticText source={"Le parent ne pourra plus se connecter et ses sessions sont fermées. Les coordonnées de la famille, les messages, factures et reçus restent conservés dans le dossier des élèves."} />}</p>
            <p className="small">{<StaticText source={"Les élèves ne sont plus rattachés à ce compte. Vous pourrez rattacher la famille à un nouveau compte ensuite."} />}</p>
          </div>
        </div>
      </Modal>

      <Modal
        open={Boolean(editingParent)}
        onClose={() => setEditingParent(null)}
        title={t("Modifier les coordonnées du parent")}
        description={t('Les coordonnées principales seront également mises à jour sur les fiches des enfants associés.')}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setEditingParent(null)}>{<StaticText source={"Annuler"} />}</Button>
            <Button variant="primary" icon={Check} loading={updateParent.isPending} onClick={() => updateParent.mutate()}>{<StaticText source={"Enregistrer"} />}</Button>
          </>
        )}
      >
        <div className="stack">
          <Field label={<StaticText source={"Nom complet"} />} required><Input value={editContact.name} onChange={(event) => setEditContact({ ...editContact, name: event.target.value })} /></Field>
          <Field label={<StaticText source={"Téléphone"} />}><Input type="tel" value={editContact.phone} onChange={(event) => setEditContact({ ...editContact, phone: event.target.value })} /></Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(profileParent)}
        onClose={() => setProfileParent(null)}
        title={profileParent?.name ?? t('Fiche parent')}
        description={data?.school?.name ? t('Dossier famille · {school}', { school: data.school.name }) : t('Dossier famille')}
        wide
        footer={<Button variant="ghost" onClick={() => setProfileParent(null)}>{t('Fermer')}</Button>}
      >
        {profileParent && <div className="stack gap-16">
          <Card className="card-pad">
            <div className="row gap-12" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Avatar name={profileParent.name} color="#7c3aed" size="lg" />
              <div className="grow" style={{ minWidth: 180 }}>
                <strong>{profileParent.name}</strong>
                <div className="small muted mt-4">{profileParent.email}</div>
                {profileParent.phone && <div className="small muted mt-4">{profileParent.phone}</div>}
              </div>
              <Badge tone={profileParent.status === 'actif' ? 'success' : 'danger'}>
                {profileParent.status === 'actif' ? t('Accès actif') : t('Accès suspendu')}
              </Badge>
            </div>
            <div className="row gap-8 wrap mt-16">
              <a className="btn btn-secondary btn-sm" href={`mailto:${profileParent.email}`}><Mail size={14} />{t('Envoyer un e-mail')}</a>
              {profileParent.phone && <a className="btn btn-secondary btn-sm" href={`tel:${profileParent.phone.replace(/[^0-9+]/g, '')}`}><Phone size={14} />{t('Appeler')}</a>}
              <span className="tiny muted">{profileParent.lastLoginAt
                ? t('Dernière connexion · {time}', { time: relativeTime(profileParent.lastLoginAt) })
                : t('Jamais connecté')}</span>
            </div>
          </Card>
          <section>
            <div className="section-head"><h2>{t('Enfants rattachés')} ({profileParent.children.length})</h2></div>
            {profileParent.children.length ? <div className="stack gap-8">
              {profileParent.children.map((child) => <Card key={child.id} className="card-pad">
                <div className="row gap-10" style={{ alignItems: 'center' }}>
                  <Avatar name={childLabel(child)} color="#1d4390" size="sm" />
                  <div className="grow">
                    <strong>{childLabel(child)}</strong>
                    <div className="tiny muted">{child.className ?? child.level ?? t('Classe non renseignée')} · {child.matricule}</div>
                  </div>
                  <Badge tone={child.status === 'actif' ? 'success' : 'warning'}>
                    {t(child.status === 'actif' ? 'Actif' : child.status === 'suspendu' ? 'Suspendu' : child.status)}
                  </Badge>
                </div>
              </Card>)}
            </div> : <p className="small muted">{t('Aucun enfant n’est actuellement rattaché à ce compte.')}</p>}
          </section>
        </div>}
      </Modal>

      <Modal
        open={Boolean(rejectingJoinRequest)}
        onClose={() => { if (!rejectJoinRequest.isPending) { setRejectingJoinRequest(null); setJoinRejectNote(''); } }}
        title={t('Refuser la demande de rattachement')}
        description={rejectingJoinRequest ? t('La demande de {name} sera refusée et aucun accès scolaire ne sera ouvert.', { name: rejectingJoinRequest.name }) : undefined}
        footer={(
          <>
            <Button variant="ghost" disabled={rejectJoinRequest.isPending}
              onClick={() => { setRejectingJoinRequest(null); setJoinRejectNote(''); }}>{t('Annuler')}</Button>
            <Button variant="danger" icon={UserX} loading={rejectJoinRequest.isPending}
              onClick={() => rejectingJoinRequest && rejectJoinRequest.mutate({ requestId: rejectingJoinRequest.id, note: joinRejectNote })}>
              {t('Confirmer le refus')}
            </Button>
          </>
        )}
      >
        <div className="stack gap-12">
          <p className="small muted">{t('L’adresse e-mail a été confirmée, mais cela ne donne pas à la personne l’accès aux données de l’établissement.')}</p>
          <Field label={t('Motif communiqué (facultatif)')}>
            <Textarea value={joinRejectNote} onChange={(event) => setJoinRejectNote(event.target.value)} maxLength={400} rows={3} />
          </Field>
        </div>
      </Modal>
    </>
  );
}
