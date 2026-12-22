import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useLanguage, translate } from '../lib/language';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CheckCircle2, XCircle, Clock3, ShieldCheck, ClipboardCheck, AlertTriangle, Users, CalendarDays,
  Download, Save,
} from 'lucide-react';
import { get, post, put, qs, ApiError } from '../lib/api';
import { isOfflineQueued } from '../lib/offline';
import { datedFilename, downloadCsv } from '../lib/csv';
import { formatDate } from '../lib/format';
import type { AttendanceRecord, Meta } from '../lib/types';
import { useAuth } from '../lib/auth';
import { hasStaffPermission } from '../lib/staff-permissions';
import { ATTENDANCE_STATUS, labelOf, toneOf } from '../lib/labels';
import {
  Badge, Button, Card, EmptyState, Field, Input, PageHeader, SearchInput, Select, StatCard, TableSkeleton,
} from '../components/ui';
import { useToast } from '../components/toast';
import { ScanPanel } from '../components/scan-panel';
import { StaticText } from '../components/static-text';


type Status = 'present' | 'absent' | 'retard' | 'excuse';

type AttendanceAutomationResponse = {
  config: { enabled: boolean; graceMinutes: number; timeZone: string };
  countryCode: string;
  timeZones: string[];
};

const OPTIONS: { value: Status; icon: typeof CheckCircle2 }[] = [
  { value: 'present', icon: CheckCircle2 },
  { value: 'absent', icon: XCircle },
  { value: 'retard', icon: Clock3 },
  { value: 'excuse', icon: ShieldCheck },
];

export function Attendance() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const language = useLanguage();
  const t = (value: string, values?: Readonly<Record<string, string | number>>) => translate(language, value, values);
  const { user } = useAuth();
  const canManageAttendance = user?.role === 'teacher'
    || hasStaffPermission(user, 'attendance.manage');
  const toast = useToast();
  const queryClient = useQueryClient();

  // The server supplies the school's local date; the staff member's phone may use another timezone.
  const [date, setDate] = useState('');
  const [schoolCurrentDate, setSchoolCurrentDate] = useState('');
  const [scope, setScope] = useState<'classe' | 'filiere'>('classe');
  const [classId, setClassId] = useState('');
  const [programId, setProgramId] = useState('');
  const [session, setSession] = useState('Journée');
  const [search, setSearch] = useState('');
  const [overrides, setOverrides] = useState<Record<string, Status>>({});
  const [autoEnabled, setAutoEnabled] = useState(true);
  const [autoGraceMinutes, setAutoGraceMinutes] = useState(0);
  const [autoTimeZone, setAutoTimeZone] = useState('Africa/Brazzaville');

  const { data: meta } = useQuery({ queryKey: ['meta'], queryFn: () => get<Meta>('/meta') });
  const { data: autoConfig, isLoading: autoLoading } = useQuery({
    queryKey: ['attendance', 'automation'],
    queryFn: () => get<AttendanceAutomationResponse>('/attendance/automation'),
    enabled: canManageAttendance,
    retry: false,
  });
  useEffect(() => {
    if (!autoConfig?.config) return;
    setAutoEnabled(autoConfig.config.enabled);
    setAutoGraceMinutes(autoConfig.config.graceMinutes);
    setAutoTimeZone(autoConfig.config.timeZone);
  }, [autoConfig]);
  const saveAutoConfig = useMutation({
    mutationFn: () => put<{ ok: boolean } & AttendanceAutomationResponse>(
      '/attendance/automation', { enabled: autoEnabled, graceMinutes: autoGraceMinutes, timeZone: autoTimeZone },
    ),
    onSuccess: async ({ config, countryCode, timeZones }) => {
      setAutoEnabled(config.enabled);
      setAutoGraceMinutes(config.graceMinutes);
      setAutoTimeZone(config.timeZone);
      queryClient.setQueryData<AttendanceAutomationResponse>(['attendance', 'automation'], {
        config, countryCode, timeZones,
      });
      toast.success('Réglage d’absence automatique enregistré.');
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
      try {
        const today = await get<{ date: string }>('/attendance');
        setSchoolCurrentDate(today.date);
        setDate((current) => current === schoolCurrentDate ? today.date : current);
      } catch { /* Le réglage est enregistré; la date sera actualisée à la prochaine lecture. */ }
    },
    onError: (error: Error) => toast.error(error.message || 'Enregistrement impossible.'),
  });

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['attendance', date, classId, programId, session],
    queryFn: () => get<{ date: string; items: AttendanceRecord[]; stats: Record<string, number | null> }>(
      `/attendance${qs({ date: date || undefined, classId: classId || undefined, programId: programId || undefined, session: session === 'Journée' ? undefined : session })}`,
    ),
  });

  useEffect(() => {
    if (!data?.date) return;
    if (!schoolCurrentDate) setSchoolCurrentDate(data.date);
    if (!date) setDate(data.date);
  }, [date, data?.date, schoolCurrentDate]);

  useEffect(() => { setOverrides({}); }, [date, classId, programId, session]);

  // Première classe sélectionnée par défaut pour un pointage rapide
  useEffect(() => {
    if (!classId && !programId && meta?.classes?.length) setClassId(meta.classes[0].id);
  }, [meta, classId, programId]);

  const records = data?.items ?? [];
  const recordMap = useMemo(() => {
    const map = new Map<string, AttendanceRecord>();
    records.forEach((record) => map.set(record.studentId, record));
    return map;
  }, [records]);

  const scoped = scope === 'classe' ? Boolean(classId) : Boolean(programId);

  const roster = useMemo(() => {
    if (!scoped) return [];
    const students = (meta?.students ?? []).filter((student) => student.status === 'actif');
    return students
      .filter((student) => (scope === 'classe'
        ? (!classId || student.classId === classId)
        : (!programId || student.programId === programId)))
      .filter((student) => !search || student.name.toLowerCase().includes(search.toLowerCase())
        || student.matricule.toLowerCase().includes(search.toLowerCase()))
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [meta, scope, classId, programId, search, scoped]);

  const statusOf = (studentId: string): Status | null => (
    overrides[studentId] ?? (recordMap.get(studentId)?.status as Status | undefined) ?? null
  );

  const counts = roster.reduce((acc, student) => {
    const status = statusOf(student.id);
    if (status) acc[status] += 1;
    return acc;
  }, { present: 0, absent: 0, retard: 0, excuse: 0 } as Record<Status, number>);
  const marked = counts.present + counts.absent + counts.retard + counts.excuse;
  const rate = marked ? Math.round(((counts.present + counts.retard) / marked) * 100) : null;

  const markMutation = useMutation({
    mutationFn: ({ studentId, status }: { studentId: string; status: Status }) => (
      post('/attendance/mark', { studentId, date, session, status })
    ),
    onMutate: ({ studentId, status }) => {
      setOverrides((previous) => ({ ...previous, [studentId]: status }));
    },
    onError: (error: ApiError, variables) => {
      setOverrides((previous) => {
        const next = { ...previous };
        delete next[variables.studentId];
        return next;
      });
      toast.error('Pointage impossible', error.message);
    },
    onSuccess: (result) => {
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      if (isOfflineQueued(result)) {
        toast.success('Pointage enregistré localement', `${result.localReference} — envoi automatique au retour du réseau.`);
      }
    },
  });

  const bulkMutation = useMutation({
    mutationFn: (status: Status) => post('/attendance/bulk', {
      date, session, status, studentIds: roster.map((student) => student.id),
    }),
    onMutate: (status: Status) => {
      const next: Record<string, Status> = {};
      roster.forEach((student) => { next[student.id] = status; });
      setOverrides(next);
    },
    onSuccess: (result, status) => {
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      toast.success(
        isOfflineQueued(result) ? 'Pointages enregistrés localement' : `${roster.length} élève(s) pointés`,
        isOfflineQueued(result)
          ? `${roster.length} pointage(s) conservé(s) sur cet appareil; synchronisation automatique au retour du réseau.`
          : `Statut : ${labelOf(ATTENDANCE_STATUS, status)}`,
      );
    },
    onError: (error: ApiError) => {
      setOverrides({});
      toast.error('Pointage impossible', error.message);
    },
  });

  const classes = meta?.classes ?? [];
  const programs = meta?.programs ?? [];
  const sessions = meta?.attendanceSessions ?? ['Journée', '08:00', '10:00', '14:00'];
  const scopeLabel = classId
    ? classes.find((option) => option.id === classId)?.name
    : programId
      ? programs.find((option) => option.id === programId)?.name
      : null;

  function exportCsv() {
    const count = downloadCsv(datedFilename(`presences-${date}`), records, [
      { header: 'Date', value: (r) => r.date },
      { header: 'Séance', value: (r) => r.session ?? '' },
      { header: 'Élève', value: (r) => r.studentName },
      { header: 'Matricule', value: (r) => r.matricule },
      { header: 'Classe / Filière', value: (r) => r.className ?? r.programName ?? '' },
      { header: 'Statut', value: (r) => t(labelOf(ATTENDANCE_STATUS, r.status)) },
      { header: 'Note', value: (r) => r.note ?? '' },
    ]);
    toast.success('Export CSV prêt', `${count} pointage(s) exporté(s).`);
  }

  return (
    <>
      <PageHeader
        title={t("Présences")}
        subtitle={t("Pointage quotidien des élèves et des étudiants, séance par séance.")}
        actions={(
          <>
            <Button icon={Download} onClick={exportCsv} disabled={!records.length}>{__snaT("Exporter")}</Button>
            {canManageAttendance && <Button
              variant="primary"
              icon={ClipboardCheck}
              loading={bulkMutation.isPending}
              disabled={!roster.length || !date}
              onClick={() => bulkMutation.mutate('present')}
            >
              Tout marquer présent
            </Button>}
          </>
        )}
      />

      {canManageAttendance && (
        <Card className="card-pad mt-16">
          <div className="row gap-12 wrap" style={{ alignItems: 'flex-end' }}>
            <div className="grow" style={{ minWidth: 220 }}>
              <strong>{<StaticText source={"Absences automatiques"} />}</strong>
              <p className="small muted mt-4">{<StaticText source={"Les élèves sans pointage sont automatiquement marqués absents au seuil choisi après le début prévu de chaque cours."} />}</p>
              <label className="row gap-8 mt-8" style={{ width: 'fit-content', cursor: 'pointer' }}>
                <input type="checkbox" checked={autoEnabled} disabled={autoLoading}
                  onChange={(event) => setAutoEnabled(event.target.checked)} />
                <span className="small">{<StaticText source={"Activer pour cet établissement"} />}</span>
              </label>
            </div>
            <Field
              label={t("Délai après le début prévu de chaque cours (minutes)")}
              hint={t("Choisissez de 0 à 120 minutes. À 0, le seuil correspond à l’heure de début prévue; le contrôle s’exécute chaque minute.")}
              error={!Number.isInteger(autoGraceMinutes) || autoGraceMinutes < 0 || autoGraceMinutes > 120
                ? t("Le délai doit être un nombre entier entre 0 et 120.") : undefined}
              htmlFor="attendance-auto-grace-minutes"
              className="mb-0"
            >
              <Input
                id="attendance-auto-grace-minutes"
                type="number"
                min={0}
                max={120}
                step={1}
                inputMode="numeric"
                value={Number.isFinite(autoGraceMinutes) ? autoGraceMinutes : ''}
                onChange={(event) => setAutoGraceMinutes(event.currentTarget.value === ''
                  ? Number.NaN : event.currentTarget.valueAsNumber)}
                disabled={autoLoading}
                style={{ width: 150 }}
              />
            </Field>
            <Field
              label={t("Fuseau horaire de l’établissement")}
              hint={autoConfig?.countryCode
                ? `Options correspondant au pays ${autoConfig.countryCode}.`
                : 'Fuseaux horaires autorisés par le pays de l’établissement.'}
              htmlFor="attendance-auto-timezone"
              className="mb-0"
            >
              <Select
                id="attendance-auto-timezone"
                value={autoTimeZone}
                onChange={(event) => setAutoTimeZone(event.target.value)}
                disabled={autoLoading || !autoConfig?.timeZones.length}
                style={{ width: 250 }}
              >
                {(autoConfig?.timeZones ?? []).map((zone) => <option key={zone} value={zone}>{zone}</option>)}
              </Select>
            </Field>
            <Button icon={Save} loading={saveAutoConfig.isPending}
              disabled={autoLoading || !Number.isInteger(autoGraceMinutes) || autoGraceMinutes < 0 || autoGraceMinutes > 120
                || !autoConfig?.timeZones.includes(autoTimeZone)}
              onClick={() => saveAutoConfig.mutate()}>{<StaticText source={"Enregistrer"} />}</Button>
          </div>
          <div className="tiny muted mt-8">
            {autoConfig?.config.enabled
              ? <StaticText source={"La règle tourne chaque minute. Les jours sans cours planifié ne génèrent aucun pointage."} />
              : <StaticText source={"Désactivée jusqu’à son activation par la direction."} />}
            {autoConfig?.config && ` · ${Number.isFinite(autoGraceMinutes) ? `${autoGraceMinutes} min` : '— min'} · ${autoTimeZone}`}
            {' · '}{<StaticText source={"Les dates de présence et les scans NFC utilisent aussi ce fuseau."} />}
          </div>
        </Card>
      )}

      <Card className="mt-16">
        <div className="card-body">
          <ScanPanel />
        </div>
      </Card>

      <div className="grid grid-4 mt-16">
        <StatCard label={t("Pointés")} value={marked} icon={Users} loading={isLoading} foot={<span>{__snaT("sur")} {roster.length} inscrit(s)</span>} />
        <StatCard label={t("Présents")} value={counts.present} icon={CheckCircle2} tone="info" loading={isLoading} foot={<span>{counts.retard} retard(s)</span>} />
        <StatCard label={t("Absents")} value={counts.absent} icon={XCircle} tone="danger" loading={isLoading} foot={<span>{counts.excuse} excusé(s)</span>} />
        <StatCard label={t("Taux de présence")} value={rate === null ? '—' : `${rate}%`} icon={CalendarDays} tone="violet" loading={isLoading} foot={<span>{date}</span>} />
      </div>

      <Card className="mt-16">
        <div className="card-pad" style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'flex-end' }}>
          <Field label={t("Date")} htmlFor="aDate" className="mb-0">
            <Input id="aDate" type="date" value={date} max={schoolCurrentDate || undefined} onChange={(event) => setDate(event.target.value)} style={{ width: 170 }} />
          </Field>
          <Field label={t("Séance")} htmlFor="aSession" className="mb-0">
            <Select id="aSession" value={session} onChange={(event) => setSession(event.target.value)} style={{ width: 140 }}>
              {sessions.map((option) => <option key={option} value={option}>{option}</option>)}
            </Select>
          </Field>
          <Field label={t("Type")} htmlFor="aScope" className="mb-0">
            <Select
              id="aScope"
              value={scope}
              onChange={(event) => {
                const value = event.target.value as 'classe' | 'filiere';
                setScope(value);
              }}
              style={{ width: 150 }}
            >
              <option value="classe">{<StaticText source={"Classe"} />}</option>
              <option value="filiere">{<StaticText source={"Filière"} />}</option>
            </Select>
          </Field>
          {scope === 'classe' ? (
            <Field label={t("Classe")} htmlFor="aClass" className="mb-0">
              <Select id="aClass" value={classId} onChange={(event) => { setClassId(event.target.value); setProgramId(''); }} style={{ width: 180 }}>
                <option value="">Sélectionner une classe…</option>
                {classes.map((option) => <option key={option.id} value={option.id}>{option.name}</option>)}
              </Select>
            </Field>
          ) : (
            <Field label={t("Filière")} htmlFor="aProgram" className="mb-0">
              <Select id="aProgram" value={programId} onChange={(event) => { setProgramId(event.target.value); setClassId(''); }} style={{ width: 230 }}>
                <option value="">Sélectionner une filière…</option>
                {programs.map((option) => <option key={option.id} value={option.id}>{option.code} — {option.name}</option>)}
              </Select>
            </Field>
          )}
          <div className="grow" />
          <SearchInput value={search} onChange={setSearch} placeholder={t("Nom ou matricule…")} className="mb-0" />
        </div>
      </Card>

      {isLoading && <Card className="mt-16"><div className="card-pad"><TableSkeleton rows={6} cols={4} /></div></Card>}

      {isError && (
        <Card className="mt-16">
          <div className="card-pad">
            <EmptyState icon={AlertTriangle} title={t("Chargement impossible")} action={<Button onClick={() => refetch()}>{t("Réessayer")}</Button>} />
          </div>
        </Card>
      )}

      {!isLoading && !isError && roster.length === 0 && (
        <Card className="mt-16">
          <EmptyState
            icon={Users}
            title={scoped ? 'Aucun élève à pointer' : 'Choisissez une classe ou une filière'}
            description={scoped
              ? 'Cette sélection ne compte aucun inscrit actif.'
              : 'Le pointage se fait classe par classe (école) ou filière par filière (université).'}
          />
        </Card>
      )}

      {!isLoading && roster.length > 0 && (
        <Card className="mt-16">
          <div className="table-toolbar">
            <div>
              <strong style={{ fontSize: 13.5 }}>{scopeLabel ?? 'Tous les inscrits'}</strong>
              <div className="tiny muted mt-4">
                {new Date(`${date}T12:00:00`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' })} · séance {session}
              </div>
            </div>
            <div className="row gap-8" style={{ marginLeft: 'auto' }}>
              <Badge tone="success">{counts.present} présents</Badge>
              <Badge tone="danger">{counts.absent} absents</Badge>
              <Badge tone="warning">{counts.retard} retards</Badge>
              <Badge tone="info">{counts.excuse} excusés</Badge>
            </div>
          </div>

          <div className="att-list">
            {roster.map((student) => {
              const status = statusOf(student.id);
              const pending = markMutation.isPending && markMutation.variables?.studentId === student.id;
              return (
                <div key={student.id} className="att-row" style={{ opacity: pending ? 0.65 : 1 }}>
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="cell-main truncate">{student.name}</div>
                    <div className="cell-sub">
                      {student.matricule} · {student.className ?? (student.programName
                        ? `${student.programName}${student.academicLevel ? ` · ${student.academicLevel}` : ''}`
                        : 'Non affecté')}
                    </div>
                    {student.offlinePending && <div className="tiny" style={{ color: 'var(--amber-700)' }}>Élève local · synchronisation en attente</div>}
                  </div>
                  {status && (
                    <span className="hide-sm">
                      <Badge tone={toneOf(ATTENDANCE_STATUS, status)} dot><StaticText source={labelOf(ATTENDANCE_STATUS, status)} /></Badge>
                    </span>
                  )}
                  <div className="att-buttons">
                    {OPTIONS.map((option) => {
                      const Icon = option.icon;
                      const active = status === option.value;
                      return (
                        <button
                          key={option.value}
                          type="button"
                          className={`att-btn ${option.value}${active ? ' active' : ''}`}
                          onClick={() => markMutation.mutate({ studentId: student.id, status: option.value })}
                          disabled={!date || pending}
                          aria-pressed={active}
                          title={__snaT(labelOf(ATTENDANCE_STATUS, option.value))}
                        >
                          <Icon size={14} />
                          <span>{__snaT(ATTENDANCE_STATUS[option.value].short)}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          <div className="table-foot">
            <span>{roster.length} inscrit(s) · {marked} pointage(s) enregistré(s)</span>
            <Button size="sm" variant="ghost" onClick={() => setOverrides({})}>Réinitialiser la vue</Button>
          </div>
        </Card>
      )}
    </>
  );
}
