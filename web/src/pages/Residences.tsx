import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus, Pencil, Trash2, BedDouble, Building2, Users, Wallet, DoorOpen, SearchX, AlertTriangle,
  LogOut, Phone, MapPin, ArrowRight, Home,
} from 'lucide-react';
import { del, get, patch, post, ApiError } from '../lib/api';
import { formatMoney, formatDate } from '../lib/format';
import {
  Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, ProgressBar, SearchInput, Select,
  StatCard, TableSkeleton, Textarea,
} from '../components/ui';
import { ConfirmDialog, Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { StaticText } from '../components/static-text';


type Resident = {
  id: string; studentId: string; studentName: string; matricule: string; className: string | null;
  roomId: string; roomName: string; checkIn: string; monthlyFee: number | null; note: string | null;
};

type Residence = {
  id: string; name: string; kind: string; gender: string; address: string | null; city: string | null;
  monthlyFee: number | null; currency: string; managerName: string | null; managerPhone: string | null;
  note: string | null; active: boolean;
  rooms: number; beds: number; occupied: number; freeBeds: number; occupancyRate: number;
  monthlyRevenue: number | null; residents: Resident[];
};

type Room = {
  id: string; name: string; floor: string | null; capacity: number; monthlyFee: number | null;
  status: string; note: string | null; occupied: number; free: number;
  occupants: { id: string; studentId: string; studentName: string; matricule: string; className: string | null; checkIn: string; monthlyFee: number | null }[];
};

type ResidenceForm = {
  name: string; kind: string; gender: string; address: string; city: string;
  monthlyFee: string; managerName: string; managerPhone: string; note: string;
};

const emptyForm: ResidenceForm = {
  name: '', kind: 'residence', gender: 'mixte', address: '', city: '',
  monthlyFee: '', managerName: '', managerPhone: '', note: '',
};

const KIND_LABEL: Record<string, string> = {
  residence: 'Résidence universitaire', internat: 'Internat', chambre: 'Chambre meublée', appartement: 'Appartement',
};
const GENDER_LABEL: Record<string, string> = { mixte: 'Mixte', filles: 'Filles', garcons: 'Garçons' };

export function Residences() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const toast = useToast();
  const queryClient = useQueryClient();

  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Residence | null>(null);
  const [form, setForm] = useState<ResidenceForm>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Residence | null>(null);

  const [roomOpen, setRoomOpen] = useState(false);
  const [roomForm, setRoomForm] = useState({ name: '', floor: '', capacity: '2', monthlyFee: '', status: 'libre' });
  const [roomError, setRoomError] = useState<string | null>(null);

  const [assignOpen, setAssignOpen] = useState(false);
  const [studentSearch, setStudentSearch] = useState('');
  const [assignForm, setAssignForm] = useState({ studentId: '', roomId: '', checkIn: '', monthlyFee: '', note: '' });
  const [assignError, setAssignError] = useState<string | null>(null);
  const [checkout, setCheckout] = useState<Resident | null>(null);

  const list = useQuery({
    queryKey: ['residences'],
    queryFn: () => get<{
      items: Residence[];
      stats: Record<string, number | null>;
      kinds: { id: string; label: string }[];
      canManage: boolean;
      canViewFinance: boolean;
      canManageFees: boolean;
    }>('/residences'),
  });
  const canManageResidences = list.data?.canManage ?? false;
  const canViewFinance = list.data?.canViewFinance ?? false;
  const canManageFees = list.data?.canManageFees ?? false;

  const detail = useQuery({
    queryKey: ['residence', selectedId],
    queryFn: () => get<{
      residence: Residence; rooms: Room[]; canManage: boolean;
      canViewFinance: boolean; canManageFees: boolean;
    }>(`/residences/${selectedId}`),
    enabled: Boolean(selectedId),
  });

  const students = useQuery({
    queryKey: ['residence-students', studentSearch],
    queryFn: () => get<{ items: { id: string; name: string; matricule: string; gender: string; className: string | null }[] }>(
      `/residences/students/unhoused?search=${encodeURIComponent(studentSearch)}`,
    ),
    enabled: assignOpen,
  });

  const invalidate = () => {
    queryClient.invalidateQueries({ queryKey: ['residences'] });
    queryClient.invalidateQueries({ queryKey: ['residence'] });
    queryClient.invalidateQueries({ queryKey: ['residence-students'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };

  const saveMutation = useMutation({
    mutationFn: (payload: ResidenceForm) => {
      const { monthlyFee, ...details } = payload;
      const finance = canManageFees ? { monthlyFee: Number(monthlyFee || 0) } : {};
      return editing
        ? patch(`/residences/${editing.id}`, { ...details, ...finance })
        : post('/residences', { ...details, ...finance });
    },
    onSuccess: () => {
      invalidate();
      toast.success(editing ? 'Résidence mise à jour' : 'Résidence créée', form.name);
      setFormOpen(false);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => del(`/residences/${id}`),
    onSuccess: () => {
      invalidate();
      toast.success('Résidence supprimée');
      setToDelete(null);
      if (toDelete?.id === selectedId) setSelectedId(null);
    },
    onError: (error: ApiError) => toast.error('Suppression impossible', error.message),
  });

  const roomMutation = useMutation({
    mutationFn: () => {
      const { monthlyFee, ...details } = roomForm;
      return post(`/residences/${selectedId}/rooms`, {
        ...details,
        capacity: Number(roomForm.capacity || 1),
        ...(canManageFees ? { monthlyFee: monthlyFee ? Number(monthlyFee) : null } : {}),
      });
    },
    onSuccess: () => {
      invalidate();
      toast.success('Chambre ajoutée', `${roomForm.name} est disponible.`);
      setRoomOpen(false);
      setRoomForm({ name: '', floor: '', capacity: '2', monthlyFee: '', status: 'libre' });
    },
    onError: (error: ApiError) => setRoomError(error.message),
  });

  const assignMutation = useMutation({
    mutationFn: () => {
      const { monthlyFee, ...details } = assignForm;
      return post(`/residences/${selectedId}/assignments`, {
        ...details,
        checkIn: assignForm.checkIn || undefined,
        ...(canManageFees ? { monthlyFee: monthlyFee ? Number(monthlyFee) : null } : {}),
      });
    },
    onSuccess: () => {
      invalidate();
      toast.success('Étudiant hébergé', 'Le lit est désormais occupé.');
      setAssignOpen(false);
      setAssignForm({ studentId: '', roomId: '', checkIn: '', monthlyFee: '', note: '' });
      setStudentSearch('');
    },
    onError: (error: ApiError) => setAssignError(error.message),
  });

  const checkoutMutation = useMutation({
    mutationFn: (assignmentId: string) => post(`/residences/assignments/${assignmentId}/checkout`, {}),
    onSuccess: () => {
      invalidate();
      toast.success('Lit libéré', 'Le départ est enregistré.');
      setCheckout(null);
    },
    onError: (error: ApiError) => toast.error('Libération impossible', error.message),
  });

  const items = list.data?.items ?? [];
  const filtered = useMemo(() => items.filter((item) => {
    const needle = search.trim().toLowerCase();
    if (!needle) return true;
    return [item.name, item.city, item.address, item.managerName].some((value) => (value ?? '').toLowerCase().includes(needle));
  }), [items, search]);

  const current = detail.data?.residence ?? items.find((item) => item.id === selectedId) ?? null;
  const rooms = detail.data?.rooms ?? [];
  const stats = list.data?.stats ?? {};

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(residence: Residence) {
    setEditing(residence);
    setForm({
      name: residence.name, kind: residence.kind, gender: residence.gender,
      address: residence.address ?? '', city: residence.city ?? '',
      monthlyFee: String(residence.monthlyFee ?? 0), managerName: residence.managerName ?? '',
      managerPhone: residence.managerPhone ?? '', note: residence.note ?? '',
    });
    setFormError(null);
    setFormOpen(true);
  }

  function submit() {
    if (form.name.trim().length < 2) {
      setFormError('Le nom de la résidence est obligatoire.');
      return;
    }
    saveMutation.mutate(form);
  }

  return (
    <>
      <PageHeader
        title={__snaT("Résidences & internat")}
        subtitle="Cités universitaires, chambres, lits et affectation des étudiants."
        actions={canManageResidences ? <Button variant="primary" icon={Plus} onClick={openCreate}>Nouvelle résidence</Button> : undefined}
      />

      <div className="grid grid-4">
        <StatCard label={<StaticText source={"Résidences"} />} value={stats.residences ?? 0} icon={Building2} loading={list.isLoading} foot={<span>{stats.beds ?? 0} lits au total</span>} />
        <StatCard label="Lits occupés" value={stats.occupied ?? 0} icon={BedDouble} tone="info" loading={list.isLoading} foot={<span>{stats.freeBeds ?? 0} lits libres</span>} />
        <StatCard label="Taux d'occupation" value={`${stats.occupancyRate ?? 0} %`} icon={DoorOpen} tone="amber" loading={list.isLoading} foot={<span>{stats.housedStudents ?? 0} étudiants hébergés</span>} />
        {canViewFinance
          ? <StatCard label="Loyers mensuels" value={formatMoney(stats.monthlyRevenue ?? 0, true)} icon={Wallet} tone="violet" loading={list.isLoading} foot={<span>{stats.waitingStudents ?? 0} étudiants en attente</span>} />
          : <StatCard label="Étudiants en attente" value={stats.waitingStudents ?? 0} icon={Users} tone="violet" loading={list.isLoading} foot={<span>{stats.housedStudents ?? 0} déjà hébergés</span>} />}
      </div>

      <div className="row gap-10 wrap mt-16">
        <SearchInput value={search} onChange={setSearch} placeholder="Rechercher une résidence, une ville…" />
        <span className="small muted">{filtered.length} résidence(s) affichée(s)</span>
      </div>

      {list.isLoading && <Card className="mt-16"><TableSkeleton rows={4} cols={3} /></Card>}

      {list.isError && (
        <Card className="mt-16">
          <EmptyState icon={AlertTriangle} title={__snaT("Chargement impossible")} description="La liste des résidences n'a pas pu être récupérée." action={<Button onClick={() => list.refetch()}>{__snaT("Réessayer")}</Button>} />
        </Card>
      )}

      {!list.isLoading && !list.isError && items.length === 0 && (
        <Card className="mt-16">
          <EmptyState
            icon={Home}
            title="Aucune résidence enregistrée"
            description="Créez une cité universitaire ou un internat, ajoutez des chambres, puis affectez les étudiants."
            action={canManageResidences ? <Button variant="primary" icon={Plus} onClick={openCreate}>Créer une résidence</Button> : undefined}
          />
        </Card>
      )}

      {!list.isLoading && !list.isError && items.length > 0 && filtered.length === 0 && (
        <Card className="mt-16">
          <EmptyState icon={SearchX} title="Aucune résidence trouvée" description="Ajustez votre recherche." action={<Button onClick={() => setSearch('')}>{__snaT("Réinitialiser")}</Button>} />
        </Card>
      )}

      {filtered.length > 0 && (
        <div className="grid grid-3 mt-16">
          {filtered.map((residence) => (
            <Card key={residence.id} className="card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <div className="row gap-8 wrap">
                    <h3 className="card-title">{residence.name}</h3>
                    {!residence.active && <Badge tone="neutral">Fermée</Badge>}
                  </div>
                  <div className="row gap-8 mt-6 wrap">
                    <Badge tone="primary">{__snaT(KIND_LABEL[residence.kind] ?? residence.kind)}</Badge>
                    <Badge tone={residence.gender === 'mixte' ? 'info' : 'violet'}>{__snaT(GENDER_LABEL[residence.gender] ?? residence.gender)}</Badge>
                  </div>
                </div>
                {canManageResidences && (
                  <div className="actions" style={{ opacity: 1 }}>
                    <IconButton icon={Pencil} label="Modifier" onClick={() => openEdit(residence)} />
                    <IconButton icon={Trash2} label="Supprimer" tone="danger" onClick={() => setToDelete(residence)} />
                  </div>
                )}
              </div>

              <div className="small muted row gap-6"><MapPin size={13} /> {[residence.address, residence.city].filter(Boolean).join(', ') || 'Adresse non renseignée'}</div>
              {residence.managerName && (
                <div className="small muted row gap-6"><Phone size={13} /> {residence.managerName}{residence.managerPhone ? ` · ${residence.managerPhone}` : ''}</div>
              )}

              <div>
                <div className="row small" style={{ justifyContent: 'space-between' }}>
                  <span>{residence.occupied}/{residence.beds} lits occupés</span>
                  <strong>{residence.occupancyRate} %</strong>
                </div>
                <ProgressBar value={residence.occupancyRate} tone={residence.occupancyRate >= 95 ? 'danger' : residence.occupancyRate >= 75 ? 'amber' : 'primary'} />
                <div className="small muted mt-4">
                  {residence.rooms} chambre(s)
                  {canViewFinance && <> · {formatMoney(residence.monthlyFee ?? 0, true)} / mois · {formatMoney(residence.monthlyRevenue ?? 0, true)} encaissables</>}
                </div>
              </div>

              <Button variant="soft" icon={ArrowRight} onClick={() => setSelectedId(residence.id)}>
                Voir les chambres
              </Button>
            </Card>
          ))}
        </div>
      )}

      {/* Détail : chambres et occupants */}
      <Modal
        open={Boolean(selectedId)}
        onClose={() => setSelectedId(null)}
        title={current?.name ?? 'Résidence'}
        description={current
          ? `${current.rooms} chambre(s) · ${current.occupied}/${current.beds} lits occupés${canViewFinance ? ` · ${formatMoney(current.monthlyRevenue ?? 0, true)} / mois` : ''}`
          : undefined}
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={() => setSelectedId(null)}>{__snaT("Fermer")}</Button>
            {canManageResidences && (
              <>
                <Button variant="soft" icon={DoorOpen} onClick={() => { setRoomError(null); setRoomOpen(true); }}>Ajouter une chambre</Button>
                <Button variant="primary" icon={Users} onClick={() => { setAssignError(null); setAssignOpen(true); }}>Héberger un étudiant</Button>
              </>
            )}
          </>
        )}
      >
        {detail.isLoading && <TableSkeleton rows={3} cols={3} />}
        {!detail.isLoading && rooms.length === 0 && (
          <EmptyState
            icon={DoorOpen}
            title="Aucune chambre"
            description="Ajoutez des chambres avec leur nombre de lits pour commencer à héberger des étudiants."
            action={canManageResidences ? <Button variant="primary" icon={Plus} onClick={() => { setRoomError(null); setRoomOpen(true); }}>Ajouter une chambre</Button> : undefined}
          />
        )}
        {rooms.length > 0 && (
          <div className="stack gap-10">
            {rooms.map((room) => (
              <Card key={room.id} className="card-pad">
                <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                  <div>
                    <div className="row gap-8 wrap">
                      <strong>{room.name}</strong>
                      <Badge tone={room.occupied >= room.capacity ? 'danger' : room.occupied === 0 ? 'neutral' : 'success'}>
                        {room.occupied}/{room.capacity} lits
                      </Badge>
                      {room.status === 'travaux' && <Badge tone="warning">Travaux</Badge>}
                    </div>
                    {(room.floor || canViewFinance) && <div className="small muted mt-4">
                      {room.floor ? `Étage ${room.floor}` : ''}{room.floor && canViewFinance ? ' · ' : ''}
                      {canViewFinance && `${formatMoney(room.monthlyFee ?? 0, true)} / mois`}
                    </div>}
                  </div>
                </div>
                {room.occupants.length === 0 && <div className="small muted mt-10">Chambre libre.</div>}
                {room.occupants.length > 0 && (
                  <div className="stack gap-6 mt-10">
                    {room.occupants.map((occupant) => (
                      <div key={occupant.id} className="row" style={{ justifyContent: 'space-between', gap: 10 }}>
                        <div>
                          <div>{occupant.studentName} <span className="small muted">· {occupant.matricule}</span></div>
                          <div className="small muted">{occupant.className ?? '—'} · entré le {formatDate(occupant.checkIn)}</div>
                        </div>
                        {canManageResidences && (
                          <Button
                            variant="ghost"
                            icon={LogOut}
                            onClick={() => setCheckout({
                              id: occupant.id, studentId: occupant.studentId, studentName: occupant.studentName,
                              matricule: occupant.matricule, className: occupant.className, roomId: room.id,
                              roomName: room.name, checkIn: occupant.checkIn, monthlyFee: occupant.monthlyFee, note: null,
                            })}
                          >
                            Libérer
                          </Button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </Card>
            ))}
          </div>
        )}
      </Modal>

      {/* Création / édition d'une résidence */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Modifier la résidence' : 'Nouvelle résidence'}
        description={canManageFees
          ? 'Un bâtiment peut accueillir plusieurs chambres ; le tarif mensuel sert de valeur par défaut.'
          : 'Définissez les bâtiments et l’accueil des étudiants. Les tarifs restent réservés au service financier.'}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)}>{__snaT("Annuler")}</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>{editing ? 'Enregistrer' : 'Créer la résidence'}</Button>
          </>
        )}
      >
        <div className="form-grid">
          {formError && <div className="form-alert span-2">{formError}</div>}
          <Field label={__snaT("Nom")} htmlFor="resName" className="span-2">
            <Input id="resName" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Cité universitaire Nord" />
          </Field>
          <Field label={__snaT("Type")} htmlFor="resKind">
            <Select id="resKind" value={form.kind} onChange={(event) => setForm({ ...form, kind: event.target.value })}>
              <option value="residence">Résidence universitaire</option>
              <option value="internat">Internat</option>
              <option value="chambre">Chambre meublée</option>
              <option value="appartement">Appartement</option>
            </Select>
          </Field>
          <Field label={__snaT("Accueil")} htmlFor="resGender">
            <Select id="resGender" value={form.gender} onChange={(event) => setForm({ ...form, gender: event.target.value })}>
              <option value="mixte">Mixte</option>
              <option value="filles">Filles uniquement</option>
              <option value="garcons">Garçons uniquement</option>
            </Select>
          </Field>
          <Field label={__snaT("Adresse")} htmlFor="resAddress">
            <Input id="resAddress" value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} placeholder="15, avenue de l'Université" />
          </Field>
          <Field label={__snaT("Ville")} htmlFor="resCity">
            <Input id="resCity" value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} placeholder="Brazzaville" />
          </Field>
          {canManageFees && <Field label="Loyer mensuel (FCFA)" htmlFor="resFee">
            <Input id="resFee" type="number" min={0} step={500} value={form.monthlyFee} onChange={(event) => setForm({ ...form, monthlyFee: event.target.value })} placeholder="25000" />
          </Field>}
          <Field label={__snaT("Responsable")} htmlFor="resManager">
            <Input id="resManager" value={form.managerName} onChange={(event) => setForm({ ...form, managerName: event.target.value })} placeholder="Nom du gestionnaire" />
          </Field>
          <Field label={__snaT("Téléphone")} htmlFor="resPhone">
            <Input id="resPhone" value={form.managerPhone} onChange={(event) => setForm({ ...form, managerPhone: event.target.value })} placeholder="+242 06 000 00 00" />
          </Field>
          <Field label="Note interne" htmlFor="resNote" className="span-2">
            <Textarea id="resNote" rows={2} value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="Règlement, horaires, caution…" />
          </Field>
        </div>
      </Modal>

      {/* Ajout d'une chambre */}
      <Modal
        open={roomOpen}
        onClose={() => setRoomOpen(false)}
        title="Nouvelle chambre"
        description="Chaque chambre a un nombre de lits : c'est la capacité d'accueil."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setRoomOpen(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              loading={roomMutation.isPending}
              onClick={() => {
                if (!roomForm.name.trim()) { setRoomError('Le nom de la chambre est obligatoire.'); return; }
                roomMutation.mutate();
              }}
            >
              Ajouter la chambre
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          {roomError && <div className="form-alert span-2">{roomError}</div>}
          <Field label={__snaT("Nom")} htmlFor="roomName">
            <Input id="roomName" value={roomForm.name} onChange={(event) => setRoomForm({ ...roomForm, name: event.target.value })} placeholder="Chambre 101" />
          </Field>
          <Field label="Étage" htmlFor="roomFloor">
            <Input id="roomFloor" value={roomForm.floor} onChange={(event) => setRoomForm({ ...roomForm, floor: event.target.value })} placeholder="1" />
          </Field>
          <Field label="Nombre de lits" htmlFor="roomCapacity">
            <Input id="roomCapacity" type="number" min={1} max={20} value={roomForm.capacity} onChange={(event) => setRoomForm({ ...roomForm, capacity: event.target.value })} />
          </Field>
          {canManageFees && <Field label="Loyer spécifique (optionnel)" htmlFor="roomFee">
            <Input id="roomFee" type="number" min={0} step={500} value={roomForm.monthlyFee} onChange={(event) => setRoomForm({ ...roomForm, monthlyFee: event.target.value })} placeholder="Hérite du loyer de la résidence" />
          </Field>}
        </div>
      </Modal>

      {/* Affectation d'un étudiant */}
      <Modal
        open={assignOpen}
        onClose={() => setAssignOpen(false)}
        title="Héberger un étudiant"
        description="Seuls les étudiants sans hébergement actif apparaissent ici."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setAssignOpen(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              loading={assignMutation.isPending}
              onClick={() => {
                if (!assignForm.studentId) { setAssignError('Sélectionnez un étudiant.'); return; }
                if (!assignForm.roomId) { setAssignError('Sélectionnez une chambre.'); return; }
                assignMutation.mutate();
              }}
            >
              Affecter le lit
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          {assignError && <div className="form-alert span-2">{assignError}</div>}
          <Field label="Rechercher un étudiant" htmlFor="assignSearch" className="span-2">
            <Input id="assignSearch" value={studentSearch} onChange={(event) => setStudentSearch(event.target.value)} placeholder={__snaT("Nom ou matricule…")} />
          </Field>
          <Field label="Étudiant" htmlFor="assignStudent" className="span-2">
            <Select id="assignStudent" value={assignForm.studentId} onChange={(event) => setAssignForm({ ...assignForm, studentId: event.target.value })}>
              <option value="">Sélectionner un étudiant…</option>
              {(students.data?.items ?? []).map((student) => (
                <option key={student.id} value={student.id}>{student.name} · {student.matricule} · {student.className ?? 'Non affecté'}</option>
              ))}
            </Select>
          </Field>
          <Field label="Chambre" htmlFor="assignRoom">
            <Select id="assignRoom" value={assignForm.roomId} onChange={(event) => setAssignForm({ ...assignForm, roomId: event.target.value })}>
              <option value="">Sélectionner une chambre…</option>
              {rooms.filter((room) => room.free > 0 && room.status !== 'travaux').map((room) => (
                <option key={room.id} value={room.id}>{room.name} · {room.free} lit(s) libre(s)</option>
              ))}
            </Select>
          </Field>
          <Field label="Date d'entrée" htmlFor="assignDate">
            <Input id="assignDate" type="date" value={assignForm.checkIn} onChange={(event) => setAssignForm({ ...assignForm, checkIn: event.target.value })} />
          </Field>
          {canManageFees && <Field label="Loyer appliqué (optionnel)" htmlFor="assignFee">
            <Input id="assignFee" type="number" min={0} step={500} value={assignForm.monthlyFee} onChange={(event) => setAssignForm({ ...assignForm, monthlyFee: event.target.value })} placeholder="Loyer de la chambre" />
          </Field>}
          <Field label={__snaT("Note")} htmlFor="assignNote" className="span-2">
            <Input id="assignNote" value={assignForm.note} onChange={(event) => setAssignForm({ ...assignForm, note: event.target.value })} placeholder="Caution versée, régime particulier…" />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        loading={deleteMutation.isPending}
        title="Supprimer la résidence"
        description={toDelete ? `${toDelete.name} et ses chambres seront supprimées. Les étudiants hébergés doivent d'abord être libérés.` : ''}
        confirmLabel="Supprimer"
      />

      <ConfirmDialog
        open={Boolean(checkout)}
        onClose={() => setCheckout(null)}
        onConfirm={() => checkout && checkoutMutation.mutate(checkout.id)}
        loading={checkoutMutation.isPending}
        title="Libérer le lit"
        description={checkout ? `${checkout.studentName} quitte ${checkout.roomName}. Le lit redeviendra disponible immédiatement.` : ''}
        confirmLabel="Libérer"
      />
    </>
  );
}
