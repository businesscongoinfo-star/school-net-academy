import { useEffect, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  ScanLine, Nfc, CheckCircle2, AlertTriangle, Loader2, Keyboard, Clock3, XCircle, ShieldCheck, Undo2,
} from 'lucide-react';
import { del, post, ApiError } from '../lib/api';
import type { CardScanResult, StudentFeeAccess } from '../lib/types';
import { nfcAvailable, readNfcTag } from '../lib/nfc';
import { hasStaffPermission } from '../lib/staff-permissions';
import { useAuth } from '../lib/auth';
import { Button, Field, Input, Textarea } from './ui';
import { useToast } from './toast';
import { StaticText } from './static-text';
import { QrCameraButton } from './qr-camera-button';
import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';


type Status = 'present' | 'retard' | 'absent' | 'excuse';

const localToday = () => {
  const date = new Date();
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
};

const STATUS_OPTIONS: { value: Status; label: string; icon: typeof CheckCircle2 }[] = [
  { value: 'present', label: 'Présent', icon: CheckCircle2 },
  { value: 'retard', label: 'Retard', icon: Clock3 },
  { value: 'absent', label: 'Absent', icon: XCircle },
  { value: 'excuse', label: 'Excusé', icon: ShieldCheck },
];

/**
 * Pointage par carte : douchette / QR (saisie clavier) ou badge NFC.
 * Utilisé sur la page Présences et sur la page Cartes scolaires.
 */
export function ScanPanel({ onScanned, defaultStatus = 'present' }: {
  onScanned?: (result: CardScanResult) => void;
  defaultStatus?: Status;
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const toast = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const canOverrideAccess = user?.role === 'admin'
    || hasStaffPermission(user, 'finance.manage')
    || hasStaffPermission(user, 'attendance.access_override');
  const inputRef = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<Status>(defaultStatus);
  const [last, setLast] = useState<CardScanResult | null>(null);
  const [nfcBusy, setNfcBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const scan = useMutation({
    mutationFn: (payload: { code: string; source?: 'qr' | 'barcode' | 'nfc' | 'manuel' }) => (
      post<CardScanResult>('/cards/scan', { ...payload, status })
    ),
    onSuccess: (result, variables) => {
      setLast(result);
      setError(null);
      setCode('');
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
      queryClient.invalidateQueries({ queryKey: ['cards'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      const name = `${result.card.firstName} ${result.card.lastName}`;
      const statut = result.attendance?.status ?? 'present';
      const voie = variables.source === 'nfc' ? 'badge NFC' : 'carte';
      if (!result.access.allowed) {
        toast.error(__snaT('Pointage bloqué — {name}', { name }), 'Des frais scolaires ou d’examen restent impayés.');
      } else if (statut === 'absent') {
        toast.info(__snaT('Absence enregistrée — {name}', { name }), `${result.card.matricule} · ${__snaT(voie)}`);
      } else if (result.alreadyMarked) {
        toast.info(__snaT('{name} était déjà pointé', { name }), __snaT('Nouveau statut : {status} · {source}', { status: __snaT(label(statut)), source: __snaT(voie) }));
      } else {
        toast.success(`${__snaT(label(statut))} — ${name}`, `${result.card.matricule} · ${__snaT(voie)}`);
      }
      onScanned?.(result);
    },
    onError: (err: unknown) => {
      const message = err instanceof ApiError ? err.message : 'Pointage impossible.';
      setError(message);
      toast.error('Carte non reconnue', message);
    },
  });

  const accessChange = useMutation({
    mutationFn: async ({ studentId, action, reason, validUntil }: {
      studentId: string; action: 'grant' | 'revoke'; reason?: string; validUntil?: string;
    }) => {
      if (action === 'revoke') return del<{ ok: boolean; access: StudentFeeAccess }>(
        `/cards/${encodeURIComponent(studentId)}/access-override`,
      );
      return post<{ access: StudentFeeAccess }>(`/cards/${encodeURIComponent(studentId)}/access-override`, {
        reason, validUntil,
      });
    },
    onSuccess: ({ access }, variables) => {
      setLast((previous) => previous ? { ...previous, access } : previous);
      queryClient.invalidateQueries({ queryKey: ['cards'] });
      queryClient.invalidateQueries({ queryKey: ['attendance'] });
      const granted = variables.action === 'grant';
      toast.success(granted ? 'Dérogation appliquée' : 'Dérogation retirée', granted
        ? `Valable jusqu’au ${access.override?.validUntil ?? '—'}.`
        : access.allowed ? 'Les frais sont à jour.' : 'Les frais impayés bloquent de nouveau l’accès.');
    },
    onError: (err: unknown) => {
      toast.error('Dérogation impossible', err instanceof ApiError ? err.message : 'Veuillez réessayer.');
    },
  });

  async function startNfc() {
    setError(null);
    setNfcBusy(true);
    try {
      const { promise } = readNfcTag();
      const { value } = await promise;
      if (!value) throw new Error('Badge vide : aucune donnée lisible.');
      scan.mutate({ code: value, source: 'nfc' });
    } catch (err) {
      const message = (err as Error).message;
      setError(message);
      toast.error('Lecture NFC', message);
    } finally {
      setNfcBusy(false);
    }
  }

  function submit(raw: string, source: 'qr' | 'barcode' | 'manuel') {
    const value = raw.trim();
    if (!value) return;
    scan.mutate({ code: value, source });
  }

  // Une URL de badge NFC ouverte sur téléphone déclenche le pointage automatiquement.
  useEffect(() => {
    const param = new URLSearchParams(window.location.search).get('scan');
    if (param) {
      setCode(param);
      scan.mutate({ code: param, source: 'nfc' });
      const next = new URLSearchParams(window.location.search);
      next.delete('scan');
      window.history.replaceState({}, '', `${window.location.pathname}${next.toString() ? `?${next}` : ''}`);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="scan-panel">
      <div className="scan-head">
        <span className="scan-icon"><ScanLine size={18} /></span>
        <div className="grow">
          <div className="strong">{<StaticText source={"Pointer par carte"} />}</div>
          <div className="tiny muted">{<StaticText source={"Scannez le QR code, passez la carte sous la douchette ou approchez un badge NFC : le statut sélectionné ("} />}{__snaT(label(status)).toLowerCase()}{<StaticText source={") est enregistré immédiatement."} />}</div>
        </div>
        <div className="scan-status">
          {STATUS_OPTIONS.map((option) => {
            const Icon = option.icon;
            return (
              <button
                key={option.value}
                type="button"
                className={`chip${status === option.value ? ' active' : ''}${option.value === 'absent' ? ' chip-danger' : ''}`}
                onClick={() => setStatus(option.value)}
                title={__snaT('Enregistrer « {status} » au prochain scan', { status: __snaT(option.label) })}
              >
                <Icon size={12} />
                {__snaT(option.label)}
              </button>
            );
          })}
        </div>
      </div>

      <div className="scan-input-row">
        <Input
          ref={inputRef}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submit(code, 'barcode');
            }
          }}
          placeholder="Code carte (ex. SNA-26-K7P2QX), matricule ou lien du QR…" data-sna-i18n-placeholder={"Code carte (ex. SNA-26-K7P2QX), matricule ou lien du QR…"}
          aria-label="Code de la carte" data-sna-i18n-aria-label={"Code de la carte"}
        />
        <Button
          variant="primary"
          icon={scan.isPending ? Loader2 : Keyboard}
          onClick={() => submit(code, 'barcode')}
          disabled={scan.isPending || !code.trim()}
        >{<StaticText source={"Signer"} />}</Button>
        <QrCameraButton
          label="Scanner le QR de la carte élève avec la caméra"
          onCode={(value) => submit(value, 'qr')}
          disabled={scan.isPending}
        />
        {nfcAvailable() && (
          <Button variant="secondary" icon={nfcBusy ? Loader2 : Nfc} onClick={startNfc} disabled={nfcBusy || scan.isPending}>
            {nfcBusy ? 'Approchez la carte…' : 'Badge NFC'}
          </Button>
        )}
      </div>

      <div className="tiny muted row gap-8 wrap" style={{ alignItems: 'center' }}>
        <Undo2 size={12} />{<StaticText source={"Sélectionnez « Présent », « Retard », « Absent » ou « Excusé » avant de scanner : un seul geste enregistre le pointage du jour."} />}</div>

      {!nfcAvailable() && (
        <div className="tiny muted">{<StaticText source={"Le NFC s’active sur Android (Chrome). Ici, utilisez le QR code ou une douchette : ils sont toujours disponibles."} />}</div>
      )}

      {error && (
        <div className="scan-error"><AlertTriangle size={14} /> {error}</div>
      )}

      {last && (
        <div className={last.alreadyMarked ? 'scan-result again' : 'scan-result'}>
          <span className="scan-avatar">
            {last.card.photo
              ? <img src={last.card.photo} alt="" />
              : <>{last.card.firstName[0]}{last.card.lastName[0]}</>}
          </span>
          <div className="grow" style={{ minWidth: 0 }}>
            <div className="strong truncate">{last.card.firstName} {last.card.lastName}</div>
            <div className="tiny muted truncate">
              {last.card.matricule} · {last.card.className ?? last.card.programName ?? 'Sans classe'} ·{' '}
              {last.attendance ? last.attendance.localTime ?? heure(last.attendance.createdAt) : '—'}
            </div>
          </div>
          {last.access.allowed ? (
            <span className={`scan-badge ${last.alreadyMarked ? 'again' : ''}${last.attendance?.status === 'absent' ? ' absent' : ''}`}>
              {last.attendance?.status === 'absent'
                ? __snaT('Absence enregistrée')
                : last.alreadyMarked ? __snaT('Déjà pointé') : __snaT('{status} enregistré', { status: __snaT(label(last.attendance?.status)) })}
            </span>
          ) : (
            <span className="scan-badge blocked">{__snaT('Accès bloqué')}</span>
          )}
        </div>
      )}

      {last?.attendanceSummary && (
        <AttendanceHistoryNotice summary={last.attendanceSummary} t={__snaT} />
      )}

      {last && (!last.access.allowed || last.access.status === 'derogation') && (
        <FinancialAccessNotice
          access={last.access}
          canOverride={canOverrideAccess}
          pending={accessChange.isPending}
          onGrant={(reason, validUntil) => accessChange.mutate({
            studentId: last.card.studentId, action: 'grant', reason, validUntil,
          })}
          onRevoke={() => accessChange.mutate({ studentId: last.card.studentId, action: 'revoke' })}
        />
      )}
    </div>
  );
}

function AttendanceHistoryNotice({ summary, t }: { summary: NonNullable<CardScanResult['attendanceSummary']>; t: (text: string, values?: Readonly<Record<string, string | number>>) => string }) {
  const late = summary.lates > 0;
  const absent = summary.absences > 0;
  return (
    <div className={`scan-history${late || absent ? ' warn' : ''}`} role="status">
      <strong>{late || absent ? t('Retards et absences de l’année') : t('Assiduité de l’année : aucun retard ni absence')}</strong>
      <p>
        {t('Année {year} : {lates} retard(s) · {absences} absence(s)', { year: summary.schoolYear, lates: summary.lates, absences: summary.absences })}
        {summary.lastLate ? ` · ${t('dernier retard le {date}', { date: formatShortDate(summary.lastLate) })}` : ''}
      </p>
      {summary.recent.length > 0 && (
        <ul className="scan-history-list">
          {summary.recent.map((item) => (
            <li key={`${item.date}-${item.status}`}>
              {`${formatShortDate(item.date)} : ${item.status === 'retard' ? t('retard') : t('absence')}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function formatShortDate(iso: string) {
  const [y, m, d] = iso.split('-');
  return y && m && d ? `${d}/${m}/${y}` : iso;
}

function FinancialAccessNotice({ access, canOverride, pending, onGrant, onRevoke }: {
  access: StudentFeeAccess;
  canOverride: boolean;
  pending: boolean;
  onGrant: (reason: string, validUntil: string) => void;
  onRevoke: () => void;
}) {
  const [reason, setReason] = useState('');
  const [validUntil, setValidUntil] = useState(localToday());
  const financialTotal = access.fees.reduce((total, fee) => total + (fee.balanceMinor ?? 0), 0);
  const currency = access.fees.find((fee) => fee.currency)?.currency ?? 'XAF';
  const zeroDecimals = ['XAF', 'XOF', 'XPF', 'FCFA', 'CDF', 'JPY', 'KRW'].includes(currency.toUpperCase());
  const total = new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: zeroDecimals ? 0 : 2,
    maximumFractionDigits: zeroDecimals ? 0 : 2,
  }).format(financialTotal / (zeroDecimals ? 1 : 100));
  const maxValidUntil = new Date(Date.parse(`${localToday()}T00:00:00.000Z`) + 30 * 86_400_000)
    .toISOString().slice(0, 10);
  const canGrant = canOverride && reason.trim().length >= 5 && validUntil >= localToday()
    && validUntil <= maxValidUntil;

  return (
    <div className={`scan-access-blocked${access.allowed ? ' granted' : ''}`} role="status">
      <strong>{access.allowed ? 'Dérogation temporaire d’accès' : 'Pointage et accès aux cours suspendus'}</strong>
      <p>{access.allowed
        ? `Les frais ${access.categories.map((category) => category === 'examen' ? 'd’examen' : 'de scolarité').join(' et ')} restent impayés, mais l’établissement a autorisé l’accès temporairement.`
        : `Les frais ${access.categories.map((category) => category === 'examen' ? 'd’examen' : 'de scolarité').join(' et ')} restent impayés.`}</p>
      {financialTotal > 0 && (
        <p className="tiny muted">Solde concerné : {total} {currency}</p>
      )}
      {canOverride && access.override && (
        <p className="tiny">Dérogation en vigueur jusqu’au {access.override.validUntil}.</p>
      )}
      {canOverride ? access.override ? (
        <Button variant="danger" disabled={pending} onClick={onRevoke}>
          {pending ? 'Mise à jour…' : 'Retirer la dérogation'}
        </Button>
      ) : (
        <div className="scan-override-form">
          <Field label="Motif de la dérogation">
            <Textarea rows={2} maxLength={300} value={reason} disabled={pending}
              onChange={(event) => setReason(event.target.value)} placeholder="Ex. paiement confirmé par la banque, reçu à vérifier…" />
          </Field>
          <Field label="Valable jusqu’au">
            <Input type="date" min={localToday()} max={maxValidUntil} value={validUntil} disabled={pending}
              onChange={(event) => setValidUntil(event.target.value)} />
          </Field>
          <Button variant="primary" disabled={!canGrant || pending}
            onClick={() => onGrant(reason.trim(), validUntil)}>
            {pending ? 'Enregistrement…' : 'Accorder une dérogation'}
          </Button>
        </div>
      ) : (
        <p className="tiny muted"><StaticText source={"Enregistrez le paiement dans la section Finances, ou demandez une dérogation temporaire à la direction, à la finance ou au responsable de pointage habilité."} /></p>
      )}
    </div>
  );
}

function label(status?: string | null) {
  if (status === 'retard') return 'Retard';
  if (status === 'absent') return 'Absent';
  if (status === 'excuse') return 'Excusé';
  return 'Présent';
}

function heure(iso: string) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit' }).format(date);
}
