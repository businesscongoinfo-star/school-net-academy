import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Check, CheckCircle2, Copy, KeyRound, Link2, Mail, MessageCircle, Phone,
  RefreshCw, Search, ShieldCheck, UserCheck, UserPlus, UserRound, UserX, Users,
} from 'lucide-react';
import { ApiError, get, patch, post } from '../lib/api';
import { relativeTime } from '../lib/format';
import { Avatar, Badge, Button, Card, EmptyState, Field, Input, PageHeader, StatCard, TableSkeleton } from '../components/ui';
import { Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { StaticText } from '../components/static-text';
import { useLanguage, translate } from '../lib/language';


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
  password: string;
  name?: string;
  phone?: string | null;
  mustChange?: boolean;
  loginUrl?: string;
};

type ParentAccess = {
  status: string;
  email: string | null;
  name: string | null;
  credentials: ParentCredentials | null;
  loginUrl: string;
  emailDelivery: { status: string; provider: string | null; error: string | null } | null;
  message: string | null;
};

type ParentsResponse = {
  school: { id: string; name: string } | null;
  items: ParentAccount[];
  contacts: Contact[];
  summary: { total: number; active: number; suspended: number; children: number; withoutAccount: number };
  loginUrl: string;
};

type StudentsResponse = { items: Child[] };

type ParentForm = { name: string; email: string; phone: string; studentIds: string[]; transferExisting: boolean };

const EMPTY_FORM: ParentForm = { name: '', email: '', phone: '', studentIds: [], transferExisting: false };
const validEmail = (value: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());

function credentialMessage(credentials: ParentCredentials, school: string) {
  return [
    `Bonjour ${credentials.name ?? ''}`.trim() + ',',
    `votre accès parent à School Net Academy — ${school} — est prêt.`,
    '',
    `Adresse : ${credentials.email}`,
    `Mot de passe provisoire : ${credentials.password}`,
    `Connexion : ${credentials.loginUrl ?? `${window.location.origin}/connexion`}`,
    '',
    'Conservez ces informations et changez votre mot de passe après la première connexion.',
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
  const [copied, setCopied] = useState(false);
  const [linkingParent, setLinkingParent] = useState<ParentAccount | null>(null);
  const [editingParent, setEditingParent] = useState<ParentAccount | null>(null);
  const [editContact, setEditContact] = useState({ name: '', phone: '' });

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
      if (result.parentAccess?.credentials) {
        setCredentials({ ...result.parentAccess.credentials, phone: result.parent.phone });
        setDelivery(result.parentAccess.emailDelivery);
        setCopied(false);
      } else {
        setCredentials(null);
        toast.success('Rattachement validé', `${result.linkedChildren} enfant(s) lié(s) au compte parent existant.`);
      }
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      queryClient.invalidateQueries({ queryKey: ['parents-students'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const linkChildren = useMutation({
    mutationFn: () => {
      if (!linkingParent) throw new Error('Compte parent manquant.');
      return post<{ parent: ParentAccount; linkedChildren: number }>(`/parents/${linkingParent.id}/children`, {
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
      toast.success('Association validée', `${result.linkedChildren} enfant(s) rattaché(s) à ${result.parent.name}.`);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const updateParent = useMutation({
    mutationFn: () => {
      if (!editingParent) throw new Error('Compte parent manquant.');
      return patch<{ parent: ParentAccount }>(`/parents/${editingParent.id}`, {
        name: editContact.name.trim(), phone: editContact.phone.trim() || null,
      });
    },
    onSuccess: () => {
      setEditingParent(null);
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      queryClient.invalidateQueries({ queryKey: ['parents-students'] });
      toast.success('Coordonnées mises à jour', 'Le compte parent et ses fiches enfants sont synchronisés.');
    },
    onError: (error: ApiError) => toast.error('Modification impossible', error.message),
  });

  const setParentStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'actif' | 'suspendu' }) => patch(`/parents/${id}`, { status }),
    onSuccess: (_result, variables) => {
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      toast.success(variables.status === 'suspendu' ? 'Accès parent suspendu' : 'Accès parent réactivé',
        variables.status === 'suspendu' ? 'Les sessions ouvertes sont révoquées immédiatement.' : 'Le parent peut à nouveau se connecter.');
    },
    onError: (error: ApiError) => toast.error('Modification impossible', error.message),
  });

  const resetPassword = useMutation({
    mutationFn: (id: string) => post<{ parent: ParentAccount; parentAccess: ParentAccess }>(`/parents/${id}/reset-password`),
    onSuccess: (result) => {
      setCredentials(result.parentAccess.credentials);
      setDelivery(result.parentAccess.emailDelivery);
      setCopied(false);
      queryClient.invalidateQueries({ queryKey: ['parents'] });
      toast.success('Nouvel accès généré', 'Le mot de passe précédent est remplacé. Transmettez ces identifiants au parent.');
    },
    onError: (error: ApiError) => toast.error('Réinitialisation impossible', error.message),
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
      await navigator.clipboard.writeText(credentialMessage(credentials, data?.school?.name ?? 'votre établissement'));
      setCopied(true);
      toast.success('Message copié', 'Collez-le dans WhatsApp, un SMS ou un e-mail.');
    } catch {
      toast.error('Copie impossible', 'Sélectionnez et copiez les identifiants affichés à l’écran.');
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
  const credentialText = credentials ? credentialMessage(credentials, data?.school?.name ?? 'votre établissement') : '';
  const candidateRows = students.filter((student) => {
    if (student.studentType === 'etudiant') return false;
    const term = studentSearch.trim().toLowerCase();
    return !term || [student.firstName, student.lastName, student.matricule, student.guardianName ?? '', student.guardianEmail ?? '', student.className ?? '']
      .some((value) => value.toLowerCase().includes(term));
  });
  const activeModal = formOpen || Boolean(linkingParent);
  const modalLoading = createParent.isPending || linkChildren.isPending;
  const selectedContactIsValid = validEmail(form.email);
  const currentParentError = parentsQuery.error instanceof ApiError ? parentsQuery.error.message : 'Vérifiez votre connexion puis actualisez la page.';

  return (
    <>
      <PageHeader
        title="Parents & familles"
        subtitle={data?.school?.name ? `Comptes parent de ${data.school.name} : coordonnées, enfants associés et accès.` : 'Consultez les familles, rattachez leurs enfants et contrôlez leurs accès.'}
        actions={(
          <>
            <Button icon={RefreshCw} variant="ghost" onClick={() => { parentsQuery.refetch(); studentsQuery.refetch(); }} loading={parentsQuery.isFetching || studentsQuery.isFetching}>{<StaticText source={"Actualiser"} />}</Button>
            <Button icon={UserPlus} variant="primary" onClick={() => openCreate()}>
              Ajouter un parent
            </Button>
          </>
        )}
      />

      {credentials && (
        <Card className="card-pad" style={{ marginBottom: 16, borderColor: delivery?.status === 'echec' ? 'var(--warning, #f59e0b)' : undefined }}>
          <div className="row gap-12" style={{ alignItems: 'flex-start', flexWrap: 'wrap' }}>
            <span className="empty-icon" style={{ margin: 0 }}><KeyRound size={18} /></span>
            <div className="grow" style={{ minWidth: 220 }}>
              <strong>Identifiants parents — affichés une seule fois</strong>
              <p className="small muted" style={{ marginTop: 4 }}>
                {delivery?.status === 'envoye'
                  ? 'Un courriel de bienvenue a été accepté par le service d’envoi. Remettez aussi les identifiants au parent si nécessaire.'
                  : delivery?.status === 'echec'
                    ? 'L’e-mail n’a pas été envoyé. Transmettez ces identifiants par WhatsApp ou en main propre.'
                    : 'Transmettez ces identifiants au parent. Il pourra consulter uniquement les enfants qui lui sont rattachés.'}
              </p>
              <div className="row gap-8" style={{ marginTop: 10, flexWrap: 'wrap' }}>
                <span className="pill-soft"><Mail size={13} /> {credentials.email}</span>
                <span className="pill-soft"><KeyRound size={13} /> {credentials.password}</span>
              </div>
              {delivery?.error && <p className="tiny muted" style={{ marginTop: 6 }}>Détail d’envoi : {delivery.error}</p>}
            </div>
            <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
              <Button icon={copied ? Check : Copy} onClick={copyCredentials}>{copied ? 'Copié' : 'Copier le message'}</Button>
              <Button icon={MessageCircle} variant="ghost" onClick={() => window.open(whatsappUrl(credentialText, credentials.phone), '_blank', 'noopener')}>
                WhatsApp
              </Button>
              <Button variant="ghost" onClick={() => { setCredentials(null); setDelivery(null); }}>{'Fermer'}</Button>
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

      {parentsQuery.isError ? (
        <Card className="card-pad">
          <EmptyState icon={AlertTriangle} title="Liste des parents indisponible" description={currentParentError}
            action={<Button variant="secondary" icon={RefreshCw} onClick={() => parentsQuery.refetch()}>{<StaticText source={"Réessayer"} />}</Button>} />
        </Card>
      ) : (
        <>
          <div ref={contactSectionRef} id="families-without-account">
          <Card style={{ marginBottom: 16 }}>
            <div className="card-head">
              <div>
                <h3>Familles sans accès</h3>
                <p className="card-sub">Les coordonnées viennent des fiches élèves. Créez un compte et choisissez les enfants à rattacher.</p>
              </div>
              <Badge tone={contacts.length ? 'warning' : 'success'}>{contacts.length} à traiter</Badge>
            </div>
            {parentsQuery.isLoading ? <div className="card-body"><TableSkeleton rows={3} cols={3} /></div> : contacts.length === 0 ? (
              <div className="card-body">
                <EmptyState icon={CheckCircle2} title="Tous les contacts ont un compte parent"
                  description="Les nouveaux élèves sans adresse e-mail du tuteur restent visibles dans la liste des élèves et peuvent être rattachés après ajout de l’adresse." />
              </div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Parent / tuteur</th><th>Enfants repérés</th><th>État du compte</th><th style={{ width: 170 }}>{<StaticText source={"Action"} />}</th></tr></thead>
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
                          ? <Badge tone="danger">Adresse déjà utilisée</Badge>
                          : validEmail(contact.email) ? <Badge tone="warning">Accès à créer</Badge> : <Badge tone="danger">E-mail invalide</Badge>}</td>
                        <td><Button size="sm" icon={UserPlus} variant="soft" disabled={contact.accountConflict || !validEmail(contact.email)} onClick={() => openCreate(contact)}>Créer l’accès</Button></td>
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
                <h3>Comptes parents</h3>
                <p className="card-sub">Chaque parent accède uniquement aux enfants associés à son compte.</p>
              </div>
              <Badge>{parents.length} compte{parents.length === 1 ? '' : 's'}</Badge>
            </div>
            <div className="table-toolbar">
              <div className="row gap-8" style={{ flex: 1 }}>
                <Search size={15} className="muted" />
                <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Rechercher un parent, un téléphone ou un enfant…" />
              </div>
            </div>
            {parentsQuery.isLoading ? <div className="card-body"><TableSkeleton rows={5} cols={4} /></div> : parents.length === 0 ? (
              <div className="card-body">
                <EmptyState icon={UserRound} title={search ? 'Aucun résultat' : 'Aucun compte parent'}
                  description={search ? 'Essayez un autre nom, une autre adresse ou un matricule.' : 'Ajoutez un parent et sélectionnez les enfants de votre établissement.'}
                  action={!search ? <Button icon={UserPlus} variant="primary" onClick={() => openCreate()}>Ajouter un parent</Button> : undefined} />
              </div>
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>{<StaticText source={"Parent"} />}</th><th>Enfants rattachés</th><th>Connexion / e-mail</th><th>{<StaticText source={"Statut"} />}</th><th style={{ minWidth: 250 }}>{<StaticText source={"Actions"} />}</th></tr></thead>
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
                          <div className="small">{parent.lastLoginAt ? `Dernière connexion ${relativeTime(parent.lastLoginAt)}` : 'Jamais connecté'}</div>
                          {parent.emailDelivery && <div className="tiny muted" title={parent.emailDelivery.error ?? undefined}>{<StaticText source={"E-mail : "} />}{parent.emailDelivery.status === 'envoye' ? 'envoyé' : parent.emailDelivery.status === 'en_attente' ? 'en attente' : parent.emailDelivery.status}
                          </div>}
                        </td>
                        <td>{parent.status === 'actif' ? <Badge tone="success">{<StaticText source={"Actif"} />}</Badge> : <Badge tone="danger">{<StaticText source={"Suspendu"} />}</Badge>}</td>
                        <td>
                          <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
                            <Button size="sm" variant="ghost" icon={Link2} onClick={() => openLink(parent)}>Associer des enfants</Button>
                            <Button size="sm" variant="ghost" icon={UserRound} onClick={() => { setEditingParent(parent); setEditContact({ name: parent.name, phone: parent.phone ?? '' }); }}>Coordonnées</Button>
                            <Button size="sm" variant="ghost" icon={KeyRound} disabled={parent.status !== 'actif'} loading={resetPassword.isPending && resetPassword.variables === parent.id} onClick={() => resetPassword.mutate(parent.id)}>Nouvel accès</Button>
                            {parent.status === 'actif'
                              ? <Button size="sm" variant="ghost" icon={UserX} onClick={() => setParentStatus.mutate({ id: parent.id, status: 'suspendu' })}>Bloquer</Button>
                              : <Button size="sm" variant="ghost" icon={UserCheck} onClick={() => setParentStatus.mutate({ id: parent.id, status: 'actif' })}>Réactiver</Button>}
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
        <div className="form-alert" role="status" style={{ marginTop: 12 }}>
          Impossible de charger la liste complète des élèves pour un nouveau rattachement. Actualisez la page puis réessayez.
        </div>
      )}

      {credentials && (
        <Card className="card-pad" style={{ marginTop: 16 }}>
          <div className="row gap-10" style={{ alignItems: 'center' }}><CheckCircle2 size={16} color="var(--success, #15803d)" /><strong>Le compte parent reste affiché dans la liste ci-dessus.</strong></div>
          <p className="tiny muted" style={{ marginTop: 6 }}>Fermez le bloc d’identifiants après les avoir transmis : ils ne pourront plus être consultés. En cas de perte, la direction peut générer un nouveau mot de passe.</p>
        </Card>
      )}

      <Modal
        open={activeModal}
        onClose={closeForm}
        title={linkingParent ? `Rattacher des enfants — ${linkingParent.name}` : 'Créer un accès parent'}
        description={linkingParent
          ? 'Sélectionnez un ou plusieurs élèves de votre établissement, puis validez l’association.'
          : 'Créez le compte de la famille, choisissez les enfants et validez le rattachement avant de remettre les identifiants.'}
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={closeForm} disabled={modalLoading}>{<StaticText source={"Annuler"} />}</Button>
            <Button variant="primary" icon={linkingParent ? Link2 : UserPlus} loading={modalLoading}
              disabled={studentsQuery.isLoading || studentsQuery.isError || form.studentIds.length === 0 || (!linkingParent && (!form.name.trim() || !selectedContactIsValid))}
              onClick={() => { setFormError(null); if (linkingParent) linkChildren.mutate(); else createParent.mutate(); }}>
              {linkingParent ? 'Valider le rattachement' : 'Créer le compte et valider'}
            </Button>
          </>
        )}
      >
        <div className="stack gap-16">
          {!linkingParent && (
            <div className="form-grid">
              <Field label="Nom complet du parent" required>
                <Input autoFocus value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Ex. Alice Nkodia" />
              </Field>
              <Field label={<StaticText source={"Adresse e-mail"} />} hint="Cette adresse servira d’identifiant de connexion." required>
                <Input type="email" autoComplete="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="parent@exemple.cg" />
              </Field>
              <Field label={<StaticText source={"Téléphone"} />} hint="Utilisé pour transmettre les accès par WhatsApp, si besoin.">
                <Input type="tel" value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+242 …" />
              </Field>
            </div>
          )}
          <div className="row gap-8" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
            <div><strong className="small">Enfants à rattacher</strong><p className="tiny muted">Cochez les élèves qui doivent apparaître dans l’espace de ce parent.</p></div>
            <Badge tone="primary">{form.studentIds.length} sélectionné{form.studentIds.length === 1 ? '' : 's'}</Badge>
          </div>
          <div className="row gap-8"><Search size={15} className="muted" /><Input value={studentSearch} onChange={(event) => setStudentSearch(event.target.value)} placeholder="Filtrer par nom, matricule, classe…" /></div>
          {studentsQuery.isLoading ? <TableSkeleton rows={4} cols={2} /> : candidateRows.length === 0 ? (
            <EmptyState icon={Users} title="Aucun élève trouvé" description="Modifiez le filtre ou vérifiez que les élèves sont inscrits dans cet établissement." />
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
                    {student.status !== 'actif' && <Badge tone="warning">{student.status}</Badge>}
                  </label>
                );
              })}
            </div>
          )}
          <label className="checkbox" style={{ alignItems: 'flex-start' }}>
            <input type="checkbox" checked={form.transferExisting} onChange={(event) => setForm({ ...form, transferExisting: event.target.checked })} />
            <span>Confirmer le transfert d’un enfant déjà rattaché à un autre parent ou à une autre adresse. Ne cochez cette case qu’après vérification avec la famille.</span>
          </label>
          {formError && <div className="form-alert" role="alert">{formError}</div>}
          {!linkingParent && <p className="tiny muted">Un compte existant dans le même établissement conserve son mot de passe. Vous pouvez générer de nouveaux identifiants depuis sa fiche parent.</p>}
        </div>
      </Modal>

      <Modal
        open={Boolean(editingParent)}
        onClose={() => setEditingParent(null)}
        title="Modifier les coordonnées du parent"
        description="Les coordonnées principales seront également mises à jour sur les fiches des enfants associés."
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
                  <Avatar name={childLabel(child)} color="#0f766e" size="sm" />
                  <div className="grow">
                    <strong>{childLabel(child)}</strong>
                    <div className="tiny muted">{child.className ?? child.level ?? 'Classe non renseignée'} · {child.matricule}</div>
                  </div>
                  <Badge tone={child.status === 'actif' ? 'success' : 'warning'}>{child.status}</Badge>
                </div>
              </Card>)}
            </div> : <p className="small muted">{t('Aucun enfant n’est actuellement rattaché à ce compte.')}</p>}
          </section>
        </div>}
      </Modal>
    </>
  );
}
