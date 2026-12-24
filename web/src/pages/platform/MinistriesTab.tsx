import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { Building2, Landmark, Pause, Play, Plus, ShieldCheck, Users } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, patch, post } from '../../lib/api';
import {
  Badge, Button, Card, EmptyState, Field, Input, Select, TableSkeleton,
} from '../../components/ui';
import { useToast } from '../../components/toast';
import { StaticText } from '../../components/static-text';

type MinistryItem = {
  id: string; countryCode: string; countryName: string; name: string; contactEmail: string | null;
  status: 'actif' | 'suspendu'; units: number; members: number; schools: number;
};
type MinistryUnit = { id: string; name: string; status: 'actif' | 'archive'; schools: number; roles: number; members: number };
type MinistryRole = { id: string; label: string; scope: string; unitId: string | null; status: 'actif' | 'archive'; permissions: string[]; builtin: boolean };
type PermissionItem = { key: string; label: string };
type MinistryMember = {
  id: string; name: string; email: string; phone: string | null; status: 'actif' | 'suspendu';
  unitId: string | null; roleId: string | null; unitName: string | null; roleLabel: string | null;
};
type MinistrySchool = { id: string; name: string; status: string; plan: string | null; units: string[] };
type MinistryOverview = {
  ministry: MinistryItem & { createdAt: string };
  units: MinistryUnit[];
  roles: MinistryRole[];
  members: MinistryMember[];
  schools: MinistrySchool[];
};

/**
 * Espaces ministères par pays (super-administration).
 * La plateforme contrôle tout : création de l'espace, ministères, établissements liés,
 * rôles et membres. Un membre ministère ne voit que son périmètre (côté serveur).
 */
export function MinistriesTab({ canWrite }: { canWrite: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState({ countryCode: '', name: '', contactEmail: '' });
  const [unitName, setUnitName] = useState('');
  const [roleForm, setRoleForm] = useState({ label: '', scope: '', unitId: '' });
  const [rolePermissions, setRolePermissions] = useState<string[]>(['voir']);
  const permissionCatalog = useQuery({ queryKey: ['platform', 'ministries-permissions'], queryFn: () => get<{ items: PermissionItem[] }>('/platform/ministries-permissions') });
  const permissionLabel = (key: string) => __snaT(permissionCatalog.data?.items.find((item) => item.key === key)?.label ?? key);
  const [inviteForm, setInviteForm] = useState({ name: '', email: '', phone: '', unitId: '', roleId: '' });
  const [tempLink, setTempLink] = useState<{ url: string; expiresAt: string } | null>(null);

  const list = useQuery({
    queryKey: ['platform', 'ministries'],
    queryFn: () => get<{ items: MinistryItem[]; countries: { code: string; name: string }[] }>('/platform/ministries'),
  });
  const detail = useQuery({
    queryKey: ['platform', 'ministries', selectedId],
    queryFn: () => get<MinistryOverview>(`/platform/ministries/${selectedId}`),
    enabled: Boolean(selectedId),
  });

  const refresh = () => {
    void queryClient.invalidateQueries({ queryKey: ['platform', 'ministries'] });
  };
  const onError = (fallback: string) => (err: unknown) => toastError(err instanceof ApiError ? err.message : __snaT(fallback));

  const create = useMutation({
    mutationFn: () => post<{ ministry: MinistryItem }>('/platform/ministries', {
      countryCode: form.countryCode, name: form.name, contactEmail: form.contactEmail || null,
    }),
    onSuccess: (result) => {
      success(__snaT('Espace créé pour {value1}.', { value1: result.ministry.countryName }));
      setForm({ countryCode: '', name: '', contactEmail: '' });
      setSelectedId(result.ministry.id);
      refresh();
    },
    onError: onError('Création impossible.'),
  });

  const setMinistryStatus = useMutation({
    mutationFn: (status: 'actif' | 'suspendu') => patch(`/platform/ministries/${selectedId}`, { status }),
    onSuccess: () => { success(__snaT('Espace mis à jour.')); void detail.refetch(); refresh(); },
    onError: onError('Modification impossible.'),
  });

  const addUnit = useMutation({
    mutationFn: () => post(`/platform/ministries/${selectedId}/units`, { name: unitName }),
    onSuccess: () => { success(__snaT('Ministère ajouté.')); setUnitName(''); void detail.refetch(); refresh(); },
    onError: onError('Ajout impossible.'),
  });

  const setUnitStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'actif' | 'archive' }) => patch(`/platform/ministries/${selectedId}/units/${id}`, { status }),
    onSuccess: () => { void detail.refetch(); refresh(); },
    onError: onError('Modification impossible.'),
  });

  const linkSchool = useMutation({
    mutationFn: ({ unitId, tenantId }: { unitId: string; tenantId: string }) => post(`/platform/ministries/${selectedId}/units/${unitId}/schools`, { tenantId }),
    onSuccess: () => { success(__snaT('Établissement lié au ministère.')); void detail.refetch(); refresh(); },
    onError: onError('Liaison impossible.'),
  });

  const unlinkSchool = useMutation({
    mutationFn: ({ unitId, tenantId }: { unitId: string; tenantId: string }) => del(`/platform/ministries/${selectedId}/units/${unitId}/schools/${tenantId}`),
    onSuccess: () => { success(__snaT('Établissement retiré du ministère.')); void detail.refetch(); refresh(); },
    onError: onError('Retrait impossible.'),
  });

  const addRole = useMutation({
    mutationFn: () => post(`/platform/ministries/${selectedId}/roles`, {
      label: roleForm.label, scope: roleForm.scope || undefined, unitId: roleForm.unitId || null, permissions: rolePermissions,
    }),
    onSuccess: () => { success(__snaT('Rôle créé.')); setRoleForm({ label: '', scope: '', unitId: '' }); setRolePermissions(['voir']); void detail.refetch(); },
    onError: onError('Création impossible.'),
  });

  const setRoleStatus = useMutation({
    mutationFn: ({ id, status }: { id: string; status: 'actif' | 'archive' }) => patch(`/platform/ministries/${selectedId}/roles/${id}`, { status }),
    onSuccess: () => { void detail.refetch(); },
    onError: onError('Modification impossible.'),
  });

  const invite = useMutation({
    mutationFn: () => post<{ accessLink?: { url: string; expiresAt: string } | null }>(`/platform/ministries/${selectedId}/members`, {
      name: inviteForm.name, email: inviteForm.email, phone: inviteForm.phone || null,
      unitId: inviteForm.unitId || null, roleId: inviteForm.roleId || null,
    }),
    onSuccess: (result) => {
      success(__snaT('Membre invité.'));
      setTempLink(result.accessLink ?? null);
      setInviteForm({ name: '', email: '', phone: '', unitId: '', roleId: '' });
      void detail.refetch(); refresh();
    },
    onError: onError('Invitation impossible.'),
  });

  const updateMember = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) => patch(`/platform/ministries/${selectedId}/members/${id}`, body),
    onSuccess: () => { success(__snaT('Membre mis à jour.')); void detail.refetch(); refresh(); },
    onError: onError('Modification impossible.'),
  });

  const countries = list.data?.countries ?? [];
  const taken = new Set((list.data?.items ?? []).map((item) => item.countryCode));
  const freeCountries = countries.filter((country) => !taken.has(country.code));
  const overview = detail.data;
  const activeUnits = overview?.units.filter((unit) => unit.status === 'actif') ?? [];

  return (
    <div className="stack gap-16">
      <Card>
        <div className="card-head">
          <h3><StaticText source={"Espaces ministères par pays"} /></h3>
          <Badge tone="neutral">{list.data?.items.length ?? 0}</Badge>
        </div>
        <div className="card-body stack gap-12">
          <p className="small muted"><StaticText source={"Un espace par pays. Le ministère voit les établissements validés de son pays ; chaque ministère créé dans l’espace ne voit que ses établissements liés. La super-administration contrôle tout."} /></p>
          <div className="grid grid-3">
            <Field label={__snaT('Pays')}>
              <Select value={form.countryCode} onChange={(event) => setForm({ ...form, countryCode: event.target.value })} disabled={!canWrite}>
                <option value="">{__snaT('Choisir un pays')}</option>
                {freeCountries.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}
              </Select>
            </Field>
            <Field label={__snaT('Nom de l’espace')}>
              <Input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder={__snaT('Ministère de l’Éducation')} disabled={!canWrite} />
            </Field>
            <Field label={__snaT('E-mail de contact (facultatif)')}>
              <Input type="email" value={form.contactEmail} onChange={(event) => setForm({ ...form, contactEmail: event.target.value })} disabled={!canWrite} />
            </Field>
          </div>
          <div>
            <Button
              variant="primary"
              size="sm"
              icon={Plus}
              loading={create.isPending}
              disabled={!canWrite || !form.countryCode || form.name.trim().length < 2}
              onClick={() => create.mutate()}
            >
              <StaticText source={"Créer l’espace du pays"} />
            </Button>
          </div>
        </div>
      </Card>

      <Card>
        <div className="card-head">
          <h3><StaticText source={"Espaces existants"} /></h3>
        </div>
        {list.isLoading ? (
          <div className="card-body"><TableSkeleton rows={3} cols={5} /></div>
        ) : !list.data?.items.length ? (
          <div className="card-body"><EmptyState title={__snaT('Aucun espace ministère')} description={__snaT('Créez l’espace d’un pays pour y donner accès à son ministère.')} icon={Landmark} /></div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th><StaticText source={"Pays"} /></th>
                  <th><StaticText source={"Espace"} /></th>
                  <th><StaticText source={"Statut"} /></th>
                  <th className="right"><StaticText source={"Ministères"} /></th>
                  <th className="right"><StaticText source={"Établissements"} /></th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.data.items.map((item) => (
                  <tr key={item.id} className={selectedId === item.id ? 'is-selected' : undefined}>
                    <td><strong>{item.countryName}</strong></td>
                    <td>{item.name}</td>
                    <td><Badge tone={item.status === 'suspendu' ? 'danger' : 'success'} dot>{__snaT(item.status === 'suspendu' ? 'Suspendu' : 'Actif')}</Badge></td>
                    <td className="right">{item.units}</td>
                    <td className="right">{item.schools}</td>
                    <td className="right">
                      <Button size="sm" variant={selectedId === item.id ? 'secondary' : 'ghost'} onClick={() => { setSelectedId(item.id); setTempLink(null); }}>
                        {__snaT(selectedId === item.id ? 'Ouvert' : 'Ouvrir')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {selectedId && detail.isLoading && <Card className="card-pad"><TableSkeleton rows={4} cols={4} /></Card>}

      {overview && (
        <>
          <Card>
            <div className="card-head">
              <h3><Landmark size={16} aria-hidden /> {overview.ministry.name} · {overview.ministry.countryName}</h3>
              <Button
                size="sm"
                variant={overview.ministry.status === 'suspendu' ? 'primary' : 'ghost'}
                icon={overview.ministry.status === 'suspendu' ? Play : Pause}
                disabled={!canWrite}
                loading={setMinistryStatus.isPending}
                onClick={() => setMinistryStatus.mutate(overview.ministry.status === 'suspendu' ? 'actif' : 'suspendu')}
              >
                {__snaT(overview.ministry.status === 'suspendu' ? 'Réactiver l’espace' : 'Suspendre l’espace')}
              </Button>
            </div>
            <div className="card-body small muted">
              <StaticText source={"Suspendre l’espace coupe l’accès de tous ses membres ; leurs données restent conservées."} />
            </div>
          </Card>

          <Card>
            <div className="card-head">
              <h3><Building2 size={16} aria-hidden /> <StaticText source={"Ministères et établissements liés"} /></h3>
            </div>
            <div className="card-body stack gap-12">
              {overview.units.length === 0 && <p className="small muted"><StaticText source={"Aucun ministère pour le moment."} /></p>}
              {overview.units.map((unit) => {
                const linked = overview.schools.filter((school) => school.units.includes(unit.name));
                const candidates = overview.schools.filter((school) => !school.units.includes(unit.name));
                return (
                  <div key={unit.id} className="stack gap-8" style={{ padding: 12, border: '1px solid var(--line)', borderRadius: 12 }}>
                    <div className="row gap-8 wrap" style={{ alignItems: 'center' }}>
                      <strong>{unit.name}</strong>
                      <Badge tone={unit.status === 'archive' ? 'neutral' : 'success'}>{__snaT(unit.status === 'archive' ? 'Archivé' : 'Actif')}</Badge>
                      <span className="tiny muted">{unit.schools} {__snaT('établissement(s)')} · {unit.roles} {__snaT('rôle(s)')} · {unit.members} {__snaT('membre(s)')}</span>
                      <span className="grow" />
                      <Button size="sm" variant="ghost" disabled={!canWrite} loading={setUnitStatus.isPending}
                        onClick={() => setUnitStatus.mutate({ id: unit.id, status: unit.status === 'archive' ? 'actif' : 'archive' })}>
                        {__snaT(unit.status === 'archive' ? 'Réactiver' : 'Archiver')}
                      </Button>
                    </div>
                    <div className="row gap-6 wrap">
                      {linked.length === 0 && <span className="tiny muted"><StaticText source={"Aucun établissement lié."} /></span>}
                      {linked.map((school) => (
                        <span key={school.id} className="pill-soft row gap-6" style={{ alignItems: 'center' }}>
                          {school.name}
                          <button type="button" className="link-button" disabled={!canWrite} aria-label={__snaT('Retirer {value1}', { value1: school.name })}
                            onClick={() => unlinkSchool.mutate({ unitId: unit.id, tenantId: school.id })}>×</button>
                        </span>
                      ))}
                    </div>
                    {candidates.length > 0 && unit.status === 'actif' && (
                      <Select
                        value=""
                        disabled={!canWrite}
                        onChange={(event) => { if (event.target.value) linkSchool.mutate({ unitId: unit.id, tenantId: event.target.value }); }}
                        aria-label={__snaT('Lier un établissement à {value1}', { value1: unit.name })}
                        style={{ maxWidth: 360 }}
                      >
                        <option value="">{__snaT('Lier un établissement…')}</option>
                        {candidates.map((school) => <option key={school.id} value={school.id}>{school.name}</option>)}
                      </Select>
                    )}
                  </div>
                );
              })}
              <div className="row gap-8 wrap">
                <Input value={unitName} onChange={(event) => setUnitName(event.target.value)} placeholder={__snaT('Nom du ministère (ex. Direction de l’enseignement)')} style={{ maxWidth: 360 }} disabled={!canWrite} />
                <Button size="sm" icon={Plus} loading={addUnit.isPending} disabled={!canWrite || unitName.trim().length < 2} onClick={() => addUnit.mutate()}>
                  <StaticText source={"Ajouter un ministère"} />
                </Button>
              </div>
            </div>
          </Card>

          <Card>
            <div className="card-head">
              <h3><ShieldCheck size={16} aria-hidden /> <StaticText source={"Rôles du ministère"} /></h3>
            </div>
            <div className="card-body stack gap-12">
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th><StaticText source={"Rôle"} /></th>
                      <th><StaticText source={"Portée"} /></th>
                      <th><StaticText source={"Statut"} /></th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {overview.roles.length === 0 && (
                      <tr><td colSpan={4} className="muted small"><StaticText source={"Aucun rôle défini."} /></td></tr>
                    )}
                    {overview.roles.map((role) => (
                      <tr key={role.id}>
                        <td><strong>{role.label}</strong>{role.builtin && <div className="tiny muted"><StaticText source={"Rôle intégré"} /></div>}{role.scope && <div className="tiny muted">{role.scope}</div>}<div className="tiny muted">{role.permissions.filter((key) => key !== 'voir').map(permissionLabel).join(' · ') || __snaT('Consultation seule')}</div></td>
                        <td>{role.unitId ? (overview.units.find((unit) => unit.id === role.unitId)?.name ?? '—') : __snaT('Tout le pays')}</td>
                        <td><Badge tone={role.status === 'archive' ? 'neutral' : 'success'}>{__snaT(role.status === 'archive' ? 'Archivé' : 'Actif')}</Badge></td>
                        <td className="right">
                          <Button size="sm" variant="ghost" disabled={!canWrite || role.builtin} onClick={() => setRoleStatus.mutate({ id: role.id, status: role.status === 'archive' ? 'actif' : 'archive' })}>
                            {__snaT(role.status === 'archive' ? 'Réactiver' : 'Archiver')}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="grid grid-3">
                <Field label={__snaT('Nom du rôle')}>
                  <Input value={roleForm.label} onChange={(event) => setRoleForm({ ...roleForm, label: event.target.value })} placeholder={__snaT('Préfet, Promoteur…')} disabled={!canWrite} />
                </Field>
                <Field label={__snaT('Mission (facultatif)')}>
                  <Input value={roleForm.scope} onChange={(event) => setRoleForm({ ...roleForm, scope: event.target.value })} disabled={!canWrite} />
                </Field>
                <Field label={__snaT('Portée')}>
                  <Select value={roleForm.unitId} onChange={(event) => setRoleForm({ ...roleForm, unitId: event.target.value })} disabled={!canWrite}>
                    <option value="">{__snaT('Tout le pays')}</option>
                    {activeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                  </Select>
                </Field>
              </div>
              <Field label={__snaT('Permissions accordées')}>
                <div className="stack gap-8">
                  {(permissionCatalog.data?.items ?? []).map((item) => (
                    <label key={item.key} className="row gap-8 small" style={{ alignItems: 'flex-start' }}>
                      <input
                        type="checkbox"
                        checked={rolePermissions.includes(item.key)}
                        disabled={!canWrite || item.key === 'voir'}
                        onChange={(event) => setRolePermissions(event.target.checked
                          ? [...rolePermissions, item.key]
                          : rolePermissions.filter((key) => key !== item.key))}
                      />
                      <span>{permissionLabel(item.key)}</span>
                    </label>
                  ))}
                </div>
              </Field>
              <div>
                <Button size="sm" icon={Plus} loading={addRole.isPending} disabled={!canWrite || roleForm.label.trim().length < 2} onClick={() => addRole.mutate()}>
                  <StaticText source={"Créer le rôle"} />
                </Button>
              </div>
            </div>
          </Card>

          <Card>
            <div className="card-head">
              <h3><Users size={16} aria-hidden /> <StaticText source={"Membres de l’espace"} /></h3>
              <Badge tone="neutral">{overview.members.length}</Badge>
            </div>
            <div className="card-body stack gap-12">
              {overview.members.length === 0 ? (
                <p className="small muted"><StaticText source={"Aucun membre invité."} /></p>
              ) : (
                <div className="table-wrap">
                  <table className="table">
                    <thead>
                      <tr>
                        <th><StaticText source={"Membre"} /></th>
                        <th><StaticText source={"Ministère"} /></th>
                        <th><StaticText source={"Rôle"} /></th>
                        <th><StaticText source={"Statut"} /></th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {overview.members.map((member) => (
                        <tr key={member.id}>
                          <td><div className="strong">{member.name}</div><div className="tiny muted">{member.email}</div></td>
                          <td>
                            <Select value={member.unitId ?? ''} disabled={!canWrite} onChange={(event) => updateMember.mutate({ id: member.id, body: { unitId: event.target.value || null } })} style={{ maxWidth: 200 }}>
                              <option value="">{__snaT('Espace pays')}</option>
                              {activeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                            </Select>
                          </td>
                          <td>
                            <Select value={member.roleId ?? ''} disabled={!canWrite} onChange={(event) => updateMember.mutate({ id: member.id, body: { roleId: event.target.value || null } })} style={{ maxWidth: 200 }}>
                              <option value="">{__snaT('Sans rôle')}</option>
                              {overview.roles.filter((role) => role.status === 'actif').map((role) => <option key={role.id} value={role.id}>{role.label}</option>)}
                            </Select>
                          </td>
                          <td><Badge tone={member.status === 'suspendu' ? 'danger' : 'success'} dot>{__snaT(member.status === 'suspendu' ? 'Suspendu' : 'Actif')}</Badge></td>
                          <td className="right">
                            <Button size="sm" variant="ghost" disabled={!canWrite} onClick={() => updateMember.mutate({ id: member.id, body: { status: member.status === 'suspendu' ? 'actif' : 'suspendu' } })}>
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
                <Field label={__snaT('Nom complet')}>
                  <Input value={inviteForm.name} onChange={(event) => setInviteForm({ ...inviteForm, name: event.target.value })} disabled={!canWrite} />
                </Field>
                <Field label={__snaT('Adresse e-mail')}>
                  <Input type="email" value={inviteForm.email} onChange={(event) => setInviteForm({ ...inviteForm, email: event.target.value })} disabled={!canWrite} />
                </Field>
                <Field label={__snaT('Téléphone (facultatif)')}>
                  <Input value={inviteForm.phone} onChange={(event) => setInviteForm({ ...inviteForm, phone: event.target.value })} disabled={!canWrite} />
                </Field>
                <Field label={__snaT('Ministère')}>
                  <Select value={inviteForm.unitId} onChange={(event) => setInviteForm({ ...inviteForm, unitId: event.target.value })} disabled={!canWrite}>
                    <option value="">{__snaT('Espace pays')}</option>
                    {activeUnits.map((unit) => <option key={unit.id} value={unit.id}>{unit.name}</option>)}
                  </Select>
                </Field>
                <Field label={__snaT('Rôle')}>
                  <Select value={inviteForm.roleId} onChange={(event) => setInviteForm({ ...inviteForm, roleId: event.target.value })} disabled={!canWrite}>
                    <option value="">{__snaT('Sans rôle')}</option>
                    {overview.roles.filter((role) => role.status === 'actif').map((role) => <option key={role.id} value={role.id}>{role.label}</option>)}
                  </Select>
                </Field>
              </div>
              <div>
                <Button size="sm" icon={Plus} loading={invite.isPending} disabled={!canWrite || inviteForm.name.trim().length < 2 || !inviteForm.email.includes('@')} onClick={() => invite.mutate()}>
                  <StaticText source={"Inviter ce membre"} />
                </Button>
              </div>
              {tempLink && (
                <div className="callout success">
                  <ShieldCheck size={16} aria-hidden />
                  <div>
                    <strong><StaticText source={"Lien d’accès personnel créé"} /></strong>
                    <p className="small"><StaticText source={"Lien à usage unique, valable 72 heures : le membre choisit lui-même son mot de passe."} /></p>
                    <code className="tiny" style={{ wordBreak: 'break-all' }}>{tempLink.url}</code>
                  </div>
                </div>
              )}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}
