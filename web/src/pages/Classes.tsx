import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useLanguage, translate } from '../lib/language';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  School, Users, Wallet, DoorOpen, Plus, Pencil, Trash2, SearchX, ArrowRight,
  GraduationCap, CalendarClock, AlertTriangle,
} from 'lucide-react';
import { del, get, patch, post, ApiError } from '../lib/api';
import type { ClassRoom, Meta, Student } from '../lib/types';
import { useAuth } from '../lib/auth';
import { STUDENT_STATUS, labelOf, toneOf } from '../lib/labels';
import { colorFor, formatAverage, formatMoney } from '../lib/format';
import {
  Avatar, Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, ProgressBar,
  ScorePill, SearchInput, Select, StatCard, TableSkeleton,
} from '../components/ui';
import { ConfirmDialog, Drawer, Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { StaticText } from '../components/static-text';


type FormState = {
  name: string; level: string; room: string; teacherId: string;
  capacity: string; tuitionFee: string; schedule: string;
};

const emptyForm: FormState = {
  name: '', level: '', room: '', teacherId: '', capacity: '35', tuitionFee: '150000', schedule: '08:00 — 12:00',
};

export function Classes() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === 'admin';

  const [search, setSearch] = useState('');
  const [levelFilter, setLevelFilter] = useState('');
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<ClassRoom | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<ClassRoom | null>(null);
  const [detail, setDetail] = useState<ClassRoom | null>(null);

  const meta = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });
  const higherEducation = meta.data?.higherEducation === true;
  const levelOptions = [...new Set([form.level, ...(meta.data?.levels ?? [])].filter(Boolean))];
  const { data, isLoading, refetch, isError } = useQuery({
    queryKey: ['classes'],
    queryFn: () => get<{ items: ClassRoom[]; stats: Record<string, number> }>('/classes'),
  });

  const items = useMemo(() => {
    const list = data?.items ?? [];
    return list.filter((cls) => (
      (!levelFilter || cls.level === levelFilter)
      && (!search || cls.name.toLowerCase().includes(search.toLowerCase()) || (cls.teacherName ?? '').toLowerCase().includes(search.toLowerCase()))
    ));
  }, [data, search, levelFilter]);

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(cls: ClassRoom) {
    setEditing(cls);
    setForm({
      name: cls.name, level: cls.level, room: cls.room ?? '', teacherId: cls.teacherId ?? '',
      capacity: String(cls.capacity), tuitionFee: String(cls.tuitionFee), schedule: cls.schedule ?? '',
    });
    setFormError(null);
    setFormOpen(true);
  }

  const saveMutation = useMutation({
    mutationFn: (payload: FormState) => (
      editing
        ? patch(`/classes/${editing.id}`, payload)
        : post('/classes', payload)
    ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['classes'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(editing ? 'Classe mise à jour' : 'Classe créée', `${form.name} est disponible.`);
      setFormOpen(false);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => del(`/classes/${id}`),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['classes'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      toast.success('Classe supprimée');
      setToDelete(null);
    },
    onError: (error: ApiError) => toast.error('Suppression impossible', error.message),
  });

  function submit() {
    if (!form.name.trim()) {
      setFormError('Le nom de la classe est obligatoire.');
      return;
    }
    if (!form.level.trim()) {
      setFormError('Indiquez un niveau ou un parcours.');
      return;
    }
    saveMutation.mutate({ ...form, teacherId: form.teacherId || '' });
  }

  return (
    <>
      <PageHeader
        title={t("Classes")}
        subtitle="Effectifs, salles et enseignants titulaires."
        actions={isAdmin ? <Button variant="primary" icon={Plus} onClick={openCreate}>Nouvelle classe</Button> : undefined}
      />

      <div className="grid grid-4">
        <StatCard label={t("Classes ouvertes")} value={data?.stats.total ?? 0} icon={School} loading={isLoading} foot={<span>{data?.stats.students ?? 0} élèves affectés</span>} />
        <StatCard label={t("Places disponibles")} value={data?.stats.places ?? 0} icon={DoorOpen} tone="info" loading={isLoading} foot={<span>Capacité restante</span>} />
        <StatCard label={<StaticText source={"Recouvrement"} />} value={formatMoney(data?.stats.collected, true)} icon={Wallet} tone="amber" loading={isLoading} foot={<span>Tous paiements confondus</span>} />
        <StatCard label={t("Niveaux")} value={new Set(items.map((cls) => cls.level)).size} icon={GraduationCap} tone="violet" loading={isLoading} foot={<span>{higherEducation ? 'Niveaux définis par l’établissement' : 'Niveaux personnalisés'}</span>} />
      </div>

      <div className="row gap-10 wrap mt-16">
        <SearchInput value={search} onChange={setSearch} placeholder="Rechercher une classe ou un enseignant…" />
        <Select value={levelFilter} onChange={(event) => setLevelFilter(event.target.value)} style={{ width: 'auto', minWidth: 150 }} aria-label="Filtrer par niveau">
          <option value="">{<StaticText source={"Tous les niveaux"} />}</option>
          {(meta.data?.levels ?? []).map((level) => <option key={level} value={level}>{level}</option>)}
        </Select>
        {(search || levelFilter) && (
          <Button variant="ghost" onClick={() => { setSearch(''); setLevelFilter(''); }}>{__snaT("Réinitialiser")}</Button>
        )}
      </div>

      {isLoading && (
        <Card className="mt-16"><TableSkeleton rows={5} cols={4} /></Card>
      )}

      {isError && (
        <Card className="mt-16">
          <EmptyState icon={AlertTriangle} title={t("Chargement impossible")} action={<Button onClick={() => refetch()}>{t("Réessayer")}</Button>} />
        </Card>
      )}

      {!isLoading && !isError && items.length === 0 && (
        <Card className="mt-16">
          <EmptyState
            icon={SearchX}
            title="Aucune classe trouvée"
            description={search || levelFilter ? 'Ajustez vos filtres pour voir plus de classes.' : 'Créez une première classe pour organiser vos effectifs.'}
            action={isAdmin && !search && !levelFilter ? <Button variant="primary" icon={Plus} onClick={openCreate}>Créer une classe</Button> : undefined}
          />
        </Card>
      )}

      <div className="grid grid-3 mt-16">
        {items.map((cls) => {
          const fill = Math.min(100, Math.round((cls.studentCount / cls.capacity) * 100));
          return (
            <Card key={cls.id} className="card-pad" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
                <div>
                  <div className="row gap-8">
                    <h3 className="card-title">{cls.name}</h3>
                    <Badge tone="primary">{cls.level}</Badge>
                  </div>
                  <div className="small muted mt-4">{cls.room ?? 'Salle non définie'} · {cls.schedule ?? 'Horaires à définir'}</div>
                </div>
                {isAdmin && (
                  <div className="actions" style={{ opacity: 1 }}>
                    <IconButton icon={Pencil} label={t("Modifier")} onClick={() => openEdit(cls)} />
                    <IconButton icon={Trash2} label={t("Supprimer")} tone="danger" onClick={() => setToDelete(cls)} />
                  </div>
                )}
              </div>

              <div className="row gap-10">
                <Avatar name={cls.teacherName ?? 'Non assigné'} size="sm" color={cls.teacherName ? colorFor(cls.teacherName) : '#a6b5b1'} />
                <div className="grow" style={{ minWidth: 0 }}>
                  <div className="small strong truncate">{cls.teacherName ?? 'Titulaire à désigner'}</div>
                  <div className="tiny muted">{<StaticText source={"Enseignant titulaire"} />}</div>
                </div>
                <ScorePill value={cls.average ?? null} />
              </div>

              <div>
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                  <span className="tiny muted">{cls.studentCount} / {cls.capacity}{<StaticText source={" élèves"} />}</span>
                  <span className="tiny strong">{fill}%</span>
                </div>
                <ProgressBar value={fill} tone={fill >= 90 ? 'amber' : 'primary'} />
              </div>

              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div>
                  <div className="tiny muted">{<StaticText source={"Frais annuels"} />}</div>
                  <div className="small strong">{formatMoney(cls.tuitionFee)}</div>
                </div>
                <Button size="sm" variant="ghost" icon={ArrowRight} onClick={() => setDetail(cls)}>{<StaticText source={"Effectif"} />}</Button>
              </div>
            </Card>
          );
        })}
      </div>

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Modifier la classe' : 'Créer une classe'}
        description="Les effectifs et les frais sont utilisés dans toute la plateforme."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)}>{t("Annuler")}</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>
              {editing ? 'Enregistrer' : 'Créer la classe'}
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          {formError && (
            <div className="form-alert span-2">
              {formError}
            </div>
          )}
          <Field label={t("Nom de la classe")} htmlFor="className">
            <Input id="className" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} placeholder="Ex. Groupe A" />
          </Field>
          <Field label={t("Niveau")} htmlFor="classLevel" hint="Saisissez le niveau ou le parcours utilisé par votre établissement.">
            <Input id="classLevel" list="class-level-options" maxLength={30} value={form.level}
              onChange={(event) => setForm({ ...form, level: event.target.value })}
              placeholder="Niveau ou parcours" />
            <datalist id="class-level-options">
              {levelOptions.map((level) => <option key={level} value={level} />)}
            </datalist>
          </Field>
          <Field label={t("Salle")} htmlFor="classRoom">
            <Input id="classRoom" value={form.room} onChange={(event) => setForm({ ...form, room: event.target.value })} placeholder="Salle 101" data-sna-i18n-placeholder={"Salle 101"} />
          </Field>
          <Field label={t("Enseignant titulaire")} htmlFor="classTeacher">
            <Select id="classTeacher" value={form.teacherId} onChange={(event) => setForm({ ...form, teacherId: event.target.value })}>
              <option value="">{<StaticText source={"Non assigné"} />}</option>
              {(meta.data?.teachers ?? []).map((teacher) => (
                <option key={teacher.id} value={teacher.id}>{teacher.name} · {teacher.subject}</option>
              ))}
            </Select>
          </Field>
          <Field label={t("Capacité")} htmlFor="classCapacity">
            <Input id="classCapacity" type="number" min={1} max={120} value={form.capacity} onChange={(event) => setForm({ ...form, capacity: event.target.value })} />
          </Field>
          <Field label={t("Frais annuels (FCFA)")} htmlFor="classFee">
            <Input id="classFee" type="number" min={0} step={5000} value={form.tuitionFee} onChange={(event) => setForm({ ...form, tuitionFee: event.target.value })} />
          </Field>
          <Field label={__snaT("Horaires")} htmlFor="classSchedule" className="span-2">
            <Input id="classSchedule" value={form.schedule} onChange={(event) => setForm({ ...form, schedule: event.target.value })} placeholder="07:30 — 12:30" />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        loading={deleteMutation.isPending}
        title="Supprimer la classe"
        description={toDelete ? `${toDelete.name} sera retirée du catalogue. Les classes avec élèves actifs ne peuvent pas être supprimées.` : ''}
        confirmLabel="Supprimer"
      />

      <ClassDrawer classRoom={detail} onClose={() => setDetail(null)} />
    </>
  );
}

function ClassDrawer({ classRoom, onClose }: { classRoom: ClassRoom | null; onClose: () => void }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { data, isLoading } = useQuery({
    queryKey: ['class', classRoom?.id],
    queryFn: () => get<{ class: ClassRoom; students: Student[] }>(`/classes/${classRoom?.id}`),
    enabled: Boolean(classRoom?.id) && classRoom !== null,
  });

  return (
    <Drawer open={Boolean(classRoom)} onClose={onClose} label="Effectif de la classe">
      <div className="drawer-head">
        <span className="stat-icon" style={{ width: 46, height: 46, borderRadius: 13 }}><School size={20} /></span>
        <div className="grow">
          <h2 style={{ fontSize: 17 }}>{classRoom?.name}</h2>
          <div className="small muted mt-4">
            {classRoom?.level} · {classRoom?.room ?? 'Salle non définie'} · {classRoom?.teacherName ?? 'Sans titulaire'}
          </div>
        </div>
        <button className="icon-btn" onClick={onClose} aria-label={__snaT("Fermer")}><span style={{ fontSize: 18 }}>×</span></button>
      </div>
      <div className="drawer-body">
        <div className="grid grid-2" style={{ gap: 10 }}>
          <div className="card card-pad">
            <div className="stat-label">{__snaT("Effectif")}</div>
            <div className="stat-value" style={{ fontSize: 22 }}>{data?.class.studentCount ?? classRoom?.studentCount ?? 0}</div>
            <div className="tiny muted">{__snaT("sur")} {classRoom?.capacity} places</div>
          </div>
          <div className="card card-pad">
            <div className="stat-label">{__snaT("Frais annuels")}</div>
            <div className="stat-value" style={{ fontSize: 22 }}>{formatMoney(classRoom?.tuitionFee, true)}</div>
            <div className="tiny muted">par élève</div>
          </div>
        </div>

        <Card>
          <div className="card-head">
            <h3>Élèves de la classe</h3>
            <Badge tone="neutral">{data?.students.length ?? 0}</Badge>
          </div>
          {isLoading && <TableSkeleton rows={5} cols={3} />}
          {!isLoading && (data?.students.length ?? 0) === 0 && (
            <EmptyState icon={Users} title="Effectif vide" description="Aucun élève n'est encore affecté à cette classe." />
          )}
          <div className="card-body stack">
            {(data?.students ?? []).map((student) => (
              <div key={student.id} className="list-row">
                <Avatar name={`${student.firstName} ${student.lastName}`} size="sm" color={colorFor(student.id)} />
                <div className="grow">
                  <div className="strong" style={{ fontSize: 13 }}>{student.firstName} {student.lastName}</div>
                  <div className="tiny muted">{student.matricule} · {student.guardianName ?? 'Tuteur inconnu'}</div>
                </div>
                <div className="right">
                  <Badge tone={toneOf(STUDENT_STATUS, student.status)}><StaticText source={labelOf(STUDENT_STATUS, student.status)} /></Badge>
                  <div className="tiny muted mt-4">{formatAverage(student.average ?? null)}</div>
                </div>
              </div>
            ))}
          </div>
        </Card>

        <div className="tiny muted row gap-6">
          <CalendarClock size={12} /> {classRoom?.schedule ?? 'Horaires à définir'}
        </div>
      </div>
    </Drawer>
  );
}
