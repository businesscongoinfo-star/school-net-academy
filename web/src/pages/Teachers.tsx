import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useLanguage, translate } from '../lib/language';
import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Plus, Pencil, Trash2, GraduationCap, Users, BookOpen, SearchX, Mail, Phone, AlertTriangle,
  Download, Camera, X, BadgeCheck, Wallet, FileText, MapPin, HeartPulse, Eye, Briefcase,
} from 'lucide-react';
import { del, get, patch, post, qs, ApiError } from '../lib/api';
import type { Course, Meta, Teacher } from '../lib/types';
import { useAuth } from '../lib/auth';
import { TEACHER_STATUS, labelOf, toneOf } from '../lib/labels';
import { colorFor, formatDate, formatMoney } from '../lib/format';
import { datedFilename, downloadCsv } from '../lib/csv';
import { preparePhoto } from '../lib/image';
import {
  Avatar, Badge, Button, Card, EmptyState, Field, IconButton, Input, PageHeader, Pagination,
  SearchInput, Select, StatCard, TableSkeleton, Textarea,
} from '../components/ui';
import { ConfirmDialog, Modal } from '../components/overlays';
import { useToast } from '../components/toast';
import { StaticText } from '../components/static-text';
import { TeacherBadgeCard } from '../components/teacher-badge-card';


const PAGE_SIZE = 10;

const CONTRACTS: { value: NonNullable<Teacher['contractType']>; label: string }[] = [
  { value: 'CDI', label: 'CDI' },
  { value: 'CDD', label: 'CDD' },
  { value: 'vacation', label: 'Vacation' },
  { value: 'stage', label: 'Stage' },
  { value: 'benevolat', label: 'Bénévolat' },
];

const MARITAL: { value: NonNullable<Teacher['maritalStatus']>; label: string }[] = [
  { value: 'celibataire', label: 'Célibataire' },
  { value: 'marie', label: 'Marié(e)' },
  { value: 'divorce', label: 'Divorcé(e)' },
  { value: 'veuf', label: 'Veuf / veuve' },
];

type TeacherSaveResponse = {
  access?: {
    active: boolean;
    mustChangePassword: boolean;
    delivery?: { emailStatus?: string; smsStatus?: string };
  };
};

type FormState = {
  firstName: string; lastName: string; email: string; phone: string;
  subject: string; specialty: string; status: string; hiredAt: string; notes: string;
  gender: string; birthDate: string; birthPlace: string; nationality: string; maritalStatus: string;
  address: string; city: string; idType: string; idNumber: string;
  diploma: string; contractType: string; salary: string; bankName: string; bankAccount: string;
  emergencyName: string; emergencyPhone: string;
  photo: string | null; photoThumb: string | null;
};

const emptyForm: FormState = {
  firstName: '', lastName: '', email: '', phone: '', subject: '', specialty: '',
  status: 'actif', hiredAt: new Date().toISOString().slice(0, 10), notes: '',
  gender: '', birthDate: '', birthPlace: '', nationality: 'Congolaise', maritalStatus: '',
  address: '', city: '', idType: '', idNumber: '', diploma: '', contractType: 'CDI', salary: '',
  bankName: '', bankAccount: '', emergencyName: '', emergencyPhone: '', photo: null, photoThumb: null,
};

function toForm(teacher: Teacher): FormState {
  return {
    firstName: teacher.firstName, lastName: teacher.lastName, email: teacher.email ?? '',
    phone: teacher.phone ?? '', subject: teacher.subject, specialty: teacher.specialty ?? '',
    status: teacher.status, hiredAt: teacher.hiredAt ?? '', notes: teacher.notes ?? '',
    gender: teacher.gender ?? '', birthDate: teacher.birthDate ?? '',
    birthPlace: teacher.birthPlace ?? '', nationality: teacher.nationality ?? '',
    maritalStatus: teacher.maritalStatus ?? '', address: teacher.address ?? '',
    city: teacher.city ?? '', idType: teacher.idType ?? '', idNumber: teacher.idNumber ?? '',
    diploma: teacher.diploma ?? '', contractType: teacher.contractType ?? '',
    salary: teacher.salary != null ? String(teacher.salary) : '',
    bankName: teacher.bankName ?? '', bankAccount: teacher.bankAccount ?? '',
    emergencyName: teacher.emergencyName ?? '', emergencyPhone: teacher.emergencyPhone ?? '',
    photo: teacher.photo ?? null, photoThumb: teacher.photoThumb ?? null,
  };
}

/** Envoie uniquement les champs non vides pour ne pas effacer une donnée existante. */
function payloadOf(form: FormState, canManageSensitive: boolean) {
  const clean = (value: string) => (value.trim() ? value.trim() : null);
  const base = {
    firstName: form.firstName.trim(),
    lastName: form.lastName.trim(),
    email: form.email.trim(),
    phone: clean(form.phone),
    subject: form.subject.trim(),
    specialty: clean(form.specialty),
    status: form.status,
    hiredAt: clean(form.hiredAt),
    notes: clean(form.notes),
    gender: form.gender || null,
    birthDate: clean(form.birthDate),
    birthPlace: clean(form.birthPlace),
    nationality: clean(form.nationality),
    maritalStatus: form.maritalStatus || null,
    address: clean(form.address),
    city: clean(form.city),
    diploma: clean(form.diploma),
    contractType: form.contractType || null,
    emergencyName: clean(form.emergencyName),
    emergencyPhone: clean(form.emergencyPhone),
    photo: form.photo,
    photoThumb: form.photoThumb,
  };
  return canManageSensitive ? {
    ...base,
    idType: form.idType || null,
    idNumber: clean(form.idNumber),
    salary: form.salary === '' ? null : Number(form.salary),
    bankName: clean(form.bankName),
    bankAccount: clean(form.bankAccount),
  } : base;
}

export function Teachers() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const isAdmin = user?.role === 'admin';

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [contractFilter, setContractFilter] = useState('');
  const [genderFilter, setGenderFilter] = useState('');
  const [page, setPage] = useState(1);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Teacher | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [formError, setFormError] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<Teacher | null>(null);
  const [profileOf, setProfileOf] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);

  const meta = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });
  const higherEducation = meta.data?.higherEducation === true;
  const subjectOptions = [...new Set([form.subject, ...(meta.data?.subjects ?? [])].filter(Boolean))];
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['teachers', { search, statusFilter, contractFilter, genderFilter }],
    queryFn: () => get<{
      items: Teacher[]; currency: string; canManage: boolean; canViewHR: boolean;
      canManageSensitive: boolean; canDelete: boolean; canViewClasses: boolean; canViewCourses: boolean;
      stats: Record<string, number | null>;
      directoryStats: { total: number; actifs: number; conge: number; femmes?: number; hommes?: number; nonRenseigne?: number };
    }>(`/teachers${qs({ search, status: statusFilter, contract: contractFilter, gender: genderFilter })}`),
  });

  const profile = useQuery({
    queryKey: ['teacher', profileOf],
    queryFn: () => get<{
      teacher: Teacher;
      classes: { id: string; name: string; level: string; room?: string | null; capacity: number }[];
      courses: Course[];
      canManage: boolean; canViewHR: boolean; canManageSensitive: boolean; canDelete: boolean;
      canViewClasses: boolean; canViewCourses: boolean;
    }>(`/teachers/${profileOf}`),
    enabled: Boolean(profileOf),
  });

  const canManage = data?.canManage ?? isAdmin;
  const canViewHR = data?.canViewHR ?? isAdmin;
  const canManageSensitive = data?.canManageSensitive ?? isAdmin;
  const canDelete = data?.canDelete ?? isAdmin;
  const canViewClasses = data?.canViewClasses ?? false;
  const canViewCourses = data?.canViewCourses ?? false;
  const items = useMemo(() => data?.items ?? [], [data]);
  const visible = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const currency = data?.currency ?? 'XAF';
  const directoryStats = data?.directoryStats ?? { total: 0, actifs: 0, conge: 0, femmes: 0, hommes: 0, nonRenseigne: 0 };
  function setDirectoryGender(gender = '') {
    setSearch(''); setStatusFilter(''); setContractFilter(''); setGenderFilter(gender); setPage(1);
  }

  function openCreate() {
    setEditing(null);
    const defaultSubject = higherEducation
      ? meta.data?.subjects[0] ?? ''
      : meta.data?.subjects.includes('Mathématiques') ? 'Mathématiques' : meta.data?.subjects[0] ?? '';
    setForm({ ...emptyForm, subject: defaultSubject });
    setFormError(null);
    setFormOpen(true);
  }

  function openEdit(teacher: Teacher) {
    setEditing(teacher);
    setForm(toForm(teacher));
    setFormError(null);
    setFormOpen(true);
  }

  async function pickPhoto(file: File | null) {
    if (!file) return;
    setPhotoBusy(true);
    try {
      const prepared = await preparePhoto(file);
      setForm((current) => ({ ...current, photo: prepared.photo, photoThumb: prepared.photoThumb }));
      toast.success('Photo prête', 'Elle sera enregistrée avec la fiche.');
    } catch (error) {
      toast.error('Photo refusée', error instanceof Error ? error.message : 'Image illisible.');
    } finally {
      setPhotoBusy(false);
    }
  }

  const saveMutation = useMutation({
    mutationFn: (payload: ReturnType<typeof payloadOf>) => (
      editing
        ? patch<TeacherSaveResponse>(`/teachers/${editing.id}`, payload)
        : post<TeacherSaveResponse>('/teachers', payload)
    ),
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['teachers'] });
      queryClient.invalidateQueries({ queryKey: ['teacher'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      if (editing) {
        toast.success('Fiche enseignant mise à jour', `${form.firstName} ${form.lastName} · ${form.subject}`);
      } else {
        const emailStatus = result?.access?.delivery?.emailStatus ?? 'echec';
        const smsStatus = result?.access?.delivery?.smsStatus ?? 'echec';
        const deliveryLabel = (status: string) => status === 'envoye' ? 'envoyé'
          : status === 'simule' ? 'non livré (simulation)'
            : status === 'bloque_abonnement' ? 'bloqué par l’abonnement'
              : status === 'en_attente' ? 'en attente'
                : status === 'non_envoye' ? 'non envoyé (aucun téléphone renseigné)' : 'échec';
        if (result?.access?.active === false) {
          toast.info(
            'Fiche enseignant enregistrée · accès suspendu',
            'Le statut « Parti » suspend la connexion. Les identifiants ne fonctionneront qu’après réactivation de l’accès.',
          );
        } else if (emailStatus === 'envoye' && smsStatus === 'envoye') {
          toast.success(
            'Enseignant enregistré et accès créé',
            'Les identifiants provisoires ont été envoyés par e-mail et SMS. Le mot de passe devra être changé à la première connexion.',
          );
        } else if (emailStatus === 'envoye' && smsStatus === 'non_envoye') {
          toast.success(
            'Enseignant enregistré et accès créé',
            'Les identifiants provisoires ont été envoyés par e-mail. Aucun SMS n’a été envoyé faute de numéro de téléphone.',
          );
        } else {
          toast.info(
            'Fiche et accès enseignant créés',
            `E-mail : ${deliveryLabel(emailStatus)} · SMS : ${deliveryLabel(smsStatus)}. Vérifiez la configuration des envois avant de régénérer l’accès depuis Équipe.`,
          );
        }
      }
      setFormOpen(false);
    },
    onError: (error: ApiError) => setFormError(error.message),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => del(`/teachers/${id}`),
    onSuccess: () => {
      toast.success('Enseignant retiré');
      setToDelete(null);
      queryClient.invalidateQueries({ queryKey: ['teachers'] });
      queryClient.invalidateQueries({ queryKey: ['meta'] });
    },
    onError: (error: ApiError) => toast.error('Suppression impossible', error.message),
  });

  function submit() {
    if (!form.firstName.trim() || !form.lastName.trim() || !form.email.trim()) {
      setFormError('Prénom, nom et e-mail sont obligatoires.');
      return;
    }
    if (!form.subject.trim()) {
      setFormError('Indiquez la matière principale.');
      return;
    }
    saveMutation.mutate(payloadOf(form, canManageSensitive));
  }

  function exportCsv() {
    const columns = [
      { header: 'Nom', value: (teacher: Teacher) => teacher.lastName },
      { header: 'Prénom', value: (teacher: Teacher) => teacher.firstName },
      { header: 'Matière', value: (teacher: Teacher) => teacher.subject },
      { header: 'Statut', value: (teacher: Teacher) => __snaT(labelOf(TEACHER_STATUS, teacher.status)) },
      ...(canViewHR ? [
        { header: 'Matricule', value: (teacher: Teacher) => teacher.employeeNumber ?? '' },
        { header: 'Sexe', value: (teacher: Teacher) => teacher.gender ?? '' },
        { header: 'Naissance', value: (teacher: Teacher) => teacher.birthDate ?? '' },
        { header: 'Nationalité', value: (teacher: Teacher) => teacher.nationality ?? '' },
        { header: 'Diplôme', value: (teacher: Teacher) => teacher.diploma ?? '' },
        { header: 'Contrat', value: (teacher: Teacher) => teacher.contractType ?? '' },
        { header: 'E-mail', value: (teacher: Teacher) => teacher.email },
        { header: 'Téléphone', value: (teacher: Teacher) => teacher.phone ?? '' },
        { header: 'Ville', value: (teacher: Teacher) => teacher.city ?? '' },
        { header: 'Embauche', value: (teacher: Teacher) => teacher.hiredAt ?? '' },
      ] : []),
      ...(canManageSensitive ? [{ header: `Salaire (${currency})`, value: (teacher: Teacher) => teacher.salary ?? '' }] : []),
      ...(canViewClasses ? [{ header: 'Classes', value: (teacher: Teacher) => teacher.classCount ?? 0 }] : []),
      ...(canViewCourses ? [{ header: 'Cours', value: (teacher: Teacher) => teacher.courseCount ?? 0 }] : []),
    ];
    const count = downloadCsv(datedFilename('enseignants'), items, columns);
    toast.success('Export CSV prêt', `${count} enseignant(s) exporté(s).`);
  }

  return (
    <>
      <PageHeader
        title={t("Enseignants")}
        subtitle={canManageSensitive
          ? 'Fiche complète : données RH, rémunération et affectations.'
          : canViewHR
            ? 'Gestion des dossiers RH autorisés. Les pièces d’identité et les données financières restent réservées à la direction.'
            : 'Annuaire professionnel limité aux informations autorisées par votre rôle.'}
        actions={canManage || canViewHR ? (
          <>
            {canViewHR && <Button icon={Download} onClick={exportCsv} disabled={!items.length}>{__snaT("Exporter")}</Button>}
            {canManage && <Button variant="primary" icon={Plus} onClick={openCreate}>Nouvel enseignant</Button>}
          </>
        ) : undefined}
      />

      <div className="grid grid-4">
        <StatCard
          label={t("Enseignants au total")}
          value={directoryStats.total}
          icon={GraduationCap}
          loading={isLoading}
          onClick={() => setDirectoryGender()}
          onClickLabel={t('Afficher tous les dossiers enseignants')}
          foot={canViewHR ? (
            <div className="stat-breakdown">
              <span>{directoryStats.actifs} en poste · {directoryStats.conge} en congé</span>
              <div className="stat-breakdown-counts" role="group" aria-label={t('Répartition des enseignants par sexe')}>
                <button type="button" className="stat-breakdown-button" aria-pressed={genderFilter === 'F'}
                  aria-label={t('Afficher les dossiers des enseignantes')} onClick={() => setDirectoryGender('F')}>
                  <strong>{directoryStats.femmes ?? 0}</strong> <StaticText source="Femmes" />
                </button>
                <button type="button" className="stat-breakdown-button" aria-pressed={genderFilter === 'M'}
                  aria-label={t('Afficher les dossiers des enseignants hommes')} onClick={() => setDirectoryGender('M')}>
                  <strong>{directoryStats.hommes ?? 0}</strong> <StaticText source="Hommes" />
                </button>
                {(directoryStats.nonRenseigne ?? 0) > 0 && <button type="button" className="stat-breakdown-button"
                  aria-pressed={genderFilter === 'unknown'} aria-label={t('Afficher les dossiers sans sexe renseigné')}
                  onClick={() => setDirectoryGender('unknown')}>
                  <strong>{directoryStats.nonRenseigne}</strong> <StaticText source="Non précisé" />
                </button>}
              </div>
            </div>
          ) : <span>{directoryStats.actifs} en poste · {directoryStats.conge} en congé</span>}
        />
        <StatCard label="Matières couvertes" value={data?.stats.matieres ?? 0} icon={BookOpen} tone="info"
          loading={isLoading} foot={<span>{canViewHR ? `${data?.stats.contrats ?? 0} contrats renseignés` : 'Répertoire pédagogique'}</span>} />
        {canViewHR && <StatCard label="Fiches avec photo" value={data?.stats.avecPhoto ?? 0} icon={Camera} tone="violet"
          loading={isLoading} foot={<span>Badges et trombinoscope</span>} />}
        <StatCard
          label={canManageSensitive ? 'Masse salariale' : canViewClasses ? 'Classes titulaires' : 'Enseignants listés'}
          value={canManageSensitive
            ? (data?.stats.masseSalarialeMinor != null ? formatMoney(Number(data.stats.masseSalarialeMinor)) : '—')
            : canViewClasses
              ? items.reduce((sum, teacher) => sum + (teacher.classCount ?? 0), 0)
              : items.length}
          icon={canManageSensitive ? Wallet : canViewClasses ? Users : GraduationCap}
          tone="amber"
          loading={isLoading}
          foot={<span>{canManageSensitive ? 'Somme des salaires mensuels' : canViewClasses ? 'Affectations accessibles' : 'Annuaire autorisé'}</span>}
        />
      </div>

      <Card className="mt-16">
        <div className="table-toolbar">
          <SearchInput value={search} onChange={(value) => { setSearch(value); setPage(1); }}
            placeholder={canViewHR ? 'Nom, e-mail, matricule, téléphone…' : 'Nom ou matière…'} />
          <div className="filter-bar" style={{ marginLeft: 'auto' }}>
            {canViewHR && <Select value={genderFilter} onChange={(event) => { setGenderFilter(event.target.value); setPage(1); }}
              aria-label={t('Filtrer par sexe')}>
              <option value="">{t('Tous les sexes')}</option>
              <option value="F">{t('Femmes')}</option>
              <option value="M">{t('Hommes')}</option>
              <option value="unknown">{t('Non précisé')}</option>
            </Select>}
            {canViewHR && <Select value={contractFilter} onChange={(event) => { setContractFilter(event.target.value); setPage(1); }}
              aria-label="Filtrer par contrat">
              <option value="">Tous les contrats</option>
              {CONTRACTS.map((contract) => (
                <option key={contract.value} value={contract.value}>{__snaT(contract.label)}</option>
              ))}
            </Select>}
            <Select value={statusFilter} onChange={(event) => { setStatusFilter(event.target.value); setPage(1); }}
              aria-label="Filtrer par statut" data-sna-i18n-aria-label={"Filtrer par statut"}>
              <option value="">{<StaticText source={"Tous les statuts"} />}</option>
              {Object.entries(TEACHER_STATUS).map(([key, value]) => <option key={key} value={key}>{__snaT(value.label)}</option>)}
            </Select>
          </div>
        </div>

        {isLoading && <TableSkeleton rows={6} cols={5} />}

        {isError && (
          <EmptyState icon={AlertTriangle} title={t("Chargement impossible")} action={<Button onClick={() => refetch()}>{t("Réessayer")}</Button>} />
        )}

        {!isLoading && !isError && visible.length === 0 && (
          <EmptyState
            icon={search || statusFilter || contractFilter || genderFilter ? SearchX : GraduationCap}
            title={search || statusFilter || contractFilter || genderFilter ? 'Aucun enseignant trouvé' : 'Aucun enseignant enregistré'}
            description={search || statusFilter || contractFilter || genderFilter
              ? 'Ajustez la recherche ou les filtres.'
              : canManage
                ? canManageSensitive
                  ? "Créez la fiche d'un enseignant et complétez les informations de direction nécessaires."
                  : "Créez ou mettez à jour les champs RH autorisés de l'enseignant."
                : 'Aucun dossier enseignant ne correspond à votre périmètre.'}
            action={canManage && !search && !statusFilter && !contractFilter && !genderFilter
              ? <Button variant="primary" icon={Plus} onClick={openCreate}>Ajouter un enseignant</Button> : undefined}
          />
        )}

        {!isLoading && !isError && visible.length > 0 && (
          <>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{t("Enseignant")}</th>
                    <th>{__snaT("Matière")}</th>
                    {canViewHR && <th className="hide-sm">{__snaT("Contact")}</th>}
                    {canViewHR && <th className="hide-sm">Contrat</th>}
                    {(canViewClasses || canViewCourses) && <th className="hide-sm">Affectations</th>}
                    <th>{t("Statut")}</th>
                    <th aria-label={t("Actions")} />
                  </tr>
                </thead>
                <tbody>
                  {visible.map((teacher) => (
                    <tr key={teacher.id}>
                      <td>
                        <div className="row-avatar">
                          <Avatar name={`${teacher.firstName} ${teacher.lastName}`} color={colorFor(teacher.id)}
                            src={teacher.photoThumb ?? teacher.photo} />
                          <div>
                            <button type="button" className="link" onClick={() => setProfileOf(teacher.id)}>
                              {teacher.firstName} {teacher.lastName}
                            </button>
                            {canViewHR && <div className="cell-sub">
                              {teacher.employeeNumber ?? 'Sans matricule'} · depuis {formatDate(teacher.hiredAt)}
                            </div>}
                          </div>
                        </div>
                      </td>
                      <td>
                        <Badge tone="primary">{t(teacher.subject)}</Badge>
                        {canViewHR && teacher.diploma && <div className="cell-sub mt-4">{teacher.diploma}</div>}
                      </td>
                      {canViewHR && <td className="hide-sm">
                        <div className="row gap-6 small"><Mail size={12} style={{ color: 'var(--ink-300)' }} /> {teacher.email ?? '—'}</div>
                        <div className="row gap-6 cell-sub mt-4"><Phone size={11} /> {teacher.phone ?? '—'}</div>
                      </td>}
                      {canViewHR && <td className="hide-sm">
                        {teacher.contractType
                          ? <Badge tone="neutral">{CONTRACTS.find((c) => c.value === teacher.contractType)?.label ?? teacher.contractType}</Badge>
                          : <span className="cell-sub">—</span>}
                      </td>}
                      {(canViewClasses || canViewCourses) && <td className="hide-sm">
                        {canViewClasses && <span>{teacher.classCount ?? 0} classe(s)</span>}
                        {canViewClasses && canViewCourses && ' · '}
                        {canViewCourses && <span>{teacher.courseCount ?? 0} cours</span>}
                      </td>}
                      <td>
                        <Badge tone={toneOf(TEACHER_STATUS, teacher.status)} dot><StaticText source={labelOf(TEACHER_STATUS, teacher.status)} /></Badge>
                      </td>
                      <td>
                        <div className="actions">
                          <IconButton icon={Eye} label="Voir la fiche" onClick={() => setProfileOf(teacher.id)} />
                          {canManage && <IconButton icon={Pencil} label={t("Modifier")} onClick={() => openEdit(teacher)} />}
                          {canDelete && <IconButton icon={Trash2} label={t("Supprimer")} tone="danger" onClick={() => setToDelete(teacher)} />}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Pagination page={page} pageSize={PAGE_SIZE} total={items.length} onPage={setPage} />
          </>
        )}
      </Card>

      {/* ------------------------- Formulaire complet ------------------------- */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        wide
        title={editing ? 'Modifier un enseignant' : 'Nouvel enseignant'}
        description={editing
          ? canManageSensitive
            ? "Données RH, pièce d'identité, rémunération, contacts d'urgence et photo."
            : 'Les champs RH autorisés sont modifiables; les pièces d’identité et données financières restent masquées.'
          : `${canManageSensitive
            ? "Données RH, pièce d'identité, rémunération, contacts d'urgence et photo."
            : 'Les champs RH autorisés sont modifiables; les pièces d’identité et données financières restent masquées.'} ${t('Un accès provisoire sera créé et envoyé par e-mail. Le SMS est facultatif et envoyé si un numéro de téléphone est renseigné. Le mot de passe devra être changé à la première connexion.')}`}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setFormOpen(false)}>{t("Annuler")}</Button>
            <Button variant="primary" loading={saveMutation.isPending} onClick={submit}>
              {editing ? 'Enregistrer' : 'Ajouter'}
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

          {/* Photo */}
          <div className="span-2 row gap-12" style={{ alignItems: 'center' }}>
            <span className="avatar avatar-lg avatar-photo" style={{ width: 72, height: 72 }}>
              {form.photoThumb ?? form.photo
                ? <img src={(form.photoThumb ?? form.photo) as string} alt="" />
                : <span style={{ display: 'grid', placeItems: 'center', width: '100%', height: '100%', background: 'var(--primary-soft)', color: 'var(--primary-700)', fontSize: 22 }}>
                    {(form.firstName[0] ?? '?')}{(form.lastName[0] ?? '')}
                  </span>}
            </span>
            <div className="grow">
              <div className="cell-main">Photo du personnel</div>
              <div className="cell-sub">JPG, PNG ou WebP — redimensionnée automatiquement (max 480 px).</div>
            </div>
            <input ref={photoInput} type="file" accept="image/*" hidden
              onChange={(event) => { void pickPhoto(event.target.files?.[0] ?? null); event.target.value = ''; }} />
            <Button icon={Camera} loading={photoBusy} onClick={() => photoInput.current?.click()}>
              {form.photo ? 'Changer' : 'Ajouter'}
            </Button>
            {form.photo && (
              <IconButton icon={X} label="Retirer la photo"
                onClick={() => setForm({ ...form, photo: null, photoThumb: null })} />
            )}
          </div>

          <div className="span-2"><div className="section-head"><h2>État civil</h2></div></div>
          <Field label={t("Prénom")} htmlFor="tFirstName">
            <Input id="tFirstName" value={form.firstName} onChange={(event) => setForm({ ...form, firstName: event.target.value })} />
          </Field>
          <Field label={t("Nom")} htmlFor="tLastName">
            <Input id="tLastName" value={form.lastName} onChange={(event) => setForm({ ...form, lastName: event.target.value })} />
          </Field>
          <Field label={t("Sexe")} htmlFor="tGender">
            <Select id="tGender" value={form.gender} onChange={(event) => setForm({ ...form, gender: event.target.value })}>
              <option value="">{<StaticText source={"Non précisé"} />}</option>
              <option value="M">Masculin</option>
              <option value="F">Féminin</option>
            </Select>
          </Field>
          <Field label={t("Situation familiale")} htmlFor="tMarital">
            <Select id="tMarital" value={form.maritalStatus} onChange={(event) => setForm({ ...form, maritalStatus: event.target.value })}>
              <option value="">Non précisée</option>
              {MARITAL.map((item) => <option key={item.value} value={item.value}>{__snaT(item.label)}</option>)}
            </Select>
          </Field>
          <Field label={t("Date de naissance")} htmlFor="tBirth">
            <Input id="tBirth" type="date" value={form.birthDate} onChange={(event) => setForm({ ...form, birthDate: event.target.value })} />
          </Field>
          <Field label={t("Lieu de naissance")} htmlFor="tBirthPlace">
            <Input id="tBirthPlace" value={form.birthPlace} onChange={(event) => setForm({ ...form, birthPlace: event.target.value })} placeholder="Brazzaville" />
          </Field>
          <Field label={t("Nationalité")} htmlFor="tNationality">
            <Input id="tNationality" value={form.nationality} onChange={(event) => setForm({ ...form, nationality: event.target.value })} />
          </Field>
          {canManageSensitive && <>
            <Field label={t("Pièce d'identité")} htmlFor="tIdType">
              <Select id="tIdType" value={form.idType} onChange={(event) => setForm({ ...form, idType: event.target.value })}>
                <option value="">{<StaticText source={"Aucune"} />}</option>
                <option value="CNI">Carte nationale d'identité</option>
                <option value="passeport">Passeport</option>
                <option value="permis">Permis de conduire</option>
                <option value="autre">{<StaticText source={"Autre"} />}</option>
              </Select>
            </Field>
            <Field label={t("Numéro de la pièce")} htmlFor="tIdNumber">
              <Input id="tIdNumber" value={form.idNumber} onChange={(event) => setForm({ ...form, idNumber: event.target.value })}
                placeholder="Visible uniquement par la direction" />
            </Field>
          </>}

          <div className="span-2"><div className="section-head"><h2>Coordonnées</h2></div></div>
          <Field label={t("Adresse e-mail")} htmlFor="tEmail">
            <Input id="tEmail" type="email" value={form.email} onChange={(event) => setForm({ ...form, email: event.target.value })} placeholder="prenom.nom@schoolnet.academy" />
          </Field>
          <Field label={t(editing ? "Téléphone" : "Téléphone (facultatif pour le SMS)")} htmlFor="tPhone">
            <Input id="tPhone" value={form.phone}
              onChange={(event) => setForm({ ...form, phone: event.target.value })} placeholder="+242 06 000 00 00" />
          </Field>
          <Field label={t("Adresse")} htmlFor="tAddress">
            <Input id="tAddress" value={form.address} onChange={(event) => setForm({ ...form, address: event.target.value })} placeholder="12 rue des Écoles" />
          </Field>
          <Field label={t("Ville")} htmlFor="tCity">
            <Input id="tCity" value={form.city} onChange={(event) => setForm({ ...form, city: event.target.value })} placeholder="Brazzaville" />
          </Field>

          <div className="span-2"><div className="section-head"><h2>Poste &amp; compétences</h2></div></div>
          <Field label={t("Matière principale")} htmlFor="tSubject">
            <Input id="tSubject" list="teacher-subject-options" value={form.subject}
              onChange={(event) => setForm({ ...form, subject: event.target.value })}
              placeholder={higherEducation ? 'Matière ou domaine d’enseignement' : 'Matière enseignée'} />
            <datalist id="teacher-subject-options">
              {subjectOptions.map((subject) => <option key={subject} value={subject} />)}
            </datalist>
          </Field>
          <Field label={t("Spécialité / mention")} htmlFor="tSpecialty">
            <Input id="tSpecialty" value={form.specialty} onChange={(event) => setForm({ ...form, specialty: event.target.value })} placeholder="Analyse, algèbre…" />
          </Field>
          <Field label={t("Plus haut diplôme")} htmlFor="tDiploma">
            <Input id="tDiploma" value={form.diploma} onChange={(event) => setForm({ ...form, diploma: event.target.value })} placeholder="Licence en mathématiques" />
          </Field>
          <Field label={t("Date d'embauche")} htmlFor="tHired">
            <Input id="tHired" type="date" value={form.hiredAt} onChange={(event) => setForm({ ...form, hiredAt: event.target.value })} />
          </Field>
          <Field label={t("Type de contrat")} htmlFor="tContract">
            <Select id="tContract" value={form.contractType} onChange={(event) => setForm({ ...form, contractType: event.target.value })}>
              <option value="">{<StaticText source={"Non précisé"} />}</option>
              {CONTRACTS.map((contract) => <option key={contract.value} value={contract.value}>{__snaT(contract.label)}</option>)}
            </Select>
          </Field>
          <Field label={t("Statut")} htmlFor="tStatus">
            <Select id="tStatus" value={form.status} onChange={(event) => setForm({ ...form, status: event.target.value })}>
              {Object.entries(TEACHER_STATUS).map(([key, value]) => <option key={key} value={key}>{__snaT(value.label)}</option>)}
            </Select>
          </Field>

          {canManageSensitive && (
            <>
              <div className="span-2"><div className="section-head"><h2>Rémunération &amp; banque</h2></div></div>
              <Field label={`Salaire mensuel (${currency})`} htmlFor="tSalary">
                <Input id="tSalary" type="number" min={0} step={500} value={form.salary}
                  onChange={(event) => setForm({ ...form, salary: event.target.value })} placeholder="250000" />
              </Field>
              <Field label={t("Banque")} htmlFor="tBank">
                <Input id="tBank" value={form.bankName} onChange={(event) => setForm({ ...form, bankName: event.target.value })} placeholder="LCB, BGFI…" />
              </Field>
              <Field label={t("Compte bancaire")} htmlFor="tAccount" className="span-2">
                <Input id="tAccount" value={form.bankAccount} onChange={(event) => setForm({ ...form, bankAccount: event.target.value })}
                  placeholder="Numéro de compte ou Mobile Money" />
              </Field>
              <p className="muted-xs span-2">
                Ces informations ne sont visibles que par la direction et sont journalisées à chaque modification.
              </p>
            </>
          )}

          <div className="span-2"><div className="section-head"><h2>Contact d'urgence</h2></div></div>
          <Field label="Personne à prévenir" htmlFor="tEmergencyName">
            <Input id="tEmergencyName" value={form.emergencyName} onChange={(event) => setForm({ ...form, emergencyName: event.target.value })} />
          </Field>
          <Field label={t("Téléphone d'urgence")} htmlFor="tEmergencyPhone">
            <Input id="tEmergencyPhone" value={form.emergencyPhone} onChange={(event) => setForm({ ...form, emergencyPhone: event.target.value })} />
          </Field>

          <Field label={t("Notes internes")} htmlFor="tNotes" className="span-2">
            <Textarea id="tNotes" value={form.notes} onChange={(event) => setForm({ ...form, notes: event.target.value })}
              placeholder="Disponibilités, remarques, historique…" />
          </Field>
        </div>
      </Modal>

      {/* --------------------------- Fiche détaillée --------------------------- */}
      <Modal
        open={Boolean(profileOf)}
        onClose={() => setProfileOf(null)}
        wide
        title={profile.data ? `${profile.data.teacher.firstName} ${profile.data.teacher.lastName}` : 'Fiche enseignant'}
        description={profile.data
          ? `${profile.data.canViewHR ? `${profile.data.teacher.employeeNumber ?? 'sans matricule'} · ` : ''}${t(profile.data.teacher.subject)}`
          : undefined}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setProfileOf(null)}>{t("Fermer")}</Button>
            {profile.data?.canManage && (
              <Button variant="primary" icon={Pencil} onClick={() => { const teacher = profile.data!.teacher; setProfileOf(null); openEdit(teacher); }}>{<StaticText source={"Modifier la fiche"} />}</Button>
            )}
          </>
        )}
      >
        {profile.isLoading || !profile.data ? (
          <TableSkeleton rows={5} cols={3} />
        ) : (
          <>
            <div className="row gap-16 mb-16" style={{ alignItems: 'center', flexWrap: 'wrap' }}>
              <Avatar size="lg" name={`${profile.data.teacher.firstName} ${profile.data.teacher.lastName}`}
                src={profile.data.teacher.photo} color={colorFor(profile.data.teacher.id)} />
              <div className="grow">
                {profile.data.canViewHR ? <>
                  <div className="cell-main">{profile.data.teacher.email ?? '—'}</div>
                  <div className="cell-sub">{profile.data.teacher.phone ?? 'Téléphone non renseigné'} · {profile.data.teacher.city ?? '—'}</div>
                </> : <div className="cell-main">{t(profile.data.teacher.subject)}</div>}
              </div>
              <Badge tone={toneOf(TEACHER_STATUS, profile.data.teacher.status)} dot>
                {<StaticText source={labelOf(TEACHER_STATUS, profile.data.teacher.status)} />}
              </Badge>
            </div>

            {profile.data.canManageSensitive && <TeacherBadgeCard teacher={profile.data.teacher} onUpdate={() => {
              queryClient.invalidateQueries({ queryKey: ['teacher', profileOf] });
              queryClient.invalidateQueries({ queryKey: ['teachers'] });
            }} />}

            {profile.data.canViewHR && <div className="grid-2" style={{ gap: 16 }}>
              <div>
                <div className="section-head"><h2><BadgeCheck size={14} /> Identité</h2></div>
                <ul className="stack-8" style={{ listStyle: 'none', padding: 0, fontSize: 12.8, lineHeight: 1.8 }}>
                  <li>Sexe : <strong>{profile.data.teacher.gender === 'F' ? 'Féminin' : profile.data.teacher.gender === 'M' ? 'Masculin' : '—'}</strong></li>
                  <li>Naissance : <strong>{formatDate(profile.data.teacher.birthDate)}</strong> {profile.data.teacher.birthPlace ? `à ${profile.data.teacher.birthPlace}` : ''}</li>
                  <li>Nationalité : <strong>{profile.data.teacher.nationality ?? '—'}</strong></li>
                  <li>Situation : <strong>{MARITAL.find((m) => m.value === profile.data!.teacher.maritalStatus)?.label ?? '—'}</strong></li>
                  <li><MapPin size={12} /> {profile.data.teacher.address ?? 'Adresse non renseignée'}</li>
                </ul>
              </div>
              <div>
                <div className="section-head"><h2><FileText size={14} /> Diplôme &amp; contrat</h2></div>
                <ul className="stack-8" style={{ listStyle: 'none', padding: 0, fontSize: 12.8, lineHeight: 1.8 }}>
                  {profile.data.canManageSensitive && <li>Pièce : <strong>{profile.data.teacher.idType ?? '—'}</strong> {profile.data.teacher.idNumber ?? ''}</li>}
                  <li>Diplôme : <strong>{profile.data.teacher.diploma ?? '—'}</strong></li>
                  <li>Spécialité : <strong>{profile.data.teacher.specialty ?? '—'}</strong></li>
                  <li><Briefcase size={12} /> Contrat : <strong>{profile.data.teacher.contractType ?? '—'}</strong></li>
                  <li>Embauche : <strong>{formatDate(profile.data.teacher.hiredAt)}</strong></li>
                </ul>
              </div>
              {profile.data.canManageSensitive && (
                <div>
                  <div className="section-head"><h2><Wallet size={14} /> Rémunération</h2></div>
                  <ul className="stack-8" style={{ listStyle: 'none', padding: 0, fontSize: 12.8, lineHeight: 1.8 }}>
                    <li>Salaire mensuel : <strong>{profile.data.teacher.salary != null ? formatMoney(profile.data.teacher.salary) : '—'}</strong></li>
                    <li>Banque : <strong>{profile.data.teacher.bankName ?? '—'}</strong></li>
                    <li>Compte : <strong>{profile.data.teacher.bankAccount ?? '—'}</strong></li>
                  </ul>
                </div>
              )}
              <div>
                <div className="section-head"><h2><HeartPulse size={14} /> Urgence</h2></div>
                <ul className="stack-8" style={{ listStyle: 'none', padding: 0, fontSize: 12.8, lineHeight: 1.8 }}>
                  <li>Personne : <strong>{profile.data.teacher.emergencyName ?? '—'}</strong></li>
                  <li>Téléphone : <strong>{profile.data.teacher.emergencyPhone ?? '—'}</strong></li>
                </ul>
              </div>
            </div>}

            {(profile.data.canViewClasses || profile.data.canViewCourses) && <>
              <div className="section-head mt-16"><h2>Affectations</h2></div>
              {!profile.data.classes.length && !profile.data.courses.length ? (
                <p className="muted-xs">Aucune classe ni cours affecté pour l'instant.</p>
              ) : (
                <div className="row gap-8 wrap">
                  {profile.data.canViewClasses && profile.data.classes.map((classe) => (
                    <Badge key={classe.id} tone="info">{classe.name} · {classe.capacity} places</Badge>
                  ))}
                  {profile.data.canViewCourses && profile.data.courses.map((course) => (
                    <Badge key={course.id} tone="violet">{course.title}</Badge>
                  ))}
                </div>
              )}
            </>}

            {profile.data.teacher.notes && (
              <>
                <div className="section-head mt-16"><h2>{__snaT("Notes")}</h2></div>
                <p className="muted-xs" style={{ whiteSpace: 'pre-wrap' }}>{profile.data.teacher.notes}</p>
              </>
            )}
          </>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(toDelete)}
        onClose={() => setToDelete(null)}
        onConfirm={() => toDelete && deleteMutation.mutate(toDelete.id)}
        loading={deleteMutation.isPending}
        title="Retirer l'enseignant"
        description={toDelete ? `${toDelete.firstName} ${toDelete.lastName} sera supprimé. Les enseignants titulaires d'une classe ne peuvent pas être retirés.` : ''}
        confirmLabel="Retirer"
      />
    </>
  );
}
