import { useLanguage, translate } from '../lib/language';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  Plus, Pencil, Trash2, Users, UserPlus, Wallet, GraduationCap, Phone, Mail, MapPin,
  CalendarDays, FileText, ArrowRight, SearchX, Eye, Award, AlertTriangle, Download,
  CreditCard, Printer, Camera, ImagePlus, UserRound, Loader2, Upload, FileSpreadsheet,
  Copy, Check, ShieldCheck, KeyRound,
} from 'lucide-react';
import { del, get, patch, post, qs, ApiError } from '../lib/api';
import { isOfflineQueued } from '../lib/offline';
import type { ListResponse, Meta, SchoolCard, Student, StudentDetail, StudentHistoryResponse } from '../lib/types';
import { useAuth } from '../lib/auth';
import { hasStaffPermission } from '../lib/staff-permissions';
import { ATTENDANCE_STATUS, PAYMENT_STATUS, STUDENT_STATUS, appreciationOf, labelOf, toneOf } from '../lib/labels';
import { ageFrom, colorFor, formatAverage, formatDate, formatMoney, relativeTime, toDateInput } from '../lib/format';
import { datedFilename, downloadCsv } from '../lib/csv';
import {
  Avatar, Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, Pagination,
  ProgressBar, ScorePill, SearchInput, Select, StatCard, TableSkeleton, Tabs, Textarea,
} from '../components/ui';
import { Drawer, Modal, ConfirmDialog } from '../components/overlays';
import { useToast } from '../components/toast';
import { CardPreview } from '../components/card-preview';
import { CardPrintSheet } from '../components/card-print-sheet';
import { Restricted, ScopeNotice } from '../components/restricted';
import { usePermissions } from '../lib/permissions';
import { preparePhoto } from '../lib/image';
import { ImportStudents } from '../components/import-students';
import { StaticText } from '../components/static-text';
import { StudentHistoryReport } from '../components/student-history-report';
import { cardDocumentLabel, cardDocumentType } from '../lib/card-vocabulary';


const PAGE_SIZE = 12;

/**
 * Accès parent renvoyé par l'API lors d'une inscription : identifiants créés
 * une seule fois, envoyés par e-mail et SMS quand les coordonnées et services le permettent.
 */
type ParentAccess = {
  status: 'created' | 'reset' | 'existing' | 'no-email' | 'other-role' | 'other-school';
  email: string | null;
  name: string | null;
  credentials: { email: string; password: string; name: string; mustChange: boolean; loginUrl: string } | null;
  loginUrl: string;
  emailDelivery?: { status: string; provider: string | null; error: string | null } | null;
  smsDelivery?: { status: string; provider: string | null; error: string | null } | null;
  message: string | null;
};

type StudentInvitation = {
  email: string; link: string; expiresAt: string;
  deliveryStatus?: 'envoye' | 'en_attente' | 'echec'; deliveryError?: string | null;
};

type ChildAccessCredentials = { loginId: string; password: string; mustChange: boolean; loginUrl: string };

type FormState = {
  firstName: string; lastName: string; gender: 'F' | 'M'; birthDate: string; classId: string;
  guardianName: string; guardianPhone: string; guardianEmail: string; studentEmail: string; address: string;
  status: string; notes: string; studentType: 'eleve' | 'etudiant'; programId: string; academicLevel: string;
  photo: string; photoThumb: string;
};

const emptyForm: FormState = {
  firstName: '', lastName: '', gender: 'F', birthDate: '', classId: '',
  guardianName: '', guardianPhone: '', guardianEmail: '', studentEmail: '', address: '', status: 'actif', notes: '',
  studentType: 'eleve', programId: '', academicLevel: '', photo: '', photoThumb: '',
};

export function Students() {
  const language = useLanguage();
  const __snaT = (text: string) => translate(language, text);
  const t = (value: string) => translate(language, value);
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [searchParams, setSearchParams] = useSearchParams();
  const isAdmin = user?.role === 'admin';
  const canManageStudents = hasStaffPermission(user, 'students.manage');
  const isParent = user?.role === 'parent';

  const [search, setSearch] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [genderFilter, setGenderFilter] = useState('');
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Student | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Student | null>(null);
  const [parentAccess, setParentAccess] = useState<ParentAccess | null>(null);
  const [studentInvitation, setStudentInvitation] = useState<StudentInvitation | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [cardPreview, setCardPreview] = useState<SchoolCard | null>(null);
  const [queuedCardPreview, setQueuedCardPreview] = useState<SchoolCard | null>(null);
  /** Carte envoyée à l'impression : recto puis verso, rien d'autre. */
  const [printingCard, setPrintingCard] = useState<SchoolCard | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoDirty, setPhotoDirty] = useState(false);
  const [importOpen, setImportOpen] = useState(false);

  const meta = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });
  const higherEducation = meta.data?.higherEducation === true;
  const academicLevelOptions = [...new Set([
    ...(meta.data?.academicLevels ?? []), ...(meta.data?.levels ?? []), form.academicLevel,
  ].filter(Boolean))];
  const studentPortalStatus = useQuery({
    queryKey: ['student-portal-status'], queryFn: () => get<{ enabled: boolean }>('/student-portal/status'),
    enabled: isAdmin, retry: false, staleTime: 60000,
  });

  const queryKey = ['students', { search, classFilter, statusFilter, typeFilter, genderFilter }] as const;
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey,
    queryFn: () => get<ListResponse<Student> & {
      stats: Record<string, number>; directoryStats: {
        total: number; actifs: number; filles: number; garcons: number; nonRenseigne: number;
      }; term: string;
    }>(`/students${qs({ search, classId: classFilter, status: statusFilter, type: typeFilter, gender: genderFilter })}`),
  });

  const items = data?.items ?? [];
  const filtered = useMemo(() => items, [items]);
  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const visible = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);

  useEffect(() => { setPage(1); }, [search, classFilter, statusFilter, typeFilter, genderFilter]);

  useEffect(() => {
    if (searchParams.get('new') === '1' && canManageStudents) {
      openCreate();
      const next = new URLSearchParams(searchParams);
      next.delete('new');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  // Un lien du tableau de bord ouvre directement la bonne fiche, uniquement
  // après vérification de sa présence dans la liste autorisée par l'API.
  useEffect(() => {
    const requested = searchParams.get('enfant');
    if (!isParent || !requested || !data) return;
    if (data.items.some((student) => student.id === requested)) setDetailId(requested);
    const next = new URLSearchParams(searchParams);
    next.delete('enfant');
    setSearchParams(next, { replace: true });
  }, [isParent, data, searchParams, setSearchParams]);

  function openCreate() {
    setEditing(null);
    setForm({ ...emptyForm, studentType: higherEducation ? 'etudiant' : 'eleve' });
    setPhotoDirty(false);
    setFormError(null);
    setFormOpen(true);
  }

  /** Photo d'identité : redimensionnée et compressée avant l'envoi. */
  async function pickPhoto(file: File | undefined) {
    if (!file) return;
    setPhotoBusy(true);
    try {
      const { photo, photoThumb } = await preparePhoto(file);
      setForm((current) => ({ ...current, photo, photoThumb }));
      setPhotoDirty(true);
      setFormError(null);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : 'Photo illisible.');
    } finally {
      setPhotoBusy(false);
    }
  }

  function openEdit(student: Student) {
    setEditing(student);
    setForm({
      firstName: student.firstName,
      lastName: student.lastName,
      gender: student.gender,
      birthDate: toDateInput(student.birthDate),
      classId: student.classId ?? '',
      guardianName: student.guardianName ?? '',
      guardianPhone: student.guardianPhone ?? '',
      guardianEmail: student.guardianEmail ?? '',
      studentEmail: student.studentEmail ?? '',
      address: student.address ?? '',
      status: student.status,
      notes: student.notes ?? '',
      studentType: student.studentType === 'etudiant' ? 'etudiant' : 'eleve',
      programId: student.programId ?? '',
      academicLevel: student.academicLevel ?? '',
      photo: '',
      photoThumb: student.photoThumb ?? '',
    });
    setPhotoDirty(false);
    setFormError(null);
    setFormOpen(true);
  }

  async function openCard(studentId: string) {
    try {
      const { card } = await get<{ card: SchoolCard }>(`/cards/${studentId}`);
      setCardPreview(card);
    } catch (error) {
      toast.error('Carte indisponible', error instanceof ApiError ? error.message : 'Réessayez.');
    }
  }

  function closeCreationAccess() {
    setParentAccess(null);
    setStudentInvitation(null);
    if (queuedCardPreview) {
      setCardPreview(queuedCardPreview);
      setQueuedCardPreview(null);
    }
  }

  const saveMutation = useMutation({
    mutationFn: (payload: FormState) => (
      editing
        ? patch<{ student: Student; card?: SchoolCard | null; parentAccess: ParentAccess | null; studentAccess: StudentInvitation | null }>(`/students/${editing.id}`, payload)
        : post<{ student: Student; card: SchoolCard | null; parentAccess: ParentAccess | null; studentAccess: StudentInvitation | null }>('/students', payload)
    ),
    onSuccess: async (result) => {
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      queryClient.invalidateQueries({ queryKey: ['cards'] });
      setFormOpen(false);
      if (isOfflineQueued(result)) {
        toast.success('Élève enregistré sur cet appareil', `${result.localReference} — synchronisation automatique au retour du réseau.`);
        return;
      }
      if (editing) {
        // La modification peut également renouveler un accès : garder son
        // dialogue prioritaire sur la carte éventuelle de la fiche.
        if (result.parentAccess?.credentials) setParentAccess(result.parentAccess);
        else if (result.parentAccess?.message) {
          toast.info(
            result.parentAccess.status === 'existing' ? 'Accès parent conservé' : 'Accès parent à vérifier',
            result.parentAccess.message,
          );
        }
        if (result.studentAccess) setStudentInvitation({
          ...result.studentAccess,
          link: `${window.location.origin}${result.studentAccess.link}`,
        });
        toast.success('Fiche mise à jour', `${form.firstName} ${form.lastName} a été modifié.`);
        return;
      }

      // La carte est émise pendant la transaction d'inscription. Récupérer son
      // aperçu avant d'ouvrir le dialogue d'accès afin de pouvoir l'afficher
      // juste après, sans superposer deux fenêtres modales.
      let createdCard: SchoolCard | null = result.card ?? null;
      if (!createdCard) {
        try {
          const { card } = await get<{ card: SchoolCard }>(`/cards/${result.student.id}`);
          createdCard = card;
        } catch {
          /* la carte reste consultable depuis la page Cartes scolaires */
        }
      }
      const accessDialogWillOpen = Boolean(result.parentAccess?.credentials || result.studentAccess);
      if (accessDialogWillOpen) setQueuedCardPreview(createdCard);
      else setCardPreview(createdCard);

      // Le compte est ouvert à l'inscription : afficher ses identifiants ou le
      // lien une seule fois, puis montrer l'aperçu de carte à la fermeture.
      if (result.parentAccess?.credentials) setParentAccess(result.parentAccess);
      else if (result.parentAccess?.message) {
        toast.info(
          result.parentAccess.status === 'existing' ? 'Accès parent conservé' : 'Accès parent à vérifier',
          result.parentAccess.message,
        );
      }
      if (result.studentAccess) setStudentInvitation({
        ...result.studentAccess,
        link: `${window.location.origin}${result.studentAccess.link}`,
      });
      toast.success('Élève inscrit', `${form.firstName} ${form.lastName} rejoint la scolarité.`);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => del(`/students/${id}`),
    onMutate: async (id: string) => {
      await queryClient.cancelQueries({ queryKey: ['students'] });
      const snapshot = queryClient.getQueriesData<ListResponse<Student>>({ queryKey: ['students'] });
      queryClient.setQueriesData<ListResponse<Student>>({ queryKey: ['students'] }, (old) => old ? {
        ...old,
        items: old.items.filter((student) => student.id !== id),
      } : old);
      return { snapshot };
    },
    onError: (error: ApiError, _id, context) => {
      context?.snapshot.forEach(([key, value]) => queryClient.setQueryData(key, value));
      toast.error('Suppression impossible', error.message);
    },
    onSuccess: () => toast.success('Fiche supprimée', 'L’élève et son historique ont été retirés.'),
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['students'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      setToDelete(null);
    },
  });

  const stats = data?.stats ?? {};
  const directoryStats = data?.directoryStats ?? { total: 0, actifs: 0, filles: 0, garcons: 0, nonRenseigne: 0 };
  const hasFilters = Boolean(search || classFilter || statusFilter || typeFilter || genderFilter);
  function setDirectoryGender(gender = '') {
    setSearch(''); setClassFilter(''); setStatusFilter(''); setTypeFilter('');
    setGenderFilter(gender); setPage(1);
  }
  const scored = items.filter((student) => student.average !== null && student.average !== undefined);
  const classAverage = scored.length
    ? scored.reduce((sum, student) => sum + (student.average ?? 0), 0) / scored.length
    : null;

  function submit() {
    if (!form.firstName.trim() || !form.lastName.trim()) {
      setFormError('Le prénom et le nom sont obligatoires.');
      return;
    }
    if (!editing && form.studentType === 'eleve' && !form.guardianEmail.trim()) {
      setFormError('L’e-mail du tuteur est obligatoire pour créer automatiquement son compte parent.');
      return;
    }
    if (!editing && form.studentType === 'eleve' && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(form.guardianEmail.trim())) {
      setFormError('Saisissez une adresse e-mail valide pour le tuteur.');
      return;
    }
    setFormError(null);
    const payload: Record<string, unknown> = {
      ...form,
      birthDate: form.birthDate || '',
      classId: form.studentType === 'etudiant' ? '' : form.classId || '',
      programId: form.studentType === 'etudiant' ? form.programId || '' : '',
      academicLevel: form.studentType === 'etudiant' ? form.academicLevel || '' : '',
      studentEmail: form.studentType === 'etudiant' ? form.studentEmail.trim() : '',
    };
    // La photo n'est transmise que si elle a été choisie ou retirée : une simple
    // modification de l'adresse ne doit pas effacer la photo existante.
    if (!photoDirty) {
      delete payload.photo;
      delete payload.photoThumb;
    }
    saveMutation.mutate(payload as FormState);
  }

  function exportCsv() {
    const count = downloadCsv(datedFilename('eleves'), filtered, [
      { header: 'Matricule', value: (s) => s.matricule },
      { header: 'Nom', value: (s) => s.lastName },
      { header: 'Prénom', value: (s) => s.firstName },
      { header: 'Sexe', value: (s) => s.gender },
      { header: 'Naissance', value: (s) => s.birthDate ?? '' },
      { header: 'Profil', value: (s) => (s.studentType === 'etudiant' ? 'Étudiant' : 'Élève') },
      { header: 'Classe / Filière', value: (s) => s.className ?? s.programName ?? '' },
      { header: 'Niveau', value: (s) => s.level ?? s.academicLevel ?? '' },
      { header: 'Statut', value: (s) => __snaT(labelOf(STUDENT_STATUS, s.status)) },
      { header: 'Tuteur', value: (s) => s.guardianName ?? '' },
      { header: 'Téléphone tuteur', value: (s) => s.guardianPhone ?? '' },
      { header: 'E-mail tuteur', value: (s) => s.guardianEmail ?? '' },
      { header: 'E-mail étudiant', value: (s) => s.studentEmail ?? '' },
      { header: 'Payé (FCFA)', value: (s) => s.paidTotal ?? 0 },
      { header: 'Moyenne /20', value: (s) => (s.average === null || s.average === undefined ? '' : s.average) },
    ]);
    toast.success('Export CSV prêt', `${count} dossier(s) exporté(s).`);
  }

  return (
    <>
      <PageHeader
        title={isParent ? 'Mes enfants' : 'Élèves'}
        subtitle={isParent ? 'Suivez la scolarité de vos enfants.' : 'Dossiers, affectations et situation financière des élèves.'}
        actions={isParent ? (
          <Link to="/ecoles" className="btn btn-primary"><UserPlus size={15} />{<StaticText source={" Demander l’inscription d’un enfant"} />}</Link>
        ) : (
          <>
            <Button icon={Download} onClick={exportCsv} disabled={!filtered.length}>{__snaT("Exporter")}</Button>
            {canManageStudents && <Button icon={FileSpreadsheet} onClick={() => setImportOpen(true)}>{<StaticText source={"Importer"} />}</Button>}
            {canManageStudents && <Button icon={Users} onClick={() => setDirectoryGender()}>{<StaticText source={"Tout afficher"} />}</Button>}
            {canManageStudents && <Button variant="primary" icon={Plus} onClick={openCreate}>{<StaticText source={"Nouvel élève"} />}</Button>}
          </>
        )}
      />

      {!isParent && <div className="grid grid-4">
        <StatCard
          label="Élèves au total"
          value={directoryStats.total}
          icon={Users}
          loading={isLoading}
          onClick={() => setDirectoryGender()}
          onClickLabel={t('Afficher tous les dossiers élèves')}
          foot={(
            <div className="stat-breakdown">
              <span>{directoryStats.actifs}<StaticText source=" actifs" /></span>
              <div className="stat-breakdown-counts" role="group" aria-label={t('Répartition des élèves par sexe')}>
                <button type="button" className="stat-breakdown-button" aria-pressed={genderFilter === 'F'}
                  aria-label={t('Afficher les dossiers des filles')} onClick={() => setDirectoryGender('F')}>
                  <strong>{directoryStats.filles}</strong> <StaticText source="Filles" />
                </button>
                <button type="button" className="stat-breakdown-button" aria-pressed={genderFilter === 'M'}
                  aria-label={t('Afficher les dossiers des garçons')} onClick={() => setDirectoryGender('M')}>
                  <strong>{directoryStats.garcons}</strong> <StaticText source="Garçons" />
                </button>
                {directoryStats.nonRenseigne > 0 && <button type="button" className="stat-breakdown-button"
                  aria-pressed={genderFilter === 'unknown'} aria-label={t('Afficher les dossiers sans sexe renseigné')}
                  onClick={() => setDirectoryGender('unknown')}>
                  <strong>{directoryStats.nonRenseigne}</strong> <StaticText source="Non précisé" />
                </button>}
              </div>
            </div>
          )}
        />
        <StatCard label={t("Nouvelles inscriptions")} value={stats.nouveaux ?? 0} icon={UserPlus} tone="violet" loading={isLoading} foot={<span>{__snaT("30 derniers jours")}</span>} />
        <StatCard label={t("Solde à recouvrer")} value={formatMoney(stats.soldeDu, true)} icon={Wallet} tone="amber" loading={isLoading} foot={<span>{<StaticText source={"Frais annuels restants"} />}</span>} />
        <StatCard label={t("Moyenne générale")} value={`${formatAverage(classAverage)}/20`} icon={Award} tone="info" loading={isLoading} foot={<span>{data?.term ?? 'Période en cours'}</span>} />
      </div>}

      <Card className="mt-16">
        <div className="table-toolbar">
          <SearchInput value={search} onChange={setSearch} placeholder={t("Nom, matricule ou tuteur…")} />
          {!isParent && <div className="filter-bar" style={{ marginLeft: 'auto' }}>
            <Select value={typeFilter} onChange={(event) => setTypeFilter(event.target.value)} aria-label="Filtrer par profil" data-sna-i18n-aria-label={"Filtrer par profil"}>
              <option value="">{<StaticText source={"Élèves & étudiants"} />}</option>
              <option value="eleve">{<StaticText source={"Élèves (école)"} />}</option>
              <option value="etudiant">{<StaticText source={"Étudiants (université)"} />}</option>
            </Select>
            <Select value={genderFilter} onChange={(event) => setGenderFilter(event.target.value)} aria-label={t('Filtrer par sexe')}>
              <option value="">{t('Tous les sexes')}</option>
              <option value="F">{t('Filles')}</option>
              <option value="M">{t('Garçons')}</option>
              <option value="unknown">{t('Non précisé')}</option>
            </Select>
            <Select value={classFilter} onChange={(event) => setClassFilter(event.target.value)} aria-label="Filtrer par classe" data-sna-i18n-aria-label={"Filtrer par classe"}>
              <option value="">{<StaticText source={"Toutes les classes"} />}</option>
              {(meta.data?.classes ?? []).map((cls) => (
                <option key={cls.id} value={cls.id}>{cls.name}</option>
              ))}
            </Select>
            <Select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filtrer par statut" data-sna-i18n-aria-label={"Filtrer par statut"}>
              <option value="">{<StaticText source={"Tous les statuts"} />}</option>
              {Object.entries(STUDENT_STATUS).map(([key, value]) => (
                <option key={key} value={key}>{value.label}</option>
              ))}
            </Select>
          </div>}
        </div>

        {isLoading && <TableSkeleton rows={7} cols={6} />}

        {isError && (
          <EmptyState
            icon={AlertTriangle}
            title={t("Chargement impossible")}
            description="Une erreur est survenue lors de la récupération des élèves."
            action={<Button variant="primary" onClick={() => refetch()}>{t("Réessayer")}</Button>}
          />
        )}

        {!isLoading && !isError && visible.length === 0 && (
          <EmptyState
            icon={hasFilters ? SearchX : Users}
            title={hasFilters ? 'Aucun élève ne correspond' : isParent ? 'Aucun enfant rattaché' : 'Aucun élève inscrit'}
            description={hasFilters ? 'Essayez un autre nom, une autre classe ou réinitialisez les filtres.' : isParent ? 'Contactez le secrétariat pour associer votre compte à une fiche élève.' : 'Commencez par inscrire un premier élève pour alimenter la scolarité.'}
            action={hasFilters ? (
              <Button onClick={() => setDirectoryGender()}>{<StaticText source={"Réinitialiser les filtres"} />}</Button>
            ) : canManageStudents ? (
              <Button variant="primary" icon={Plus} onClick={openCreate}>{<StaticText source={"Inscrire un élève"} />}</Button>
            ) : isParent ? <Link className="btn btn-primary" to="/app/messages">{<StaticText source={"Contacter l’école"} />}</Link> : undefined}
          />
        )}

        {!isLoading && !isError && visible.length > 0 && (
          <>
            {isParent ? <div className="grid grid-3" style={{ padding: 16 }}>
              {visible.map((student) => <Card key={student.id} className="card-pad">
                <div className="row gap-12" style={{ alignItems: 'center' }}>
                  <Avatar name={`${student.firstName} ${student.lastName}`} color={colorFor(student.id)} src={student.photoThumb} size="lg" />
                  <div className="grow"><div className="strong">{student.firstName} {student.lastName}</div>
                    <div className="small muted">{student.className ?? student.programName ?? 'Classe non affectée'}</div>
                    <div className="tiny muted">{student.matricule}</div>
                  </div>
                  <Badge tone={toneOf(STUDENT_STATUS, student.status)}><StaticText source={labelOf(STUDENT_STATUS, student.status)} /></Badge>
                </div>
                <div className="row gap-8 wrap mt-16" style={{ alignItems: 'center' }}>
                  <span className="small muted">{<StaticText source={"Moyenne · "} />}{data?.term ?? 'période en cours'}</span>
                  <ScorePill value={student.average ?? null} />
                </div>
                <div className="row gap-8 wrap mt-16">
                  <Button variant="primary" icon={Eye} onClick={() => setDetailId(student.id)}>{t("Voir la fiche")}</Button>
                </div>
              </Card>)}
            </div> : <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t("Élève")}</th>
                    <th>{t("Classe")}</th>
                    <th className="hide-sm">{__snaT("Tuteur")}</th>
                    <th>{__snaT("Moyenne")}</th>
                    <th className="hide-sm">{__snaT("Scolarité")}</th>
                    <th>{t("Statut")}</th>
                    <th aria-label={t("Actions")} />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((student) => {
                    const annualFee = (student.tuitionFee ?? 0) + 25000;
                    const progress = annualFee ? Math.min(100, Math.round((student.paidTotal / annualFee) * 100)) : 0;
                    const status = STUDENT_STATUS[student.status];
                    return (
                      <tr key={student.id} onClick={() => { if (!student.offlinePending) setDetailId(student.id); }} style={{ cursor: student.offlinePending ? 'default' : 'pointer' }}>
                        <td>
                          <div className="row-avatar">
                            <Avatar name={`${student.firstName} ${student.lastName}`} color={colorFor(student.id)} src={student.photoThumb} />
                            <div>
                              <div className="cell-main">{student.firstName} {student.lastName}</div>
                              <div className="cell-sub">{student.matricule} · {student.gender === 'F' ? 'Fille' : 'Garçon'}{ageFrom(student.birthDate) !== null ? ` · ${ageFrom(student.birthDate)} ans` : ''}</div>
                              {student.offlinePending && <div className="tiny" style={{ color: 'var(--amber-700)' }}>{<StaticText source={"Conservé localement · "} />}{student.offlineStatus ?? 'en attente'}</div>}
                            </div>
                          </div>
                        </td>
                        <td>
                          {student.studentType === 'etudiant' ? (
                            <>
                              <div className="cell-main" style={{ fontWeight: 500 }}>{student.programName ?? 'Filière non définie'}</div>
                              <div className="cell-sub">{student.academicLevel ?? 'Niveau ?'}{<StaticText source={" · Université"} />}</div>
                            </>
                          ) : (
                            <>
                              <div className="cell-main" style={{ fontWeight: 500 }}>{student.className ?? 'Non affecté'}</div>
                              <div className="cell-sub">{student.level ?? '—'}</div>
                            </>
                          )}
                        </td>
                        <td className="hide-sm">
                          <div style={{ fontSize: 13 }}>{student.guardianName ?? '—'}</div>
                          <div className="cell-sub">{student.guardianPhone ?? ''}</div>
                        </td>
                        <td>
                          <ScorePill value={student.average ?? null} />
                        </td>
                        <td className="hide-sm" style={{ minWidth: 130 }}>
                          <ProgressBar value={progress} tone={progress >= 66 ? 'primary' : progress >= 33 ? 'amber' : 'danger'} />
                          <div className="cell-sub mt-4">{progress}% · {formatMoney(student.paidTotal, true)}</div>
                        </td>
                        <td>
                          {student.offlinePending
                            ? <Badge tone="warning" dot>{<StaticText source={"À synchroniser"} />}</Badge>
                            : <Badge tone={toneOf(STUDENT_STATUS, status ? student.status : undefined)} dot><StaticText source={labelOf(STUDENT_STATUS, student.status)} /></Badge>}
                        </td>
                        <td>
                          <div className="actions" onClick={(event) => event.stopPropagation()}>
                            <IconButton icon={Eye} label={t("Voir la fiche")} disabled={student.offlinePending} onClick={() => setDetailId(student.id)} />
                            <IconButton icon={CreditCard} label={t("Carte scolaire")} disabled={student.offlinePending} onClick={() => openCard(student.id)} />
                            {canManageStudents && <IconButton icon={Pencil} label={t("Modifier")} disabled={student.offlinePending} onClick={() => openEdit(student)} />}
                            {canManageStudents && <IconButton icon={Trash2} label={t("Supprimer")} disabled={student.offlinePending} tone="danger" onClick={() => setToDelete(student)} />}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>}
            <Pagination page={page} pageSize={PAGE_SIZE} total={filtered.length} onPage={setPage} />
          </>
        )}
      </Card>

      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        title={editing ? 'Modifier la fiche élève' : 'Inscrire un nouvel élève'}
        description={editing ? 'Les informations sont mises à jour immédiatement.' : 'Le matricule est généré automatiquement.'}
        wide
        footer={(
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)}>{t("Annuler")}</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>
              {editing ? 'Enregistrer' : "Inscrire l'élève"}
            </Button>
          </>
        )}
      >
        <div className="photo-field">
          <div className={form.photo || form.photoThumb ? 'photo-preview filled' : 'photo-preview'}>
            {form.photo || form.photoThumb
              ? <img src={form.photo || form.photoThumb} alt="Photo d'identité" data-sna-i18n-alt={"Photo d'identité"} />
              : <UserRound size={26} />}
          </div>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="strong">{<StaticText source={"Photo d’identité"} />}</div>
            <p className="tiny muted" style={{ margin: '2px 0 8px' }}>{<StaticText source={"Facultatif. JPG, PNG ou WebP : l’image est recadrée et compressée automatiquement, puis imprimée sur la carte scolaire et affichée dans les listes de présence."} />}</p>
            <div className="row gap-8 wrap">
              <label className={`btn btn-secondary btn-sm${photoBusy ? ' is-busy' : ''}`} style={{ cursor: 'pointer' }}>
                {photoBusy ? <Loader2 size={14} className="spin" /> : <Camera size={14} />}
                <span>{form.photo || form.photoThumb ? 'Changer la photo' : 'Choisir une photo'}</span>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/*"
                  style={{ display: 'none' }}
                  onChange={(event) => {
                    void pickPhoto(event.target.files?.[0]);
                    event.target.value = '';
                  }}
                />
              </label>
              {(form.photo || form.photoThumb) && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setForm({ ...form, photo: '', photoThumb: '' });
                    setPhotoDirty(true);
                  }}
                >{<StaticText source={"Retirer"} />}</Button>
              )}
              <span className="tiny muted row gap-6" style={{ alignItems: 'center' }}>
                <ImagePlus size={13} />{<StaticText source={" 480 px max · environ 30 ko"} />}</span>
            </div>
          </div>
        </div>

        <div className="form-grid">
          {formError && (
            <div className="form-alert span-2">
              {formError}
            </div>
          )}
          <Field label={t("Prénom")} htmlFor="firstName">
            <Input id="firstName" value={form.firstName} onChange={(event) => setForm({ ...form, firstName: event.target.value })} placeholder="Aya" />
          </Field>
          <Field label={t("Nom")} htmlFor="lastName">
            <Input id="lastName" value={form.lastName} onChange={(event) => setForm({ ...form, lastName: event.target.value })} placeholder="Mbemba" />
          </Field>
          <Field label={t("Sexe")} htmlFor="gender">
            <Select id="gender" value={form.gender} onChange={(event) => setForm({ ...form, gender: event.target.value as 'F' | 'M' })}>
              <option value="F">{<StaticText source={"Fille"} />}</option>
              <option value="M">{<StaticText source={"Garçon"} />}</option>
            </Select>
          </Field>
          <Field label={t("Date de naissance")} htmlFor="birthDate">
            <Input id="birthDate" type="date" value={form.birthDate} onChange={(event) => setForm({ ...form, birthDate: event.target.value })} />
          </Field>
          <Field label={t("Profil")} htmlFor="studentType" hint={higherEducation ? 'Profil étudiant, apprenant ou stagiaire selon votre organisation.' : 'École (classe) ou université (filière).'}>
            <Select
              id="studentType"
              value={form.studentType}
              onChange={(event) => setForm({ ...form, studentType: event.target.value as 'eleve' | 'etudiant' })}
            >
              <option value="eleve">{higherEducation ? 'Élève' : <StaticText source={"Élève — école"} />}</option>
              <option value="etudiant">{higherEducation ? 'Étudiant / apprenant' : <StaticText source={"Étudiant — université"} />}</option>
            </Select>
          </Field>
          {form.studentType === 'eleve' ? (
            <Field label={t("Classe")} htmlFor="classId" hint="La classe détermine les frais annuels.">
              <Select id="classId" value={form.classId} onChange={(event) => setForm({ ...form, classId: event.target.value })}>
                <option value="">{<StaticText source={"Non affecté"} />}</option>
                {(meta.data?.classes ?? []).map((cls) => (
                  <option key={cls.id} value={cls.id}>{cls.name} · {cls.studentCount}/{cls.capacity}</option>
                ))}
              </Select>
            </Field>
          ) : (
            <>
              <Field label={t("Filière")} htmlFor="programId" hint="Les frais suivent la filière.">
                <Select id="programId" value={form.programId} onChange={(event) => setForm({ ...form, programId: event.target.value })}>
                  <option value="">{<StaticText source={"Non affecté"} />}</option>
                  {(meta.data?.programs ?? []).map((program) => (
                    <option key={program.id} value={program.id}>{program.code} — {program.name}</option>
                  ))}
                </Select>
              </Field>
              <Field label={t("Niveau ou parcours")} htmlFor="academicLevel">
                <Input id="academicLevel" list="student-academic-level-options" maxLength={30}
                  value={form.academicLevel} onChange={(event) => setForm({ ...form, academicLevel: event.target.value })}
                  placeholder={higherEducation ? 'Niveau défini par votre établissement' : 'Saisir le niveau'} />
                <datalist id="student-academic-level-options">
                  {academicLevelOptions.map((level) => <option key={level} value={level} />)}
                </datalist>
              </Field>
              {studentPortalStatus.data?.enabled && <Field label={<StaticText source={"E-mail personnel de l’étudiant"} />} htmlFor="studentEmail" hint="Un lien d’activation unique lui sera envoyé après l’inscription.">
                <Input id="studentEmail" type="email" maxLength={160} value={form.studentEmail} onChange={(event) => setForm({ ...form, studentEmail: event.target.value })} placeholder="etudiant@exemple.cg" />
              </Field>}
            </>
          )}
          <Field label={t("Statut")} htmlFor="status">
            <Select id="status" value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}>
              {Object.entries(STUDENT_STATUS).map(([key, value]) => (
                <option key={key} value={key}>{value.label}</option>
              ))}
            </Select>
          </Field>
          <Field label={t("Nom du tuteur")} htmlFor="guardianName">
            <Input id="guardianName" value={form.guardianName} onChange={(event) => setForm({ ...form, guardianName: event.target.value })} placeholder="Nadège Ondongo" />
          </Field>
          <Field label={t("Téléphone du tuteur")} htmlFor="guardianPhone">
            <Input id="guardianPhone" value={form.guardianPhone} onChange={(event) => setForm({ ...form, guardianPhone: event.target.value })} placeholder="+242 06 000 00 00" />
          </Field>
          <Field
            label={t("E-mail du tuteur")}
            htmlFor="guardianEmail"
            hint={form.studentType === 'eleve' ? t('Obligatoire pour créer automatiquement le compte parent et envoyer les identifiants. Le SMS part si un téléphone est renseigné.') : undefined}
          >
            <Input
              id="guardianEmail"
              type="email"
              required={!editing && form.studentType === 'eleve'}
              value={form.guardianEmail}
              onChange={(event) => setForm({ ...form, guardianEmail: event.target.value })}
              placeholder="parent@exemple.cg"
            />
          </Field>
          <Field label={__snaT("Adresse")} htmlFor="address">
            <Input id="address" value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} placeholder="Bacongo, Brazzaville" />
          </Field>
          <Field label={__snaT("Notes internes")} htmlFor="notes" className="span-2">
            <Textarea id="notes" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })} placeholder="Informations utiles (suivi médical, situation familiale…)" data-sna-i18n-placeholder={"Informations utiles (suivi médical, situation familiale…)"} />
          </Field>
        </div>
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        loading={deleteMutation.isPending}
        title="Supprimer la fiche élève" data-sna-i18n-title={"Supprimer la fiche élève"}
        description={toDelete ? `${toDelete.firstName} ${toDelete.lastName} et son historique seront définitivement supprimés.` : ''}
        confirmLabel="Supprimer définitivement"
      />

      {parentAccess && (
        <ParentAccessModal access={parentAccess} onClose={closeCreationAccess} hasPendingCard={Boolean(queuedCardPreview)} />
      )}
      {studentInvitation && (
        <StudentInvitationModal invitation={studentInvitation} onClose={closeCreationAccess} hasPendingCard={Boolean(queuedCardPreview)} />
      )}

      <StudentDrawer
        studentId={detailId}
        onClose={() => setDetailId(null)}
        canManage={canManageStudents}
        studentPortalEnabled={Boolean(studentPortalStatus.data?.enabled)}
        onParentAccess={setParentAccess}
        onEdit={(student) => { setDetailId(null); openEdit(student); }}
        onDelete={(student) => { setDetailId(null); setToDelete(student); }}
        onCard={(id) => { setDetailId(null); openCard(id); }}
      />

      <Modal
        open={Boolean(cardPreview)}
        onClose={() => setCardPreview(null)}
        title={cardPreview
          ? <StaticText source={`${cardDocumentLabel(cardDocumentType(cardPreview))} créée`} />
          : <StaticText source="Carte scolaire créée" />}
        description={cardPreview ? `${cardPreview.firstName} ${cardPreview.lastName} · ${cardPreview.matricule}` : undefined}
        wide
        footer={(
          <>
            <Link to="/app/cartes" className="btn btn-ghost">{<StaticText source={"Gérer les cartes"} />}</Link>
            <Button variant="secondary" icon={Printer} onClick={() => setPrintingCard(cardPreview)}>{<StaticText source={"Imprimer"} />}</Button>
            <Button variant="primary" onClick={() => setCardPreview(null)}>{<StaticText source={"Terminé"} />}</Button>
          </>
        )}
      >
        {cardPreview && <CardPreview card={cardPreview} />}
      </Modal>

      {printingCard && (
        <CardPrintSheet
          cards={[printingCard]}
          mode="card"
          onDone={() => setPrintingCard(null)}
        />
      )}

      <ImportStudents
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onDone={() => queryClient.invalidateQueries({ queryKey: ['students'] })}
      />
    </>
  );
}

/* -------------------------------------------------------------------------- */
/*                                StudentDrawer                               */
/* -------------------------------------------------------------------------- */

function StudentDrawer({
  studentId, onClose, canManage, studentPortalEnabled, onEdit, onDelete, onCard, onParentAccess,
}: {
  studentId: string | null; onClose: () => void; canManage: boolean; studentPortalEnabled: boolean;
  onEdit: (student: Student) => void; onDelete: (student: Student) => void;
  onCard: (studentId: string) => void;
  onParentAccess: (access: ParentAccess) => void;
}) {
  const language = useLanguage();
  const __snaT = (text: string) => translate(language, text);
  const t = (value: string) => translate(language, value);
  const [tab, setTab] = useState<'apercu' | 'paiements' | 'resultats' | 'famille' | 'dossier'>('apercu');
  const navigate = useNavigate();
  const { can, isTeacher, isParent } = usePermissions();

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['student', studentId],
    queryFn: () => get<StudentDetail>(`/students/${studentId}`),
    enabled: Boolean(studentId),
  });
  const historyQuery = useQuery({
    queryKey: ['student-history', studentId],
    queryFn: () => get<StudentHistoryResponse>(`/students/${studentId}/history`),
    enabled: Boolean(studentId) && tab === 'dossier',
  });

  useEffect(() => { setTab('apercu'); }, [studentId]);

  const student = data?.student;
  const annualFee = student?.annualFee ?? 0;
  const progress = annualFee ? Math.min(100, Math.round((student?.paidTotal ?? 0) / annualFee * 100)) : 0;

  return (
    <Drawer open={Boolean(studentId)} onClose={onClose} label="Fiche élève">
      {isError ? (
        <div className="drawer-body"><EmptyState icon={AlertTriangle} title={<StaticText source={"Fiche indisponible"} />} data-sna-i18n-title={"Fiche indisponible"} description="Impossible de charger cette fiche. Vérifiez votre connexion puis réessayez." action={<Button onClick={() => refetch()}>{t("Réessayer")}</Button>} /></div>
      ) : isLoading || !student ? (
        <>
          <div className="drawer-head">
            <div className="skeleton" style={{ width: 52, height: 52, borderRadius: '50%' }} />
            <div className="grow stack gap-8">
              <div className="skeleton" style={{ height: 16, width: '55%' }} />
              <div className="skeleton" style={{ height: 11, width: '40%' }} />
            </div>
          </div>
          <div className="drawer-body">
            <div className="skeleton" style={{ height: 110 }} />
            <div className="skeleton" style={{ height: 180 }} />
            <div className="skeleton" style={{ height: 120 }} />
          </div>
        </>
      ) : (
        <>
          <div className="drawer-head">
            <Avatar name={`${student.firstName} ${student.lastName}`} color={colorFor(student.id)} size="lg" src={student.photo ?? student.photoThumb} />
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="row gap-8 wrap">
                <h2 style={{ fontSize: 17 }}>{student.firstName} {student.lastName}</h2>
                <Badge tone={toneOf(STUDENT_STATUS, student.status)} dot><StaticText source={labelOf(STUDENT_STATUS, student.status)} /></Badge>
              </div>
              <div className="small muted mt-4">
                {student.matricule} · {student.className ?? 'Non affecté'} · {student.gender === 'F' ? 'Fille' : 'Garçon'}
              </div>
            </div>
            <button className="icon-btn" onClick={onClose} aria-label={t("Fermer")}>
              <span style={{ fontSize: 18 }}>×</span>
            </button>
          </div>

          <div className="drawer-body">
            <div className="row gap-8 wrap" style={{ justifyContent: 'space-between' }}>
              <Tabs
                value={tab}
                onChange={setTab}
                options={[
                  { value: 'apercu', label: 'Aperçu' },
                  ...(can('finance')
                    ? [{ value: 'paiements' as const, label: 'Paiements', count: data?.payments.length }]
                    : []),
                  { value: 'resultats', label: 'Résultats' },
                  ...(!isTeacher ? [{ value: 'dossier' as const, label: 'Dossier complet' }] : []),
                  ...(!isTeacher ? [{ value: 'famille' as const, label: 'Famille' }] : []),
                ]}
              />
              {!isParent && <Button size="sm" variant="secondary" icon={CreditCard} onClick={() => onCard(studentId!)}>{<StaticText source={"Carte scolaire"} />}</Button>}
            </div>

            {tab === 'apercu' && (
              <>
                {can('finance') && !isParent && (
                <Card className="card-pad">
                  <div className="row" style={{ justifyContent: 'space-between', marginBottom: 10 }}>
                    <span className="label">{<StaticText source={"Scolarité annuelle"} />}</span>
                    <span className="small strong">{progress}{<StaticText source={"% réglé"} />}</span>
                  </div>
                  <ProgressBar value={progress} tone={progress >= 66 ? 'primary' : progress >= 33 ? 'amber' : 'danger'} />
                  <div className="row mt-8" style={{ justifyContent: 'space-between' }}>
                    <span className="tiny muted">{formatMoney(student.paidTotal)}{<StaticText source={" réglés"} />}</span>
                    <span className="tiny muted">{<StaticText source={"Total : "} />}{formatMoney(annualFee)}</span>
                  </div>
                  {student.outstanding > 0 && (
                    <div className="mt-8" style={{ background: 'var(--amber-soft)', color: '#96590a', padding: '8px 10px', borderRadius: 8, fontSize: 12 }}>{<StaticText source={"Reste à régler : "} />}<strong>{formatMoney(student.outstanding)}</strong>
                    </div>
                  )}
                </Card>
                )}

                <Card className="card-pad">
                  <div className="label" style={{ marginBottom: 12 }}>{<StaticText source={"Informations"} />}</div>
                  <div className="stack gap-12">
                    <InfoRow
                      icon={CalendarDays}
                      label="Naissance"
                      value={can('personal')
                        ? (student.birthDate ? `${formatDate(student.birthDate)} (${ageFrom(student.birthDate)} ans)` : '—')
                        : <Restricted compact />}
                    />
                    {student.programName ? (
                      <InfoRow icon={GraduationCap} label={t("Filière")} value={`${student.programName}${student.academicLevel ? ` · ${student.academicLevel}` : ''}${student.facultyName ? ` · ${student.facultyName}` : ''}`} />
                    ) : (
                      <InfoRow icon={GraduationCap} label={t("Classe")} value={`${student.className ?? 'Non affecté'}${student.mainTeacher ? ` · ${student.mainTeacher}` : ''}`} />
                    )}
                    <InfoRow icon={Users} label={__snaT("Tuteur")} value={can('guardian') ? (student.guardianName ?? '—') : <Restricted compact />} />
                    <InfoRow icon={Phone} label={__snaT("Téléphone")} value={can('contact') ? (student.guardianPhone ?? '—') : <Restricted compact />} />
                    <InfoRow icon={Mail} label="E-mail" value={can('contact') ? (student.guardianEmail ?? '—') : <Restricted compact />} />
                    <InfoRow icon={MapPin} label={__snaT("Adresse")} value={can('personal') ? (student.address ?? '—') : <Restricted compact />} />
                    <InfoRow icon={CalendarDays} label="Inscrit le" value={formatDate(student.enrolledAt)} />
                    {student.notes && (
                      <InfoRow
                        icon={FileText}
                        label={__snaT("Notes")}
                        value={can('health') ? student.notes : <Restricted compact />}
                      />
                    )}
                  </div>
                </Card>

                {isParent && student.studentType !== 'etudiant' && (
                  <ParentChildAccount
                    studentId={student.id}
                    studentName={`${student.firstName} ${student.lastName}`}
                    studentStatus={student.status}
                    access={data.childAccess ?? null}
                  />
                )}

                {canManage && studentPortalEnabled && student.studentType === 'etudiant' && <>
                  <StudentAccountInvitation studentId={student.id} studentEmail={student.studentEmail ?? null} isActive={student.status === 'actif'} />
                  <StudentPersonalDocuments studentId={student.id} />
                </>}
                <div className="stack gap-8">
                  {isParent && <div className="row gap-8 wrap">
                    <Link className="btn btn-primary" to="/app/resultats">{<StaticText source={"Voir les résultats"} />}</Link>
                    <Link className="btn btn-secondary" to="/app/paiements">{<StaticText source={"Voir les paiements"} />}</Link>
                    <Link className="btn btn-secondary" to="/app/messages">{<StaticText source={"Écrire à l’école"} />}</Link>
                  </div>}
                  {canManage && (
                    <Button
                      variant="primary"
                      icon={Wallet}
                      block
                      onClick={() => navigate(`/app/paiements?new=1&studentId=${student.id}`)}
                    >{<StaticText source={"Encaisser un paiement"} />}</Button>
                  )}
                  <div className="row gap-8">
                    {canManage && (
                      <Button icon={Pencil} onClick={() => onEdit(student)} className="grow">{<StaticText source={"Modifier la fiche"} />}</Button>
                    )}
                    {canManage && (
                      <Button variant="soft-danger" icon={Trash2} onClick={() => onDelete(student)}>{t("Supprimer")}</Button>
                    )}
                  </div>
                </div>
              </>
            )}

            {tab === 'dossier' && (
              <StudentHistoryReport
                data={historyQuery.data}
                isLoading={historyQuery.isLoading}
                isError={historyQuery.isError}
                onRetry={() => void historyQuery.refetch()}
              />
            )}

            {tab === 'paiements' && (
              <Card>
                <div className="card-head">
                  <h3>{<StaticText source={"Historique des paiements"} />}</h3>
                  <Badge tone="neutral">{data?.payments.length ?? 0}</Badge>
                </div>
                {data?.payments.length ? (
                  <div className="card-body stack gap-0">
                    {data.payments.map((payment) => (
                      <div key={payment.id} className="list-row">
                        <span className="stat-icon amber" style={{ width: 32, height: 32, borderRadius: 9 }}>
                          <Wallet size={15} />
                        </span>
                        <div className="grow" style={{ minWidth: 0 }}>
                          <div className="strong" style={{ fontSize: 13 }}>{payment.type} · {payment.term ?? '—'}</div>
                          <div className="tiny muted">{payment.reference} · {payment.method} · {formatDate(payment.paidAt ?? payment.dueDate)}</div>
                        </div>
                        <div className="right">
                          <div className="strong nowrap" style={{ fontSize: 13 }}>{formatMoney(payment.amount)}</div>
                          <Badge tone={PAYMENT_STATUS[payment.status]?.tone}><StaticText source={PAYMENT_STATUS[payment.status]?.label ?? payment.status} /></Badge>
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <EmptyState icon={Wallet} title={<StaticText source={"Aucun paiement"} />} data-sna-i18n-title={"Aucun paiement"} description="Les encaissements apparaîtront ici." />
                )}
              </Card>
            )}

            {tab === 'resultats' && (
              <>
                {(data?.averages ?? []).length ? (
                  data!.averages.map((term) => (
                    <Card key={term.term} className="card-pad">
                      <div className="row" style={{ justifyContent: 'space-between', marginBottom: 6 }}>
                        <div>
                          <div className="label">{term.term}</div>
                          <div className="tiny muted">{term.subjects.length}{<StaticText source={" matières évaluées"} />}</div>
                        </div>
                        <div className="row gap-8">
                          <ScorePill value={term.average} />
                          <Badge tone={appreciationOf(term.average).tone}>{t(appreciationOf(term.average).label)}</Badge>
                        </div>
                      </div>
                      <div className="stack gap-10 mt-8">
                        {term.subjects.map((subject) => (
                          <div key={subject.subject} className="row gap-10">
                            <span className="small grow">{subject.subject}</span>
                            <div className="progress" style={{ width: 90 }}>
                              <span style={{ width: `${Math.min(100, (subject.average / 20) * 100)}%`, background: subject.average >= 10 ? 'var(--primary)' : 'var(--danger)' }} />
                            </div>
                            <span className="small strong" style={{ width: 42, textAlign: 'right' }}>{formatAverage(subject.average)}</span>
                          </div>
                        ))}
                      </div>
                    </Card>
                  ))
                ) : (
                  <Card>
                    <EmptyState icon={Award} title={<StaticText source={"Aucune note"} />} data-sna-i18n-title={"Aucune note"} description="Les résultats du trimestre s'afficheront dès la première évaluation." />
                  </Card>
                )}
                <div className="tiny muted">{<StaticText source={"Les moyennes sont pondérées par les coefficients de chaque matière."} />}</div>
              </>
            )}

            {tab === 'famille' && (
              <FamilyNotifications
                studentId={studentId!}
                canManage={canManage}
                onParentAccess={onParentAccess}
              />
            )}

            {tab === 'apercu' && isTeacher && (
              <ScopeNotice>{<StaticText source={"Fiche pédagogique : les coordonnées de la famille, l’état civil détaillé et la scolarité sont réservés à la direction. Adressez-vous à l’administration pour toute information complémentaire."} />}</ScopeNotice>
            )}

            {tab === 'apercu' && (
              <div className="tiny muted row gap-6">{<StaticText source={"Fiche mise à jour "} />}{relativeTime(student.enrolledAt)} <ArrowRight size={12} />
              </div>
            )}
          </div>
        </>
      )}
    </Drawer>
  );
}


function InfoRow({ icon: Icon, label, value }: { icon: typeof Phone; label: string; value: React.ReactNode }) {
  return (
    <div className="row gap-10" style={{ alignItems: 'flex-start' }}>
      <Icon size={14} style={{ color: 'var(--ink-300)', marginTop: 3, flex: 'none' }} />
      <span className="small muted" style={{ width: 90, flex: 'none' }}>{label}</span>
      <span className="small grow" style={{ overflowWrap: 'anywhere' }}>{value}</span>
    </div>
  );
}

/* ------------------------------ Accès parent ------------------------------ */

/**
 * Fenêtre « accès parent » : identifiants provisoires affichés une seule fois.
 * Un clic copie un message prêt à envoyer par WhatsApp ou par SMS si l'e-mail
 * de l'établissement n'est pas encore actif.
 */
function ParentAccessModal({ access, onClose, hasPendingCard }: { access: ParentAccess; onClose: () => void; hasPendingCard: boolean }) {
  const language = useLanguage();
  const __snaT = (text: string) => translate(language, text);
  const toast = useToast();
  const [copied, setCopied] = useState<string | null>(null);
  const credentials = access.credentials;
  const deliveryStatus = access.emailDelivery?.status;
  const smsDeliveryStatus = access.smsDelivery?.status;
  const text = credentials
    ? `School Net Academy — espace parent\nAdresse : ${access.loginUrl}\nIdentifiant : ${credentials.email}\nMot de passe provisoire : ${credentials.password}\n${__snaT('Le mot de passe provisoire doit être remplacé lors de la première connexion, avant l’accès au portail.')}`
    : '';

  async function copy(label: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      toast.success('Copié', 'Le contenu est dans le presse-papiers.');
      setTimeout(() => setCopied(null), 2000);
    } catch {
      toast.error('Copie impossible', 'Sélectionnez le texte pour le copier.');
    }
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={access.status === 'reset' ? 'Nouveau mot de passe parent' : 'Accès parent créé'}
      footer={(
        <>
          {text && (
            <Button variant="secondary" icon={copied === 'message' ? Check : Copy} onClick={() => copy('message', text)}>
              {copied === 'message' ? 'Message copié' : 'Copier le message'}
            </Button>
          )}
          <Button variant="primary" onClick={onClose}>{<StaticText source={"Terminer"} />}</Button>
        </>
      )}
    >
      <div className="stack gap-14">
        <div className="callout success">
          <ShieldCheck size={17} />
          <div className="small">
            <strong>{access.message}</strong>
            <p>{<StaticText source={"La famille se connecte sur "} />}<code>{access.loginUrl}</code>{<StaticText source={" et retrouve l’élève dans « Mes enfants » : scolarité, paiements, notes et absences."} />}</p>
          </div>
        </div>
        {credentials ? (
          <>
            <div className="stack gap-6">
              <span className="label">{<StaticText source={"Identifiant (e-mail)"} />}</span>
              <div className="row gap-8">
                <Input readOnly value={credentials.email} onFocus={(event) => event.currentTarget.select()} />
                <IconButton
                  icon={copied === 'email' ? Check : Copy}
                  label="Copier l’identifiant"
                  onClick={() => copy('email', credentials.email)}
                />
              </div>
            </div>
            <div className="stack gap-6">
              <span className="label">{<StaticText source={"Mot de passe provisoire"} />}</span>
              <div className="row gap-8">
                <Input readOnly value={credentials.password} onFocus={(event) => event.currentTarget.select()} style={{ fontFamily: 'monospace', letterSpacing: 1 }} />
                <IconButton
                  icon={copied === 'password' ? Check : Copy}
                  label="Copier le mot de passe"
                  onClick={() => copy('password', credentials.password)}
                />
              </div>
            </div>
            <div className={`callout ${deliveryStatus === 'envoye' ? 'success' : 'warning'}`}>
              <div className="small">
                <strong>{deliveryStatus === 'envoye'
                  ? translate(language, 'E-mail de bienvenue envoyé à {email}.', { email: credentials.email })
                  : deliveryStatus === 'en_attente'
                    ? translate(language, 'E-mail en attente pour {email}.', { email: credentials.email })
                    : __snaT('E-mail non confirmé : remettez les identifiants au parent par un autre canal.')}</strong>
                {deliveryStatus === 'echec' && <p>{access.emailDelivery?.error ?? __snaT('Vérifiez le fournisseur e-mail et transmettez les identifiants par téléphone ou WhatsApp.')}</p>}
              </div>
            </div>
            <div className={`callout ${smsDeliveryStatus === 'envoye' ? 'success' : smsDeliveryStatus === 'en_attente' ? 'info' : 'warning'}`}>
              <div className="small">
                <strong>{smsDeliveryStatus === 'envoye'
                  ? __snaT('SMS des identifiants accepté par la passerelle.')
                  : smsDeliveryStatus === 'en_attente'
                    ? __snaT('SMS confidentiel chiffré en attente sur le téléphone de l’établissement.')
                    : smsDeliveryStatus === 'bloque_abonnement'
                      ? __snaT('SMS bloqué : un abonnement payé et actif est requis.')
                      : smsDeliveryStatus === 'simule'
                        ? __snaT('SMS non envoyé : la passerelle SMS n’est pas configurée ou le service est en pause.')
                        : smsDeliveryStatus === 'non_envoye'
                          ? __snaT('SMS non envoyé : aucun numéro de téléphone parent n’est renseigné.')
                          : __snaT('SMS non confirmé : vérifiez le numéro et la passerelle.')}</strong>
                {access.smsDelivery?.error && <p>{access.smsDelivery.error}</p>}
                <p><StaticText source="Le SMS contenant le mot de passe n’est jamais conservé en clair dans le journal des messages." /></p>
              </div>
            </div>
            <p className="small muted"><StaticText source="Ces identifiants ne seront plus affichés après fermeture. Le parent peut modifier son mot de passe dans les réglages du compte." /></p>
          </>
        ) : (
          <p className="small muted">{<StaticText source={"Aucun nouvel identifiant n’a été généré : la famille possède déjà un compte et son mot de passe reste inchangé. Utilisez « Nouveau mot de passe » pour le régénérer."} />}</p>
        )}
        {hasPendingCard && <div className="callout info small"><CreditCard size={16} /><span><StaticText source="Fermez cette fenêtre pour ouvrir l’aperçu de la carte scolaire." /></span></div>}
      </div>
    </Modal>
  );
}

/** Bloc « accès parent » de l'onglet Famille : état du compte + actions. */
function ParentAccessPanel({
  studentId, guardianEmail, hasAccount, canManage, onParentAccess,
}: {
  studentId: string; guardianEmail: string | null; hasAccount: boolean;
  canManage: boolean; onParentAccess: (access: ParentAccess) => void;
}) {
  const toast = useToast();
  const queryClient = useQueryClient();
  const [reset, setReset] = useState(false);

  const open = useMutation({
    mutationFn: (resetPassword: boolean) => post<{ parentAccess: ParentAccess }>(`/students/${studentId}/parent-access`, { reset: resetPassword }),
    onSuccess: (result) => {
      if (result.parentAccess?.credentials) onParentAccess(result.parentAccess);
      else toast.info('Compte déjà actif', result.parentAccess?.message ?? 'La famille dispose déjà de son accès.');
      queryClient.invalidateQueries({ queryKey: ['student', studentId] });
      queryClient.invalidateQueries({ queryKey: ['family-notifications', studentId] });
      setReset(false);
    },
    onError: (error) => toast.error(
      'Accès parent impossible',
      error instanceof ApiError ? error.message : 'Réessayez dans un instant.',
    ),
  });

  return (
    <Card>
      <div className="card-head">
        <h3>{<StaticText source={"Accès parent"} />}</h3>
        <Badge tone={hasAccount ? 'success' : guardianEmail ? 'warning' : 'neutral'}>
          {hasAccount ? 'Compte actif' : guardianEmail ? 'À ouvrir' : 'E-mail manquant'}
        </Badge>
      </div>
      <div className="card-body stack gap-10">
        <p className="small muted" style={{ margin: 0 }}>
          {hasAccount
            ? 'La famille se connecte avec son adresse et retrouve cet élève dans « Mes enfants ».'
            : guardianEmail
              ? `L’accès est prêt : un clic crée le compte parent de ${guardianEmail} avec un mot de passe provisoire.`
              : 'Renseignez l’e-mail du tuteur sur la fiche : l’accès parent s’ouvre alors automatiquement.'}
        </p>
        {canManage && guardianEmail && (
          <div className="row gap-8 wrap">
            {hasAccount ? (
              <Button
                size="sm"
                variant="secondary"
                icon={KeyRound}
                loading={open.isPending && reset}
                onClick={() => { setReset(true); open.mutate(true); }}
              >{<StaticText source={"Nouveau mot de passe"} />}</Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                icon={UserPlus}
                loading={open.isPending && !reset}
                onClick={() => { setReset(false); open.mutate(false); }}
              >{<StaticText source={"Ouvrir l’accès parent"} />}</Button>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}

/* -------------------- Historique des envois à la famille ------------------- */

type FamilyEmail = {
  id: string; recipient: string; subject: string; kind: string; status: string;
  error: string | null; createdAt: string; sentAt: string | null;
};

type FamilyFeed = {
  guardian: { email: string | null; emails: string[]; phone: string | null; hasAccount: boolean };
  emails: FamilyEmail[];
  notifications: { id: string; kind: string; title: string; body: string | null; createdAt: string; readAt: string | null }[];
  stats: { envoyes: number; enAttente: number; echecs: number };
};

const MAIL_TONE: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' }> = {
  envoye: { label: 'Envoyé', tone: 'success' },
  en_attente: { label: 'En attente', tone: 'warning' },
  echec: { label: 'Échec', tone: 'danger' },
};

function FamilyNotifications({
  studentId, canManage, onParentAccess,
}: {
  studentId: string; canManage: boolean; onParentAccess: (access: ParentAccess) => void;
}) {
  const { data, isLoading } = useQuery({
    queryKey: ['student-family', studentId],
    queryFn: () => get<FamilyFeed>(`/students/${studentId}/family-notifications`),
    enabled: Boolean(studentId),
  });

  if (isLoading) {
    return <Card className="card-pad"><div className="row gap-8 small muted"><Loader2 size={14} className="spin" />{<StaticText source={" Chargement…"} />}</div></Card>;
  }
  if (!data) return null;

  return (
    <>
      <ParentAccessPanel
        studentId={studentId}
        guardianEmail={data.guardian.email}
        hasAccount={data.guardian.hasAccount}
        canManage={canManage}
        onParentAccess={onParentAccess}
      />
      <Card className="card-pad">
        <div className="row gap-10" style={{ alignItems: 'flex-start' }}>
          <span className="stat-icon" style={{ flex: 'none' }}><Mail size={16} /></span>
          <div className="grow">
            <div className="small strong">{<StaticText source={"Destinataires de la famille"} />}</div>
            <div className="tiny muted mt-4" style={{ overflowWrap: 'anywhere' }}>
              {data.guardian.emails.length ? data.guardian.emails.join(', ') : 'Aucune adresse e-mail enregistrée'}
              {data.guardian.phone ? ` · ${data.guardian.phone}` : ''}
            </div>
          </div>
          <Badge tone={data.guardian.hasAccount ? 'success' : 'neutral'} dot>
            {data.guardian.hasAccount ? 'Compte parent' : 'Sans compte'}
          </Badge>
        </div>
        <div className="row gap-8 mt-16 wrap">
          <Badge tone="success">{data.stats.envoyes}{<StaticText source={" envoyé(s)"} />}</Badge>
          <Badge tone="warning">{data.stats.enAttente}{<StaticText source={" en attente"} />}</Badge>
          {data.stats.echecs > 0 && <Badge tone="danger">{data.stats.echecs}{<StaticText source={" échec(s)"} />}</Badge>}
        </div>
        {!data.guardian.emails.length && (
          <div className="tiny mt-12" style={{ background: 'var(--amber-soft)', color: '#96590a', padding: '8px 10px', borderRadius: 8 }}>{<StaticText source={"Renseignez l’adresse e-mail du tuteur dans la fiche pour que la famille soit prévenue par e-mail."} />}</div>
        )}
      </Card>

      <Card>
        <div className="card-head">
          <div>
            <h3>{<StaticText source={"E-mails envoyés au tuteur"} />}</h3>
            <p className="card-sub">{<StaticText source={"Chaque mouvement de l’élève (inscription, présence, note, carte, paiement, bibliothèque…) en génère un."} />}</p>
          </div>
        </div>
        <div className="card-body">
          {data.emails.length ? (
            <div className="stack gap-10">
              {data.emails.map((mail) => {
                const meta = MAIL_TONE[mail.status] ?? { label: mail.status, tone: 'neutral' as const };
                return (
                  <div key={mail.id} className="row gap-10" style={{ alignItems: 'flex-start' }}>
                    <Badge tone={meta.tone} dot>{meta.label}</Badge>
                    <div className="grow" style={{ minWidth: 0 }}>
                      <div className="small strong" style={{ overflowWrap: 'anywhere' }}>{mail.subject}</div>
                      <div className="tiny muted" style={{ overflowWrap: 'anywhere' }}>
                        {mail.recipient} · {relativeTime(mail.sentAt ?? mail.createdAt)}
                        {mail.error ? ` · ${mail.error.slice(0, 80)}` : ''}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState icon={Mail} title={<StaticText source={"Aucun e-mail envoyé"} />} data-sna-i18n-title={"Aucun e-mail envoyé"} description="Seuls les messages attribués à cet élève apparaissent ici ; les anciens messages non attribués restent masqués." />
          )}
        </div>
      </Card>

      <Card>
        <div className="card-head">
          <div>
            <h3>{<StaticText source={"Notifications de l’espace parent"} />}</h3>
            <p className="card-sub">{<StaticText source={"Les mêmes informations, dans l’application."} />}</p>
          </div>
        </div>
        <div className="card-body">
          {data.notifications.length ? (
            <div className="stack gap-10">
              {data.notifications.map((item) => (
                <div key={item.id} className="row gap-10" style={{ alignItems: 'flex-start' }}>
                  <span className="stat-icon" style={{ flex: 'none' }}><Mail size={15} /></span>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="small strong">{item.title}</div>
                    <div className="tiny muted" style={{ overflowWrap: 'anywhere' }}>{item.body}</div>
                  </div>
                  <span className="tiny muted nowrap">{relativeTime(item.createdAt)}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="tiny muted">{<StaticText source={"Aucune notification in-app pour cette famille."} />}</div>
          )}
        </div>
      </Card>
    </>
  );
}

/** Gestion autonome de l'accès de l'enfant par le parent qui lui est rattaché. */
function ParentChildAccount({
  studentId, studentName, studentStatus, access,
}: {
  studentId: string; studentName: string; studentStatus: string;
  access: NonNullable<StudentDetail['childAccess']> | null;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [credentials, setCredentials] = useState<ChildAccessCredentials | null>(null);
  const [error, setError] = useState('');
  const [confirmSuspend, setConfirmSuspend] = useState(false);
  const [copied, setCopied] = useState<'loginId' | 'password' | null>(null);
  const childAccess = access;

  function saveAccess(next: NonNullable<StudentDetail['childAccess']>) {
    queryClient.setQueryData<StudentDetail>(['student', studentId], (current) => current
      ? { ...current, childAccess: next }
      : current);
    void queryClient.invalidateQueries({ queryKey: ['student', studentId] });
  }

  const create = useMutation({
    mutationFn: () => post<{ childAccess: NonNullable<StudentDetail['childAccess']>; credentials: ChildAccessCredentials }>(
      `/students/${studentId}/child-access`, {},
    ),
    onSuccess: (result) => {
      setError(''); setCredentials(result.credentials); saveAccess(result.childAccess);
      toast.success('Accès individuel créé', `L'identifiant de ${studentName} est prêt à transmettre en privé.`);
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Impossible de créer cet accès.'),
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => patch<{ childAccess: NonNullable<StudentDetail['childAccess']> }>(
      `/students/${studentId}/child-access`, { enabled },
    ),
    onSuccess: (result, enabled) => {
      setError(''); saveAccess(result.childAccess); setConfirmSuspend(false);
      toast.success(enabled ? 'Accès individuel rétabli' : 'Accès individuel suspendu',
        enabled ? `${studentName} peut de nouveau se connecter.` : `La session de ${studentName} a été révoquée.`);
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Impossible de modifier cet accès.'),
  });
  const reset = useMutation({
    mutationFn: () => post<{ childAccess: NonNullable<StudentDetail['childAccess']>; credentials: ChildAccessCredentials }>(
      `/students/${studentId}/child-access/reset-password`, {},
    ),
    onSuccess: (result) => {
      setError(''); setCredentials(result.credentials); saveAccess(result.childAccess);
      toast.success('Mot de passe renouvelé', 'Les anciennes sessions de connexion ont été révoquées.');
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Impossible de réinitialiser le mot de passe.'),
  });
  const busy = create.isPending || toggle.isPending || reset.isPending;
  const statusLabel = !childAccess?.available ? 'Fonctionnalité indisponible'
    : childAccess.status === 'actif' ? 'Accès actif'
      : childAccess.status === 'non_cree' ? 'Aucun accès créé'
        : childAccess.status === 'suspendu' ? 'Accès suspendu'
          : childAccess.status === 'fiche_inactive' ? 'Fiche scolaire inactive'
            : 'Vérification nécessaire';
  const statusTone = childAccess?.status === 'actif' ? 'success'
    : childAccess?.status === 'non_cree' ? 'neutral'
      : childAccess?.status === 'suspendu' ? 'warning' : 'danger';

  async function copyCredential(kind: 'loginId' | 'password', value: string) {
    try {
      await navigator.clipboard?.writeText(value);
      setCopied(kind);
      window.setTimeout(() => setCopied((current) => current === kind ? null : current), 1800);
    } catch {
      setError('Copie impossible sur cet appareil. Sélectionnez le texte pour le copier.');
    }
  }

  return <>
    <Card className="card-pad">
      <div className="row gap-8 wrap" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
        <div>
          <h3><KeyRound size={17} style={{ verticalAlign: 'text-bottom', marginRight: 6 }} />Accès de connexion de l’enfant</h3>
          <p className="small muted mt-4">Un compte distinct, rattaché à sa fiche scolaire chez {childAccess?.schoolName ?? 'votre établissement'} — il ne partage pas vos identifiants parent.</p>
        </div>
        <Badge tone={statusTone}>{statusLabel}</Badge>
      </div>

      {!childAccess?.available ? (
        <p className="small muted mt-12">Le portail individuel n’est pas activé pour le moment. Contactez l’établissement si vous souhaitez demander cet accès.</p>
      ) : childAccess.status === 'non_cree' ? (
        <div className="stack gap-8 mt-12">
          <p className="small muted">Vous recevrez un identifiant propre à l’enfant et un mot de passe à lui remettre. Vous pourrez ensuite suspendre l’accès ou renouveler son mot de passe depuis cette fiche.</p>
          <Button variant="primary" icon={KeyRound} loading={create.isPending}
            disabled={busy || studentStatus !== 'actif'} onClick={() => { setError(''); create.mutate(); }}>
            Accorder un accès individuel
          </Button>
          {studentStatus !== 'actif' && <p className="tiny muted">La fiche scolaire doit être active pour autoriser la connexion.</p>}
        </div>
      ) : childAccess.status === 'a_verifier' ? (
        <p className="small muted mt-12">Le compte relié à cette fiche nécessite une vérification par le secrétariat.</p>
      ) : (
        <div className="stack gap-8 mt-12">
          {childAccess.loginId && <div className="small"><strong>Identifiant de l’enfant :</strong> <code>{childAccess.loginId}</code></div>}
          {childAccess.lastLoginAt && <p className="tiny muted">Dernière connexion : {relativeTime(childAccess.lastLoginAt)}</p>}
          {childAccess.status === 'fiche_inactive' && <p className="small" style={{ color: 'var(--danger-700, #b42318)' }}>L’accès est bloqué tant que la fiche scolaire est suspendue ou inactive.</p>}
          <div className="row gap-8 wrap">
            <Button size="sm" variant="secondary" icon={KeyRound} loading={reset.isPending}
              disabled={busy || !childAccess.loginId || studentStatus !== 'actif'} onClick={() => { setError(''); reset.mutate(); }}>
              Renouveler le mot de passe
            </Button>
            {childAccess.enabled ? (
              <Button size="sm" variant="soft-danger" icon={ShieldCheck} disabled={busy}
                onClick={() => setConfirmSuspend(true)}>Suspendre l’accès</Button>
            ) : childAccess.status === 'suspendu' && studentStatus === 'actif' ? (
              <Button size="sm" variant="primary" icon={ShieldCheck} loading={toggle.isPending}
                disabled={busy} onClick={() => { setError(''); toggle.mutate(true); }}>Rétablir l’accès</Button>
            ) : null}
          </div>
        </div>
      )}

      {error && <p role="alert" className="form-alert mt-12">{error}</p>}

      {credentials && <div className="callout success stack gap-8 mt-16">
        <div>
          <strong>Identifiants prêts à transmettre</strong>
          <p className="tiny"><StaticText source="Le mot de passe provisoire doit être remplacé lors de la première connexion, avant l’accès au portail." /></p>
          <p className="tiny">Conservez ces informations et remettez-les à l’enfant en privé. Le mot de passe ne sera plus affiché après fermeture de cette fiche.</p>
        </div>
        <div className="stack gap-6">
          <label className="label">Identifiant de connexion</label>
          <div className="row gap-8"><Input readOnly value={credentials.loginId} onFocus={(event) => event.currentTarget.select()} />
            <IconButton icon={copied === 'loginId' ? Check : Copy} label="Copier l’identifiant" onClick={() => void copyCredential('loginId', credentials.loginId)} /></div>
          <label className="label">Mot de passe provisoire</label>
          <div className="row gap-8"><Input readOnly value={credentials.password} onFocus={(event) => event.currentTarget.select()} style={{ fontFamily: 'monospace' }} />
            <IconButton icon={copied === 'password' ? Check : Copy} label="Copier le mot de passe" onClick={() => void copyCredential('password', credentials.password)} /></div>
        </div>
        <div className="row gap-8 wrap">
          <Link to={credentials.loginUrl} className="btn btn-secondary btn-sm">Page de connexion</Link>
          <Button size="sm" variant="ghost" onClick={() => setCredentials(null)}>Masquer les identifiants</Button>
        </div>
      </div>}
    </Card>
    <ConfirmDialog
      open={confirmSuspend}
      onClose={() => setConfirmSuspend(false)}
      onConfirm={() => toggle.mutate(false)}
      loading={toggle.isPending}
      title="Suspendre l’accès de connexion ?"
      description={`L’enfant ne pourra plus se connecter à son espace. Ses sessions en cours seront révoquées, sans supprimer sa fiche scolaire.`}
      confirmLabel="Suspendre l’accès"
    />
  </>;
}

/** Lien de secours : les invitations automatiques partent à l'inscription. */
function StudentAccountInvitation({ studentId, studentEmail, isActive }: { studentId: string; studentEmail: string | null; isActive: boolean }) {
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const invite = useMutation({
    mutationFn: () => post<{ link: string }>('/student-portal/invitations', { studentId }),
    onSuccess: (result) => { setError(''); setLink(`${window.location.origin}${result.link}`); },
    onError: (err) => { setLink(''); setError(err instanceof Error ? err.message : 'Invitation impossible.'); },
  });
  return <Card className="card-pad"><h3>{<StaticText source={"Accès personnel étudiant"} />}</h3>
    <p className="small muted">{!isActive ? 'Le dossier doit être actif pour émettre un lien.' : studentEmail ? `Invitation pour ${studentEmail}. Le lien expire après 72 heures et ne peut être utilisé qu’une fois.` : 'Ajoutez d’abord l’adresse personnelle dans Modifier la fiche.'}</p>
    <Button type="button" variant="secondary" disabled={!studentEmail || !isActive} loading={invite.isPending} onClick={() => invite.mutate()}>{<StaticText source={"Créer un nouveau lien d’activation"} />}</Button>
    {error && <p role="alert">{error}</p>}
    {link && <div className="stack gap-8 mt-8"><p className="small">{<StaticText source={"Copiez et transmettez le lien en privé :"} />}</p><Input readOnly value={link} onFocus={(event) => event.currentTarget.select()} /><Button type="button" onClick={() => void navigator.clipboard?.writeText(link)}>{<StaticText source={"Copier le lien"} />}</Button></div>}
  </Card>;
}

type StudentPortalDocument = { id: string; title: string; kind: string; fileName: string; mime: string; size: number; createdAt: string; source?: 'admission' | 'portail_etudiant' };

function StudentPersonalDocuments({ studentId }: { studentId: string }) {
  const queryClient = useQueryClient();
  const [title, setTitle] = useState('');
  const [kind, setKind] = useState<'inscription' | 'releve' | 'attestation' | 'autre'>('autre');
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState('');
  const docs = useQuery({
    queryKey: ['student-portal-documents', studentId],
    queryFn: () => get<{ documents: StudentPortalDocument[] }>(`/student-portal/students/${studentId}/documents`),
  });
  const upload = useMutation({
    mutationFn: (body: { title: string; kind: string; fileName: string; data: string }) => post('/student-portal/students/' + studentId + '/documents', body),
    onSuccess: () => {
      setFile(null); setTitle(''); setError('');
      queryClient.invalidateQueries({ queryKey: ['student-portal-documents', studentId] });
    },
    onError: (err) => setError(err instanceof Error ? err.message : 'Envoi du document impossible.'),
  });
  const remove = useMutation({
    mutationFn: (documentId: string) => del(`/student-portal/students/${studentId}/documents/${documentId}`),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['student-portal-documents', studentId] }),
    onError: (err) => setError(err instanceof Error ? err.message : 'Suppression impossible.'),
  });
  async function submit(event: React.FormEvent) {
    event.preventDefault(); setError('');
    if (!title.trim() || !file) { setError('Indiquez un titre et choisissez un fichier.'); return; }
    if (!['application/pdf', 'image/jpeg', 'image/png', 'image/webp'].includes(file.type)) { setError('Format accepté : PDF, JPEG, PNG ou WebP.'); return; }
    if (file.size > 2 * 1024 * 1024) { setError('Le document doit peser au plus 2 Mo.'); return; }
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Fichier illisible.'));
        reader.onerror = () => reject(new Error('Fichier illisible.'));
        reader.readAsDataURL(file);
      });
      upload.mutate({ title: title.trim(), kind, fileName: file.name, data });
    } catch (err) { setError(err instanceof Error ? err.message : 'Fichier illisible.'); }
  }
  return <Card className="card-pad"><h3>{<StaticText source={"Documents personnels"} />}</h3>
    <form className="stack gap-8" onSubmit={(event) => void submit(event)}>
      <label htmlFor="student-document-title">{<StaticText source={"Titre du document"} />}</label>
      <Input id="student-document-title" required maxLength={120} value={title} onChange={(event) => setTitle(event.target.value)} placeholder="Ex. Attestation d’inscription" data-sna-i18n-placeholder={"Ex. Attestation d’inscription"} />
      <label htmlFor="student-document-kind">{<StaticText source={"Catégorie"} />}</label>
      <Select id="student-document-kind" value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
        <option value="inscription">{<StaticText source={"Inscription"} />}</option><option value="releve">{<StaticText source={"Relevé de notes"} />}</option>
        <option value="attestation">{<StaticText source={"Attestation"} />}</option><option value="autre">{<StaticText source={"Autre"} />}</option>
      </Select>
      <label htmlFor="student-document-file">{<StaticText source={"PDF ou image · 2 Mo maximum"} />}</label>
      <Input id="student-document-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
      <Button type="submit" variant="primary" loading={upload.isPending}>{<StaticText source={"Ajouter au dossier étudiant"} />}</Button>
    </form>
    {error && <p role="alert">{error}</p>}
    {docs.isLoading && <p className="small muted">{<StaticText source={"Chargement des documents…"} />}</p>}
    {docs.isError && <p className="small muted">{<StaticText source={"Les documents ne sont pas disponibles pour le moment."} />}</p>}
    {!docs.isLoading && !docs.isError && !docs.data?.documents.length && <p className="small muted">{<StaticText source={"Aucun document personnel ajouté."} />}</p>}
    <div className="stack gap-8 mt-8">{docs.data?.documents.map((document) => <div key={document.id} className="row gap-8" style={{ justifyContent: 'space-between' }}>
      <a className="small" href={`/api/students/${encodeURIComponent(studentId)}/documents/${encodeURIComponent(document.id)}`} target="_blank" rel="noreferrer">{document.title} · {document.fileName}</a>
      {document.source !== 'admission' && <Button type="button" size="sm" variant="ghost" loading={remove.isPending} onClick={() => remove.mutate(document.id)}>{<StaticText source={"Retirer"} />}</Button>}
    </div>)}</div>
  </Card>;
}

function StudentInvitationModal({ invitation, onClose, hasPendingCard }: { invitation: StudentInvitation; onClose: () => void; hasPendingCard: boolean }) {
  const deliveryMessage = invitation.deliveryStatus === 'envoye'
    ? 'E-mail d’activation envoyé.'
    : invitation.deliveryStatus === 'en_attente'
      ? 'E-mail en attente dans le circuit d’envoi.'
      : invitation.deliveryStatus === 'echec'
        ? `Échec de livraison${invitation.deliveryError ? ` : ${invitation.deliveryError}` : '.'} Créez ensuite un nouveau lien si nécessaire.`
        : 'Transmettez ce lien en privé à l’étudiant.';
  return <Modal open onClose={onClose} title="Lien d’activation étudiant" data-sna-i18n-title={"Lien d’activation étudiant"} description={`Invitation créée pour ${invitation.email}. Elle expire dans 72 heures.`} footer={<Button variant="primary" onClick={onClose}>{<StaticText source={"Terminé"} />}</Button>}>
    <div className="stack gap-10"><p className="small muted">{deliveryMessage}{<StaticText source={" Vous pouvez aussi transmettre ce lien en privé :"} />}</p>
      <Input readOnly value={invitation.link} onFocus={(event) => event.currentTarget.select()} />
      <Button type="button" variant="secondary" onClick={() => void navigator.clipboard?.writeText(invitation.link)}>{<StaticText source={"Copier le lien"} />}</Button>
      {hasPendingCard && <div className="callout info small"><CreditCard size={16} /><span><StaticText source="Fermez cette fenêtre pour ouvrir l’aperçu de la carte scolaire." /></span></div>}
    </div>
  </Modal>;
}
