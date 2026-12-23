import { useLanguage, translate } from '../lib/language';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router-dom';
import {
  Plus, Pencil, Trash2, ClipboardList, CheckCircle2, XCircle, ArrowRightLeft, SearchX,
  Phone, Mail, School, Clock, AlertTriangle, UserPlus, Eye,
  Globe2, Paperclip, FileText, Image as ImageIcon, Wallet, CalendarClock, Download, Camera, Copy, Check,
} from 'lucide-react';
import { del, get, patch, post, qs, ApiError } from '../lib/api';
import type { Admission, AdmissionDocument, AdmissionPayment, Meta } from '../lib/types';
import { ADMISSION_STATUS, labelOf, toneOf } from '../lib/labels';
import { colorFor, formatDate, relativeTime, toDateInput } from '../lib/format';
import {
  Avatar, Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, Pagination,
  SearchInput, Select, StatCard, TableSkeleton, Tabs, Textarea,
} from '../components/ui';
import { ConfirmDialog, Drawer, Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { StaticText } from '../components/static-text';


const PAGE_SIZE = 10;
const TABS = ['tous', 'en_attente', 'en_revue', 'acceptee', 'refusee', 'inscrite'] as const;
type Tab = typeof TABS[number];

type FormState = {
  studentName: string; birthDate: string; gender: 'F' | 'M'; level: string;
  guardianName: string; guardianPhone: string; guardianEmail: string;
  previousSchool: string; status: string; source: string; notes: string;
};

type ParentAccess = {
  status: 'created' | 'reset' | 'existing' | 'no-email' | 'other-role' | 'other-school';
  email: string | null; name: string | null; loginUrl: string; message: string | null;
  credentials: { email: string; password: string; name: string; mustChange: boolean; loginUrl: string } | null;
  emailDelivery: { status: string; provider: string | null; error: string | null } | null;
  smsDelivery?: { status: string; provider: string | null; error: string | null } | null;
};

const emptyForm: FormState = {
  studentName: '', birthDate: '', gender: 'F', level: '', guardianName: '',
  guardianPhone: '', guardianEmail: '', previousSchool: '', status: 'en_attente', source: 'Site web', notes: '',
};
const hasValidGuardianEmail = (value?: string | null) =>
  /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(value ?? '').trim());
const normalizeAdmissionLevel = (value?: string | null) => String(value ?? '').normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').trim().replace(/\s+/g, ' ').toLocaleLowerCase('fr-FR');

export function Admissions() {
  const language = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(language, text, values);
  const t = (value: string, values?: Readonly<Record<string, string | number>>) => translate(language, value, values);
  const toast = useToast();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();

  const [search, setSearch] = useState('');
  const [tab, setTab] = useState<Tab>('tous');
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Admission | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Admission | null>(null);
  const [toEnroll, setToEnroll] = useState<Admission | null>(null);
  const [parentAccess, setParentAccess] = useState<ParentAccess | null>(null);
  const [detail, setDetail] = useState<Admission | null>(null);
  const [decisionNote, setDecisionNote] = useState('');
  const [testForm, setTestForm] = useState({ date: '', time: '', place: '', note: '' });

  const meta = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });
  const higherEducation = meta.data?.higherEducation === true;
  const levelOptions = [...new Set([form.level, ...(meta.data?.levels ?? [])].filter(Boolean))];

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admissions', { search }],
    queryFn: () => get<{
      items: Admission[]; stats: Record<string, number>;
      canManage: boolean; canViewFinance: boolean; canManageFees: boolean;
    }>(`/admissions${qs({ search })}`),
    // Les demandes déposées en ligne arrivent en direct : la file se rafraîchit
    // toute seule, sans que le secrétariat recharge la page.
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
  const canManageAdmissions = data?.canManage ?? false;
  const canViewFinance = data?.canViewFinance ?? false;
  const canManageFees = data?.canManageFees ?? false;

  /** Dossier ouvert : pièces jointes, frais de test et paiements. */
  const dossier = useQuery({
    queryKey: ['admission', detail?.id],
    queryFn: () => get<{
      admission: Admission; documents: AdmissionDocument[]; payments: AdmissionPayment[];
      canManage: boolean; canViewFinance: boolean; canManageFees: boolean;
    }>(`/admissions/${detail?.id}`),
    enabled: Boolean(detail?.id),
  });

  const items = useMemo(() => data?.items ?? [], [data]);
  const counts = useMemo(() => {
    const result: Record<string, number> = { tous: items.length };
    items.forEach((item) => { result[item.status] = (result[item.status] ?? 0) + 1; });
    return result;
  }, [items]);

  /** Demandes déposées depuis l'annuaire public et pas encore décidées. */
  const onlinePending = useMemo(
    () => items.filter((item) => item.source === 'Annuaire public' && ['en_attente', 'en_revue'].includes(item.status)).length,
    [items],
  );

  const filtered = useMemo(() => tab === 'tous' ? items : items.filter((item) => item.status === tab), [items, tab]);
  const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  useEffect(() => { setPage(1); }, [tab, search]);

  useEffect(() => {
    if (searchParams.get('new') === '1' && canManageAdmissions) {
      openCreate();
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(admission: Admission) {
    setEditing(admission);
    setForm({
      studentName: admission.studentName,
      birthDate: toDateInput(admission.birthDate),
      gender: admission.gender,
      level: admission.level,
      guardianName: admission.guardianName,
      guardianPhone: admission.guardianPhone ?? '',
      guardianEmail: admission.guardianEmail ?? '',
      previousSchool: admission.previousSchool ?? '',
      status: admission.status,
      source: admission.source ?? 'Site web',
      notes: admission.notes ?? '',
    });
    setFormError(null);
    setFormOpen(true);
  }

  const saveMutation = useMutation({
    mutationFn: (payload: FormState) => (
      editing ? patch(`/admissions/${editing.id}`, payload) : post('/admissions', payload)
    ),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['admissions'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(t(editing ? 'Dossier mis à jour' : 'Demande enregistrée'), t('{name} · niveau {level}', { name: form.studentName, level: form.level }));
      setFormOpen(false);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const statusMutation = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => patch(`/admissions/${id}`, { status }),
    onMutate: async ({ id, status }) => {
      await queryClient.cancelQueries({ queryKey: ['admissions'] });
      const snapshot = queryClient.getQueriesData<{ items: Admission[] }>({ queryKey: ['admissions'] });
      queryClient.setQueriesData<{ items: Admission[] }>({ queryKey: ['admissions'] }, (old) => old ? {
        ...old,
        items: old.items.map((item) => item.id === id ? { ...item, status: status as Admission['status'], decisionAt: new Date().toISOString() } : item),
      } : old);
      return { snapshot };
    },
    onError: (error: ApiError, _vars, context) => {
      context?.snapshot.forEach(([key, value]) => queryClient.setQueryData(key, value));
      toast.error(t('Mise à jour impossible'), error.message);
    },
    onSuccess: (_data, vars) => {
      toast.success(t('Statut mis à jour'), t('Le dossier est désormais « {status} ».', { status: t(labelOf(ADMISSION_STATUS, vars.status)) }));
      setDetail(null);
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['admissions'] }),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => del(`/admissions/${id}`),
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: ['admissions'] });
      const snapshot = queryClient.getQueriesData<{ items: Admission[] }>({ queryKey: ['admissions'] });
      queryClient.setQueriesData<{ items: Admission[] }>({ queryKey: ['admissions'] }, (old) => old ? {
        ...old, items: old.items.filter((item) => item.id !== id),
      } : old);
      return { snapshot };
    },
    onError: (error: ApiError, _id, context) => {
      context?.snapshot.forEach(([key, value]) => queryClient.setQueryData(key, value));
      toast.error(t('Suppression impossible'), error.message);
    },
    onSuccess: () => toast.success(t('Dossier supprimé')),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['admissions'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      setToDelete(null);
    },
  });

  const enrollMutation = useMutation({
    mutationFn: ({ id }: { id: string }) => post<{
      student: { id: string; firstName: string; lastName: string; classId: string; className: string; classLevel: string };
      invoice: { id: string; reference: string; balance?: number; currency?: string } | null;
      canViewFinance: boolean; canManageFees: boolean;
      parentAccess: ParentAccess | null;
    }>(`/admissions/${id}/enroll`, {}),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['admissions'] });
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['classes'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['finance', 'invoices'] });
      const studentName = `${result.student.firstName} ${result.student.lastName}`;
      const enrollmentSummary = result.invoice
        ? t('{name} dispose d’une fiche et de la facture {reference}.', { name: studentName, reference: result.invoice.reference })
        : t('{name} dispose d’une fiche. La facture devra être émise par le service financier.', { name: studentName });
      const classSummary = result.student.className
        ? t('Classe affectée : {name}.', { name: result.student.className }) : '';
      toast.success(t('Élève inscrit'), [enrollmentSummary, classSummary].filter(Boolean).join(' '));
      setToEnroll(null);
      if (result.parentAccess?.credentials) {
        setParentAccess(result.parentAccess);
      } else if (result.parentAccess?.status === 'existing') {
        const existingParentMessage = t('Le compte parent existant a été conservé : l’élève a été rattaché avec la même adresse e-mail. Son mot de passe et ses accès sont inchangés; ne créez pas de nouvel accès et ne réinitialisez pas le mot de passe pour ajouter un enfant.');
        const emailStatus = result.parentAccess.emailDelivery?.status;
        const emailNotice = emailStatus === 'envoye'
          ? t('E-mail envoyé à {email}.', { email: result.parentAccess.email ?? '' })
          : emailStatus === 'en_attente'
            ? t('E-mail en attente de traitement.')
            : emailStatus === 'echec'
              ? t('E-mail non confirmé : remettez les identifiants au parent par un autre canal.')
              : '';
        toast.info(t('Accès parent existant'), [existingParentMessage, emailNotice].filter(Boolean).join(' '));
      } else if (result.parentAccess?.message) {
        toast.info(t('Accès parent à vérifier'), result.parentAccess.message);
      }
    },
    onError: (error: ApiError) => toast.error(t('Conversion impossible'), error.message),
  });

  /** Convocation au test d'admission (la famille reçoit date, heure, lieu). */
  const testMutation = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: Record<string, unknown> }) => post(`/admissions/${id}/test`, payload),
    onSuccess: () => {
      toast.success(t('Convocation envoyée'), t('La famille reçoit la date, l’heure et le lieu par e-mail et SMS.'));
      setTestForm({ date: '', time: '', place: '', note: '' });
      queryClient.invalidateQueries({ queryKey: ['admissions'] });
      queryClient.invalidateQueries({ queryKey: ['admission'] });
    },
    onError: (error: ApiError) => toast.error(t('Convocation impossible'), error.message),
  });

  /** Frais de test encaissés sur place ou exonérés. */
  const feeMutation = useMutation({
    mutationFn: ({ id, status, method }: { id: string; status: string; method?: string }) => (
      post(`/admissions/${id}/fee`, { status, method })
    ),
    onSuccess: () => {
      toast.success(t('Frais de test mis à jour'));
      queryClient.invalidateQueries({ queryKey: ['admissions'] });
      queryClient.invalidateQueries({ queryKey: ['admission'] });
    },
    onError: (error: ApiError) => toast.error(t('Mise à jour impossible'), error.message),
  });

  function submit() {
    if (!form.studentName.trim() || !form.guardianName.trim()) {
      setFormError(t("Le nom de l'élève et du tuteur sont obligatoires."));
      return;
    }
    if (!form.level.trim()) {
      setFormError(t('Indiquez un niveau ou un parcours.'));
      return;
    }
    saveMutation.mutate(form);
  }

  function quickStatus(admission: Admission, status: 'acceptee' | 'refusee') {
    statusMutation.mutate({ id: admission.id, status });
  }

  /** Décision depuis le dossier, avec le motif éventuel pour la famille. */
  const decide = useMutation({
    mutationFn: ({ id, status }: { id: string; status: string }) => (
      patch(`/admissions/${id}`, { status, decisionNote: decisionNote.trim() || null })
    ),
    onSuccess: () => {
      toast.success(t('Décision enregistrée'), t('La famille est prévenue par e-mail et SMS.'));
      setDecisionNote('');
      setDetail(null);
      queryClient.invalidateQueries({ queryKey: ['admissions'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
    },
    onError: (error: ApiError) => toast.error(t('Décision impossible'), error.message),
  });

  const matchingEnrollmentClasses = useMemo(() => {
    if (!toEnroll) return [];
    const requestedLevel = normalizeAdmissionLevel(toEnroll.level);
    return (meta.data?.classes ?? []).filter((cls) => normalizeAdmissionLevel(cls.level) === requestedLevel);
  }, [meta.data?.classes, toEnroll?.level]);
  const automaticEnrollmentClass = useMemo(() => [...matchingEnrollmentClasses]
    .filter((cls) => Number(cls.capacity) > Number(cls.studentCount ?? 0))
    .sort((left, right) => {
      const leftCapacity = Number(left.capacity) || 0;
      const rightCapacity = Number(right.capacity) || 0;
      const leftCount = Number(left.studentCount) || 0;
      const rightCount = Number(right.studentCount) || 0;
      const load = (leftCount / leftCapacity) - (rightCount / rightCapacity);
      return load || leftCount - rightCount
        || String(left.name).toLocaleLowerCase('fr-FR').localeCompare(String(right.name).toLocaleLowerCase('fr-FR'), 'fr-FR')
        || left.id.localeCompare(right.id);
    })[0] ?? null, [matchingEnrollmentClasses]);

  return (
    <>
      <PageHeader
        title={__snaT("Inscriptions")}
        subtitle={__snaT("Suivez les demandes d'admission et convertissez les dossiers acceptés.")}
        actions={canManageAdmissions ? <Button variant="primary" icon={Plus} onClick={openCreate}>{<StaticText source={"Nouvelle demande"} />}</Button> : undefined}
      />

      {onlinePending > 0 && (
        <div className="callout note" style={{ marginBottom: 16 }}>
          <Globe2 size={17} />
          <div className="grow">
            <strong>{__snaT('Nouvelles demandes d’inscription en ligne : {count}', { count: onlinePending })}</strong>
            <p className="small">{<StaticText source={"Des familles ont trouvé votre établissement en ligne et attendent votre décision. Accepter ou refuser envoie automatiquement la réponse par e-mail et SMS au parent."} />}</p>
          </div>
          <Button size="sm" variant="secondary" icon={Eye} onClick={() => setTab('en_attente')}>{<StaticText source={"Examiner"} />}</Button>
        </div>
      )}

      <div className="grid grid-4">
        <StatCard label={__snaT("Demandes reçues")} value={counts.tous ?? 0} icon={ClipboardList} loading={isLoading} foot={<span>{<StaticText source={"Toutes périodes"} />}</span>} />
        <StatCard label={__snaT("En cours d'examen")} value={(counts.en_attente ?? 0) + (counts.en_revue ?? 0)} icon={Clock} tone="amber" loading={isLoading} foot={<span>{<StaticText source={"À traiter par le secrétariat"} />}</span>} />
        <StatCard label={__snaT("Acceptées")} value={counts.acceptee ?? 0} icon={CheckCircle2} tone="info" loading={isLoading} foot={<span>{<StaticText source={"En attente d'inscription"} />}</span>} />
        <StatCard label={__snaT("Élèves inscrits")} value={counts.inscrite ?? 0} icon={UserPlus} tone="violet" loading={isLoading} foot={<span>{<StaticText source={"Convertis en fiches élèves"} />}</span>} />
      </div>

      <Card className="mt-16">
        <div className="table-toolbar">
          <Tabs
            value={tab}
            onChange={(value) => setTab(value as Tab)}
            options={TABS.map((key) => ({
              value: key,
              label: __snaT(key === 'tous' ? 'Tous' : labelOf(ADMISSION_STATUS, key)),
              count: counts[key] ?? 0,
            }))}
          />
          <div style={{ marginLeft: 'auto' }}>
            <SearchInput value={search} onChange={setSearch} placeholder={__snaT("Candidat, référence ou tuteur…")} />
          </div>
        </div>

        {isLoading && <TableSkeleton rows={6} cols={6} />}

        {isError && <EmptyState icon={AlertTriangle} title={t("Chargement impossible")} action={<Button onClick={() => refetch()}>{t("Réessayer")}</Button>} />}

        {!isLoading && !isError && visible.length === 0 && (
          <EmptyState
            icon={tab === 'tous' ? ClipboardList : SearchX}
            title={__snaT(tab === 'tous' ? 'Aucune demande' : 'Aucun dossier dans cette étape')}
            description={__snaT(tab === 'tous' ? 'Les demandes d’inscription déposées apparaîtront ici.' : 'Changez d’onglet ou créez une nouvelle demande.')}
            action={canManageAdmissions && tab === 'tous' ? <Button variant="primary" icon={Plus} onClick={openCreate}>{<StaticText source={"Créer une demande"} />}</Button> : undefined}
          />
        )}

        {!isLoading && !isError && visible.length > 0 && (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{__snaT("Candidat")}</th>
                    <th>{t("Niveau")}</th>
                    <th className="hide-sm">{__snaT("Tuteur")}</th>
                    <th className="hide-sm">{<StaticText source={"Déposé"} />}</th>
                    <th>{t("Statut")}</th>
                    <th>{__snaT("Décision")}</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map((admission) => (
                    <tr key={admission.id}>
                      <td onClick={() => setDetail(admission)} style={{ cursor: 'pointer' }}>
                        <div className="row-avatar">
                          <Avatar name={admission.studentName} color={colorFor(admission.id)} src={admission.photoThumb} />
                          <div>
                            <div className="cell-main">{admission.studentName}</div>
                            <div className="cell-sub">
                              {admission.reference} · {admission.source}
                              {admission.source === 'Annuaire public' && (
                                <span className="pub-inline"><Globe2 size={10} />{<StaticText source={" en ligne"} />}</span>
                              )}
                              {Boolean(admission.documentCount) && (
                                <span className="doc-inline"><Paperclip size={10} /> {admission.documentCount}</span>
                              )}
                              {canViewFinance && Number(admission.testFee ?? 0) > 0 && (
                                <span className={`fee-inline ${admission.testFeeStatus ?? 'a_payer'}`}>
                                  <Wallet size={10} /> {admission.testFeeStatus === 'paye'
                                    ? __snaT('Frais réglés')
                                    : __snaT('Frais {amount}', { amount: Number(admission.testFee).toLocaleString(language === 'fr' ? 'fr-FR' : language) })}
                                </span>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td><Badge tone="primary">{admission.level}</Badge></td>
                      <td className="hide-sm">
                        <div className="small">{admission.guardianName}</div>
                        <div className="cell-sub">{admission.guardianPhone ?? '—'}</div>
                      </td>
                      <td className="hide-sm">
                        <div className="small">{formatDate(admission.submittedAt)}</div>
                        <div className="cell-sub">{relativeTime(admission.submittedAt)}</div>
                      </td>
                      <td>
                        <Badge tone={toneOf(ADMISSION_STATUS, admission.status)} dot>{__snaT(labelOf(ADMISSION_STATUS, admission.status))}</Badge>
                      </td>
                      <td>
                        <div className="row gap-4">
                          {canManageAdmissions && ['en_attente', 'en_revue'].includes(admission.status) && (
                            <>
                              <IconButton icon={CheckCircle2} label={__snaT("Accepter")} onClick={() => quickStatus(admission, 'acceptee')} />
                              <IconButton icon={XCircle} label={__snaT("Refuser")} tone="danger" onClick={() => quickStatus(admission, 'refusee')} />
                            </>
                          )}
                          {canManageAdmissions && admission.status === 'acceptee' && (
                            <Button size="sm" variant="soft" icon={ArrowRightLeft} onClick={() => setToEnroll(admission)}>{<StaticText source={"Inscrire"} />}</Button>
                          )}
                          {admission.status === 'inscrite' && (
                            <Badge tone="violet"><CheckCircle2 size={11} />{<StaticText source={" Converti"} />}</Badge>
                          )}
                          <IconButton icon={Eye} label={__snaT("Voir le dossier")} onClick={() => { setDecisionNote(admission.decisionNote ?? ''); setDetail(admission); }} />
                          {canManageAdmissions && <IconButton icon={Pencil} label={t("Modifier")} onClick={() => openEdit(admission)} />}
                          {canManageAdmissions && <IconButton icon={Trash2} label={t("Supprimer")} tone="danger" onClick={() => setToDelete(admission)} />}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPage={setPage} />
          </>
        )}
      </Card>

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={__snaT(editing ? 'Modifier le dossier' : 'Nouvelle demande d’inscription')}
        description={__snaT('Chaque dossier reçoit une référence unique.')}
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)}>{t("Annuler")}</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>
              {__snaT(editing ? 'Enregistrer' : 'Enregistrer la demande')}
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
          <Field label={__snaT("Nom complet de l'élève")} htmlFor="aName">
            <Input id="aName" value={form.studentName} onChange={(event) => setForm({ ...form, studentName: event.target.value })} placeholder={__snaT("Prince Okemba")} />
          </Field>
          <Field label={__snaT("Niveau souhaité")} htmlFor="aLevel">
            <Input id="aLevel" list="admission-level-options" maxLength={30} value={form.level}
              onChange={(event) => setForm({ ...form, level: event.target.value })}
              placeholder={higherEducation ? 'Niveau ou parcours souhaité' : 'Niveau ou classe souhaité'} />
            <datalist id="admission-level-options">
              {levelOptions.map((level) => <option key={level} value={level} />)}
            </datalist>
          </Field>
          <Field label={t("Date de naissance")} htmlFor="aBirth">
            <Input id="aBirth" type="date" value={form.birthDate} onChange={(event) => setForm({ ...form, birthDate: event.target.value })} />
          </Field>
          <Field label={t("Sexe")} htmlFor="aGender">
            <Select id="aGender" value={form.gender} onChange={(event) => setForm({ ...form, gender: event.target.value as 'F' | 'M' })}>
              <option value="F">{<StaticText source={"Fille"} />}</option>
              <option value="M">{<StaticText source={"Garçon"} />}</option>
            </Select>
          </Field>
          <Field label={__snaT("Nom du parent / tuteur")} htmlFor="aGuardian">
            <Input id="aGuardian" value={form.guardianName} onChange={(event) => setForm({ ...form, guardianName: event.target.value })} />
          </Field>
          <Field label={t("Téléphone")} htmlFor="aPhone">
            <Input id="aPhone" value={form.guardianPhone} onChange={(event) => setForm({ ...form, guardianPhone: event.target.value })} placeholder="+242 06 000 00 00" />
          </Field>
          <Field
            label={<StaticText source={"E-mail"} />}
            htmlFor="aEmail"
            hint={t('Obligatoire pour finaliser l’inscription et ouvrir l’espace parent.')}
          >
            <Input id="aEmail" type="email" value={form.guardianEmail} onChange={(event) => setForm({ ...form, guardianEmail: event.target.value })} />
          </Field>
          <Field label={__snaT("École précédente")} htmlFor="aSchool">
            <Input id="aSchool" value={form.previousSchool} onChange={(event) => setForm({ ...form, previousSchool: event.target.value })} />
          </Field>
          <Field label={__snaT("Source")} htmlFor="aSource">
            <Select id="aSource" value={form.source} onChange={(event) => setForm({ ...form, source: event.target.value })}>
              {(meta.data?.admissionSources ?? []).map((source) => <option key={source} value={source}>{source}</option>)}
            </Select>
          </Field>
          <Field label={__snaT("Statut du dossier")} htmlFor="aStatus">
            <Select id="aStatus" value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}>
              {Object.entries(ADMISSION_STATUS).filter(([key]) => key !== 'refuse' && key !== 'inscrite').map(([key, value]) => (
                <option key={key} value={key}>{__snaT(value.label)}</option>
              ))}
            </Select>
          </Field>
          <Field label={__snaT("Observations")} htmlFor="aNotes" className="span-2">
            <Textarea id="aNotes" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder={__snaT("Pièces manquantes, entretien à planifier…")} />
          </Field>
        </div>
      </Modal>

      <Modal
        open={Boolean(toEnroll)}
        onClose={() => setToEnroll(null)}
        title={__snaT("Convertir en élève inscrit")}
        description={toEnroll ? __snaT('{name} · niveau {level}', { name: toEnroll.studentName, level: toEnroll.level }) : ''}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setToEnroll(null)}>{t("Annuler")}</Button>
            <Button
              variant="primary"
              icon={UserPlus}
              disabled={!hasValidGuardianEmail(toEnroll?.guardianEmail)}
              loading={enrollMutation.isPending}
              onClick={() => toEnroll && enrollMutation.mutate({ id: toEnroll.id })}
            >{<StaticText source={"Inscrire l'élève"} />}</Button>
          </>
        )}
      >
        <div className="callout note mt-12">
          <School size={17} />
          <div className="grow">
            <strong>{t('Affectation automatique')}</strong>
            <p className="small" style={{ margin: '4px 0 0' }}>
              {toEnroll && matchingEnrollmentClasses.length === 0
                ? t('Aucune classe configurée pour le niveau {level}.', { level: toEnroll.level })
                : automaticEnrollmentClass
                  ? t('Classe retenue automatiquement : {name} ({count}/{capacity}).', {
                    name: automaticEnrollmentClass.name,
                    count: Number(automaticEnrollmentClass.studentCount) || 0,
                    capacity: Number(automaticEnrollmentClass.capacity) || 0,
                  })
                  : t('Toutes les classes du niveau {level} sont complètes.', { level: toEnroll?.level ?? '' })}
              {' '}{t('La conversion choisit une classe du niveau demandé, puis la moins remplie disposant de places.')}
            </p>
          </div>
        </div>
        {toEnroll && !hasValidGuardianEmail(toEnroll.guardianEmail) && (
          <div className="callout note mt-12">
            <AlertTriangle size={17} />
            <div className="grow">
              <strong>{t('E-mail du tuteur requis')}</strong>
              <p className="small">{t('Une adresse e-mail valide est nécessaire pour créer l’accès parent et envoyer ses identifiants.')}</p>
              <Button size="sm" variant="secondary" onClick={() => {
                const admission = toEnroll;
                setToEnroll(null);
                openEdit(admission);
              }}>{t('Modifier le dossier')}</Button>
            </div>
          </div>
        )}
      </Modal>

      {parentAccess && <ParentAccessModal access={parentAccess} onClose={() => setParentAccess(null)} />}

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        loading={deleteMutation.isPending}
        title={__snaT("Supprimer le dossier")}
        description={toDelete ? __snaT('La demande {reference} ({student}) sera définitivement supprimée.', {
          reference: toDelete.reference, student: toDelete.studentName,
        }) : ''}
        confirmLabel={__snaT("Supprimer")}
      />

      <Drawer open={Boolean(detail)} onClose={() => setDetail(null)} label={__snaT("Dossier d’inscription")}>
        {detail && (
          <>
            <div className="drawer-head">
              <Avatar name={detail.studentName} color={colorFor(detail.id)} size="lg" src={detail.photoThumb} />
              <div className="grow">
                <div className="row gap-8 wrap">
                  <h2 style={{ fontSize: 17 }}>{detail.studentName}</h2>
                  <Badge tone={toneOf(ADMISSION_STATUS, detail.status)} dot>{__snaT(labelOf(ADMISSION_STATUS, detail.status))}</Badge>
                </div>
                <div className="small muted mt-4">{detail.reference}{<StaticText source={" · déposé "} />}{relativeTime(detail.submittedAt)}</div>
              </div>
              <button className="icon-btn" onClick={() => setDetail(null)} aria-label={t("Fermer")}><span style={{ fontSize: 18 }}>×</span></button>
            </div>
            <div className="drawer-body">
              <Card className="card-pad">
                <div className="label" style={{ marginBottom: 10 }}>{__snaT("Candidat")}</div>
                <div className="stack gap-10 small">
                  <div className="row"><span className="muted" style={{ width: 110 }}>{__snaT("Niveau")}</span><strong>{detail.level}</strong></div>
                  <div className="row"><span className="muted" style={{ width: 110 }}>{<StaticText source={"Naissance"} />}</span><span>{formatDate(detail.birthDate)}</span></div>
                  <div className="row"><span className="muted" style={{ width: 110 }}>{__snaT("Sexe")}</span><span>{__snaT(detail.gender === 'F' ? 'Fille' : 'Garçon')}</span></div>
                  <div className="row"><span className="muted" style={{ width: 110 }}>{<StaticText source={"École précédente"} />}</span><span>{detail.previousSchool ?? '—'}</span></div>
                  <div className="row"><span className="muted" style={{ width: 110 }}>{<StaticText source={"Source"} />}</span><span>{detail.source ?? '—'}</span></div>
                </div>
              </Card>
              <Card className="card-pad">
                <div className="label" style={{ marginBottom: 10 }}>{<StaticText source={"Parent / tuteur"} />}</div>
                <div className="stack gap-10 small">
                  <div className="row gap-8"><strong>{detail.guardianName}</strong></div>
                  <div className="row gap-8"><Phone size={13} style={{ color: 'var(--ink-300)' }} /> {detail.guardianPhone ?? '—'}</div>
                  <div className="row gap-8"><Mail size={13} style={{ color: 'var(--ink-300)' }} /> {detail.guardianEmail ?? '—'}</div>
                </div>
              </Card>
              {/* Pièces jointes déposées par la famille */}
              <Card className="card-pad">
                <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                  <div className="label">{__snaT("Pièces jointes")}</div>
                  <span className="tiny muted">{dossier.data?.documents.length ?? detail.documentCount ?? 0}{<StaticText source={" document(s)"} />}</span>
                </div>
                {dossier.isLoading && <div className="small muted">{<StaticText source={"Chargement…"} />}</div>}
                {!dossier.isLoading && (dossier.data?.documents.length ?? 0) === 0 && (
                  <p className="small muted" style={{ margin: 0 }}>{<StaticText source={"Aucune pièce jointe. La famille peut en ajouter depuis son lien de suivi."} />}</p>
                )}
                <div className="stack gap-8">
                  {(dossier.data?.documents ?? []).map((doc) => (
                    <a
                      key={doc.id}
                      className="doc-row"
                      href={`/api/admissions/${detail.id}/documents/${doc.id}`}
                      target="_blank"
                      rel="noreferrer"
                    >
                      {doc.mime === 'application/pdf' ? <FileText size={16} /> : <ImageIcon size={16} />}
                      <div className="grow">
                        <div className="small"><strong>{doc.label}</strong></div>
                        <div className="tiny muted">{doc.fileName} · {Math.max(1, Math.round(doc.size / 1024))}{<StaticText source={" Ko"} />}</div>
                      </div>
                      <Download size={14} />
                    </a>
                  ))}
                </div>
              </Card>

              {/* Frais de test */}
              {canViewFinance && Number(detail.testFee ?? 0) > 0 && (
                <Card className="card-pad">
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: 8 }}>
                    <div className="label">{<StaticText source={"Frais de test"} />}</div>
                    <Badge tone={detail.testFeeStatus === 'paye' ? 'success' : 'warning'} dot>
                      {__snaT(detail.testFeeStatus === 'paye' ? 'Réglés'
                        : detail.testFeeStatus === 'en_attente' ? 'Mobile Money en attente'
                          : detail.testFeeStatus === 'exonere' ? 'Exonérés' : 'À régler')}
                    </Badge>
                  </div>
                  <p className="small" style={{ margin: '0 0 8px' }}>
                    <strong>{Number(detail.testFee).toLocaleString('fr-FR')}{<StaticText source={" FCFA"} />}</strong>
                    {dossier.data?.payments.length
                      ? ` · ${__snaT('Demandes de paiement : {count}', { count: dossier.data.payments.length })}`
                      : ''}
                  </p>
                  {canManageFees && detail.testFeeStatus !== 'paye' && detail.testFeeStatus !== 'exonere' && (
                    <div className="row gap-8 wrap">
                      <Button size="sm" variant="secondary" icon={Wallet}
                        loading={feeMutation.isPending}
                        onClick={() => feeMutation.mutate({ id: detail.id, status: 'paye', method: 'Espèces' })}>{<StaticText source={"Encaissé sur place"} />}</Button>
                      <Button size="sm" variant="ghost"
                        onClick={() => feeMutation.mutate({ id: detail.id, status: 'exonere' })}>{<StaticText source={"Exonérer"} />}</Button>
                    </div>
                  )}
                </Card>
              )}

              {/* Convocation au test */}
              {['en_attente', 'en_revue', 'acceptee'].includes(detail.status) && (
                <Card className="card-pad">
                  <div className="label" style={{ marginBottom: 8 }}>{<StaticText source={"Convocation au test"} />}</div>
                  {detail.testDate ? (
                    <p className="small" style={{ margin: '0 0 8px' }}>
                      <CalendarClock size={13} /> {formatDate(detail.testDate)}
                      {detail.testTime ? ` ${__snaT('à')} ${detail.testTime}` : ''}
                      {detail.testPlace ? ` — ${detail.testPlace}` : ''}
                    </p>
                  ) : (
                    <p className="small muted" style={{ margin: '0 0 8px' }}>{<StaticText source={"Planifiez le test : la famille reçoit la convocation par e-mail et SMS."} />}</p>
                  )}
                  <div className="grid grid-2" style={{ gap: 10 }}>
                    <Field label={__snaT("Date")}>
                      <Input type="date" value={testForm.date} onChange={(event) => setTestForm({ ...testForm, date: event.target.value })} />
                    </Field>
                    <Field label={__snaT("Heure")}>
                      <Input type="time" value={testForm.time} onChange={(event) => setTestForm({ ...testForm, time: event.target.value })} />
                    </Field>
                  </div>
                  <Field label={__snaT("Lieu")}>
                    <Input value={testForm.place} onChange={(event) => setTestForm({ ...testForm, place: event.target.value })} placeholder={__snaT("Salle, campus, adresse…")} />
                  </Field>
                  <Field label={__snaT("Consigne (facultatif)")}>
                    <Input value={testForm.note} onChange={(event) => setTestForm({ ...testForm, note: event.target.value })} placeholder={__snaT("Apporter un stylo, arriver 15 minutes avant…")} />
                  </Field>
                  {canManageAdmissions && <Button
                    size="sm"
                    variant="soft"
                    icon={CalendarClock}
                    loading={testMutation.isPending}
                    disabled={!testForm.date}
                    onClick={() => testMutation.mutate({ id: detail.id, payload: testForm })}
                  >{<StaticText source={"Envoyer la convocation"} />}</Button>}
                </Card>
              )}

              {detail.notes && (
                <Card className="card-pad">
                  <div className="label" style={{ marginBottom: 6 }}>{__snaT("Observations")}</div>
                  <p className="small muted">{detail.notes}</p>
                </Card>
              )}
              <div className="stack gap-8">
                {canManageAdmissions && ['en_attente', 'en_revue'].includes(detail.status) && (
                  <>
                    <Field label={__snaT("Motif de la décision (facultatif)")} hint={__snaT("Transmis à la famille avec la décision.")}>
                      <Textarea
                        rows={2}
                        value={decisionNote}
                        onChange={(event) => setDecisionNote(event.target.value)}
                        placeholder={__snaT("Classe complète, dossier incomplet, test non concluant…")}
                      />
                    </Field>
                    <div className="row gap-8">
                      <Button variant="primary" icon={CheckCircle2} className="grow" loading={decide.isPending} onClick={() => decide.mutate({ id: detail.id, status: 'acceptee' })}>{<StaticText source={"Accepter le dossier"} />}</Button>
                      <Button variant="soft-danger" icon={XCircle} loading={decide.isPending} onClick={() => decide.mutate({ id: detail.id, status: 'refusee' })}>{<StaticText source={"Refuser"} />}</Button>
                    </div>
                  </>
                )}
                {canManageAdmissions && detail.status === 'acceptee' && (
                  <Button variant="primary" icon={UserPlus} block onClick={() => { setToEnroll(detail); setDetail(null); }}>{<StaticText source={"Convertir en inscription"} />}</Button>
                )}
                {canManageAdmissions && <Button icon={Pencil} block onClick={() => { setDetail(null); openEdit(detail); }}>{<StaticText source={"Modifier le dossier"} />}</Button>}
              </div>
            </div>
          </>
        )}
      </Drawer>
    </>
  );
}

/** Les identifiants provisoires sont montrés une fois au secrétariat; le mot de passe n'est pas journalisé. */
function ParentAccessModal({ access, onClose }: { access: ParentAccess; onClose: () => void }) {
  const language = useLanguage();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translate(language, text, values);
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const credentials = access.credentials;
  const deliveryStatus = access.emailDelivery?.status;
  const smsDeliveryStatus = access.smsDelivery?.status;
  const message = credentials ? [
    __snaT('School Net Academy — espace parent'),
    __snaT('Adresse : {url}', { url: access.loginUrl }),
    __snaT('Identifiant : {email}', { email: credentials.email }),
    __snaT('Mot de passe provisoire : {password}', { password: credentials.password }),
    __snaT('Changez ce mot de passe après la première connexion.'),
  ].join('\n') : '';

  async function copyCredentials() {
    try {
      await navigator.clipboard.writeText(message);
      setCopied(true);
      setCopyError(false);
    } catch {
      setCopyError(true);
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={__snaT("Accès parent créé")}
      description={access.email ?? undefined}
      footer={(
        <>
          {credentials && <Button variant="secondary" icon={copied ? Check : Copy} onClick={copyCredentials}>
            {__snaT(copied ? 'Message copié' : 'Copier les identifiants')}
          </Button>}
          <Button variant="primary" onClick={onClose}>{<StaticText source={"Terminer"} />}</Button>
        </>
      )}
    >
      <div className="stack gap-12">
        <div className={`callout ${deliveryStatus === 'envoye' ? 'success' : 'warning'}`} role="status">
          <div>
            <strong>{deliveryStatus === 'envoye'
              ? translate(language, 'E-mail envoyé à {email}.', { email: credentials?.email ?? access.email ?? 'la famille' })
              : __snaT(deliveryStatus === 'en_attente' ? 'E-mail mis en file d’attente.' : 'E-mail non confirmé.')}</strong>
            {deliveryStatus === 'echec' && <p>{access.emailDelivery?.error ?? __snaT('Vérifiez le fournisseur e-mail et transmettez les identifiants par un autre canal.')}</p>}
          </div>
        </div>
        <div className={`callout ${smsDeliveryStatus === 'envoye' ? 'success' : smsDeliveryStatus === 'en_attente' ? 'info' : 'warning'}`} role="status">
          <div>
            <strong>{__snaT(smsDeliveryStatus === 'envoye'
              ? 'SMS des identifiants accepté par la passerelle.'
              : smsDeliveryStatus === 'en_attente'
                ? 'SMS confidentiel chiffré en attente sur le téléphone de l’établissement.'
                : smsDeliveryStatus === 'bloque_abonnement'
                  ? 'SMS bloqué : un abonnement payé et actif est requis.'
                  : smsDeliveryStatus === 'simule'
                    ? 'SMS non envoyé : la passerelle SMS n’est pas configurée ou le service est en pause.'
                    : smsDeliveryStatus === 'non_envoye'
                      ? 'SMS non envoyé : aucun numéro de téléphone parent n’est renseigné.'
                      : 'SMS non confirmé : vérifiez le numéro et la passerelle.')}</strong>
            {access.smsDelivery?.error && <p>{access.smsDelivery.error}</p>}
            <p><StaticText source="Le SMS contenant le mot de passe n’est jamais conservé en clair dans le journal des messages." /></p>
          </div>
        </div>
        <p className="small muted" style={{ margin: 0 }}>
          {access.message}{<StaticText source={" Le parent se connecte sur "} />}<code>{access.loginUrl}</code>{<StaticText source={", avec l’adresse du formulaire, puis retrouve ses enfants et leurs factures."} />}</p>
        {credentials && <>
          <Field label={__snaT("Identifiant (adresse e-mail)")}>
            <Input readOnly value={credentials.email} onFocus={(event) => event.currentTarget.select()} />
          </Field>
          <Field label={<StaticText source={"Mot de passe provisoire"} />}>
            <Input readOnly value={credentials.password} onFocus={(event) => event.currentTarget.select()} style={{ fontFamily: 'monospace', letterSpacing: 1 }} />
          </Field>
          {copyError && <p className="small muted">{<StaticText source={"Copie automatique indisponible. Sélectionnez les champs pour copier les identifiants."} />}</p>}
          <p className="small muted" style={{ margin: 0 }}>{<StaticText source={"Ces identifiants ne seront plus affichés après la fermeture de cette fenêtre. Le mot de passe provisoire doit être remplacé lors de la première connexion, avant l’accès au portail."} />}</p>
        </>}
      </div>
    </Modal>
  );
}
