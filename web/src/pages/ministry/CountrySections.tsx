import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useMemo, useState, type FormEvent, type ReactNode } from 'react';
import { CreditCard, FileText, Megaphone, Plus, School, UserPlus } from 'lucide-react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { ApiError, get, patch, post } from '../../lib/api';
import { Badge, Button, Card, EmptyState, Field, Input, Select, Textarea, TableSkeleton } from '../../components/ui';
import { StaticText } from '../../components/static-text';

/**
 * Sections de l'espace pays : dossiers administratifs des établissements, numéros d'arrêté,
 * élèves et étudiants, examens nationaux, annonces du pays et cartes des membres.
 * Le serveur (/api/ministry) décide de tout : ces écrans n'affichent que ce qu'il renvoie
 * et n'envoient que des demandes que le périmètre autorise.
 */

export type Permissions = readonly string[];

export type Dossier = {
  id: string;
  name: string;
  email: string | null;
  phone: string | null;
  city: string | null;
  country: string;
  countryCode: string;
  status: string;
  plan: string | null;
  trialEndsAt: string | null;
  paidUntil: string | null;
  createdAt: string;
  arrete: { number: string | null; date: string | null; authority: string | null };
  units: { id: string; name: string }[];
  counts: { students: Record<string, number>; teachers: Record<string, number>; classes: number };
  lastControl: { status: string; note: string; at: string } | null;
};

type StudentRow = {
  id: string; matricule: string; firstName: string; lastName: string; gender: string; status: string;
  studentType: string; className: string | null; enrolledAt: string | null;
};

type Exam = {
  id: string; title: string; sessionLabel: string; level: string | null; examDate: string; startTime: string | null;
  durationMinutes: number | null; centreIds: string[]; notes: string | null; status: 'brouillon' | 'publie' | 'annule';
  publishedAt: string | null;
};

type Announcement = {
  id: string; title: string; body: string; status: 'brouillon' | 'publie' | 'archive'; publishedAt: string | null; updatedAt: string;
};

type MemberCard = {
  id: string; name: string; email: string; title: string | null; status: string; cardCode: string | null;
  cardIssuedAt: string | null; roleLabel: string | null; unitName: string | null;
};

type Translator = (text: string, values?: Readonly<Record<string, string | number>>) => string;
type Feedback = {
  onError: (fallback: string) => (err: unknown) => void;
  onChanged: () => void;
  success: (message: string) => void;
};

const STUDENT_STATUS_LABELS: Record<string, string> = {
  actif: 'Actif', suspendu: 'Suspendu', diplome: 'Diplômé', parti: 'Parti',
};
const EXAM_STATUS_LABELS: Record<string, string> = { brouillon: 'Brouillon', publie: 'Publié', annule: 'Annulé' };
const ANNOUNCEMENT_STATUS_LABELS: Record<string, string> = { brouillon: 'Brouillon', publie: 'Publié', archive: 'Archivé' };

function useT(): Translator {
  const language = useLanguageForStaticUI();
  return (text, values) => translateStaticUI(language, text, values);
}

function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value.length === 10 ? `${value}T00:00:00` : value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleDateString();
}

function errorText(err: unknown, fallback: string): string {
  return err instanceof ApiError ? err.message : fallback;
}

function Panel({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <Card>
      <div className="card-head">
        <h3>{title}</h3>
        {action}
      </div>
      <div className="card-body stack gap-12">{children}</div>
    </Card>
  );
}

/* ───────────── Dossiers administratifs et inscriptions ───────────── */

export function DossiersSection({ permissions, feedback }: { permissions: Permissions; feedback: Feedback }) {
  const __snaT = useT();
  const can = (key: string) => permissions.includes(key);
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const dossiers = useQuery({ queryKey: ['ministry', 'dossiers'], queryFn: () => get<{ items: Dossier[] }>('/ministry/dossiers') });
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (dossiers.data?.items ?? []).filter((item) => !needle
      || item.name.toLowerCase().includes(needle)
      || (item.arrete.number ?? '').toLowerCase().includes(needle));
  }, [dossiers.data, query]);

  return (
    <div className="stack gap-16">
      <Panel
        title={__snaT('Dossiers des établissements')}
        action={can('gerer_etablissements') ? (
          <Button size="sm" icon={Plus} onClick={() => setCreating((value) => !value)}>
            <StaticText source={creating ? 'Fermer' : 'Enregistrer un établissement'} />
          </Button>
        ) : undefined}
      >
        {creating && can('gerer_etablissements') && (
          <RegisterSchoolForm feedback={feedback} onDone={() => setCreating(false)} />
        )}
        <Field label={__snaT('Rechercher un établissement ou un numéro d’arrêté')}>
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={__snaT('Nom ou numéro d’arrêté')} />
        </Field>
        {dossiers.isLoading ? <TableSkeleton rows={4} cols={6} /> : !filtered.length ? (
          <EmptyState title={__snaT('Aucun établissement')} description={__snaT('Les établissements validés de votre périmètre apparaissent ici.')} icon={School} />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th><StaticText source={'Établissement'} /></th>
                  <th><StaticText source={'N° d’arrêté'} /></th>
                  <th><StaticText source={'Statut'} /></th>
                  <th className="right"><StaticText source={'Élèves'} /></th>
                  <th className="right"><StaticText source={'Enseignants'} /></th>
                  <th><StaticText source={'Dernier contrôle'} /></th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item) => (
                  <tr key={item.id} onClick={() => setSelectedId(item.id)} style={{ cursor: 'pointer' }} aria-selected={selectedId === item.id}>
                    <td><strong>{item.name}</strong><div className="tiny muted">{item.city ?? item.country}</div></td>
                    <td>{item.arrete.number ?? <span className="muted">{__snaT('Non attribué')}</span>}</td>
                    <td><Badge tone={item.status === 'suspendu' ? 'danger' : item.status === 'essai' ? 'warning' : 'success'}>{__snaT(item.status === 'suspendu' ? 'Suspendu' : item.status === 'essai' ? 'Essai' : 'Actif')}</Badge></td>
                    <td className="right">{item.counts.students.total ?? 0}</td>
                    <td className="right">{item.counts.teachers.total ?? 0}</td>
                    <td className="small">{item.lastControl ? __snaT(item.lastControl.status === 'conforme' ? 'Conforme' : item.lastControl.status === 'anomalie' ? 'Anomalie' : 'À vérifier') : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
      {selectedId && (
        <SchoolFolder key={selectedId} schoolId={selectedId} permissions={permissions} feedback={feedback} onClose={() => setSelectedId(null)} />
      )}
    </div>
  );
}

function RegisterSchoolForm({ feedback, onDone }: { feedback: Feedback; onDone: () => void }) {
  const __snaT = useT();
  const [form, setForm] = useState({
    name: '', email: '', phone: '', city: '', adminName: '', adminEmail: '', adminPhone: '',
    arreteNumber: '', arreteDate: '', arreteAuthority: '',
  });
  const [notice, setNotice] = useState<string | null>(null);
  const register = useMutation({
    mutationFn: () => post<{ emailStatus: string; accessLink?: { url: string } | null }>('/ministry/dossiers', {
      name: form.name, email: form.email || null, phone: form.phone || null, city: form.city || null,
      adminName: form.adminName, adminEmail: form.adminEmail, adminPhone: form.adminPhone || null,
      arreteNumber: form.arreteNumber || null, arreteDate: form.arreteDate || null, arreteAuthority: form.arreteAuthority || null,
    }),
    onSuccess: (result) => {
      feedback.success(__snaT('Établissement enregistré. Son administrateur a reçu un accès sécurisé.'));
      setNotice(result.emailStatus === 'echec' ? __snaT('L’e-mail d’accès n’a pas pu être envoyé : utilisez le lien ci-dessous.') : null);
      feedback.onChanged();
      onDone();
    },
    onError: feedback.onError('Enregistrement impossible.'),
  });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));
  const submit = (event: FormEvent) => { event.preventDefault(); register.mutate(); };
  return (
    <form className="stack gap-12" onSubmit={submit} aria-label={__snaT('Enregistrer un établissement')}>
      {notice && <p className="small">{notice}</p>}
      <div className="grid-2 gap-12">
        <Field label={__snaT('Nom de l’établissement')}><Input required value={form.name} onChange={set('name')} /></Field>
        <Field label={__snaT('Ville')}><Input value={form.city} onChange={set('city')} /></Field>
        <Field label={__snaT('E-mail de l’établissement')}><Input type="email" value={form.email} onChange={set('email')} /></Field>
        <Field label={__snaT('Téléphone de l’établissement')}><Input value={form.phone} onChange={set('phone')} /></Field>
        <Field label={__snaT('Nom du directeur (administrateur)')}><Input required value={form.adminName} onChange={set('adminName')} /></Field>
        <Field label={__snaT('E-mail du directeur (administrateur)')}><Input required type="email" value={form.adminEmail} onChange={set('adminEmail')} /></Field>
        <Field label={__snaT('Téléphone du directeur')}><Input value={form.adminPhone} onChange={set('adminPhone')} /></Field>
        <Field label={__snaT('Numéro d’arrêté d’ouverture')} hint={__snaT('Unique dans le pays.')}><Input value={form.arreteNumber} onChange={set('arreteNumber')} /></Field>
        <Field label={__snaT('Date de l’arrêté')}><Input type="date" value={form.arreteDate} onChange={set('arreteDate')} /></Field>
        <Field label={__snaT('Autorité signataire')}><Input value={form.arreteAuthority} onChange={set('arreteAuthority')} /></Field>
      </div>
      <div className="row gap-8">
        <Button type="submit" icon={Plus} loading={register.isPending}><StaticText source={'Enregistrer'} /></Button>
      </div>
    </form>
  );
}

function SchoolFolder({ schoolId, permissions, feedback, onClose }: {
  schoolId: string; permissions: Permissions; feedback: Feedback; onClose: () => void;
}) {
  const __snaT = useT();
  const can = (key: string) => permissions.includes(key);
  const detail = useQuery({ queryKey: ['ministry', 'dossier', schoolId], queryFn: () => get<{ school: Dossier }>(`/ministry/dossiers/${schoolId}`) });
  const school = detail.data?.school;
  if (detail.isLoading) return <Card className="card-pad"><TableSkeleton rows={3} cols={3} /></Card>;
  if (!school) return null;
  return (
    <div className="stack gap-16">
      <Panel title={school.name} action={<Button size="sm" variant="ghost" onClick={onClose}><StaticText source={'Fermer le dossier'} /></Button>}>
        <div className="row gap-16 wrap small">
          <span><strong>{__snaT('Arrêté')}</strong> : {school.arrete.number ?? __snaT('non attribué')} · {formatDate(school.arrete.date)}</span>
          <span><strong>{__snaT('Autorité')}</strong> : {school.arrete.authority ?? '—'}</span>
          <span><strong>{__snaT('Ministères')}</strong> : {school.units.map((unit) => unit.name).join(', ') || __snaT('Espace pays')}</span>
          <span><strong>{__snaT('Classes')}</strong> : {school.counts.classes}</span>
        </div>
        {can('gerer_etablissements') && <SchoolEditForm school={school} feedback={feedback} />}
        {can('gerer_etablissements') && <SchoolStatusForm school={school} feedback={feedback} />}
      </Panel>
      <StudentFolder schoolId={schoolId} permissions={permissions} feedback={feedback} />
    </div>
  );
}

function SchoolEditForm({ school, feedback }: { school: Dossier; feedback: Feedback }) {
  const __snaT = useT();
  const [form, setForm] = useState({
    name: school.name, email: school.email ?? '', phone: school.phone ?? '', city: school.city ?? '',
    arreteNumber: school.arrete.number ?? '', arreteDate: school.arrete.date ?? '', arreteAuthority: school.arrete.authority ?? '',
  });
  const save = useMutation({
    mutationFn: () => patch(`/ministry/dossiers/${school.id}`, {
      name: form.name, email: form.email || null, phone: form.phone || null, city: form.city || null,
      arreteNumber: form.arreteNumber || null, arreteDate: form.arreteDate || null, arreteAuthority: form.arreteAuthority || null,
    }),
    onSuccess: () => { feedback.success(__snaT('Dossier enregistré.')); feedback.onChanged(); },
    onError: feedback.onError('Enregistrement impossible.'),
  });
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));
  return (
    <form className="stack gap-12" onSubmit={(event) => { event.preventDefault(); save.mutate(); }}>
      <div className="grid-2 gap-12">
        <Field label={__snaT('Nom')}><Input required value={form.name} onChange={set('name')} /></Field>
        <Field label={__snaT('Ville')}><Input value={form.city} onChange={set('city')} /></Field>
        <Field label={__snaT('E-mail')}><Input type="email" value={form.email} onChange={set('email')} /></Field>
        <Field label={__snaT('Téléphone')}><Input value={form.phone} onChange={set('phone')} /></Field>
        <Field label={__snaT('N° d’arrêté')} hint={__snaT('Unique dans le pays.')}><Input value={form.arreteNumber} onChange={set('arreteNumber')} /></Field>
        <Field label={__snaT('Date de l’arrêté')}><Input type="date" value={form.arreteDate} onChange={set('arreteDate')} /></Field>
        <Field label={__snaT('Autorité signataire')}><Input value={form.arreteAuthority} onChange={set('arreteAuthority')} /></Field>
      </div>
      <div><Button type="submit" loading={save.isPending}><StaticText source={'Enregistrer le dossier'} /></Button></div>
    </form>
  );
}

function SchoolStatusForm({ school, feedback }: { school: Dossier; feedback: Feedback }) {
  const __snaT = useT();
  const [reason, setReason] = useState('');
  const suspended = school.status === 'suspendu';
  const change = useMutation({
    mutationFn: () => post(`/ministry/dossiers/${school.id}/statut`, { status: suspended ? 'actif' : 'suspendu', reason: reason || null }),
    onSuccess: () => { feedback.success(__snaT(suspended ? 'Établissement réactivé.' : 'Établissement suspendu.')); setReason(''); feedback.onChanged(); },
    onError: feedback.onError('Action impossible.'),
  });
  return (
    <div className="stack gap-8">
      {!suspended && (
        <Field label={__snaT('Motif de suspension')} hint={__snaT('Obligatoire : 5 caractères minimum, tracé dans le journal.')}>
          <Input value={reason} onChange={(event) => setReason(event.target.value)} />
        </Field>
      )}
      <div>
        <Button
          variant={suspended ? 'primary' : 'danger'}
          loading={change.isPending}
          disabled={!suspended && reason.trim().length < 5}
          onClick={() => change.mutate()}
        >
          <StaticText source={suspended ? 'Réactiver l’établissement' : 'Suspendre l’établissement'} />
        </Button>
      </div>
    </div>
  );
}

function StudentFolder({ schoolId, permissions, feedback }: { schoolId: string; permissions: Permissions; feedback: Feedback }) {
  const __snaT = useT();
  const can = (key: string) => permissions.includes(key);
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [showForm, setShowForm] = useState(false);
  const params = new URLSearchParams();
  if (q.trim()) params.set('q', q.trim());
  if (status) params.set('status', status);
  const students = useQuery({
    queryKey: ['ministry', 'dossier', schoolId, 'eleves', q, status],
    queryFn: () => get<{ items: StudentRow[] }>(`/ministry/dossiers/${schoolId}/eleves?${params.toString()}`),
  });
  const changeStatus = useMutation({
    mutationFn: ({ id, value }: { id: string; value: string }) => {
      const reason = value === 'suspendu' ? window.prompt(__snaT('Motif de suspension (5 caractères minimum)')) : null;
      if (value === 'suspendu' && (!reason || reason.trim().length < 5)) throw new ApiError(__snaT('Motif de suspension requis.'), 400);
      return patch(`/ministry/eleves/${id}/statut`, { status: value, reason });
    },
    onSuccess: () => { feedback.success(__snaT('Statut de l’élève mis à jour.')); feedback.onChanged(); void students.refetch(); },
    onError: feedback.onError('Modification impossible.'),
  });
  return (
    <Panel
      title={__snaT('Élèves et étudiants')}
      action={can('gerer_inscriptions') ? (
        <Button size="sm" icon={UserPlus} onClick={() => setShowForm((value) => !value)}>
          <StaticText source={showForm ? 'Fermer' : 'Inscrire un élève ou un étudiant'} />
        </Button>
      ) : undefined}
    >
      {showForm && can('gerer_inscriptions') && (
        <RegisterStudentForm schoolId={schoolId} feedback={feedback} onDone={() => { setShowForm(false); void students.refetch(); }} />
      )}
      <div className="row gap-8 wrap">
        <div style={{ flex: 1, minWidth: 200 }}>
          <Field label={__snaT('Rechercher')}>
            <Input value={q} onChange={(event) => setQ(event.target.value)} placeholder={__snaT('Nom ou matricule')} />
          </Field>
        </div>
        <div style={{ minWidth: 180 }}>
          <Field label={__snaT('Statut')}>
            <Select value={status} onChange={(event) => setStatus(event.target.value)}>
              <option value="">{__snaT('Tous')}</option>
              {Object.keys(STUDENT_STATUS_LABELS).map((key) => <option key={key} value={key}>{__snaT(STUDENT_STATUS_LABELS[key])}</option>)}
            </Select>
          </Field>
        </div>
      </div>
      {students.isLoading ? <TableSkeleton rows={4} cols={5} /> : !students.data?.items.length ? (
        <p className="small muted"><StaticText source={'Aucun élève ne correspond à cette recherche.'} /></p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th><StaticText source={'Élève'} /></th>
                <th><StaticText source={'Matricule'} /></th>
                <th><StaticText source={'Type'} /></th>
                <th><StaticText source={'Classe'} /></th>
                <th><StaticText source={'Statut'} /></th>
              </tr>
            </thead>
            <tbody>
              {students.data.items.map((student) => (
                <tr key={student.id}>
                  <td><strong>{student.lastName} {student.firstName}</strong></td>
                  <td className="small">{student.matricule}</td>
                  <td className="small">{__snaT(student.studentType === 'etudiant' ? 'Étudiant' : 'Élève')}</td>
                  <td className="small">{student.className ?? '—'}</td>
                  <td>
                    {can('gerer_inscriptions') ? (
                      <Select value={student.status} onChange={(event) => changeStatus.mutate({ id: student.id, value: event.target.value })} style={{ maxWidth: 160 }}>
                        {Object.keys(STUDENT_STATUS_LABELS).map((key) => <option key={key} value={key}>{__snaT(STUDENT_STATUS_LABELS[key])}</option>)}
                      </Select>
                    ) : <Badge tone={student.status === 'suspendu' ? 'danger' : 'neutral'}>{__snaT(STUDENT_STATUS_LABELS[student.status] ?? student.status)}</Badge>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

function RegisterStudentForm({ schoolId, feedback, onDone }: { schoolId: string; feedback: Feedback; onDone: () => void }) {
  const __snaT = useT();
  const [form, setForm] = useState({
    firstName: '', lastName: '', gender: 'F', studentType: 'eleve', birthDate: '',
    guardianName: '', guardianPhone: '', guardianEmail: '',
  });
  const register = useMutation({
    mutationFn: () => post<{ student: { matricule: string }; parentDelivery: { email: string | null } | null }>(`/ministry/dossiers/${schoolId}/eleves`, {
      firstName: form.firstName, lastName: form.lastName, gender: form.gender, studentType: form.studentType,
      birthDate: form.birthDate || null, guardianName: form.guardianName || null,
      guardianPhone: form.guardianPhone || null, guardianEmail: form.guardianEmail || null,
    }),
    onSuccess: (result) => {
      feedback.success(__snaT('Inscription enregistrée. Matricule : {matricule}', { matricule: result.student.matricule }));
      feedback.onChanged();
      onDone();
    },
    onError: feedback.onError('Inscription impossible.'),
  });
  const isStudent = form.studentType === 'etudiant';
  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));
  return (
    <form className="stack gap-12" onSubmit={(event) => { event.preventDefault(); register.mutate(); }} aria-label={__snaT('Inscrire un élève ou un étudiant')}>
      <div className="grid-2 gap-12">
        <Field label={__snaT('Type d’inscription')}>
          <Select value={form.studentType} onChange={set('studentType')}>
            <option value="eleve">{__snaT('Élève')}</option>
            <option value="etudiant">{__snaT('Étudiant')}</option>
          </Select>
        </Field>
        <Field label={__snaT('Sexe')}>
          <Select value={form.gender} onChange={set('gender')}>
            <option value="F">{__snaT('Féminin')}</option>
            <option value="M">{__snaT('Masculin')}</option>
          </Select>
        </Field>
        <Field label={__snaT('Prénom')}><Input required value={form.firstName} onChange={set('firstName')} /></Field>
        <Field label={__snaT('Nom')}><Input required value={form.lastName} onChange={set('lastName')} /></Field>
        <Field label={__snaT('Date de naissance')}><Input type="date" value={form.birthDate} onChange={set('birthDate')} /></Field>
        {!isStudent && (
          <>
            <Field label={__snaT('Nom du tuteur')}><Input value={form.guardianName} onChange={set('guardianName')} /></Field>
            <Field label={__snaT('Téléphone du tuteur')}><Input value={form.guardianPhone} onChange={set('guardianPhone')} /></Field>
            <Field label={__snaT('E-mail du tuteur')} hint={__snaT('Obligatoire : il reçoit son accès parent.')}>
              <Input required type="email" value={form.guardianEmail} onChange={set('guardianEmail')} />
            </Field>
          </>
        )}
      </div>
      <div><Button type="submit" icon={UserPlus} loading={register.isPending}><StaticText source={'Inscrire'} /></Button></div>
    </form>
  );
}

/* ───────────── Numéros d'arrêté : attribution en lot ───────────── */

export function ArretesSection({ permissions, feedback }: { permissions: Permissions; feedback: Feedback }) {
  const __snaT = useT();
  const canManage = permissions.includes('gerer_etablissements');
  const dossiers = useQuery({ queryKey: ['ministry', 'dossiers'], queryFn: () => get<{ items: Dossier[] }>('/ministry/dossiers') });
  const [drafts, setDrafts] = useState<Record<string, { number: string; date: string }>>({});
  const rows = (dossiers.data?.items ?? []).map((item) => ({
    item,
    number: drafts[item.id]?.number ?? item.arrete.number ?? '',
    date: drafts[item.id]?.date ?? item.arrete.date ?? '',
  }));
  const changed = rows.filter(({ item, number, date }) =>
    number !== (item.arrete.number ?? '') || date !== (item.arrete.date ?? ''));
  const distribute = useMutation({
    mutationFn: () => post<{ updated: number }>('/ministry/dossiers/arretes', {
      rows: changed.map(({ item, number, date }) => ({
        tenantId: item.id, arreteNumber: number.trim() || null, arreteDate: date || null,
      })),
    }),
    onSuccess: (result) => {
      feedback.success(__snaT('{count} numéro(s) d’arrêté enregistré(s).', { count: result.updated }));
      setDrafts({});
      feedback.onChanged();
    },
    onError: feedback.onError('Distribution impossible : aucun numéro n’a été enregistré.'),
  });
  return (
    <Panel
      title={__snaT('Numéros d’arrêté')}
      action={canManage ? (
        <Button size="sm" icon={FileText} disabled={!changed.length} loading={distribute.isPending} onClick={() => distribute.mutate()}>
          <StaticText source={'Enregistrer les modifications'} />
        </Button>
      ) : undefined}
    >
      <p className="small muted"><StaticText source={'Un numéro est unique dans le pays. La distribution est en un seul lot : si une ligne est refusée, aucune n’est enregistrée (200 lignes au maximum).'} /></p>
      {dossiers.isLoading ? <TableSkeleton rows={4} cols={3} /> : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th><StaticText source={'Établissement'} /></th>
                <th><StaticText source={'N° d’arrêté'} /></th>
                <th><StaticText source={'Date de l’arrêté'} /></th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ item, number, date }) => (
                <tr key={item.id}>
                  <td>{item.name}</td>
                  <td>
                    <Input
                      aria-label={__snaT('N° d’arrêté de {name}', { name: item.name })}
                      value={number}
                      disabled={!canManage}
                      onChange={(event) => setDrafts((current) => ({ ...current, [item.id]: { number: event.target.value, date } }))}
                      style={{ maxWidth: 200 }}
                    />
                  </td>
                  <td>
                    <Input
                      type="date"
                      aria-label={__snaT('Date de l’arrêté de {name}', { name: item.name })}
                      value={date}
                      disabled={!canManage}
                      onChange={(event) => setDrafts((current) => ({ ...current, [item.id]: { number, date: event.target.value } }))}
                      style={{ maxWidth: 180 }}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

/* ───────────── Examens nationaux ───────────── */

export function ExamsSection({ permissions, feedback }: { permissions: Permissions; feedback: Feedback }) {
  const __snaT = useT();
  const canManage = permissions.includes('examens_nationaux');
  const exams = useQuery({ queryKey: ['ministry', 'examens'], queryFn: () => get<{ items: Exam[] }>('/ministry/examens-nationaux') });
  const schools = useQuery({ queryKey: ['ministry', 'dossiers'], queryFn: () => get<{ items: Dossier[] }>('/ministry/dossiers') });
  const [form, setForm] = useState({
    title: '', sessionLabel: '', level: '', examDate: '', startTime: '', durationMinutes: '', notes: '', centreIds: [] as string[],
  });
  const create = useMutation({
    mutationFn: () => post('/ministry/examens-nationaux', {
      title: form.title, sessionLabel: form.sessionLabel, level: form.level || null, examDate: form.examDate,
      startTime: form.startTime || null, durationMinutes: form.durationMinutes ? Number(form.durationMinutes) : null,
      centreIds: form.centreIds, notes: form.notes || null,
    }),
    onSuccess: () => {
      feedback.success(__snaT('Examen programmé en brouillon. Publiez-le pour le rendre visible.'));
      setForm({ title: '', sessionLabel: '', level: '', examDate: '', startTime: '', durationMinutes: '', notes: '', centreIds: [] });
      feedback.onChanged();
    },
    onError: feedback.onError('Programmation impossible.'),
  });
  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => patch(`/ministry/examens-nationaux/${id}`, { status }),
    onSuccess: () => { feedback.success(__snaT('Statut de l’examen mis à jour.')); feedback.onChanged(); },
    onError: feedback.onError('Modification impossible.'),
  });
  const schoolName = (id: string) => (schools.data?.items ?? []).find((item) => item.id === id)?.name ?? id;
  const toggleCentre = (id: string) => setForm((current) => ({
    ...current, centreIds: current.centreIds.includes(id) ? current.centreIds.filter((value) => value !== id) : [...current.centreIds, id],
  }));
  const set = (key: 'title' | 'sessionLabel' | 'level' | 'examDate' | 'startTime' | 'durationMinutes' | 'notes') =>
    (event: { target: { value: string } }) => setForm((current) => ({ ...current, [key]: event.target.value }));
  return (
    <div className="stack gap-16">
      {canManage && (
        <Panel title={__snaT('Programmer un examen national')}>
          <form className="stack gap-12" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
            <div className="grid-2 gap-12">
              <Field label={__snaT('Intitulé')}><Input required value={form.title} onChange={set('title')} /></Field>
              <Field label={__snaT('Session')}><Input required value={form.sessionLabel} onChange={set('sessionLabel')} placeholder={__snaT('Session 2027')} /></Field>
              <Field label={__snaT('Niveau')}><Input value={form.level} onChange={set('level')} placeholder={__snaT('Terminale')} /></Field>
              <Field label={__snaT('Date de l’épreuve')}><Input required type="date" value={form.examDate} onChange={set('examDate')} /></Field>
              <Field label={__snaT('Heure de début')}><Input type="time" value={form.startTime} onChange={set('startTime')} /></Field>
              <Field label={__snaT('Durée (minutes)')} hint={__snaT('Entre 15 et 600.')}><Input type="number" min={15} max={600} value={form.durationMinutes} onChange={set('durationMinutes')} /></Field>
            </div>
            <fieldset className="stack gap-8" style={{ border: 0, padding: 0 }}>
              <legend className="small"><StaticText source={'Centres d’examen (établissements de votre périmètre)'} /></legend>
              <div className="row gap-12 wrap">
                {(schools.data?.items ?? []).map((item) => (
                  <label key={item.id} className="row gap-6 small">
                    <input type="checkbox" checked={form.centreIds.includes(item.id)} onChange={() => toggleCentre(item.id)} />
                    {item.name}
                  </label>
                ))}
              </div>
            </fieldset>
            <Field label={__snaT('Notes')}><Textarea rows={2} value={form.notes} onChange={set('notes')} /></Field>
            <div><Button type="submit" icon={Plus} loading={create.isPending}><StaticText source={'Programmer en brouillon'} /></Button></div>
          </form>
        </Panel>
      )}
      <Panel title={__snaT('Examens nationaux')}>
        {exams.isLoading ? <TableSkeleton rows={3} cols={5} /> : !exams.data?.items.length ? (
          <p className="small muted"><StaticText source={'Aucun examen national programmé.'} /></p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th><StaticText source={'Examen'} /></th>
                  <th><StaticText source={'Date'} /></th>
                  <th><StaticText source={'Centres'} /></th>
                  <th><StaticText source={'Statut'} /></th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {exams.data.items.map((exam) => (
                  <tr key={exam.id}>
                    <td><strong>{exam.title}</strong><div className="tiny muted">{exam.sessionLabel}{exam.level ? ` · ${exam.level}` : ''}</div></td>
                    <td className="small">{formatDate(exam.examDate)}{exam.startTime ? ` · ${exam.startTime}` : ''}</td>
                    <td className="small">{exam.centreIds.map(schoolName).join(', ') || '—'}</td>
                    <td><Badge tone={exam.status === 'publie' ? 'success' : exam.status === 'annule' ? 'danger' : 'neutral'}>{__snaT(EXAM_STATUS_LABELS[exam.status])}</Badge></td>
                    <td className="right">
                      {canManage && (
                        <div className="row gap-6" style={{ justifyContent: 'flex-end' }}>
                          {exam.status !== 'publie' && <Button size="sm" onClick={() => setStatus.mutate({ id: exam.id, status: 'publie' })}><StaticText source={'Publier'} /></Button>}
                          {exam.status !== 'annule' && <Button size="sm" variant="ghost" onClick={() => setStatus.mutate({ id: exam.id, status: 'annule' })}><StaticText source={'Annuler'} /></Button>}
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Panel>
    </div>
  );
}

/* ───────────── Annonces du pays ───────────── */

export function AnnouncementsSection({ permissions, feedback }: { permissions: Permissions; feedback: Feedback }) {
  const __snaT = useT();
  const canManage = permissions.includes('annonces_pays');
  const list = useQuery({ queryKey: ['ministry', 'annonces'], queryFn: () => get<{ items: Announcement[] }>('/ministry/annonces') });
  const [form, setForm] = useState({ title: '', body: '' });
  const create = useMutation({
    mutationFn: () => post('/ministry/annonces', form),
    onSuccess: () => { feedback.success(__snaT('Annonce enregistrée en brouillon.')); setForm({ title: '', body: '' }); feedback.onChanged(); },
    onError: feedback.onError('Enregistrement impossible.'),
  });
  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => patch(`/ministry/annonces/${id}`, { status }),
    onSuccess: () => { feedback.success(__snaT('Annonce mise à jour.')); feedback.onChanged(); },
    onError: feedback.onError('Modification impossible.'),
  });
  return (
    <div className="stack gap-16">
      {canManage && (
        <Panel title={__snaT('Rédiger une annonce pour le pays')}>
          <form className="stack gap-12" onSubmit={(event) => { event.preventDefault(); create.mutate(); }}>
            <Field label={__snaT('Titre')}><Input required value={form.title} onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))} /></Field>
            <Field label={__snaT('Texte')} hint={__snaT('Au moins 10 caractères.')}>
              <Textarea required rows={4} value={form.body} onChange={(event) => setForm((current) => ({ ...current, body: event.target.value }))} />
            </Field>
            <div><Button type="submit" icon={Megaphone} loading={create.isPending}><StaticText source={'Enregistrer en brouillon'} /></Button></div>
          </form>
        </Panel>
      )}
      <Panel title={__snaT('Annonces du pays')}>
        {list.isLoading ? <TableSkeleton rows={3} cols={3} /> : !list.data?.items.length ? (
          <p className="small muted"><StaticText source={'Aucune annonce pour le moment.'} /></p>
        ) : list.data.items.map((item) => (
          <div key={item.id} className="card card-pad stack gap-6">
            <div className="row gap-8 wrap" style={{ justifyContent: 'space-between' }}>
              <strong>{item.title}</strong>
              <Badge tone={item.status === 'publie' ? 'success' : 'neutral'}>{__snaT(ANNOUNCEMENT_STATUS_LABELS[item.status])}</Badge>
            </div>
            <p className="small" style={{ whiteSpace: 'pre-wrap', margin: 0 }}>{item.body}</p>
            <div className="tiny muted">{item.publishedAt ? `${__snaT('Publiée le')} ${formatDate(item.publishedAt)}` : __snaT('Non publiée')}</div>
            {canManage && (
              <div className="row gap-6">
                {item.status !== 'publie' && <Button size="sm" onClick={() => setStatus.mutate({ id: item.id, status: 'publie' })}><StaticText source={'Publier'} /></Button>}
                {item.status !== 'archive' && <Button size="sm" variant="ghost" onClick={() => setStatus.mutate({ id: item.id, status: 'archive' })}><StaticText source={'Archiver'} /></Button>}
              </div>
            )}
          </div>
        ))}
      </Panel>
    </div>
  );
}

/* ───────────── Cartes des membres du ministère ───────────── */

export function MemberCardsSection({ permissions, feedback }: { permissions: Permissions; feedback: Feedback }) {
  const __snaT = useT();
  const canIssue = permissions.includes('gerer_membres');
  const list = useQuery({ queryKey: ['ministry', 'cartes-membres'], queryFn: () => get<{ items: MemberCard[] }>('/ministry/cartes-membres') });
  const issue = useMutation({
    mutationFn: ({ id, reissue }: { id: string; reissue: boolean }) => post<{ card: { cardCode: string } }>(`/ministry/cartes-membres/${id}/emettre`, { reissue }),
    onSuccess: (result) => { feedback.success(__snaT('Carte émise : {code}', { code: result.card.cardCode })); feedback.onChanged(); },
    onError: feedback.onError('Émission impossible.'),
  });
  return (
    <Panel title={__snaT('Cartes des membres du ministère')}>
      <p className="small muted"><StaticText source={'Chaque personne qui travaille pour le ministère reçoit une carte avec un code vérifiable publiquement (nom, rôle et ministère uniquement).'} /></p>
      {list.isLoading ? <TableSkeleton rows={3} cols={4} /> : !list.data?.items.length ? (
        <p className="small muted"><StaticText source={'Aucun membre dans votre périmètre.'} /></p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th><StaticText source={'Membre'} /></th>
                <th><StaticText source={'Rôle'} /></th>
                <th><StaticText source={'Code de carte'} /></th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((member) => (
                <tr key={member.id}>
                  <td><strong>{member.name}</strong><div className="tiny muted">{member.unitName ?? __snaT('Espace pays')}</div></td>
                  <td className="small">{member.roleLabel ?? member.title ?? '—'}</td>
                  <td className="small">{member.cardCode ? <code>{member.cardCode}</code> : <span className="muted">{__snaT('Aucune carte')}</span>}</td>
                  <td className="right">
                    {canIssue && member.status === 'actif' && (
                      <Button size="sm" variant={member.cardCode ? 'ghost' : 'primary'} icon={CreditCard} loading={issue.isPending}
                        onClick={() => issue.mutate({ id: member.id, reissue: Boolean(member.cardCode) })}>
                        <StaticText source={member.cardCode ? 'Renouveler' : 'Émettre la carte'} />
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Panel>
  );
}

