import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle, Briefcase, CalendarDays, CheckCircle2, Clock3, GraduationCap, Nfc,
  Plus, ScanLine, Send, ShieldCheck, Trash2, UserCheck, XCircle,
} from 'lucide-react';
import { del, get, patch, post, ApiError } from '../lib/api';
import { formatDate } from '../lib/format';
import { useAuth } from '../lib/auth';
import { hasStaffPermission } from '../lib/staff-permissions';
import { useToast } from './toast';
import { nfcAvailable, readNfcTag } from '../lib/nfc';
import { QrCameraButton } from './qr-camera-button';
import {
  Badge, Button, Card, EmptyState, Field, Input, Select, StatCard, Textarea,
} from './ui';
import { TeacherBadgeCard } from './teacher-badge-card';

type TeamAction = 'arrivee' | 'depart';
type TeacherBadge = {
  id: string;
  firstName: string;
  lastName: string;
  fullName: string;
  employeeNumber?: string | null;
  cardCode?: string | null;
  photo?: string | null;
  subject: string;
  status: 'actif' | 'conge' | 'parti' | string;
  schoolName?: string | null;
};
type TeacherAttendanceRecord = {
  id: string;
  teacherId: string;
  action: TeamAction;
  date: string;
  createdAt: string;
  localTime: string;
  firstName: string;
  lastName: string;
  employeeNumber?: string | null;
};
type TeamAttendanceResponse = {
  date: string;
  self: TeacherBadge | null;
  teachers: TeacherBadge[];
  records: TeacherAttendanceRecord[];
  canScan: boolean;
  canManageCalendar: boolean;
  isSchoolClosed: boolean;
  closure: { id: string; kind: 'ferie' | 'vacances'; title: string; startDate: string; endDate: string } | null;
};
type LeaveRequest = {
  id: string;
  userId: string;
  teacherId: string | null;
  requesterName: string;
  requesterRole: 'teacher' | 'staff';
  employeeNumber?: string | null;
  kind: 'conge' | 'absence';
  startDate: string;
  endDate: string;
  reason?: string | null;
  status: 'en_attente' | 'approuve' | 'refuse' | 'annule';
  decisionNote?: string | null;
};
type CalendarEvent = {
  id: string;
  kind: 'ferie' | 'vacances';
  title: string;
  startDate: string;
  endDate: string;
  description?: string | null;
};

const today = () => {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
};
const errorMessage = (error: unknown) => error instanceof ApiError
  ? error.message
  : error instanceof Error ? error.message : 'Une erreur est survenue. Réessayez.';
const dateLabel = (value: string) => formatDate(value, true);

export function TeacherAttendancePanel() {
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const canViewTeamAttendance = user?.role === 'admin' || user?.role === 'teacher'
    || hasStaffPermission(user, 'attendance.manage');
  const [section, setSection] = useState<'pointage' | 'conges' | 'calendrier'>(
    () => canViewTeamAttendance ? 'pointage' : 'conges',
  );
  const [scanCode, setScanCode] = useState('');
  const [scanAction, setScanAction] = useState<TeamAction>('arrivee');
  const [selfScanAction, setSelfScanAction] = useState<TeamAction>('arrivee');
  const [nfcBusy, setNfcBusy] = useState(false);
  const [leaveKind, setLeaveKind] = useState<'conge' | 'absence'>('conge');
  const [leaveStart, setLeaveStart] = useState(today);
  const [leaveEnd, setLeaveEnd] = useState(today);
  const [leaveReason, setLeaveReason] = useState('');
  const [eventKind, setEventKind] = useState<'ferie' | 'vacances'>('ferie');
  const [eventTitle, setEventTitle] = useState('');
  const [eventStart, setEventStart] = useState(today);
  const [eventEnd, setEventEnd] = useState(today);
  const [eventDescription, setEventDescription] = useState('');

  const team = useQuery({
    queryKey: ['teacher-attendance', 'team'],
    queryFn: () => get<TeamAttendanceResponse>('/attendance/team'),
  });
  const leaves = useQuery({
    queryKey: ['teacher-attendance', 'leaves'],
    queryFn: () => get<{ items: LeaveRequest[]; canReview: boolean; canRequest: boolean }>('/attendance/team/leaves'),
  });
  const calendar = useQuery({
    queryKey: ['teacher-attendance', 'calendar'],
    queryFn: () => get<{ items: CalendarEvent[]; canManage: boolean }>('/attendance/team/calendar'),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['teacher-attendance'] });
    queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  };
  const selfSign = useMutation({
    mutationFn: (action: TeamAction) => post<{ alreadyMarked: boolean; record: TeacherAttendanceRecord }>(
      '/attendance/team/self', { action },
    ),
    onSuccess: ({ record, alreadyMarked }, action) => {
      refresh();
      toast.success(
        alreadyMarked ? 'Pointage déjà enregistré' : action === 'arrivee' ? 'Arrivée enregistrée' : 'Départ enregistré',
        `${record.firstName} ${record.lastName} · ${record.localTime}`,
      );
    },
    onError: (error: unknown) => toast.error('Pointage impossible', errorMessage(error)),
  });
  const selfCardScan = useMutation({
    mutationFn: (value: { code: string; source: 'qr' | 'barcode' | 'nfc'; action: TeamAction }) => post<{
      alreadyMarked: boolean; record: TeacherAttendanceRecord;
    }>('/attendance/team/self', value),
    onSuccess: ({ record, alreadyMarked }) => {
      refresh();
      toast.success(alreadyMarked ? 'Pointage déjà enregistré' : 'Carte validée',
        `${record.firstName} ${record.lastName} · ${record.localTime}`);
    },
    onError: (error: unknown) => toast.error('Carte non reconnue', errorMessage(error)),
  });
  const scan = useMutation({
    mutationFn: (value: { code: string; action: TeamAction; source: 'qr' | 'barcode' | 'nfc' | 'manuel' }) => post<{
      alreadyMarked: boolean; record: TeacherAttendanceRecord;
    }>('/attendance/team/scan', value),
    onSuccess: ({ record, alreadyMarked }, value) => {
      setScanCode('');
      refresh();
      toast.success(
        alreadyMarked ? 'Pointage déjà enregistré' : value.action === 'arrivee' ? 'Arrivée enregistrée' : 'Départ enregistré',
        `${record.firstName} ${record.lastName} · ${record.localTime}`,
      );
    },
    onError: (error: unknown) => toast.error('Carte non reconnue', errorMessage(error)),
  });
  const submitLeave = useMutation({
    mutationFn: () => post('/attendance/team/leaves', {
      kind: leaveKind, startDate: leaveStart, endDate: leaveEnd, reason: leaveReason.trim(),
    }),
    onSuccess: () => {
      refresh();
      setLeaveReason('');
      toast.success('Demande transmise', 'La direction pourra l’approuver ou la refuser.');
    },
    onError: (error: unknown) => toast.error('Demande non envoyée', errorMessage(error)),
  });
  const decideLeave = useMutation({
    mutationFn: (value: { id: string; status: 'approuve' | 'refuse' }) => (
      patch(`/attendance/team/leaves/${value.id}`, { status: value.status })
    ),
    onSuccess: (_result, value) => {
      refresh();
      toast.success(value.status === 'approuve' ? 'Congé approuvé' : 'Demande refusée');
    },
    onError: (error: unknown) => toast.error('Décision impossible', errorMessage(error)),
  });
  const cancelLeave = useMutation({
    mutationFn: (id: string) => del(`/attendance/team/leaves/${id}`),
    onSuccess: () => {
      refresh();
      toast.success('Demande annulée');
    },
    onError: (error: unknown) => toast.error('Annulation impossible', errorMessage(error)),
  });
  const saveEvent = useMutation({
    mutationFn: () => post('/attendance/team/calendar', {
      kind: eventKind, title: eventTitle.trim(), startDate: eventStart, endDate: eventEnd,
      description: eventDescription.trim() || null,
    }),
    onSuccess: () => {
      refresh();
      setEventTitle('');
      setEventDescription('');
      toast.success('Calendrier mis à jour', 'La fermeture est prise en compte pour les absences automatiques.');
    },
    onError: (error: unknown) => toast.error('Enregistrement impossible', errorMessage(error)),
  });
  const deleteEvent = useMutation({
    mutationFn: (id: string) => del(`/attendance/team/calendar/${id}`),
    onSuccess: () => {
      refresh();
      toast.success('Fermeture retirée du calendrier');
    },
    onError: (error: unknown) => toast.error('Suppression impossible', errorMessage(error)),
  });

  const data = team.data;
  useEffect(() => {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('badge') ?? url.searchParams.get('personnel') ?? url.searchParams.get('scan');
    if (!code || team.isLoading || !data) return;
    const action = url.searchParams.get('action') === 'depart' ? 'depart' : 'arrivee';
    if (user?.role === 'teacher') {
      setSelfScanAction(action);
      selfCardScan.mutate({ code, source: 'nfc', action });
    } else if (data.canScan) {
      scan.mutate({ code, action, source: 'nfc' });
    } else {
      toast.error('Scan non autorisé', 'Connectez-vous avec un compte de direction ou de surveillance.');
    }
    url.searchParams.delete('badge');
    url.searchParams.delete('personnel');
    url.searchParams.delete('scan');
    url.searchParams.delete('action');
    window.history.replaceState({}, '', `${url.pathname}${url.search}${url.hash}`);
  }, [data, team.isLoading, user?.role]);

  const recordMap = useMemo(() => {
    const map = new Map<string, { arrivee?: TeacherAttendanceRecord; depart?: TeacherAttendanceRecord }>();
    for (const record of data?.records ?? []) {
      const current = map.get(record.teacherId) ?? {};
      current[record.action] = record;
      map.set(record.teacherId, current);
    }
    return map;
  }, [data?.records]);
  const presentCount = new Set((data?.records ?? []).filter((record) => record.action === 'arrivee')
    .map((record) => record.teacherId)).size;
  const selfRecords = data?.records.filter((record) => record.teacherId === data.self?.id) ?? [];
  const selfArrivee = selfRecords.find((record) => record.action === 'arrivee');
  const selfDepart = selfRecords.find((record) => record.action === 'depart');

  function submitScan(source: 'qr' | 'barcode' | 'nfc' | 'manuel' = 'manuel') {
    if (!scanCode.trim() || scan.isPending) return;
    scan.mutate({ code: scanCode.trim(), action: scanAction, source });
  }

  function submitSelfScan(code: string, source: 'qr' | 'barcode' | 'nfc', action: TeamAction = selfScanAction) {
    const value = code.trim();
    if (!value || selfCardScan.isPending) return;
    selfCardScan.mutate({ code: value, source, action });
  }

  async function scanNfc(target: 'self' | 'manager') {
    if (!nfcAvailable() || nfcBusy) return;
    setNfcBusy(true);
    try {
      const { promise } = readNfcTag();
      const result = await promise;
      if (!result.value) throw new Error('Badge vide : aucune donnée lisible.');
      if (target === 'self') submitSelfScan(result.value, 'nfc');
      else {
        setScanCode(result.value);
        scan.mutate({ code: result.value, action: scanAction, source: 'nfc' });
      }
    } catch (error) {
      toast.error('Lecture NFC impossible', errorMessage(error));
    } finally {
      setNfcBusy(false);
    }
  }
  if (team.isError) {
    return <Card className="card-pad"><EmptyState icon={AlertTriangle} title="Présences du personnel indisponibles"
      description={errorMessage(team.error)} action={<Button onClick={() => team.refetch()}>Réessayer</Button>} /></Card>;
  }

  return (
    <div className="teacher-attendance">
      <div className={`tabs attendance-subtabs${canViewTeamAttendance ? '' : ' is-personal-only'}`} role="tablist" aria-label="Gestion de l’équipe">
        {canViewTeamAttendance && <button type="button" role="tab" aria-selected={section === 'pointage'} className={`tab${section === 'pointage' ? ' active' : ''}`} onClick={() => setSection('pointage')}>
          <UserCheck size={14} /> Pointage équipe
        </button>}
        <button type="button" role="tab" aria-selected={section === 'conges'} className={`tab${section === 'conges' ? ' active' : ''}`} onClick={() => setSection('conges')}>
          <Briefcase size={14} /> Congés & absences
          {(leaves.data?.items.filter((item) => item.status === 'en_attente').length ?? 0) > 0
            && <span className="teacher-attendance-count">{leaves.data?.items.filter((item) => item.status === 'en_attente').length}</span>}
        </button>
        <button type="button" role="tab" aria-selected={section === 'calendrier'} className={`tab${section === 'calendrier' ? ' active' : ''}`} onClick={() => setSection('calendrier')}>
          <CalendarDays size={14} /> Calendrier scolaire
        </button>
      </div>

      {canViewTeamAttendance && section === 'pointage' && (
        <div className="stack-16">
          {data?.isSchoolClosed && data.closure && (
            <div className="teacher-attendance-notice"><CalendarDays size={16} />
              <span><strong>{data.closure.title}</strong> · établissement fermé du {dateLabel(data.closure.startDate)} au {dateLabel(data.closure.endDate)}. Les absences automatiques des élèves sont suspendues.</span>
            </div>
          )}

          {user?.role === 'teacher' && data?.self && (
            <Card className="card-pad teacher-self-attendance">
              <div className="teacher-self-copy">
                <div className="teacher-attendance-eyebrow"><GraduationCap size={15} /> Mon pointage · {dateLabel(data.date)}</div>
                <h2>{data.self.fullName}</h2>
                <p>{data.self.subject} · {data.self.employeeNumber ?? 'Matricule en cours'}</p>
                <div className="row gap-8 wrap mt-12">
                  <Button variant="primary" icon={UserCheck} loading={selfSign.isPending}
                    disabled={Boolean(selfArrivee) || data.self.status !== 'actif'} onClick={() => selfSign.mutate('arrivee')}>
                    {selfArrivee ? `Arrivée ${selfArrivee.localTime}` : 'Pointer mon arrivée'}
                  </Button>
                  <Button variant="secondary" icon={Clock3} loading={selfSign.isPending}
                    disabled={!selfArrivee || Boolean(selfDepart) || data.self.status !== 'actif'} onClick={() => selfSign.mutate('depart')}>
                    {selfDepart ? `Départ ${selfDepart.localTime}` : 'Pointer mon départ'}
                  </Button>
                </div>
                {data.self.cardCode && <div className="teacher-self-scan">
                  <div className="team-scan-actions" role="group" aria-label="Action de mon pointage par carte">
                    <button type="button" className={selfScanAction === 'arrivee' ? 'active' : ''} aria-pressed={selfScanAction === 'arrivee'} onClick={() => setSelfScanAction('arrivee')}><UserCheck size={14} /> Arrivée</button>
                    <button type="button" className={selfScanAction === 'depart' ? 'active' : ''} aria-pressed={selfScanAction === 'depart'} onClick={() => setSelfScanAction('depart')}><Clock3 size={14} /> Départ</button>
                  </div>
                  <div className="team-scan-input">
                    <Input value={data.self.cardCode} readOnly aria-label="Code de ma carte enseignant" />
                    <Button variant="primary" icon={ScanLine} loading={selfCardScan.isPending}
                      disabled={data.self.status !== 'actif'} onClick={() => submitSelfScan(data.self!.cardCode!, 'qr')}>
                      Signer ma carte
                    </Button>
                  </div>
                  <div className="row gap-8 wrap mt-8">
                    <QrCameraButton label="Lire mon QR avec la caméra" disabled={selfCardScan.isPending || data.self.status !== 'actif'}
                      onCode={(code) => submitSelfScan(code, 'qr')} />
                    {nfcAvailable() && <Button size="sm" variant="secondary" icon={Nfc} loading={nfcBusy}
                      disabled={selfCardScan.isPending || data.self.status !== 'actif'} onClick={() => scanNfc('self')}>
                      Lire ma carte NFC
                    </Button>}
                  </div>
                </div>}
              </div>
              {data.self.cardCode
                ? <TeacherBadgeCard teacher={data.self} compact />
                : <div className="teacher-badge-missing">La direction doit d’abord émettre votre carte enseignant.</div>}
            </Card>
          )}

          {data?.self && user?.role === 'teacher' && data.self.status !== 'actif' && (
            <div className="teacher-attendance-notice is-warning"><ShieldCheck size={16} /> Votre statut de dossier n’est pas « En poste » ; contactez la direction pour le mettre à jour avant le pointage.</div>
          )}
          {user?.role === 'teacher' && !data?.self && !team.isLoading && (
            <Card className="card-pad"><EmptyState icon={GraduationCap} title="Fiche enseignant non reliée"
              description="Votre compte n’est pas encore associé à une fiche enseignant. Demandez à la direction de vérifier votre adresse e-mail." /></Card>
          )}

          {data?.canScan && (
            <Card className="card-pad">
              <div className="section-head"><h2><ScanLine size={16} /> Pointer avec la carte enseignant</h2></div>
              <p className="small muted mb-12">Scannez le QR code avec une douchette ou saisissez le matricule. Un seul pointage d’arrivée et de départ est conservé par jour.</p>
              <div className="team-scan-actions" role="group" aria-label="Action à pointer">
                <button type="button" className={scanAction === 'arrivee' ? 'active' : ''} aria-pressed={scanAction === 'arrivee'} onClick={() => setScanAction('arrivee')}><UserCheck size={14} /> Arrivée</button>
                <button type="button" className={scanAction === 'depart' ? 'active' : ''} aria-pressed={scanAction === 'depart'} onClick={() => setScanAction('depart')}><Clock3 size={14} /> Départ</button>
              </div>
              <div className="team-scan-input">
                <Input value={scanCode} onChange={(event) => setScanCode(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); submitScan('barcode'); } }}
                  placeholder="Code du QR ou matricule de l’enseignant" aria-label="Code de la carte enseignant" />
                <Button variant="primary" icon={ScanLine} loading={scan.isPending} disabled={!scanCode.trim()} onClick={() => submitScan('manuel')}>Signer</Button>
              </div>
              <div className="row gap-8 wrap mt-8">
                <QrCameraButton onCode={(code) => {
                  setScanCode(code);
                  scan.mutate({ code, action: scanAction, source: 'qr' });
                }} disabled={scan.isPending} />
                {nfcAvailable() && <Button size="sm" variant="secondary" icon={Nfc} loading={nfcBusy}
                  disabled={scan.isPending} onClick={() => scanNfc('manager')}>Lire un badge NFC</Button>}
              </div>
            </Card>
          )}

          {data?.teachers.length ? (
            <div className="grid grid-3">
              <StatCard label="Enseignants en poste ou en congé" value={data.teachers.length} icon={GraduationCap} />
              <StatCard label="Arrivées pointées" value={presentCount} icon={CheckCircle2} tone="info" foot={<span>{dateLabel(data.date)}</span>} />
              <StatCard label="En attente de pointage" value={Math.max(0, data.teachers.length - presentCount)} icon={Clock3} tone="amber" />
            </div>
          ) : null}

          {data?.teachers.length ? (
            <Card>
              <div className="table-wrap">
                <table className="table">
                  <thead><tr><th>Enseignant</th><th>Arrivée</th><th>Départ</th><th>Statut</th></tr></thead>
                  <tbody>{data.teachers.map((teacher) => {
                    const records = recordMap.get(teacher.id) ?? {};
                    const status = teacher.status === 'conge' ? 'En congé'
                      : records.depart ? 'Journée terminée' : records.arrivee ? 'Présent' : 'Pas encore pointé';
                    const tone = teacher.status === 'conge' ? 'warning' : records.arrivee ? 'success' : 'neutral';
                    return <tr key={teacher.id}>
                      <td><div className="row-avatar"><span className="teacher-attendance-avatar">{teacher.photo ? <img src={teacher.photo} alt="" /> : `${teacher.firstName[0]}${teacher.lastName[0]}`}</span>
                        <div><strong className="cell-main">{teacher.fullName}</strong><div className="cell-sub">{teacher.employeeNumber ?? 'Sans matricule'} · {teacher.subject}</div></div></div></td>
                      <td>{records.arrivee ? <span className="row gap-6"><CheckCircle2 size={14} className="text-success" />{records.arrivee.localTime}</span> : <span className="muted">—</span>}</td>
                      <td>{records.depart ? <span className="row gap-6"><Clock3 size={14} />{records.depart.localTime}</span> : <span className="muted">—</span>}</td>
                      <td><Badge tone={tone} dot>{status}</Badge></td>
                    </tr>;
                  })}</tbody>
                </table>
              </div>
            </Card>
          ) : data?.self ? null : !team.isLoading && !data?.canScan ? (
            <Card className="card-pad"><EmptyState icon={UserCheck} title="Aucun pointage à afficher"
              description="Les pointages du personnel apparaîtront ici lorsqu’une carte sera scannée." /></Card>
          ) : null}
        </div>
      )}

      {section === 'conges' && (
        <div className="grid grid-2 teacher-attendance-columns">
          {leaves.data?.canRequest && (
            <Card className="card-pad">
              <div className="section-head"><h2><Briefcase size={16} /> Nouvelle demande</h2></div>
              <p className="small muted mb-12">Indiquez vos dates et un motif. La direction vous répondra depuis la plateforme.</p>
              <div className="form-grid">
                <Field label="Type de demande"><Select value={leaveKind} onChange={(event) => setLeaveKind(event.target.value as 'conge' | 'absence')}>
                  <option value="conge">Congé</option><option value="absence">Absence à justifier</option>
                </Select></Field>
                <div />
                <Field label="Du"><Input type="date" value={leaveStart} onChange={(event) => setLeaveStart(event.target.value)} /></Field>
                <Field label="Au"><Input type="date" value={leaveEnd} onChange={(event) => setLeaveEnd(event.target.value)} /></Field>
                <Field label="Motif" className="span-2"><Textarea value={leaveReason} onChange={(event) => setLeaveReason(event.target.value)} maxLength={300}
                  placeholder="Ex. événement familial, déplacement…" /></Field>
                <div className="span-2"><Button variant="primary" icon={Send} loading={submitLeave.isPending}
                  disabled={!leaveReason.trim() || !leaveStart || !leaveEnd || leaveStart > leaveEnd} onClick={() => submitLeave.mutate()}>
                  Envoyer la demande
                </Button></div>
              </div>
            </Card>
          )}
          <Card className="teacher-leave-list">
            <div className="card-head"><h3>{leaves.data?.canReview ? 'Demandes de l’équipe' : 'Mes demandes'}</h3></div>
            {leaves.isLoading ? <div className="card-pad"><div className="skeleton sk-line" /><div className="skeleton sk-line mt-12" /></div>
              : leaves.data?.items.length ? <div className="teacher-request-list">{leaves.data.items.map((request) => (
                <article className="teacher-request" key={request.id}>
                  <div className="teacher-request-main">
                    <div className="row gap-8 wrap"><strong>{leaves.data?.canReview ? request.requesterName : request.kind === 'conge' ? 'Ma demande de congé' : 'Ma demande d’absence'}</strong>
                      <Badge tone={request.status === 'approuve' ? 'success' : request.status === 'refuse' ? 'danger' : request.status === 'annule' ? 'neutral' : 'warning'}>
                        {request.status === 'en_attente' ? 'En attente' : request.status === 'approuve' ? 'Approuvée' : request.status === 'refuse' ? 'Refusée' : 'Annulée'}
                      </Badge>
                    </div>
                    <div className="small muted mt-4">{leaves.data?.canReview && `${request.requesterRole === 'teacher' ? 'Enseignant' : 'Personnel'} · `}{request.kind === 'conge' ? 'Congé' : 'Absence'} · {dateLabel(request.startDate)} – {dateLabel(request.endDate)}</div>
                    {request.reason && <p className="small mt-8">{request.reason}</p>}
                    {request.decisionNote && <p className="small muted mt-4">Réponse : {request.decisionNote}</p>}
                  </div>
                  {leaves.data?.canReview && request.status === 'en_attente' && <div className="row gap-6">
                    <Button size="sm" variant="primary" icon={CheckCircle2} loading={decideLeave.isPending}
                      onClick={() => decideLeave.mutate({ id: request.id, status: 'approuve' })}>Approuver</Button>
                    <Button size="sm" variant="secondary" icon={XCircle} loading={decideLeave.isPending}
                      onClick={() => decideLeave.mutate({ id: request.id, status: 'refuse' })}>Refuser</Button>
                  </div>}
                  {leaves.data?.canRequest && request.status === 'en_attente' && <Button size="sm" variant="ghost" icon={Trash2}
                    loading={cancelLeave.isPending} onClick={() => cancelLeave.mutate(request.id)}>Annuler</Button>}
                </article>
              ))}</div> : <EmptyState icon={Briefcase} title="Aucune demande enregistrée"
                description={leaves.data?.canReview ? 'Les demandes de congé ou d’absence du personnel apparaîtront ici.' : undefined} />}
          </Card>
        </div>
      )}

      {section === 'calendrier' && (
        <div className="grid grid-2 teacher-attendance-columns">
          {calendar.data?.canManage && <Card className="card-pad">
            <div className="section-head"><h2><Plus size={16} /> Ajouter une fermeture</h2></div>
            <p className="small muted mb-12">Jours fériés et vacances suspendent les absences automatiques des élèves sur la période.</p>
            <div className="form-grid">
              <Field label="Type"><Select value={eventKind} onChange={(event) => setEventKind(event.target.value as 'ferie' | 'vacances')}>
                <option value="ferie">Jour férié</option><option value="vacances">Vacances scolaires</option>
              </Select></Field>
              <Field label="Intitulé"><Input value={eventTitle} onChange={(event) => setEventTitle(event.target.value)} placeholder="Ex. Vacances de Noël" maxLength={120} /></Field>
              <Field label="Du"><Input type="date" value={eventStart} onChange={(event) => setEventStart(event.target.value)} /></Field>
              <Field label="Au"><Input type="date" value={eventEnd} onChange={(event) => setEventEnd(event.target.value)} /></Field>
              <Field label="Note (facultative)" className="span-2"><Textarea value={eventDescription} onChange={(event) => setEventDescription(event.target.value)} maxLength={500} placeholder="Information utile pour l’équipe" /></Field>
              <div className="span-2"><Button variant="primary" icon={CalendarDays} loading={saveEvent.isPending}
                disabled={!eventTitle.trim() || !eventStart || !eventEnd || eventStart > eventEnd} onClick={() => saveEvent.mutate()}>
                Enregistrer la fermeture
              </Button></div>
            </div>
          </Card>}
          <Card className="teacher-leave-list">
            <div className="card-head"><h3>Jours fériés & vacances à venir</h3></div>
            {calendar.isLoading ? <div className="card-pad"><div className="skeleton sk-line" /></div>
              : calendar.data?.items.length ? <div className="teacher-request-list">{calendar.data.items.map((event) => (
                <article className="teacher-request" key={event.id}>
                  <span className="teacher-calendar-icon"><CalendarDays size={17} /></span>
                  <div className="teacher-request-main"><strong>{event.title}</strong>
                    <div className="small muted mt-4">{event.kind === 'ferie' ? 'Jour férié' : 'Vacances'} · {dateLabel(event.startDate)}{event.startDate !== event.endDate ? ` – ${dateLabel(event.endDate)}` : ''}</div>
                    {event.description && <p className="small muted mt-4">{event.description}</p>}
                  </div>
                  {calendar.data?.canManage && <Button size="sm" variant="ghost" icon={Trash2} loading={deleteEvent.isPending}
                    aria-label={`Retirer ${event.title}`} onClick={() => {
                      if (window.confirm(`Retirer « ${event.title} » du calendrier ?`)) deleteEvent.mutate(event.id);
                    }}>Retirer</Button>}
                </article>
              ))}</div> : <EmptyState icon={CalendarDays} title="Aucune fermeture planifiée"
                description="La direction peut ajouter les jours fériés et les vacances de l’établissement." />}
          </Card>
        </div>
      )}
    </div>
  );
}
