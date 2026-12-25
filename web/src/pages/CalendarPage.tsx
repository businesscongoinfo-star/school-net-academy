import { useState } from 'react';
import type { FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Trash2 } from 'lucide-react';
import { ApiError, del, get, post, put } from '../lib/api';
import { Button, Card, PageHeader } from '../components/ui';

type Term = { index: number; of: number; start: string; end: string; year: string };
type Holiday = { id: string; date: string; label: string; source: 'manual' | 'csv' | 'api'; scopeKey: string; editable: boolean };
type Settings = { kind: 'scolaire' | 'academique'; startMonth: number; startDay: number; periods: number; source: 'etablissement' | 'pays' | 'defaut' };
type Current = { today: string; calendar: Settings; year: string; term: Term; holidays: Holiday[]; countryCode: string; canEdit: boolean };

const SOURCE_LABEL: Record<Holiday['source'], string> = { manual: 'Saisi par l’établissement', csv: 'Fichier importé', api: 'Calendrier public du pays' };
const CALENDAR_SOURCE: Record<Settings['source'], string> = {
  etablissement: 'Calendrier réglé par l’établissement',
  pays: 'Calendrier du pays',
  defaut: 'Calendrier par défaut (à confirmer par l’établissement)',
};

function fullDate(iso: string) {
  return new Date(`${iso}T12:00:00Z`).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

function errorText(error: unknown) {
  return error instanceof ApiError ? error.message : 'Une erreur est survenue. Réessayez.';
}

export function CalendarPage() {
  const queryClient = useQueryClient();
  const current = useQuery<Current>({ queryKey: ['calendar', 'current'], queryFn: () => get<Current>('/calendar/current'), retry: false });
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [holidayDate, setHolidayDate] = useState('');
  const [holidayLabel, setHolidayLabel] = useState('');
  const [csv, setCsv] = useState('');
  const [syncYear, setSyncYear] = useState(String(new Date().getUTCFullYear()));

  const data = current.data;
  const form = settings ?? data?.calendar ?? null;

  async function run(action: () => Promise<unknown>, success: string) {
    setBusy(true); setError(''); setMessage('');
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: ['calendar'] });
      if (success) setMessage(success);
    } catch (err) {
      setError(errorText(err));
    } finally { setBusy(false); }
  }

  function saveSettings(event: FormEvent) {
    event.preventDefault();
    if (!form) return;
    void run(() => put('/calendar/settings', {
      kind: form.kind, startMonth: Number(form.startMonth), startDay: Number(form.startDay), periods: Number(form.periods),
    }), 'Calendrier enregistré. Les trimestres sont recalculés.').then(() => setSettings(null));
  }

  function addHoliday(event: FormEvent) {
    event.preventDefault();
    void run(() => post('/calendar/holidays', { date: holidayDate, label: holidayLabel.trim() }), 'Jour férié ajouté.')
      .then(() => { setHolidayDate(''); setHolidayLabel(''); });
  }

  function importCsv(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const result = await post<{ added: number; skipped: number; errorLines: number[] }>('/calendar/holidays/csv', { csv });
      setMessage(`${result.added} jour(s) ajouté(s), ${result.skipped} déjà présent(s)${result.errorLines.length ? `, lignes ignorées : ${result.errorLines.join(', ')}` : ''}.`);
      setCsv('');
    }, '');
  }

  function syncPublic(event: FormEvent) {
    event.preventDefault();
    void run(async () => {
      const result = await post<{ added: number; total: number }>('/calendar/holidays/sync', { year: Number(syncYear) });
      setMessage(`Calendrier public ${syncYear} : ${result.added} nouveau(x) jour(s) sur ${result.total}.`);
    }, '');
  }

  if (current.isLoading) return <div className="learning-page"><PageHeader title="Calendrier" /><p>Chargement…</p></div>;
  if (current.isError || !data) return <div className="learning-page"><PageHeader title="Calendrier" /><p role="alert">{errorText(current.error)}</p></div>;

  const upcoming = data.holidays.filter((holiday) => holiday.date >= data.today);

  return (
    <div className="learning-page">
      <PageHeader title="Calendrier" subtitle="Année scolaire ou académique, trimestres et jours fériés de l’établissement." />

      <Card className="card-pad">
        <div className="calendar-summary">
          <span className="calendar-summary-icon"><CalendarDays size={22} aria-hidden="true" /></span>
          <div>
            <strong>{data.year} · {data.term.index === 1 ? 'Trimestre' : 'Période'} {data.term.index} sur {data.term.of}</strong>
            <p className="calendar-muted">
              Du {fullDate(data.term.start)} au {fullDate(data.term.end)}. {CALENDAR_SOURCE[data.calendar.source]}.
            </p>
          </div>
        </div>
      </Card>

      <Card className="card-pad">
        <h3 className="calendar-title">Prochains jours fériés</h3>
        {upcoming.length === 0 ? <p className="calendar-muted">Aucun jour férié enregistré pour les 12 prochains mois.</p> : (
          <ul className="calendar-holidays">
            {upcoming.slice(0, 20).map((holiday) => (
              <li key={holiday.id} className="calendar-holiday">
                <div className="calendar-holiday-main">
                  <span className="calendar-holiday-date">{fullDate(holiday.date)}</span>
                  <span className="calendar-holiday-label">{holiday.label}</span>
                  <small className="calendar-muted">{SOURCE_LABEL[holiday.source]}</small>
                </div>
                {data.canEdit && holiday.editable && (
                  <button className="calendar-icon-button" type="button" aria-label={`Supprimer ${holiday.label}`} disabled={busy}
                    onClick={() => void run(() => del(`/calendar/holidays/${encodeURIComponent(holiday.id)}`), 'Jour férié supprimé.')}>
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {data.canEdit && form && (
        <Card className="card-pad">
          <form className="calendar-form" onSubmit={saveSettings}>
            <h3 className="calendar-title">Réglages de l’année</h3>
            <label>Type d’année
              <select value={form.kind} onChange={(event) => setSettings({ ...form, kind: event.target.value as Settings['kind'] })}>
                <option value="scolaire">Année scolaire (2026-2027)</option>
                <option value="academique">Année académique (2026/2027)</option>
              </select>
            </label>
            <label>Mois de rentrée
              <input type="number" min={1} max={12} value={form.startMonth} onChange={(event) => setSettings({ ...form, startMonth: Number(event.target.value) })} />
            </label>
            <label>Jour de rentrée
              <input type="number" min={1} max={31} value={form.startDay} onChange={(event) => setSettings({ ...form, startDay: Number(event.target.value) })} />
            </label>
            <label>Découpage
              <select value={form.periods} onChange={(event) => setSettings({ ...form, periods: Number(event.target.value) })}>
                <option value={2}>2 semestres</option>
                <option value={3}>3 trimestres</option>
                <option value={4}>4 périodes</option>
              </select>
            </label>
            <div className="calendar-actions">
              <Button variant="primary" type="submit" disabled={busy}>Enregistrer</Button>
              {data.calendar.source === 'etablissement' && (
                <Button variant="ghost" type="button" disabled={busy} onClick={() => { setSettings(null); void run(() => del('/calendar/settings'), 'Retour au calendrier du pays.'); }}>
                  Utiliser le calendrier du pays
                </Button>
              )}
            </div>
          </form>
        </Card>
      )}

      {data.canEdit && (
        <Card className="card-pad">
          <form className="calendar-form" onSubmit={addHoliday}>
            <h3 className="calendar-title">Ajouter un jour férié</h3>
            <label>Date<input type="date" value={holidayDate} onChange={(event) => setHolidayDate(event.target.value)} required /></label>
            <label>Libellé<input value={holidayLabel} maxLength={120} onChange={(event) => setHolidayLabel(event.target.value)} required minLength={2} /></label>
            <div className="calendar-actions"><Button variant="primary" type="submit" disabled={busy || !holidayDate || holidayLabel.trim().length < 2}>Ajouter</Button></div>
          </form>
          <form className="calendar-form" onSubmit={importCsv}>
            <h3 className="calendar-title">Importer un fichier</h3>
            <p className="calendar-muted">{'Une ligne par jour, au format AAAA-MM-JJ;libellé. Maximum 400 lignes.'}</p>
            <label>Contenu du fichier<textarea rows={5} value={csv} onChange={(event) => setCsv(event.target.value)} /></label>
            <div className="calendar-actions"><Button variant="secondary" type="submit" disabled={busy || csv.trim().length < 3}>Importer</Button></div>
          </form>
          <form className="calendar-form" onSubmit={syncPublic}>
            <h3 className="calendar-title">Calendrier public du pays</h3>
            <p className="calendar-muted">{`Code pays : ${data.countryCode}`}</p>
            <p className="calendar-muted">Récupère les jours fériés publics de l’année. Si la source ne répond pas, utilisez la saisie ou le fichier.</p>
            <label>Année<input type="number" min={2000} max={2100} value={syncYear} onChange={(event) => setSyncYear(event.target.value)} /></label>
            <div className="calendar-actions"><Button variant="secondary" type="submit" disabled={busy}>Récupérer</Button></div>
          </form>
        </Card>
      )}

      {message && <p className="calendar-notice" role="status">{message}</p>}
      {error && <p className="calendar-error" role="alert">{error}</p>}
    </div>
  );
}
