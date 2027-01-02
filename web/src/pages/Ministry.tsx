import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useState, type ReactNode } from 'react';
import { Building2, CreditCard, FileText, GraduationCap, Landmark, LayoutDashboard, LogOut, Megaphone, Pencil, Plus, ShieldCheck, Users } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, patch, post } from '../lib/api';
import { useAuth } from '../lib/auth';
import { Badge, Button, Card, EmptyState, Field, Input, Select, TableSkeleton } from '../components/ui';
import { useToast } from '../components/toast';
import { StaticText } from '../components/static-text';
import { AnnouncementsSection, ArretesSection, DossiersSection, ExamsSection, MemberCardsSection, type Permissions } from './ministry/CountrySections';
import { LevelBars } from '../components/charts';

/**
 * Espace ministère (/ministere) : établissements du pays ou de l'unité, contrôles,
 * ministères, rôles et membres. Le périmètre est fixé par le serveur (/api/ministry) :
 * cette page n'affiche que ce que le serveur renvoie.
 */

type Me = {
  ministry: { id: string; countryCode: string; countryName: string; name: string; status: 'actif' | 'suspendu' };
  membership: {
    level: 'pays' | 'ministere'; unitId: string | null; unitName: string | null;
    canManageUnits: boolean; canLinkSchools: boolean; canControl: boolean; canManageRoles: boolean; canManageMembers: boolean;
    permissions: string[];
  };
  stats: { schools: number; units: number; roles: number; members: number };
};
type School = { id: string; name: string; city: string | null; status: string; plan: string | null; units: string[] };
type Unit = { id: string; name: string; status: 'actif' | 'archive'; schools: number; roles: number; members: number };
type Role = { id: string; label: string; scope: string; unitId: string | null; status: 'actif' | 'archive'; permissions: string[]; builtin: boolean };
type PermissionItem = { key: string; label: string };
type Dashboard = {
  country: string;
  schools: { tenantId: string; name: string; status: string; units: string | null; students: number; teachers: number; classes: number;
    attendanceDate: string; attendanceRecorded: number; attendancePresent: number;
    lastControl: { status: string; note: string; at: string } | null }[];
  totals: { schools: number; students: number; teachers: number; classes: number };
  users: {
    totals: { total: number; active: number; suspended: number; neverConnected: number };
    items: MemberRow[];
  };
};
type MemberRow = Member & { unitName: string | null; roleLabel: string | null; lastLoginAt: string | null; createdAt: string };
type Member = { id: string; name: string; email: string; phone: string | null; status: 'actif' | 'suspendu'; unitId: string | null; roleId: string | null };
type SchoolDetail = {
  school: School;
  documents: { studentCards: { total: number; issued: number }; teacherCards: { total: number; issued: number } };
  controls: { id: string; status: string; note: string | null; createdAt: string; author: string | null }[];
  controlStatuses: string[];
};

type Tab = 'dashboard' | 'dossiers' | 'arretes' | 'schools' | 'examens' | 'annonces' | 'cartes' | 'units' | 'roles' | 'members';

const CONTROL_LABELS: Record<string, string> = {
  a_verifier: 'À vérifier',
  conforme: 'Conforme',
  anomalie: 'Anomalie',
};

export function MinistryPortal() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const { user, logout } = useAuth();
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<Tab>('dashboard');
  const [selectedSchool, setSelectedSchool] = useState<string | null>(null);

  const me = useQuery({ queryKey: ['ministry', 'me'], queryFn: () => get<Me>('/ministry/me') });
  const canManage = me.data?.membership.canManageUnits ?? false;
  const canControl = me.data?.membership.canControl ?? false;
  const canManageRoles = me.data?.membership.canManageRoles ?? false;
  const grantable = me.data?.membership.permissions ?? [];
  const onError = (fallback: string) => (err: unknown) => toastError(err instanceof ApiError ? err.message : __snaT(fallback));
  const refreshAll = () => { void queryClient.invalidateQueries({ queryKey: ['ministry'] }); };
  const countryPermissions: Permissions = me.data?.membership.permissions ?? [];
  const countryFeedback = { onError, onChanged: refreshAll, success };

  if (me.isError) {
    return (
      <div className="ministry-shell">
        <Card className="card-pad">
          <EmptyState
            title={__snaT('Espace ministère indisponible')}
            description={__snaT('Cet espace est indisponible ou votre accès a été suspendu. Contactez la super-administration.')}
            icon={Landmark}
          />
        </Card>
      </div>
    );
  }

  return (
    <div className="ministry-shell stack gap-16">
      <header className="ministry-gov-header">
        <div className="ministry-gov-brand">
          <span className="ministry-emblem" aria-hidden="true"><Landmark size={24} /></span>
          <div className="ministry-gov-titles">
            <p className="ministry-gov-eyebrow">
              {me.data?.ministry.countryName ?? '…'}<span aria-hidden="true"> · </span><StaticText source={"Espace officiel"} />
            </p>
            <h1>{me.data?.ministry.name ?? '…'}</h1>
            <p className="ministry-gov-sub">
              {me.data?.membership.unitName ? `${me.data.membership.unitName} · ` : ''}{user?.name}
            </p>
          </div>
        </div>
        <Button variant="ghost" icon={LogOut} className="ministry-gov-logout" onClick={() => { void logout(); }}>
          <StaticText source={"Déconnexion"} />
        </Button>
      </header>

      {me.data?.ministry.status === 'suspendu' && (
        <Card className="card-pad"><p className="small"><StaticText source={"Cet espace est suspendu : la lecture reste possible, aucune action n’est enregistrée."} /></p></Card>
      )}

      <nav className="ministry-tabs row gap-8 wrap" aria-label={__snaT('Sections')}>
        {([
          ['dashboard', 'Tableau de bord', LayoutDashboard],
          ['dossiers', 'Dossiers et élèves', GraduationCap],
          ['arretes', 'Numéros d’arrêté', FileText],
          ['schools', 'Contrôles', Building2],
          ['examens', 'Examens nationaux', FileText],
          ['annonces', 'Annonces du pays', Megaphone],
          ['cartes', 'Cartes', CreditCard],
          ['units', 'Ministères', Landmark],
          ['roles', 'Rôles', ShieldCheck],
          ['members', 'Membres', Users],
        ] as const).map(([id, label, Icon]) => (
          <Button key={id} size="sm" variant={tab === id ? 'primary' : 'ghost'} icon={Icon} onClick={() => setTab(id)}>
            {__snaT(label)}
          </Button>
        ))}
      </nav>

      {tab === 'dashboard' && <DashboardSection />}
      {tab === 'dossiers' && <DossiersSection permissions={countryPermissions} feedback={countryFeedback} />}
      {tab === 'arretes' && <ArretesSection permissions={countryPermissions} feedback={countryFeedback} />}
      {tab === 'examens' && <ExamsSection permissions={countryPermissions} feedback={countryFeedback} />}
      {tab === 'annonces' && <AnnouncementsSection permissions={countryPermissions} feedback={countryFeedback} />}
      {tab === 'cartes' && <MemberCardsSection permissions={countryPermissions} feedback={countryFeedback} />}
      {tab === 'schools' && <SchoolsSection selected={selectedSchool} onSelect={setSelectedSchool} onChanged={refreshAll} canControl={canControl} />}
      {tab === 'units' && <UnitsSection canManage={canManage} onError={onError} onChanged={refreshAll} success={success} />}
      {tab === 'roles' && <RolesSection canManage={canManageRoles} grantable={grantable} onError={onError} onChanged={refreshAll} success={success} />}
      {tab === 'members' && <MembersSection onError={onError} onChanged={refreshAll} success={success} />}
    </div>
  );
}

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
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

function DashboardSection() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const board = useQuery({ queryKey: ['ministry', 'dashboard'], queryFn: () => get<Dashboard>('/ministry/dashboard') });
  const [userSearch, setUserSearch] = useState('');
  const [userFilter, setUserFilter] = useState<'tous' | 'actif' | 'suspendu' | 'jamais'>('tous');
  if (board.isLoading) return <TableSkeleton rows={4} cols={5} />;
  const data = board.data;
  if (!data) return null;

  const recorded = data.schools.reduce((sum, school) => sum + school.attendanceRecorded, 0);
  const present = data.schools.reduce((sum, school) => sum + school.attendancePresent, 0);
  const presenceRate = recorded ? Math.round((present / recorded) * 100) : null;
  const uncontrolled = data.schools.filter((school) => !school.lastControl).length;
  const anomalies = data.schools.filter((school) => school.lastControl?.status === 'anomalie').length;

  const users = data.users;
  const query = userSearch.trim().toLowerCase();
  const visibleUsers = users.items.filter((user) => {
    if (userFilter === 'actif' && user.status !== 'actif') return false;
    if (userFilter === 'suspendu' && user.status === 'actif') return false;
    if (userFilter === 'jamais' && user.lastLoginAt) return false;
    if (!query) return true;
    return [user.name, user.email, user.unitName ?? '', user.roleLabel ?? ''].some((value) => value.toLowerCase().includes(query));
  });
  const byUnit = new Map<string, number>();
  users.items.forEach((user) => {
    const key = user.unitName ?? __snaT('Sans ministère');
    byUnit.set(key, (byUnit.get(key) ?? 0) + 1);
  });
  // Effectifs comparés des établissements du périmètre, pour le graphique 3D.
  const studentsBySchool = [...data.schools]
    .filter((school) => (school.students ?? 0) > 0)
    .sort((a, b) => (b.students ?? 0) - (a.students ?? 0))
    .slice(0, 8)
    .map((school) => ({ level: school.name, total: school.students ?? 0 }));

  return (
    <div className="stack gap-16">
      <div className="ministry-kpis">
        <div className="ministry-kpi"><span className="tiny muted"><StaticText source={"Établissements"} /></span><strong>{data.totals.schools}</strong></div>
        <div className="ministry-kpi"><span className="tiny muted"><StaticText source={"Élèves actifs"} /></span><strong>{data.totals.students}</strong></div>
        <div className="ministry-kpi"><span className="tiny muted"><StaticText source={"Enseignants actifs"} /></span><strong>{data.totals.teachers}</strong></div>
        <div className="ministry-kpi"><span className="tiny muted"><StaticText source={"Classes"} /></span><strong>{data.totals.classes}</strong></div>
        <div className="ministry-kpi">
          <span className="tiny muted"><StaticText source={"Présence du jour"} /></span>
          <strong>{presenceRate === null ? '—' : `${presenceRate} %`}</strong>
          <span className="tiny muted">{recorded ? `${present} / ${recorded}` : __snaT('Aucun appel saisi')}</span>
        </div>
        <div className={`ministry-kpi${uncontrolled + anomalies > 0 ? ' is-alert' : ''}`}>
          <span className="tiny muted"><StaticText source={"Contrôles à faire"} /></span>
          <strong>{uncontrolled + anomalies}</strong>
          <span className="tiny muted">{__snaT('{value1} jamais contrôlé(s) · {value2} anomalie(s)', { value1: uncontrolled, value2: anomalies })}</span>
        </div>
      </div>

      {studentsBySchool.length > 0 && (
        <Section title={__snaT('Élèves par établissement')}>
          <LevelBars data={studentsBySchool} />
        </Section>
      )}

      <Section title={__snaT('Établissements du périmètre')}>
        {data.schools.length === 0 ? (
          <p className="small muted"><StaticText source={"Aucun établissement dans votre périmètre."} /></p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th><StaticText source={"Établissement"} /></th>
                  <th className="right"><StaticText source={"Élèves"} /></th>
                  <th className="right"><StaticText source={"Enseignants"} /></th>
                  <th className="right"><StaticText source={"Classes"} /></th>
                  <th><StaticText source={"Présence du jour"} /></th>
                  <th><StaticText source={"Dernier contrôle"} /></th>
                </tr>
              </thead>
              <tbody>
                {data.schools.map((school) => (
                  <tr key={school.tenantId}>
                    <td><strong>{school.name}</strong>{school.units && <div className="tiny muted">{school.units}</div>}</td>
                    <td className="right">{school.students}</td>
                    <td className="right">{school.teachers}</td>
                    <td className="right">{school.classes}</td>
                    <td>{school.attendanceRecorded === 0
                      ? <span className="tiny muted"><StaticText source={"Aucun appel saisi"} /></span>
                      : <span>{school.attendancePresent} / {school.attendanceRecorded}</span>}</td>
                    <td>{school.lastControl
                      ? <span className="tiny">{__snaT(CONTROL_LABELS[school.lastControl.status] ?? school.lastControl.status)} · {new Date(school.lastControl.at).toLocaleDateString()}</span>
                      : <span className="tiny muted"><StaticText source={"Jamais contrôlé"} /></span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      <Section title={__snaT('Tous les utilisateurs du ministère ({value1})', { value1: users.totals.total })}>
        <div className="ministry-kpis compact">
          <div className="ministry-kpi"><span className="tiny muted"><StaticText source={"Comptes actifs"} /></span><strong>{users.totals.active}</strong></div>
          <div className={`ministry-kpi${users.totals.suspended ? ' is-alert' : ''}`}><span className="tiny muted"><StaticText source={"Comptes suspendus"} /></span><strong>{users.totals.suspended}</strong></div>
          <div className="ministry-kpi"><span className="tiny muted"><StaticText source={"Jamais connectés"} /></span><strong>{users.totals.neverConnected}</strong></div>
        </div>

        {byUnit.size > 0 && (
          <div className="ministry-chips" aria-label={__snaT('Répartition par ministère')}>
            {Array.from(byUnit.entries()).map(([unit, count]) => (
              <span key={unit} className="ministry-chip">{unit} · <strong>{count}</strong></span>
            ))}
          </div>
        )}

        <div className="ministry-toolbar">
          <Input type="search" value={userSearch} onChange={(event) => setUserSearch(event.target.value)} placeholder={__snaT('Rechercher par nom, e-mail, ministère ou rôle')} aria-label={__snaT('Rechercher un utilisateur')} />
          <Select value={userFilter} onChange={(event) => setUserFilter(event.target.value as typeof userFilter)} aria-label={__snaT('Filtrer les utilisateurs')}>
            <option value="tous">{__snaT('Tous les statuts')}</option>
            <option value="actif">{__snaT('Actifs')}</option>
            <option value="suspendu">{__snaT('Suspendus')}</option>
            <option value="jamais">{__snaT('Jamais connectés')}</option>
          </Select>
          <span className="tiny muted">{__snaT('{value1} affiché(s)', { value1: visibleUsers.length })}</span>
        </div>

        {visibleUsers.length === 0 ? (
          <p className="small muted"><StaticText source={"Aucun utilisateur ne correspond à ces critères."} /></p>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th><StaticText source={"Nom"} /></th>
                  <th><StaticText source={"Ministère"} /></th>
                  <th><StaticText source={"Rôle"} /></th>
                  <th><StaticText source={"Statut"} /></th>
                  <th><StaticText source={"Dernière connexion"} /></th>
                </tr>
              </thead>
              <tbody>
                {visibleUsers.map((user) => (
                  <tr key={user.id}>
                    <td><strong>{user.name}</strong><div className="tiny muted">{user.email}</div></td>
                    <td>{user.unitName ?? <span className="tiny muted"><StaticText source={"Sans ministère"} /></span>}</td>
                    <td>{user.roleLabel ?? <span className="tiny muted"><StaticText source={"Sans rôle"} /></span>}</td>
                    <td><Badge tone={user.status === 'actif' ? 'success' : 'danger'}>{user.status === 'actif' ? __snaT('Actif') : __snaT('Suspendu')}</Badge></td>
                    <td className="small">{user.lastLoginAt ? new Date(user.lastLoginAt).toLocaleString() : <span className="tiny muted"><StaticText source={"Jamais connecté"} /></span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>
    </div>
  );
}

function SchoolsSection({ selected, onSelect, onChanged, canControl }: { selected: string | null; onSelect: (id: string | null) => void; onChanged: () => void; canControl: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['ministry', 'schools'], queryFn: () => get<{ items: School[] }>('/ministry/schools') });
  const detail = useQuery({
    queryKey: ['ministry', 'schools', selected],
    queryFn: () => get<SchoolDetail>(`/ministry/schools/${selected}`),
    enabled: Boolean(selected),
  });
  const [draft, setDraft] = useState({ status: 'a_verifier', note: '' });
  const control = useMutation({
    mutationFn: () => post(`/ministry/schools/${selected}/controls`, { status: draft.status, note: draft.note || undefined }),
    onSuccess: () => {
      success(__snaT('Contrôle enregistré.'));
      setDraft({ status: 'a_verifier', note: '' });
      void queryClient.invalidateQueries({ queryKey: ['ministry', 'schools', selected] });
      onChanged();
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Contrôle impossible.')),
  });

  if (selected) {
    const d = detail.data;
    return (
      <Section
        title={d?.school.name ?? __snaT('Établissement')}
        action={<Button size="sm" variant="ghost" onClick={() => onSelect(null)}><StaticText source={"Retour à la liste"} /></Button>}
      >
        {detail.isLoading || !d ? <TableSkeleton rows={3} cols={3} /> : (
          <>
            <div className="small muted">{d.school.city ?? ''} · {d.school.plan ?? '—'} · {d.school.units.join(', ') || __snaT('Aucun ministère')}</div>
            <div className="grid grid-2">
              <Card className="card-pad">
                <strong><StaticText source={"Cartes élèves émises"} /></strong>
                <p className="small">{d.documents.studentCards.issued} / {d.documents.studentCards.total}</p>
              </Card>
              <Card className="card-pad">
                <strong><StaticText source={"Cartes enseignants émises"} /></strong>
                <p className="small">{d.documents.teacherCards.issued} / {d.documents.teacherCards.total}</p>
              </Card>
            </div>
            <div className="grid grid-3">
              <Field label={__snaT('Résultat du contrôle')}>
                <Select value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value })}>
                  {d.controlStatuses.map((status) => <option key={status} value={status}>{__snaT(CONTROL_LABELS[status] ?? status)}</option>)}
                </Select>
              </Field>
              <Field label={__snaT('Note (facultatif)')}>
                <Input value={draft.note} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
              </Field>
              <div className="row" style={{ alignItems: 'flex-end' }}>
                <Button variant="primary" size="sm" loading={control.isPending} disabled={!canControl} onClick={() => control.mutate()}>
                  <StaticText source={"Enregistrer le contrôle"} />
                </Button>
              </div>
            </div>
            <div className="stack gap-6">
              {d.controls.length === 0 && <p className="small muted"><StaticText source={"Aucun contrôle enregistré."} /></p>}
              {d.controls.map((item) => (
                <div key={item.id} className="small">
                  <strong>{__snaT(CONTROL_LABELS[item.status] ?? item.status)}</strong> · {new Date(item.createdAt).toLocaleDateString('fr-FR')}
                  {item.author ? ` · ${item.author}` : ''}{item.note ? ` — ${item.note}` : ''}
                </div>
              ))}
            </div>
          </>
        )}
      </Section>
    );
  }

  return (
    <Section title={__snaT('Établissements du périmètre')}>
      {list.isLoading ? <TableSkeleton rows={4} cols={4} /> : !list.data?.items.length ? (
        <EmptyState title={__snaT('Aucun établissement')} description={__snaT('Les établissements validés de votre périmètre apparaîtront ici.')} icon={Building2} />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th><StaticText source={"Établissement"} /></th>
                <th><StaticText source={"Ministère"} /></th>
                <th><StaticText source={"Statut"} /></th>
                <th />
              </tr>
            </thead>
            <tbody>
              {list.data.items.map((school) => (
                <tr key={school.id}>
                  <td><strong>{school.name}</strong><div className="tiny muted">{school.city ?? ''}</div></td>
                  <td>{school.units.join(', ') || '—'}</td>
                  <td><Badge tone={school.status === 'actif' ? 'success' : 'neutral'}>{school.status}</Badge></td>
                  <td className="right"><Button size="sm" variant="ghost" onClick={() => onSelect(school.id)}>{__snaT('Contrôler')}</Button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

function UnitsSection({ canManage, onError, onChanged, success }: {
  canManage: boolean; onError: (fallback: string) => (err: unknown) => void; onChanged: () => void; success: (message: string) => void;
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const list = useQuery({ queryKey: ['ministry', 'units'], queryFn: () => get<{ items: Unit[] }>('/ministry/units') });
  const [name, setName] = useState('');
  const create = useMutation({
    mutationFn: () => post('/ministry/units', { name }),
    onSuccess: () => { success(__snaT('Ministère ajouté.')); setName(''); onChanged(); },
    onError: onError('Ajout impossible.'),
  });
  const archive = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'actif' | 'archive' }) => patch(`/ministry/units/${id}`, { status }),
    onSuccess: () => onChanged(),
    onError: onError('Modification impossible.'),
  });
  return (
    <Section title={__snaT('Ministères')}>
      {list.isLoading ? <TableSkeleton rows={3} cols={4} /> : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th><StaticText source={"Ministère"} /></th><th className="right"><StaticText source={"Établissements"} /></th><th className="right"><StaticText source={"Membres"} /></th><th /></tr></thead>
            <tbody>
              {(list.data?.items ?? []).map((unit) => (
                <tr key={unit.id}>
                  <td><strong>{unit.name}</strong> <Badge tone={unit.status === 'archive' ? 'neutral' : 'success'}>{__snaT(unit.status === 'archive' ? 'Archivé' : 'Actif')}</Badge></td>
                  <td className="right">{unit.schools}</td>
                  <td className="right">{unit.members}</td>
                  <td className="right">
                    <Button size="sm" variant="ghost" disabled={!canManage} onClick={() => archive.mutate({ id: unit.id, status: unit.status === 'archive' ? 'actif' : 'archive' })}>
                      {__snaT(unit.status === 'archive' ? 'Réactiver' : 'Archiver')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canManage && (
        <div className="row gap-8 wrap">
          <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={__snaT('Nom du ministère')} style={{ maxWidth: 360 }} />
          <Button size="sm" icon={Plus} loading={create.isPending} disabled={name.trim().length < 2} onClick={() => create.mutate()}>
            <StaticText source={"Ajouter un ministère"} />
          </Button>
        </div>
      )}
    </Section>
  );
}

function PermissionChecklist({ items, value, onChange, grantable, disabled }: {
  items: PermissionItem[]; value: string[]; onChange: (next: string[]) => void; grantable: string[]; disabled?: boolean;
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  return (
    <div className="stack gap-8">
      {items.map((item) => {
        const allowed = grantable.includes(item.key);
        return (
          <label key={item.key} className="row gap-8 small" style={{ alignItems: 'flex-start', opacity: allowed ? 1 : 0.55 }}>
            <input
              type="checkbox"
              checked={value.includes(item.key) || item.key === 'voir'}
              disabled={disabled || item.key === 'voir' || !allowed}
              onChange={(event) => onChange(event.target.checked
                ? [...value, item.key]
                : value.filter((key) => key !== item.key))}
            />
            <span>{__snaT(item.label)}</span>
          </label>
        );
      })}
    </div>
  );
}

function RolesSection({ canManage, grantable, onError, onChanged, success }: {
  canManage: boolean; grantable: string[]; onError: (fallback: string) => (err: unknown) => void; onChanged: () => void; success: (message: string) => void;
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const list = useQuery({ queryKey: ['ministry', 'roles'], queryFn: () => get<{ items: Role[] }>('/ministry/roles') });
  const units = useQuery({ queryKey: ['ministry', 'units'], queryFn: () => get<{ items: Unit[] }>('/ministry/units') });
  const catalog = useQuery({ queryKey: ['ministry', 'permissions'], queryFn: () => get<{ items: PermissionItem[] }>('/ministry/permissions') });
  const [form, setForm] = useState({ label: '', scope: '', unitId: '' });
  const [newPermissions, setNewPermissions] = useState<string[]>([]);
  const [editing, setEditing] = useState<{ id: string; permissions: string[] } | null>(null);
  const create = useMutation({
    mutationFn: () => post('/ministry/roles', {
      label: form.label, scope: form.scope || undefined, unitId: form.unitId || null, permissions: newPermissions,
    }),
    onSuccess: () => { success(__snaT('Rôle créé.')); setForm({ label: '', scope: '', unitId: '' }); setNewPermissions([]); onChanged(); },
    onError: onError('Création impossible.'),
  });
  const setStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'actif' | 'archive' }) => patch(`/ministry/roles/${id}`, { status }),
    onSuccess: () => onChanged(),
    onError: onError('Modification impossible.'),
  });
  const savePermissions = useMutation({
    mutationFn: ({ id, permissions }: { id: string; permissions: string[] }) => patch(`/ministry/roles/${id}`, { permissions }),
    onSuccess: () => { success(__snaT('Permissions enregistrées.')); setEditing(null); onChanged(); },
    onError: onError('Modification impossible.'),
  });
  const unitName = (id: string | null) => (id ? (units.data?.items.find((unit) => unit.id === id)?.name ?? '—') : __snaT('Tout le pays'));
  const labelOf = (key: string) => __snaT(catalog.data?.items.find((item) => item.key === key)?.label ?? key);
  return (
    <Section title={__snaT('Rôles')}>
      {list.isLoading ? <TableSkeleton rows={3} cols={3} /> : !list.data?.items.length ? (
        <p className="small muted"><StaticText source={"Aucun rôle défini."} /></p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th><StaticText source={"Rôle"} /></th><th><StaticText source={"Portée"} /></th><th><StaticText source={"Permissions"} /></th><th /></tr></thead>
            <tbody>
              {list.data.items.map((role) => (
                <tr key={role.id}>
                  <td><strong>{role.label}</strong>{role.builtin && <div className="tiny muted"><StaticText source={"Rôle intégré"} /></div>}{role.scope && <div className="tiny muted">{role.scope}</div>}</td>
                  <td>{unitName(role.unitId)}</td>
                  <td className="small">
                    {editing?.id === role.id ? (
                      <div className="stack gap-8">
                        <PermissionChecklist items={catalog.data?.items ?? []} value={editing.permissions} grantable={grantable} onChange={(next) => setEditing({ id: role.id, permissions: next })} />
                        <div className="row gap-8">
                          <Button size="sm" variant="primary" loading={savePermissions.isPending} onClick={() => savePermissions.mutate({ id: role.id, permissions: editing.permissions })}>
                            <StaticText source={"Enregistrer"} />
                          </Button>
                          <Button size="sm" variant="ghost" onClick={() => setEditing(null)}><StaticText source={"Annuler"} /></Button>
                        </div>
                      </div>
                    ) : (
                      <span>{role.permissions.filter((key) => key !== 'voir').map(labelOf).join(' · ') || __snaT('Consultation seule')}</span>
                    )}
                  </td>
                  <td className="right">
                    <div className="row gap-8" style={{ justifyContent: 'flex-end' }}>
                      {canManage && !role.builtin && editing?.id !== role.id && (
                        <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setEditing({ id: role.id, permissions: role.permissions })}>
                          <StaticText source={"Permissions"} />
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" disabled={!canManage || role.builtin} onClick={() => setStatus.mutate({ id: role.id, status: role.status === 'archive' ? 'actif' : 'archive' })}>
                        {__snaT(role.status === 'archive' ? 'Réactiver' : 'Archiver')}
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {canManage && (
        <div className="stack gap-12">
          <div className="grid grid-3">
            <Field label={__snaT('Nom du rôle')}><Input value={form.label} onChange={(event) => setForm({ ...form, label: event.target.value })} placeholder={__snaT('Préfet, Promoteur…')} /></Field>
            <Field label={__snaT('Mission (facultatif)')}><Input value={form.scope} onChange={(event) => setForm({ ...form, scope: event.target.value })} /></Field>
            <Field label={__snaT('Portée')}>
              <Select value={form.unitId} onChange={(event) => setForm({ ...form, unitId: event.target.value })}>
                <option value="">{__snaT('Tout le pays')}</option>
                {(units.data?.items ?? []).filter((unit) => unit.status === 'actif').map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
              </Select>
            </Field>
          </div>
          <Field label={__snaT('Permissions accordées')}>
            <PermissionChecklist items={catalog.data?.items ?? []} value={newPermissions} grantable={grantable} onChange={setNewPermissions} />
          </Field>
          <div className="row">
            <Button size="sm" icon={Plus} loading={create.isPending} disabled={form.label.trim().length < 2} onClick={() => create.mutate()}>
              <StaticText source={"Créer le rôle"} />
            </Button>
          </div>
        </div>
      )}
    </Section>
  );
}

function MembersSection({ onError, onChanged, success }: {
  onError: (fallback: string) => (err: unknown) => void; onChanged: () => void; success: (message: string) => void;
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const list = useQuery({ queryKey: ['ministry', 'members'], queryFn: () => get<{ items: Member[] }>('/ministry/members') });
  const roles = useQuery({ queryKey: ['ministry', 'roles'], queryFn: () => get<{ items: Role[] }>('/ministry/roles') });
  const units = useQuery({ queryKey: ['ministry', 'units'], queryFn: () => get<{ items: Unit[] }>('/ministry/units') });
  const [form, setForm] = useState({ name: '', email: '', phone: '', unitId: '', roleId: '' });
  const [link, setLink] = useState<string | null>(null);
  const invite = useMutation({
    mutationFn: () => post<{ accessLink?: { url: string } | null }>('/ministry/members', {
      name: form.name, email: form.email, phone: form.phone || null, unitId: form.unitId || null, roleId: form.roleId || null,
    }),
    onSuccess: (result) => {
      success(__snaT('Membre invité.'));
      setLink(result.accessLink?.url ?? null);
      setForm({ name: '', email: '', phone: '', unitId: '', roleId: '' });
      onChanged();
    },
    onError: onError('Invitation impossible.'),
  });
  const update = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => patch(`/ministry/members/${id}`, body),
    onSuccess: () => onChanged(),
    onError: onError('Modification impossible.'),
  });
  return (
    <Section title={__snaT('Membres')}>
      {list.isLoading ? <TableSkeleton rows={3} cols={4} /> : !list.data?.items.length ? (
        <p className="small muted"><StaticText source={"Aucun membre invité."} /></p>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead><tr><th><StaticText source={"Membre"} /></th><th><StaticText source={"Ministère"} /></th><th><StaticText source={"Rôle"} /></th><th><StaticText source={"Statut"} /></th><th /></tr></thead>
            <tbody>
              {list.data.items.map((member) => (
                <tr key={member.id}>
                  <td><strong>{member.name}</strong><div className="tiny muted">{member.email}</div></td>
                  <td>
                    <Select value={member.unitId ?? ''} onChange={(event) => update.mutate({ id: member.id, body: { unitId: event.target.value || null } })} style={{ maxWidth: 180 }}>
                      <option value="">{__snaT('Espace pays')}</option>
                      {(units.data?.items ?? []).filter((unit) => unit.status === 'actif').map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                    </Select>
                  </td>
                  <td>
                    <Select value={member.roleId ?? ''} onChange={(event) => update.mutate({ id: member.id, body: { roleId: event.target.value || null } })} style={{ maxWidth: 180 }}>
                      <option value="">{__snaT('Sans rôle')}</option>
                      {(roles.data?.items ?? []).filter((role) => role.status === 'actif').map((role) => <option key={role.id} value={role.id}>{role.label}</option>)}
                    </Select>
                  </td>
                  <td><Badge tone={member.status === 'suspendu' ? 'danger' : 'success'}>{__snaT(member.status === 'suspendu' ? 'Suspendu' : 'Actif')}</Badge></td>
                  <td className="right">
                    <Button size="sm" variant="ghost" onClick={() => update.mutate({ id: member.id, body: { status: member.status === 'suspendu' ? 'actif' : 'suspendu' } })}>
                      {__snaT(member.status === 'suspendu' ? 'Réactiver' : 'Suspendre')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="grid grid-3">
        <Field label={__snaT('Nom complet')}><Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} /></Field>
        <Field label={__snaT('Adresse e-mail')}><Input type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} /></Field>
        <Field label={__snaT('Téléphone (facultatif)')}><Input value={form.phone} onChange={(event) => setForm({ ...form, phone: event.target.value })} /></Field>
        <Field label={__snaT('Ministère')}>
          <Select value={form.unitId} onChange={(event) => setForm({ ...form, unitId: event.target.value })}>
            <option value="">{__snaT('Espace pays')}</option>
            {(units.data?.items ?? []).filter((unit) => unit.status === 'actif').map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
          </Select>
        </Field>
        <Field label={__snaT('Rôle')}>
          <Select value={form.roleId} onChange={(event) => setForm({ ...form, roleId: event.target.value })}>
            <option value="">{__snaT('Sans rôle')}</option>
            {(roles.data?.items ?? []).filter((role) => role.status === 'actif').map((role) => <option key={role.id} value={role.id}>{role.label}</option>)}
          </Select>
        </Field>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Button size="sm" icon={Plus} loading={invite.isPending} disabled={form.name.trim().length < 2 || !form.email.includes('@')} onClick={() => invite.mutate()}>
            <StaticText source={"Inviter ce membre"} />
          </Button>
        </div>
      </div>
      {link && (
        <div className="callout success">
          <ShieldCheck size={16} aria-hidden />
          <div>
            <strong><StaticText source={"Lien d’accès personnel créé"} /></strong>
            <p className="small"><StaticText source={"Lien à usage unique, valable 72 heures : le membre choisit lui-même son mot de passe."} /></p>
            <code className="tiny" style={{ wordBreak: 'break-all' }}>{link}</code>
          </div>
        </div>
      )}
    </Section>
  );
}
