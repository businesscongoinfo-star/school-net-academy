import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, patch, post, put } from '../../lib/api';
import { Button, Field, Input, Select } from '../../components/ui';
import { COUNTRIES } from '../../lib/countries';
import { PartnerKeysPanel } from './PartnerKeysPanel';
import { translate as translateStaticUI, useLanguage as useLanguageForStaticUI } from '../../lib/language';
import type { TenantSummary } from '../../lib/types';

type SessionStatus = 'inscriptions' | 'fermee' | 'publiee';
type Availability = 'active' | 'attente' | 'desactivee';

type Session = {
  id: string;
  countryCode: string;
  countryName: string;
  examName: string;
  examYear: number;
  passingAverage: number;
  status: SessionStatus;
  availability: Availability;
  publishedAt: string | null;
  publishAt: string | null;
  publishApplied: boolean;
  endAt: string | null;
  hasResults: boolean;
  candidateCount?: number;
  resultPdfCount?: number;
};

type SessionsResponse = { serverNow: string; sessions: Session[] };

// Écart entre l'horloge du serveur et celle du navigateur (ms), pour un compte à rebours juste.
let clockOffsetMs = 0;

// Heure de Brazzaville : UTC+1 toute l'année.
const BRAZZAVILLE_OFFSET_MS = 3600_000;
const toBrazzavilleInput = (ms: number) => new Date(ms + BRAZZAVILLE_OFFSET_MS).toISOString().slice(0, 16);
const fromBrazzavilleInput = (value: string) => Date.parse(`${value}:00Z`) - BRAZZAVILLE_OFFSET_MS;
const formatBrazzaville = (iso: string) => new Date(Date.parse(iso)).toLocaleString('fr-FR', {
  timeZone: 'Africa/Brazzaville', day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
});
const formatCountdown = (ms: number) => {
  const total = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${Math.floor(total / 3600)}:${pad(Math.floor((total % 3600) / 60))}:${pad(total % 60)}`;
};

type Candidate = {
  id: string;
  candidateCode: string;
  schoolId: string;
  schoolName: string | null;
  matricule: string;
  studentName: string;
  className: string | null;
  average: number | null;
  decision: 'admis' | 'ajourne' | null;
  mention: string | null;
};

type SchoolStudent = {
  id: string;
  matricule: string;
  name: string;
  className: string | null;
  candidateId: string | null;
  candidateCode: string | null;
};

type SchoolLevels = {
  school: { id: string; name: string; countryCode: string };
  session: Session | null;
  levels: { level: string; students: SchoolStudent[] }[];
};

type PoolOverview = {
  session: Session;
  suggestedLevel: string | null;
  levels: { level: string; count: number }[];
  schools: { id: string; name: string }[];
};

type PoolStudent = {
  id: string;
  matricule: string;
  name: string;
  className: string | null;
  schoolId: string;
  schoolName: string | null;
  candidateCode: string | null;
};

type LookupResult = {
  student: { id: string; matricule: string; name: string; status: string; schoolName: string; countryCode: string; className: string | null; level: string };
  candidateCode: string | null;
  countryMatches: boolean | null;
};

type ImportResult = { created: { matricule?: string; studentName: string; candidateCode: string }[]; skipped: { matricule?: string; studentId?: string; reason: string }[] };

/** Découpe une liste collée ou un fichier : retours à la ligne, virgules, points-virgules ou tabulations. */
function parseMatricules(text: string): string[] {
  const values = text.split(/[\n\r,;\t]+/).map((value) => value.trim()).filter(Boolean);
  return [...new Set(values.filter((value) => value.toLowerCase() !== 'matricule'))];
}

/**
 * Examens nationaux : sessions par pays, disponibilité sur la page publique,
 * choix d'un établissement puis de ses élèves par niveau, inscription (groupée
 * ou par matricule), saisie des moyennes (centre de correction) et publication.
 * Chaque rôle n'accède qu'aux actions qui lui sont confiées.
 */
/** Publication programmée : compte à rebours jusqu'à l'heure prévue, puis publication automatique. */
function PublicationSchedule({ session, busy, onSchedule, onCancel }: {
  session: Session; busy: boolean; onSchedule: (iso: string) => void; onCancel: () => void;
}) {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(language, text);
  const [value, setValue] = useState('');
  const [tick, setTick] = useState(() => Date.now());
  const pending = Boolean(session.publishAt) && !session.publishApplied && session.status !== 'publiee';

  useEffect(() => {
    if (!pending) return undefined;
    const id = window.setInterval(() => setTick(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [pending]);

  const remaining = session.publishAt ? Date.parse(session.publishAt) - (tick + clockOffsetMs) : 0;
  const minimum = Date.now() + 2 * 60_000;
  const chosen = value ? fromBrazzavilleInput(value) : null;
  const valid = chosen !== null && Number.isFinite(chosen) && chosen >= minimum && chosen <= Date.now() + 366 * 86_400_000;

  return (
    <div className="ne-schedule">
      <p className="ne-label">{__snaT('Publication programmée')}</p>
      {session.status === 'publiee' && (
        <p className="muted">{session.publishApplied && session.publishAt
          ? `${__snaT('Publiée automatiquement le')} ${formatBrazzaville(session.publishAt)}.`
          : __snaT('Les résultats sont publiés.')}</p>
      )}
      {pending && session.publishAt && (
        <div className="ne-countdown" role="timer">
          <span>{__snaT('Publication automatique dans')}</span>
          <strong className="ne-countdown-value">{remaining > 0 ? formatCountdown(remaining) : '0:00:00'}</strong>
          <span className="small muted">{__snaT('le')} {formatBrazzaville(session.publishAt)} ({__snaT('heure de Brazzaville')})</span>
          {!session.hasResults && <span className="small alert-warn">{__snaT('Aucune note saisie : la publication n’aura lieu qu’après la saisie des résultats.')}</span>}
          <Button size="sm" variant="danger" disabled={busy} onClick={onCancel}>{__snaT('Annuler la programmation')}</Button>
        </div>
      )}
      {!pending && session.status !== 'publiee' && (
        <div className="ne-schedule-form">
          <Field label={__snaT('Date et heure (heure de Brazzaville)')} htmlFor="ne-schedule-at">
            <Input id="ne-schedule-at" type="datetime-local" value={value} min={toBrazzavilleInput(minimum)} onChange={(event) => setValue(event.target.value)} />
          </Field>
          <Button variant="primary" size="sm" disabled={!valid || busy} onClick={() => chosen !== null && onSchedule(new Date(chosen).toISOString())}>{__snaT('Programmer la publication')}</Button>
          {!session.hasResults && <p className="small muted">{__snaT('Aucune note saisie : la publication aura lieu dès la saisie des résultats.')}</p>}
        </div>
      )}
    </div>
  );
}

/** Fin de consultation : à l'échéance, l'examen se désactive seul ; la désactivation manuelle reste possible. */
function EndSchedule({ session, busy, onSet, onClear }: {
  session: Session; busy: boolean; onSet: (iso: string) => void; onClear: () => void;
}) {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(language, text);
  const [value, setValue] = useState('');
  const minimum = Date.now() + 2 * 60_000;
  const chosen = value ? fromBrazzavilleInput(value) : null;
  const valid = chosen !== null && Number.isFinite(chosen) && chosen >= minimum && chosen <= Date.now() + 366 * 86_400_000
    && (!session.publishAt || session.publishApplied || chosen > Date.parse(session.publishAt));
  const ended = Boolean(session.endAt) && Date.parse(session.endAt as string) <= Date.now();

  return (
    <div className="ne-schedule">
      <p className="ne-label">{__snaT('Fin de consultation')}</p>
      {session.endAt && (
        <p className="muted">
          {ended
            ? `${__snaT('Fin atteinte le')} ${formatBrazzaville(session.endAt)} : l’examen est désactivé.`
            : `${__snaT('Consultable jusqu’au')} ${formatBrazzaville(session.endAt)} (${__snaT('heure de Brazzaville')}).`}
        </p>
      )}
      <div className="ne-schedule-form">
        <Field label={__snaT('Date et heure de fin (heure de Brazzaville)')} htmlFor="ne-end-at">
          <Input id="ne-end-at" type="datetime-local" value={value} min={toBrazzavilleInput(minimum)} onChange={(event) => setValue(event.target.value)} />
        </Field>
        <Button variant="primary" size="sm" disabled={!valid || busy} onClick={() => chosen !== null && onSet(new Date(chosen).toISOString())}>{__snaT('Programmer la fin')}</Button>
        {session.endAt && <Button size="sm" variant="secondary" disabled={busy} onClick={onClear}>{__snaT('Retirer la date de fin')}</Button>}
        {session.publishAt && !session.publishApplied && <p className="small muted">{__snaT('La fin doit être après la publication programmée.')}</p>}
      </div>
    </div>
  );
}

export function NationalExamsPanel({ canWrite, canGrade = canWrite, canManagePartners = false }: { canWrite: boolean; canGrade?: boolean; canManagePartners?: boolean }) {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(language, text);
  const queryClient = useQueryClient();
  const [selected, setSelected] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState({ countryCode: 'CG', examName: '', examYear: String(new Date().getFullYear() + 1), passingAverage: '10' });
  const [scores, setScores] = useState<Record<string, string>>({});
  const [matricule, setMatricule] = useState('');
  const [schoolId, setSchoolId] = useState('');
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [filter, setFilter] = useState('');
  const [poolLevel, setPoolLevel] = useState('');
  const [lookupInput, setLookupInput] = useState('');
  const [lookupTerm, setLookupTerm] = useState('');
  const [importText, setImportText] = useState('');
  const [importResult, setImportResult] = useState<ImportResult | null>(null);

  const sessions = useQuery({
    queryKey: ['national-exams', 'sessions'],
    queryFn: async () => {
      const data = await get<SessionsResponse>('/national-exams/sessions');
      clockOffsetMs = Date.parse(data.serverNow) - Date.now();
      return data;
    },
    // Rafraîchit l'état : une publication programmée apparaît sans recharger la page.
    refetchInterval: 15_000,
  });
  const candidates = useQuery({
    queryKey: ['national-exams', 'candidates', selected],
    queryFn: () => get<{ session: Session; candidates: Candidate[] }>(`/national-exams/sessions/${selected}/candidates`),
    enabled: Boolean(selected),
  });
  const tenants = useQuery({
    queryKey: ['national-exams', 'tenants'],
    queryFn: () => get<{ items: TenantSummary[] }>('/platform/tenants'),
    enabled: canWrite,
  });
  const levels = useQuery({
    queryKey: ['national-exams', 'levels', schoolId, selected],
    queryFn: () => get<SchoolLevels>(`/national-exams/schools/${encodeURIComponent(schoolId)}/levels?sessionId=${encodeURIComponent(selected)}`),
    enabled: canWrite && Boolean(schoolId) && Boolean(selected),
  });

  const poolOverview = useQuery({
    queryKey: ['national-exams', 'pool', selected],
    queryFn: () => get<PoolOverview>(`/national-exams/sessions/${selected}/pool`),
    enabled: canWrite && Boolean(selected),
  });
  const activeLevel = poolLevel || poolOverview.data?.suggestedLevel || poolOverview.data?.levels[0]?.level || '';
  const poolStudents = useQuery({
    queryKey: ['national-exams', 'pool-students', selected, activeLevel],
    queryFn: () => get<PoolOverview & { students: PoolStudent[] }>(`/national-exams/sessions/${selected}/pool?level=${encodeURIComponent(activeLevel)}`),
    enabled: canWrite && Boolean(selected) && Boolean(activeLevel),
  });
  const lookup = useQuery({
    queryKey: ['national-exams', 'lookup', selected, lookupTerm],
    queryFn: () => get<LookupResult>(`/national-exams/students/lookup?matricule=${encodeURIComponent(lookupTerm)}&sessionId=${encodeURIComponent(selected)}`),
    enabled: canWrite && Boolean(selected) && lookupTerm.length >= 2,
    retry: false,
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['national-exams'] });
  const act = useMutation({
    mutationFn: async (work: () => Promise<unknown>) => {
      setError('');
      setNotice('');
      await work();
    },
    onSuccess: () => refresh(),
    onError: (failure) => setError(failure instanceof ApiError ? failure.message : __snaT('Action impossible. Réessayez.')),
  });

  const session = sessions.data?.sessions.find((item) => item.id === selected) ?? null;
  const rows = candidates.data?.candidates ?? [];
  const locked = session?.status === 'publiee';
  const graded = rows.filter((row) => row.average !== null).length;
  const visibleRows = useMemo(() => {
    const term = filter.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) => [row.candidateCode, row.studentName, row.matricule, row.className ?? '', row.schoolName ?? '']
      .some((value) => value.toLowerCase().includes(term)));
  }, [rows, filter]);

  const selectedIds = Object.entries(checked).filter(([, value]) => value).map(([key]) => key);
  const levelGroups = levels.data?.levels ?? [];
  const studentsCount = levelGroups.reduce((total, group) => total + group.students.length, 0);

  const statusLabel: Record<SessionStatus, string> = {
    inscriptions: __snaT('Inscriptions ouvertes'),
    fermee: __snaT('Inscriptions fermées'),
    publiee: __snaT('Résultats publiés'),
  };
  const availabilityLabel: Record<Availability, string> = {
    active: __snaT('Active'),
    attente: __snaT('En attente'),
    desactivee: __snaT('Désactivée'),
  };

  const createSession = () => act.mutate(async () => {
    await post('/national-exams/sessions', {
      countryCode: draft.countryCode,
      examName: draft.examName,
      examYear: Number(draft.examYear),
      passingAverage: Number(draft.passingAverage),
    });
    setDraft((current) => ({ ...current, examName: '' }));
    setNotice(__snaT('Session créée. Elle reste en attente tant que vous ne l’activez pas.'));
  });

  const setStatus = (id: string, status: SessionStatus) => act.mutate(async () => {
    await patch(`/national-exams/sessions/${id}/status`, { status });
  });

  const setAvailability = (id: string, availability: Availability) => act.mutate(async () => {
    await patch(`/national-exams/sessions/${id}/availability`, { availability });
    setNotice(__snaT('Disponibilité mise à jour sur la page publique.'));
  });

  const scheduleOf = (id: string, publishAt: string | null) => act.mutate(async () => {
    await patch(`/national-exams/sessions/${id}/schedule`, { publishAt });
    setNotice(publishAt
      ? __snaT('Publication programmée. Les résultats deviendront visibles à l’heure prévue.')
      : __snaT('Programmation annulée.'));
  });

    const endOf = (id: string, endAt: string | null) => act.mutate(async () => {
    await patch(`/national-exams/sessions/${id}/end`, { endAt });
    setNotice(endAt
      ? __snaT('Fin de consultation programmée. L’examen se désactivera automatiquement à cette heure.')
      : __snaT('Date de fin retirée.'));
  });

  const toggleStudent = (studentId: string) => {
    setChecked((current) => ({ ...current, [studentId]: !current[studentId] }));
  };

  const toggleLevel = (students: SchoolStudent[], value: boolean) => {
    setChecked((current) => {
      const next = { ...current };
      for (const student of students) {
        if (!student.candidateCode) next[student.id] = value;
      }
      return next;
    });
  };

  const registerSelected = () => act.mutate(async () => {
    if (!selected || !schoolId || !selectedIds.length) return;
    const result = await post<{ created: unknown[]; skipped: unknown[] }>(
      `/national-exams/sessions/${selected}/candidates/bulk`,
      { schoolId, studentIds: selectedIds },
    );
    setChecked({});
    setNotice(__snaT('{count} élève(s) inscrit(s). {skipped} ignoré(s), déjà inscrit(s) ou hors établissement.')
      .replace('{count}', String(result.created.length))
      .replace('{skipped}', String(result.skipped.length)));
  });

  const addCandidate = () => act.mutate(async () => {
    if (!selected) return;
    await post(`/national-exams/sessions/${selected}/candidates`, { matricule: matricule.trim(), schoolId });
    setMatricule('');
    setNotice(__snaT('Candidat inscrit. Son code candidat est attribué.'));
  });

  const registerIds = (ids: string[]) => act.mutate(async () => {
    if (!selected || !ids.length) return;
    const result = await post<{ created: unknown[]; skipped: unknown[] }>(
      `/national-exams/sessions/${selected}/candidates/bulk`,
      { studentIds: ids },
    );
    setChecked((current) => {
      const next = { ...current };
      for (const id of ids) delete next[id];
      return next;
    });
    setNotice(__snaT('{count} élève(s) inscrit(s). {skipped} ignoré(s), déjà inscrit(s) ou hors établissement.')
      .replace('{count}', String(result.created.length))
      .replace('{skipped}', String(result.skipped.length)));
  });

  const importList = () => act.mutate(async () => {
    if (!selected) return;
    const matricules = parseMatricules(importText);
    const result = await post<ImportResult>(`/national-exams/sessions/${selected}/candidates/import`, { matricules });
    setImportResult(result);
    setImportText('');
    setNotice(__snaT('{count} élève(s) inscrit(s). {skipped} signalé(s).')
      .replace('{count}', String(result.created.length))
      .replace('{skipped}', String(result.skipped.length)));
  });

  const readImportFile = async (file: File | undefined) => {
    if (!file) return;
    setImportText(await file.text());
  };

  const searchMatricule = (event: FormEvent) => {
    event.preventDefault();
    setLookupTerm(lookupInput.trim());
  };

  const removeCandidate = (candidateId: string) => act.mutate(async () => {
    await del(`/national-exams/sessions/${selected}/candidates/${candidateId}`);
  });

  const saveResults = () => act.mutate(async () => {
    const results = rows
      .filter((row) => (scores[row.id] ?? '') !== '')
      .map((row) => ({ candidateCode: row.candidateCode, average: Number(scores[row.id]) }));
    if (!results.length) throw new ApiError(__snaT('Saisissez au moins une moyenne.'), 400);
    await put(`/national-exams/sessions/${selected}/results`, { results });
    setScores({});
    setNotice(__snaT('Moyennes enregistrées.'));
  });

  return (
    <section className="card ne-panel" aria-labelledby="national-exams-title">
      <header className="ne-head">
        <h2 id="national-exams-title">{__snaT('Examens nationaux')}</h2>
        <p className="muted">{__snaT('Ouvrez une session par pays et par examen, activez-la sur la page publique, inscrivez les candidats par matricule, saisissez les moyennes puis publiez. Tant que la publication n’est pas faite, les résultats restent indisponibles pour le public.')}</p>
      </header>

      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {notice && <div className="alert alert-success" role="status">{notice}</div>}

      {canWrite && (
        <div className="ne-block">
          <h3>{__snaT('Nouvelle session')}</h3>
          <div className="grid-form">
            <Field label={__snaT('Pays')} htmlFor="ne-country">
              <Select id="ne-country" value={draft.countryCode} onChange={(event) => setDraft({ ...draft, countryCode: event.target.value })}>
                {COUNTRIES.map((country) => <option key={country.code} value={country.code}>{country.name}</option>)}
              </Select>
            </Field>
            <Field label={__snaT('Examen')} htmlFor="ne-exam">
              <Input id="ne-exam" value={draft.examName} placeholder={__snaT('Ex. Baccalauréat, BEPC, CEP')} onChange={(event) => setDraft({ ...draft, examName: event.target.value })} />
            </Field>
            <Field label={__snaT('Année')} htmlFor="ne-year">
              <Input id="ne-year" type="number" min={2000} max={2100} value={draft.examYear} onChange={(event) => setDraft({ ...draft, examYear: event.target.value })} />
            </Field>
            <Field label={__snaT('Moyenne de réussite')} htmlFor="ne-pass">
              <Input id="ne-pass" type="number" min={0} max={20} step={0.5} value={draft.passingAverage} onChange={(event) => setDraft({ ...draft, passingAverage: event.target.value })} />
            </Field>
          </div>
          <div>
            <Button variant="primary" loading={act.isPending} disabled={!draft.examName.trim()} onClick={createSession}>{__snaT('Créer la session')}</Button>
          </div>
        </div>
      )}

      <div className="ne-block">
        <h3>{__snaT('Sessions')}</h3>
        <div className="table-wrap">
          <table className="table ne-table">
            <thead>
              <tr>
                <th>{__snaT('Examen')}</th>
                <th>{__snaT('Disponibilité')}</th>
                <th>{__snaT('Publication')}</th>
                <th>{__snaT('Candidats')}</th>
                <th>{__snaT('Actions')}</th>
              </tr>
            </thead>
            <tbody>
              {(sessions.data?.sessions ?? []).map((item) => (
                <tr key={item.id} className={item.id === selected ? 'is-selected' : undefined} onClick={() => { setSelected(item.id); setScores({}); setChecked({}); setFilter(''); }}>
                  <td data-label={__snaT('Examen')}>
                    <div className="ne-exam-name">{item.examName} {item.examYear}</div>
                    <div className="small muted">{item.countryName} · {statusLabel[item.status]}</div>
                  </td>
                  <td data-label={__snaT('Disponibilité')}>
                    <span className={`badge badge-${item.availability === 'active' ? 'success' : item.availability === 'attente' ? 'warning' : 'neutral'}`}>{availabilityLabel[item.availability] ?? item.availability}</span>
                  </td>
                  <td data-label={__snaT('Publication')}>
                    {item.status === 'publiee' ? (
                      <span className="badge badge-success">{__snaT('Publiée')}</span>
                    ) : item.publishAt && !item.publishApplied ? (
                      <span className="badge badge-warning">{__snaT('Programmée')}</span>
                    ) : (
                      <span className="muted small">{__snaT('Non programmée')}</span>
                    )}
                    {item.publishAt && (
                      <div className="small muted">{item.publishApplied ? __snaT('Publiée automatiquement le') : __snaT('Programmée le')} {formatBrazzaville(item.publishAt)}</div>
                    )}
                  </td>
                  <td data-label={__snaT('Candidats')} className="ne-count">
                    {item.candidateCount ?? 0}
                    {(item.resultPdfCount ?? 0) > 0 && <div className="small muted">{__snaT('Relevés PDF')} : {item.resultPdfCount}</div>}
                  </td>
                  <td data-label={__snaT('Actions')} className="ne-actions" onClick={(event) => event.stopPropagation()}>
                    {canWrite && item.status === 'inscriptions' && (
                      <Button size="sm" onClick={() => setStatus(item.id, 'fermee')}>{__snaT('Fermer les inscriptions')}</Button>
                    )}
                    {canWrite && item.status === 'fermee' && (
                      <Button size="sm" onClick={() => setStatus(item.id, 'inscriptions')}>{__snaT('Rouvrir les inscriptions')}</Button>
                    )}
                    {canWrite && item.status !== 'publiee' && (
                      <Button size="sm" variant="primary" onClick={() => setStatus(item.id, 'publiee')}>{__snaT('Publier les résultats')}</Button>
                    )}
                    {canWrite && item.status === 'publiee' && (
                      <Button size="sm" variant="danger" onClick={() => setStatus(item.id, 'fermee')}>{__snaT('Retirer la publication')}</Button>
                    )}
                  </td>
                </tr>
              ))}
              {!sessions.data?.sessions.length && !sessions.isLoading && (
                <tr><td colSpan={5} className="muted">{__snaT('Aucune session pour le moment.')}</td></tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {session && (
        <>
          <div className="ne-block">
            <h3>{session.examName} {session.examYear} · {session.countryName}</h3>

            {canWrite && (
              <PublicationSchedule
                session={session}
                busy={act.isPending}
                onSchedule={(iso) => scheduleOf(session.id, iso)}
                onCancel={() => scheduleOf(session.id, null)}
              />
            )}

            {canWrite && (
              <EndSchedule
                session={session}
                busy={act.isPending}
                onSet={(iso) => endOf(session.id, iso)}
                onClear={() => endOf(session.id, null)}
              />
            )}

            {canWrite && (
              <div className="ne-availability">
                <p className="ne-label">{__snaT('Disponibilité sur la page publique')}</p>
                <div className="ne-buttons" role="group" aria-label={__snaT('Disponibilité sur la page publique')}>
                  <Button size="sm" variant={session.availability === 'active' ? 'primary' : 'secondary'} disabled={act.isPending} onClick={() => setAvailability(session.id, 'active')}>{__snaT('Activer')}</Button>
                  <Button size="sm" variant={session.availability === 'attente' ? 'primary' : 'secondary'} disabled={act.isPending} onClick={() => setAvailability(session.id, 'attente')}>{__snaT('Mettre en attente')}</Button>
                  <Button size="sm" variant={session.availability === 'desactivee' ? 'danger' : 'secondary'} disabled={act.isPending} onClick={() => setAvailability(session.id, 'desactivee')}>{__snaT('Désactiver')}</Button>
                </div>
                <p className="small muted">
                  {session.availability === 'active' && __snaT('Active : l’examen est visible et les résultats se consultent dès leur publication.')}
                  {session.availability === 'attente' && __snaT('En attente : l’examen est annoncé, mais aucun résultat ne peut être consulté.')}
                  {session.availability === 'desactivee' && __snaT('Désactivée : l’examen n’apparaît pas sur la page publique.')}
                </p>
              </div>
            )}
          </div>

          {canWrite && (
            <div className="ne-block">
              <h3>{__snaT('Niveaux du pays')}</h3>
              <p className="small muted">
                {__snaT('Tous les élèves actifs des établissements du pays de l’examen, par niveau. Le niveau recommandé suit l’examen (BEPC, Bac, CEPE).')}
              </p>
              {poolOverview.isLoading && <p className="muted">{__snaT('Chargement des niveaux…')}</p>}
              {poolOverview.data && (
                <>
                  <div className="ne-chips" role="group" aria-label={__snaT('Niveaux du pays')}>
                    {poolOverview.data.levels.map((entry) => (
                      <button
                        key={entry.level}
                        type="button"
                        className={`ne-chip${entry.level === activeLevel ? ' is-active' : ''}`}
                        aria-pressed={entry.level === activeLevel}
                        onClick={() => { setPoolLevel(entry.level); setChecked({}); }}
                      >
                        {entry.level} <span className="ne-chip-count">{entry.count}</span>
                        {entry.level === poolOverview.data?.suggestedLevel && <span className="ne-chip-tag">{__snaT('recommandé')}</span>}
                      </button>
                    ))}
                    {!poolOverview.data.levels.length && <p className="muted">{__snaT('Aucun élève actif dans les établissements de ce pays.')}</p>}
                  </div>

                  {activeLevel && poolStudents.data && (
                    <>
                      <p className="small muted">
                        {activeLevel} · {poolStudents.data.students.length} {__snaT('élève(s) actif(s)')} · {poolStudents.data.schools.length} {__snaT('établissement(s)')}
                      </p>
                      <div className="ne-toolbar">
                        <Button
                          size="sm"
                          disabled={act.isPending || session.status !== 'inscriptions'}
                          onClick={() => {
                            const eligible = poolStudents.data!.students.filter((student) => !student.candidateCode);
                            const allChecked = eligible.length > 0 && eligible.every((student) => checked[student.id]);
                            setChecked((current) => {
                              const next = { ...current };
                              for (const student of eligible) next[student.id] = !allChecked;
                              return next;
                            });
                          }}
                        >
                          {__snaT('Tout sélectionner')}
                        </Button>
                        <Button size="sm" disabled={act.isPending} onClick={() => setChecked({})}>{__snaT('Tout désélectionner')}</Button>
                      </div>
                      <ul className="ne-students ne-pool-list">
                        {poolStudents.data.students.map((student) => {
                          const registered = Boolean(student.candidateCode);
                          return (
                            <li key={student.id}>
                              <label className={`ne-student${registered ? ' is-registered' : ''}`}>
                                <input
                                  type="checkbox"
                                  disabled={registered || act.isPending || session.status !== 'inscriptions'}
                                  checked={registered || Boolean(checked[student.id])}
                                  onChange={() => toggleStudent(student.id)}
                                />
                                <span className="ne-student-name">
                                  {student.name}
                                  <span className="muted small">{student.matricule}{student.className ? ` · ${student.className}` : ''} · {student.schoolName ?? '—'}</span>
                                </span>
                                {registered && <code className="ne-code">{student.candidateCode}</code>}
                              </label>
                            </li>
                          );
                        })}
                        {!poolStudents.data.students.length && <li className="muted ne-empty">{__snaT('Aucun élève de ce niveau.')}</li>}
                      </ul>
                      {poolStudents.data.students.length > 0 && session.status === 'inscriptions' && (
                        <div className="ne-register-bar">
                          <span className="muted">{selectedIds.length} {__snaT('élève(s) sélectionné(s)')}</span>
                          <Button variant="primary" loading={act.isPending} disabled={!selectedIds.length} onClick={() => registerIds(selectedIds)}>
                            {__snaT('Inscrire la sélection')}
                          </Button>
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {canWrite && (
            <div className="ne-block">
              <h3>{__snaT('Rechercher un élève par matricule')}</h3>
              <form className="grid-form" onSubmit={searchMatricule} role="search">
                <Field label={__snaT('Matricule de l’élève')} htmlFor="ne-lookup">
                  <Input id="ne-lookup" value={lookupInput} onChange={(event) => setLookupInput(event.target.value)} placeholder="SNA-2026-001" />
                </Field>
                <Button type="submit" disabled={lookupInput.trim().length < 2 || lookup.isFetching}>{__snaT('Rechercher')}</Button>
              </form>
              {lookup.isError && <p className="alert alert-error" role="alert">{lookup.error instanceof ApiError ? lookup.error.message : __snaT('Recherche impossible.')}</p>}
              {lookup.data && (
                <div className="ne-card">
                  <div className="ne-card-head">
                    <strong>{lookup.data.student.name}</strong>
                    <code>{lookup.data.student.matricule}</code>
                  </div>
                  <p className="small muted">
                    {lookup.data.student.schoolName} · {lookup.data.student.className ?? '—'} · {lookup.data.student.level} · {lookup.data.student.status}
                  </p>
                  {lookup.data.countryMatches === false && (
                    <p className="alert alert-error" role="alert">{__snaT('Cet élève n’est pas dans le pays de l’examen.')}</p>
                  )}
                  {lookup.data.candidateCode ? (
                    <span className="badge badge-success">{__snaT('Déjà inscrit')} · <code>{lookup.data.candidateCode}</code></span>
                  ) : (
                    <Button
                      variant="primary"
                      loading={act.isPending}
                      disabled={session.status !== 'inscriptions' || lookup.data.student.status !== 'actif' || lookup.data.countryMatches === false}
                      onClick={() => registerIds([lookup.data!.student.id])}
                    >
                      {__snaT('Inscrire cet élève')}
                    </Button>
                  )}
                </div>
              )}
            </div>
          )}

          {canWrite && (
            <div className="ne-block">
              <h3>{__snaT('Importer une liste de matricules')}</h3>
              <p className="small muted">
                {__snaT('Collez les matricules (un par ligne ou séparés par des virgules) ou importez un fichier CSV ou TXT. Les élèves reconnus sont inscrits ; les autres sont signalés.')}
              </p>
              <textarea
                className="input ne-textarea"
                rows={5}
                aria-label={__snaT('Liste de matricules')}
                value={importText}
                disabled={session.status !== 'inscriptions'}
                onChange={(event) => setImportText(event.target.value)}
              />
              <div className="ne-toolbar">
                <label className="btn btn-secondary ne-file">
                  {__snaT('Choisir un fichier')}
                  <input type="file" accept=".csv,.txt,text/csv,text/plain" hidden disabled={session.status !== 'inscriptions'} onChange={(event) => readImportFile(event.target.files?.[0])} />
                </label>
                <Button
                  variant="primary"
                  loading={act.isPending}
                  disabled={session.status !== 'inscriptions' || parseMatricules(importText).length === 0}
                  onClick={importList}
                >
                  {__snaT('Importer la liste')} ({parseMatricules(importText).length})
                </Button>
              </div>
              {importResult && (
                <div className="ne-card">
                  <p className="small">
                    <strong>{importResult.created.length}</strong> {__snaT('élève(s) inscrit(s).')} <strong>{importResult.skipped.length}</strong> {__snaT('signalé(s).')}
                  </p>
                  {importResult.skipped.length > 0 && (
                    <div className="table-wrap">
                      <table className="table ne-table">
                        <thead><tr><th>{__snaT('Matricule')}</th><th>{__snaT('Motif')}</th></tr></thead>
                        <tbody>
                          {importResult.skipped.map((entry, index) => (
                            <tr key={`${entry.matricule ?? entry.studentId}-${index}`}>
                              <td data-label={__snaT('Matricule')}>{entry.matricule ?? entry.studentId}</td>
                              <td data-label={__snaT('Motif')}>{entry.reason}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {canWrite && (
            <div className="ne-block">
              <h3>{__snaT('Inscrire des élèves')}</h3>
              {session.status !== 'inscriptions' ? (
                <p className="muted">{__snaT('Les inscriptions de cette session sont fermées. Rouvrez-les pour inscrire des élèves.')}</p>
              ) : (
                <>
                  <p className="small muted">{__snaT('Choisissez un établissement : ses niveaux et ses élèves actifs s’affichent. Cochez les élèves qui passent cet examen, puis inscrivez la sélection.')}</p>
                  <div className="grid-form">
                    <Field label={__snaT('Établissement')} htmlFor="ne-school">
                      <Select id="ne-school" value={schoolId} onChange={(event) => { setSchoolId(event.target.value); setChecked({}); }}>
                        <option value="">{__snaT('Choisir un établissement')}</option>
                        {(tenants.data?.items ?? []).map((tenant) => <option key={tenant.id} value={tenant.id}>{tenant.name}</option>)}
                      </Select>
                    </Field>
                  </div>

                  {schoolId && levels.isLoading && <p className="muted">{__snaT('Chargement des niveaux…')}</p>}
                  {schoolId && levels.isError && <div className="alert alert-error" role="alert">{__snaT('Niveaux indisponibles pour cet établissement.')}</div>}

                  {schoolId && levels.data && (
                    <div className="ne-levels">
                      <p className="small muted">
                        {levels.data.school.name} · {studentsCount} {__snaT('élève(s) actif(s)')} · {levelGroups.length} {__snaT('niveau(x)')}
                      </p>
                      {!levelGroups.length && <p className="muted">{__snaT('Aucun élève actif dans cet établissement.')}</p>}
                      {levelGroups.map((group) => {
                        const eligible = group.students.filter((student) => !student.candidateCode);
                        const registeredCount = group.students.length - eligible.length;
                        const allChecked = eligible.length > 0 && eligible.every((student) => checked[student.id]);
                        return (
                          <details key={group.level} className="ne-level" open>
                            <summary>
                              <span className="ne-level-name">{group.level}</span>
                              <span className="badge badge-neutral">{group.students.length} {__snaT('élève(s)')}</span>
                              {registeredCount > 0 && <span className="badge badge-success">{registeredCount} {__snaT('inscrit(s)')}</span>}
                            </summary>
                            <div className="ne-level-actions">
                              <Button size="sm" disabled={!eligible.length || act.isPending} onClick={() => toggleLevel(group.students, !allChecked)}>
                                {allChecked ? __snaT('Tout désélectionner') : __snaT('Tout sélectionner')}
                              </Button>
                            </div>
                            <ul className="ne-students">
                              {group.students.map((student) => {
                                const registered = Boolean(student.candidateCode);
                                return (
                                  <li key={student.id}>
                                    <label className={`ne-student${registered ? ' is-registered' : ''}`}>
                                      <input
                                        type="checkbox"
                                        disabled={registered || act.isPending}
                                        checked={registered || Boolean(checked[student.id])}
                                        onChange={() => toggleStudent(student.id)}
                                      />
                                      <span className="ne-student-name">
                                        {student.name}
                                        <span className="muted small">{student.matricule}{student.className ? ` · ${student.className}` : ''}</span>
                                      </span>
                                      {registered && <code className="ne-code">{student.candidateCode}</code>}
                                    </label>
                                  </li>
                                );
                              })}
                            </ul>
                          </details>
                        );
                      })}

                      {levelGroups.length > 0 && (
                        <div className="ne-register-bar">
                          <span className="muted">{selectedIds.length} {__snaT('élève(s) sélectionné(s)')}</span>
                          <Button variant="primary" loading={act.isPending} disabled={!selectedIds.length} onClick={registerSelected}>
                            {__snaT('Inscrire la sélection')}
                          </Button>
                        </div>
                      )}
                    </div>
                  )}

                  <details className="ne-matricule">
                    <summary>{__snaT('Inscrire un élève par matricule')}</summary>
                    <div className="grid-form">
                      <Field label={__snaT('Matricule de l’élève')} htmlFor="ne-matricule">
                        <Input id="ne-matricule" value={matricule} onChange={(event) => setMatricule(event.target.value)} />
                      </Field>
                      <Button loading={act.isPending} disabled={!schoolId || !matricule.trim()} onClick={addCandidate}>{__snaT('Inscrire le candidat')}</Button>
                    </div>
                  </details>
                </>
              )}
            </div>
          )}

          <div className="ne-block">
            <h3>{__snaT('Candidats et résultats')}</h3>
            <div className="ne-toolbar">
              <Input aria-label={__snaT('Rechercher un candidat')} placeholder={__snaT('Rechercher un candidat')} value={filter} onChange={(event) => setFilter(event.target.value)} />
              <span className="muted small">{graded} / {rows.length} {__snaT('moyennes saisies')}</span>
            </div>

            <div className="table-wrap">
              <table className="table ne-table">
                <thead>
                  <tr>
                    <th>{__snaT('Code candidat')}</th>
                    <th>{__snaT('Élève')}</th>
                    <th>{__snaT('Établissement')}</th>
                    <th>{__snaT('Moyenne sur 20')}</th>
                    <th>{__snaT('Décision')}</th>
                    <th>{__snaT('Actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => (
                    <tr key={row.id}>
                      <td data-label={__snaT('Code candidat')}><code>{row.candidateCode}</code></td>
                      <td data-label={__snaT('Élève')}>{row.studentName}<div className="muted small">{row.matricule}{row.className ? ` · ${row.className}` : ''}</div></td>
                      <td data-label={__snaT('Établissement')}>{row.schoolName ?? '—'}</td>
                      <td data-label={__snaT('Moyenne sur 20')}>
                        <Input
                          type="number" min={0} max={20} step={0.01} disabled={!canGrade || locked}
                          aria-label={__snaT('Moyenne de l’élève')}
                          value={scores[row.id] ?? (row.average !== null ? String(row.average) : '')}
                          onChange={(event) => setScores({ ...scores, [row.id]: event.target.value })}
                        />
                      </td>
                      <td data-label={__snaT('Décision')}>{row.decision === 'admis' ? __snaT('Admis') : row.decision === 'ajourne' ? __snaT('Ajourné') : '—'}</td>
                      <td data-label={__snaT('Actions')} className="ne-actions">
                        {canWrite && session.status === 'inscriptions' && (
                          <Button size="sm" variant="danger" onClick={() => removeCandidate(row.id)}>{__snaT('Retirer')}</Button>
                        )}
                      </td>
                    </tr>
                  ))}
                  {!visibleRows.length && (
                    <tr><td colSpan={6} className="muted">{rows.length ? __snaT('Aucun candidat ne correspond à la recherche.') : __snaT('Aucun candidat inscrit pour le moment.')}</td></tr>
                  )}
                </tbody>
              </table>
            </div>

            {canGrade && !locked && rows.length > 0 && (
              <div>
                <Button variant="primary" loading={act.isPending} onClick={saveResults}>{__snaT('Enregistrer les moyennes')}</Button>
              </div>
            )}
            {locked && <p className="muted">{__snaT('Les résultats sont publiés. Retirez la publication pour les modifier.')}</p>}
          </div>
        </>
      )}

      {canManagePartners && <PartnerKeysPanel />}
    </section>
  );
}
