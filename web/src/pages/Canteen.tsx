import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  UtensilsCrossed, Users, CheckCircle2, Wallet, Plus, SearchCheck, CalendarDays,
  UserPlus, PauseCircle, PlayCircle, Info, Soup, RefreshCw,
} from 'lucide-react';
import { get, patch, post, put, ApiError } from '../lib/api';
import { formatDate } from '../lib/format';
import { formatCurrency } from '../lib/countries';
import {
  Badge, Button, Card, EmptyState, Field, Input, PageHeader, Select, StatCard,
  TableSkeleton, Textarea,
} from '../components/ui';
import { Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { useAuth } from '../lib/auth';
import { hasStaffPermission } from '../lib/staff-permissions';
import { StaticText } from '../components/static-text';


/**
 * Cantine de l'école : menu du jour, abonnements des élèves et pointage des
 * repas. Le rôle `canteen.manage` autorise ces opérations ; la direction garde
 * le contrôle des comptes de l'équipe et de l'activation des services.
 */
type Menu = {
  id: string; day: string; meal: string; title: string; description: string | null;
  priceMinor: number; price: number; capacity: number | null;
};

type Subscriber = {
  id: string; studentId: string; plan: string; mealsPerWeek: number; price: number;
  startDate: string; endDate: string | null; status: string;
  firstName: string; lastName: string; matricule: string; classe: string | null; served: boolean;
};

type Served = {
  id: string; studentId: string; meal: string; servedAt: string; price: number;
  firstName: string; lastName: string; matricule: string;
};

type Overview = {
  day: string; meals: { id: string; label: string }[]; plans: { id: string; label: string }[];
  menus: Menu[]; subscribers: Subscriber[]; servedToday: Served[];
  stats: { subscribers: number; suspended: number; served: number; expected: number; revenue: number; currency: string };
};

type StudentOption = { id: string; firstName: string; lastName: string; matricule: string; className?: string | null };

const MEAL_LABEL: Record<string, string> = {
  petit_dejeuner: 'Petit-déjeuner', dejeuner: 'Déjeuner', gouter: 'Goûter', diner: 'Dîner',
};
const PLAN_LABEL: Record<string, string> = {
  jour: 'À la journée', semaine: 'À la semaine', mois: 'Au mois', trimestre: 'Au trimestre',
};

export function Canteen() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const toast = useToast();
  const { user } = useAuth();
  const canManageCanteen = hasStaffPermission(user, 'canteen.manage');
  const queryClient = useQueryClient();
  const [day, setDay] = useState(() => new Date().toISOString().slice(0, 10));
  const [menuOpen, setMenuOpen] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const [search, setSearch] = useState('');
  const [menuForm, setMenuForm] = useState({ meal: 'dejeuner', title: '', description: '', price: '1500', capacity: '' });
  const [subForm, setSubForm] = useState({ studentId: '', plan: 'mois', mealsPerWeek: '5', price: '25000' });
  const [error, setError] = useState<string | null>(null);

  const { data, isLoading, isError, error: queryError, refetch, isFetching } = useQuery({
    queryKey: ['canteen', day],
    queryFn: () => get<Overview>(`/canteen/overview?day=${day}`),
    retry: 1,
  });

  const apiError = isError ? (queryError as ApiError) : null;
  const moduleOff = apiError?.code === 'MODULE_INACTIF';

  const activateModule = useMutation({
    mutationFn: () => put('/modules/cantine', { enabled: true }),
    onSuccess: () => {
      toast.success('Cantine activée', 'Le module est ouvert pour votre établissement.');
      queryClient.invalidateQueries({ queryKey: ['canteen'] });
      refetch();
    },
    onError: (err: ApiError) => toast.error('Activation impossible', err.message),
  });

  const students = useQuery({
    queryKey: ['canteen-students'],
    queryFn: () => get<{ items: StudentOption[] }>('/students?limit=500'),
    enabled: subOpen && canManageCanteen,
  });

  const saveMenu = useMutation({
    mutationFn: () => post('/canteen/menus', {
      day,
      meal: menuForm.meal,
      title: menuForm.title.trim(),
      description: menuForm.description.trim() || null,
      price: Number(menuForm.price || 0),
      capacity: menuForm.capacity ? Number(menuForm.capacity) : null,
    }),
    onSuccess: () => {
      setMenuOpen(false);
      setMenuForm({ meal: 'dejeuner', title: '', description: '', price: '1500', capacity: '' });
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['canteen'] });
      toast.success('Menu enregistré', 'Les familles voient le repas du jour.');
    },
    onError: (err: ApiError) => setError(err.message),
  });

  const createSub = useMutation({
    mutationFn: () => post('/canteen/subscriptions', {
      studentId: subForm.studentId,
      plan: subForm.plan,
      mealsPerWeek: Number(subForm.mealsPerWeek || 5),
      price: Number(subForm.price || 0),
      startDate: day,
    }),
    onSuccess: () => {
      setSubOpen(false);
      setSubForm({ studentId: '', plan: 'mois', mealsPerWeek: '5', price: '25000' });
      setError(null);
      queryClient.invalidateQueries({ queryKey: ['canteen'] });
      toast.success('Abonnement créé', "L'élève apparaît dans la liste des repas.");
    },
    onError: (err: ApiError) => setError(err.message),
  });

  const serve = useMutation({
    mutationFn: (studentId: string) => post<{ alreadyServed?: boolean; price?: number }>('/canteen/servings', {
      studentId, meal: 'dejeuner', day,
    }),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['canteen'] });
      if (result.alreadyServed) toast.info('Déjà servi', "Ce repas a déjà été pointé aujourd'hui.");
      else toast.success('Repas pointé', result.price ? `${formatCurrency(result.price)} enregistrés.` : undefined);
    },
    onError: (err: ApiError) => toast.error('Pointage impossible', err.message),
  });

  const toggleSub = useMutation({
    mutationFn: (payload: { id: string; status: 'actif' | 'suspendu' }) => patch(`/canteen/subscriptions/${payload.id}`, { status: payload.status }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['canteen'] });
      toast.success('Abonnement mis à jour');
    },
    onError: (err: ApiError) => toast.error('Modification impossible', err.message),
  });

  const subscribers = useMemo(() => {
    const rows = data?.subscribers ?? [];
    const term = search.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) =>
      `${row.firstName} ${row.lastName}`.toLowerCase().includes(term)
      || row.matricule.toLowerCase().includes(term)
      || (row.classe ?? '').toLowerCase().includes(term));
  }, [data, search]);

  const stats = data?.stats;

  return (
    <>
      <PageHeader
        title={__snaT("Cantine")}
        subtitle="Menus du jour, abonnements aux repas et pointage des élèves."
        actions={(
          <>
            <Field label="" className="m-0">
              <Input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
            </Field>
            {canManageCanteen && <Button icon={Plus} onClick={() => { setMenuOpen(true); setError(null); }}>{<StaticText source={"Menu du jour"} />}</Button>}
            {canManageCanteen && (
              <Button icon={UserPlus} variant="primary" onClick={() => { setSubOpen(true); setError(null); }}>
                Abonner un élève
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
              <strong>La cantine ne répond pas encore</strong>
              <p className="small" style={{ marginTop: 4 }}>
                {apiError.message}
                {apiError.status ? ` (code ${apiError.status})` : ''}
              </p>
              <p className="tiny muted" style={{ marginTop: 4 }}>
                {moduleOff
                  ? "Le module « cantine » n'est pas actif pour votre établissement : activez-le ci-dessous."
                  : apiError.status === 404
                    ? 'La version du serveur ne connaît pas encore la cantine : rechargez la page (Ctrl+Shift+R).'
                    : "Vérifiez votre connexion, puis réessayez ; vos données ne sont pas en cause."}
              </p>
            </div>
            <div className="row gap-8">
              {moduleOff && user?.role === 'admin' && (
                <Button variant="primary" loading={activateModule.isPending} onClick={() => activateModule.mutate()}>
                  Activer la cantine
                </Button>
              )}
              <Button variant="ghost" icon={RefreshCw} onClick={() => refetch()} loading={isFetching}>{<StaticText source={"Réessayer"} />}</Button>
            </div>
          </div>
        </Card>
      )}

      <div className="grid grid-4">
        <StatCard label="Abonnés aux repas" value={stats?.subscribers ?? 0} icon={Users} loading={isLoading}
          foot={<span className="tiny muted">{stats?.suspended ?? 0} abonnement(s) suspendu(s)</span>} />
        <StatCard label={__snaT("Repas servis")} value={stats?.served ?? 0} icon={Soup} tone="info" loading={isLoading}
          foot={<span className="tiny muted">{__snaT("sur")} {stats?.expected ?? 0} attendu(s)</span>} />
        <StatCard label="Recettes du mois" value={formatCurrency(stats?.revenue ?? 0)} icon={Wallet} tone="violet" loading={isLoading} />
        <StatCard label="Menus publiés" value={data?.menus.length ?? 0} icon={UtensilsCrossed} tone="amber" loading={isLoading} />
      </div>

      <div className="grid grid-2" style={{ marginTop: 18, alignItems: 'start' }}>
        <Card>
          <div className="card-head">
            <div>
              <h3>Menu du {formatDate(day)}</h3>
              <p className="card-sub">Un menu par service ; il sert de tarif pour le pointage.</p>
            </div>
            <Button size="sm" variant="ghost" icon={CalendarDays} onClick={() => refetch()} loading={isFetching}>{<StaticText source={"Actualiser"} />}</Button>
          </div>
          {isLoading ? (
            <div className="card-body"><TableSkeleton rows={3} cols={3} /></div>
          ) : (data?.menus.length ?? 0) === 0 ? (
            <div className="card-body">
              <EmptyState
                icon={UtensilsCrossed}
                title="Aucun menu pour cette date"
                description="Publiez le repas du jour : les familles le voient et le pointage applique son tarif."
                action={canManageCanteen ? <Button icon={Plus} variant="primary" onClick={() => setMenuOpen(true)}>Publier un menu</Button> : undefined}
              />
            </div>
          ) : (
            <div className="card-body stack">
              {data?.menus.map((menu) => (
                <div key={menu.id} className="row gap-12" style={{ alignItems: 'flex-start' }}>
                  <span className="empty-icon" style={{ margin: 0 }}><Soup size={16} /></span>
                  <div className="grow">
                    <div className="row gap-8">
                      <strong>{menu.title}</strong>
                      <Badge tone="primary">{__snaT(MEAL_LABEL[menu.meal] ?? menu.meal)}</Badge>
                    </div>
                    {menu.description && <p className="small muted">{menu.description}</p>}
                    <div className="tiny muted" style={{ marginTop: 4 }}>
                      {formatCurrency(menu.price)} par repas
                      {menu.capacity ? ` · ${menu.capacity} couverts` : ''}
                    </div>
                  </div>
                  {canManageCanteen && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setMenuForm({
                          meal: menu.meal, title: menu.title, description: menu.description ?? '',
                          price: String(menu.price), capacity: menu.capacity ? String(menu.capacity) : '',
                        });
                        setMenuOpen(true);
                      }}
                    >{<StaticText source={"Modifier"} />}</Button>
                  )}
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card>
          <div className="card-head">
            <div>
              <h3>Repas servis aujourd'hui</h3>
              <p className="card-sub">Le pointage est unique par élève et par service.</p>
            </div>
            <Badge tone="success">{data?.servedToday.length ?? 0} servi(s)</Badge>
          </div>
          <div className="card-body">
            {(data?.servedToday.length ?? 0) === 0 ? (
              <EmptyState icon={CheckCircle2} title="Aucun repas pointé" description="Pointez un élève depuis la liste des abonnés." />
            ) : (
              <div className="stack">
                {data?.servedToday.map((row) => (
                  <div key={row.id} className="row gap-10" style={{ justifyContent: 'space-between' }}>
                    <div>
                      <strong className="small">{row.firstName} {row.lastName}</strong>
                      <div className="tiny muted">{row.matricule} · {__snaT(MEAL_LABEL[row.meal] ?? row.meal)}</div>
                    </div>
                    <span className="pill-soft tiny">{formatCurrency(row.price)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </Card>
      </div>

      <Card style={{ marginTop: 18 }}>
        <div className="card-head">
          <div>
            <h3>Abonnés aux repas</h3>
            <p className="card-sub">Pointez un repas, suspendez un abonnement, suivez les paiements.</p>
          </div>
          <div className="row gap-8">
            <SearchCheck size={15} className="muted" />
            <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder={__snaT("Rechercher un élève…")} />
          </div>
        </div>
        {isLoading ? (
          <div className="card-body"><TableSkeleton rows={5} /></div>
        ) : subscribers.length === 0 ? (
          <div className="card-body">
            <EmptyState
              icon={Users}
              title="Aucun élève abonné"
              description="Abonnez un élève pour gérer ses repas et les recettes de la cantine."
              action={canManageCanteen ? <Button icon={UserPlus} variant="primary" onClick={() => setSubOpen(true)}>Abonner un élève</Button> : undefined}
            />
          </div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT("Élève")}</th>
                  <th>Formule</th>
                  <th>Tarif</th>
                  <th>Repas du jour</th>
                  {canManageCanteen && <th style={{ width: 160 }}>{__snaT("Actions")}</th>}
                </tr>
              </thead>
              <tbody>
                {subscribers.map((row) => (
                  <tr key={row.id}>
                    <td>
                      <strong>{row.firstName} {row.lastName}</strong>
                      <div className="tiny muted">{row.matricule}{row.classe ? ` · ${row.classe}` : ''}</div>
                    </td>
                    <td>
                      <Badge tone="neutral">{__snaT(PLAN_LABEL[row.plan] ?? row.plan)}</Badge>
                      <div className="tiny muted">{row.mealsPerWeek} repas / semaine</div>
                    </td>
                    <td>{formatCurrency(row.price)}</td>
                    <td>
                      {row.served
                        ? <Badge tone="success">Servi</Badge>
                        : <Badge tone="neutral">À servir</Badge>}
                    </td>
                    {canManageCanteen && (
                      <td>
                        <div className="row gap-6" style={{ flexWrap: 'wrap' }}>
                          <Button
                            size="sm"
                            variant={row.served ? 'ghost' : 'primary'}
                            icon={CheckCircle2}
                            disabled={row.served}
                            onClick={() => serve.mutate(row.studentId)}
                          >{<StaticText source={"Pointer"} />}</Button>
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={PauseCircle}
                            onClick={() => toggleSub.mutate({ id: row.id, status: 'suspendu' })}
                          >
                            Suspendre
                          </Button>
                        </div>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="card-body">
          <p className="tiny muted">
            Les abonnements suspendus restent visibles dans l'historique : rien n'est supprimé,
            les recettes déjà encaissées restent comptabilisées.
          </p>
        </div>
      </Card>

      <Modal
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        title="Menu du jour" data-sna-i18n-title={"Menu du jour"}
        description="Un seul menu par date et par service : réenregistrer met à jour celui qui existe."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setMenuOpen(false)}>{__snaT("Annuler")}</Button>
            <Button variant="primary" icon={UtensilsCrossed} loading={saveMenu.isPending} onClick={() => saveMenu.mutate()}>
              Enregistrer le menu
            </Button>
          </>
        )}
      >
        <div className="stack">
          <div className="form-grid">
            <Field label="Service">
              <Select value={menuForm.meal} onChange={(event) => setMenuForm({ ...menuForm, meal: event.target.value })}>
                {(data?.meals ?? []).map((meal) => (
                  <option key={meal.id} value={meal.id}>{MEAL_LABEL[meal.id] ? __snaT(MEAL_LABEL[meal.id]) : meal.label}</option>
                ))}
              </Select>
            </Field>
            <Field label={__snaT("Date")}>
              <Input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
            </Field>
            <Field label={__snaT("Intitulé")} required>
              <Input value={menuForm.title} onChange={(event) => setMenuForm({ ...menuForm, title: event.target.value })} placeholder="Riz sauce arachide + banane" />
            </Field>
            <Field label="Prix par repas (FCFA)">
              <Input type="number" min={0} step={100} value={menuForm.price} onChange={(event) => setMenuForm({ ...menuForm, price: event.target.value })} />
            </Field>
            <Field label="Couverts prévus" hint="Facultatif.">
              <Input type="number" min={0} value={menuForm.capacity} onChange={(event) => setMenuForm({ ...menuForm, capacity: event.target.value })} />
            </Field>
          </div>
          <Field label={__snaT("Description")}>
            <Textarea rows={3} value={menuForm.description} onChange={(event) => setMenuForm({ ...menuForm, description: event.target.value })} placeholder="Composition, allergènes…" />
          </Field>
          {error && <div className="callout" style={{ borderColor: 'var(--danger)' }}><Info size={16} /><p className="small">{error}</p></div>}
        </div>
      </Modal>

      <Modal
        open={subOpen}
        onClose={() => setSubOpen(false)}
        title="Abonner un élève"
        description="Un seul abonnement actif par élève."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setSubOpen(false)}>{__snaT("Annuler")}</Button>
            <Button
              variant="primary"
              icon={UserPlus}
              loading={createSub.isPending}
              disabled={!subForm.studentId}
              onClick={() => createSub.mutate()}
            >
              Créer l'abonnement
            </Button>
          </>
        )}
      >
        <div className="stack">
          <Field label={__snaT("Élève")} required>
            <Select value={subForm.studentId} onChange={(event) => setSubForm({ ...subForm, studentId: event.target.value })}>
              <option value="">Choisir un élève…</option>
              {(students.data?.items ?? []).map((student) => (
                <option key={student.id} value={student.id}>
                  {student.lastName} {student.firstName} — {student.matricule}
                </option>
              ))}
            </Select>
          </Field>
          <div className="form-grid">
            <Field label="Formule">
              <Select value={subForm.plan} onChange={(event) => setSubForm({ ...subForm, plan: event.target.value })}>
                {(data?.plans ?? []).map((plan) => (
                  <option key={plan.id} value={plan.id}>{PLAN_LABEL[plan.id] ? __snaT(PLAN_LABEL[plan.id]) : plan.label}</option>
                ))}
              </Select>
            </Field>
            <Field label="Repas par semaine">
              <Input type="number" min={1} max={21} value={subForm.mealsPerWeek} onChange={(event) => setSubForm({ ...subForm, mealsPerWeek: event.target.value })} />
            </Field>
            <Field label="Montant de l'abonnement (FCFA)">
              <Input type="number" min={0} step={500} value={subForm.price} onChange={(event) => setSubForm({ ...subForm, price: event.target.value })} />
            </Field>
            <Field label={__snaT("Début")}>
              <Input type="date" value={day} onChange={(event) => setDay(event.target.value)} />
            </Field>
          </div>
          {error && <div className="callout" style={{ borderColor: 'var(--danger)' }}><Info size={16} /><p className="small">{error}</p></div>}
          <p className="tiny muted">
            Le montant reste modifiable à tout moment ; l'abonnement se suspend sans être supprimé.
            <PlayCircle size={12} style={{ marginLeft: 4, verticalAlign: '-2px' }} />
          </p>
        </div>
      </Modal>
    </>
  );
}
