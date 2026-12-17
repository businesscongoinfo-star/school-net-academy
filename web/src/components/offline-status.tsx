import { useCallback, useEffect, useMemo, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, Cloud, CloudOff, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import {
  listAllOfflineMutations, listOfflineMutations, offlineScopeFor, removeOfflineMutation,
  retryOfflineMutation, syncOfflineQueue, syncPublicAdmissionQueues,
  type OfflineMutation,
} from '../lib/offline';
import { useAuth } from '../lib/auth';
import { StaticText } from './static-text';


type Props = { scopeKey?: string | null; publicMode?: boolean };

function labelOf(record: OfflineMutation) {
  if (record.path === '/students') return `Élève : ${record.body.firstName ?? ''} ${record.body.lastName ?? ''}`.trim();
  if (record.path === '/attendance/mark') return `Présence : ${record.body.studentId ?? 'élève'}`;
  if (record.path === '/attendance/bulk') return `Pointage collectif · ${Array.isArray(record.body.studentIds) ? record.body.studentIds.length : 0} élève(s)`;
  if (record.path.endsWith('/documents')) return 'Pièces jointes du dossier public';
  if (record.path.includes('/admissions')) return `Admission : ${record.body.studentName ?? 'dossier public'}`;
  return 'Opération hors connexion';
}

function referenceOf(id: string) {
  return `LOCAL-${id.replace(/[^a-z0-9]/gi, '').slice(-8).toUpperCase()}`;
}

function statusLabel(status: OfflineMutation['status']) {
  if (status === 'pending') return 'En attente';
  if (status === 'blocked') return 'Bloquée — connexion ou accès requis';
  if (status === 'conflict') return 'Conflit à vérifier';
  return 'Échec — vérifiez les données';
}

export function OfflineStatus({ scopeKey: explicitScope, publicMode = false }: Props) {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const activeScope = explicitScope ?? (publicMode ? null : offlineScopeFor(user));
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  const [records, setRecords] = useState<OfflineMutation[]>([]);
  const [otherAccountCount, setOtherAccountCount] = useState(0);
  const [syncing, setSyncing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      if (activeScope) setRecords(await listOfflineMutations(activeScope));
      else setRecords([]);
      if (!publicMode && activeScope) {
        const all = await listAllOfflineMutations();
        setOtherAccountCount(all.filter((row) => row.scopeKey.startsWith('user:') && row.scopeKey !== activeScope).length);
      } else setOtherAccountCount(0);
    } catch {
      setRecords([]);
    }
  }, [activeScope, publicMode]);

  const sync = useCallback(async () => {
    if (!online || syncing) return;
    setSyncing(true);
    setActionError(null);
    try {
      if (publicMode) {
        if (activeScope) await syncOfflineQueue(activeScope);
        else await syncPublicAdmissionQueues();
      } else if (activeScope) {
        await syncOfflineQueue(activeScope);
      }
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Synchronisation impossible.');
    } finally {
      setSyncing(false);
      await refresh();
    }
  }, [activeScope, online, publicMode, refresh, syncing]);

  useEffect(() => {
    const onOnline = () => { setOnline(true); };
    const onOffline = () => { setOnline(false); };
    const onVisibility = () => { if (document.visibilityState === 'visible') void sync(); };
    const onQueueChange = () => { void refresh(); };
    const onSynced = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string }>).detail;
      if (detail?.path === '/students') {
        void queryClient.invalidateQueries({ queryKey: ['students'] });
        void queryClient.invalidateQueries({ queryKey: ['meta'] });
        void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      } else if (detail?.path?.startsWith('/attendance/')) {
        void queryClient.invalidateQueries({ queryKey: ['attendance'] });
        void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
      } else if (detail?.path?.includes('/admissions')) {
        void queryClient.invalidateQueries({ queryKey: ['public'] });
      }
      void refresh();
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('sna:offline-queue-changed', onQueueChange);
    window.addEventListener('sna:offline-synced', onSynced);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('sna:offline-queue-changed', onQueueChange);
      window.removeEventListener('sna:offline-synced', onSynced);
    };
  }, [queryClient, refresh, sync]);

  useEffect(() => { void refresh(); }, [refresh]);
  useEffect(() => {
    if (online) void sync();
  // Sync once when account/scope comes back after a restart or login.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeScope, online, publicMode]);

  const pending = useMemo(() => records.filter((record) => record.status === 'pending').length, [records]);
  const problemCount = records.length - pending;
  const show = !online || records.length > 0 || otherAccountCount > 0 || syncing || Boolean(actionError);
  if (!show) return null;

  async function discard(record: OfflineMutation) {
    const confirmed = window.confirm(`Supprimer la saisie locale ${referenceOf(record.id)} ? Cette action est définitive sur cet appareil.`);
    if (!confirmed) return;
    setActionError(null);
    try {
      await removeOfflineMutation(record.id);
      await refresh();
    } catch (error) {
      setActionError(error instanceof Error ? error.message : 'Suppression impossible.');
    }
  }

  async function retry(record: OfflineMutation) {
    setActionError(null);
    await retryOfflineMutation(record.id);
    await refresh();
    void sync();
  }

  return (
    <section className={`offline-sync ${online ? 'is-online' : 'is-offline'}`} aria-live="polite">
      <div className="offline-sync-head">
        <div className="offline-sync-icon">
          {online ? (records.length ? <Cloud size={16} /> : <CheckCircle2 size={16} />) : <CloudOff size={16} />}
        </div>
        <div className="offline-sync-copy">
          <strong>{!online ? 'Hors connexion' : syncing ? 'Synchronisation en cours…' : problemCount ? `${problemCount} opération(s) à vérifier` : records.length ? `${pending} opération(s) en attente de synchronisation` : 'Les données locales sont conservées'}</strong>
          <span>{!online
            ? 'Les saisies autorisées seront conservées sur cet appareil, même après fermeture ou redémarrage.'
            : records.length
              ? 'Les demandes ne sont considérées comme reçues qu’après confirmation du serveur.'
              : 'Connexion rétablie.'}</span>
        </div>
        <div className="offline-sync-actions">
          {online && records.some((record) => record.status === 'pending' || record.status === 'blocked') && (
            <button type="button" className="offline-sync-button" onClick={() => void sync()} disabled={syncing}>
              <RefreshCw size={14} className={syncing ? 'offline-spin' : ''} />{<StaticText source={" Synchroniser"} />}</button>
          )}
          {records.length > 0 && (
            <button type="button" className="offline-sync-toggle" onClick={() => setExpanded((value) => !value)} aria-expanded={expanded}>
              {expanded ? 'Masquer' : `Détails (${records.length})`}
            </button>
          )}
        </div>
      </div>
      {otherAccountCount > 0 && !publicMode && (
        <p className="offline-sync-other"><AlertTriangle size={14} /> {otherAccountCount}{<StaticText source={" opération(s) hors ligne appartiennent à un autre compte sur cet appareil; reconnectez-vous à ce compte pour les synchroniser."} />}</p>
      )}
      {actionError && <p className="offline-sync-error">{actionError}</p>}
      {expanded && records.length > 0 && (
        <div className="offline-sync-list">
          {records.map((record) => (
            <article className={`offline-sync-record status-${record.status}`} key={record.id}>
              <div className="offline-sync-record-main">
                <strong>{labelOf(record)}</strong>
                <span>{referenceOf(record.id)} · {statusLabel(record.status)} · {new Date(record.createdAt).toLocaleString('fr-FR')}</span>
                {record.lastError && <small>{record.lastError}</small>}
              </div>
              <div className="offline-sync-record-actions">
                {(record.status === 'blocked' || record.status === 'pending') && online && (
                  <button type="button" className="offline-sync-mini" onClick={() => void retry(record)} title="Réessayer" data-sna-i18n-title={"Réessayer"}>
                    <RotateCcw size={14} />{<StaticText source={" Réessayer"} />}</button>
                )}
                {(record.status === 'failed' || record.status === 'conflict') && (
                  <button type="button" className="offline-sync-mini danger" onClick={() => void discard(record)} title="Supprimer cette saisie locale" data-sna-i18n-title={"Supprimer cette saisie locale"}>
                    <Trash2 size={14} />{<StaticText source={" Supprimer"} />}</button>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
