import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, RotateCcw } from 'lucide-react';
import { ApiError, get, post } from '../../lib/api';
import { formatCurrency } from '../../lib/countries';
import { formatDateTime } from '../../lib/format';
import { Button, Card, EmptyState, Field, Input, Select, TableSkeleton, Textarea } from '../../components/ui';
import { Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';

type Kind = 'subscription' | 'school_payment';
type RecordItem = { id: string; reference: string; receiptNumber?: string | null; amount: number; currency: string; schoolName?: string | null; status: string; method: string; createdAt: string };
type HistoryItem = { id: string; kind: Kind; action: 'archive' | 'restore'; reason: string; actorName: string; createdAt: string; snapshot: RecordItem };
type Page<T> = { items: T[]; hasMore: boolean; offset: number; limit: number };
type Mode = 'school_active' | 'subscription_active' | 'school_archived' | 'subscription_archived' | 'history';
const labels: Record<Mode, string> = {
  school_active: 'Paiements scolaires visibles', subscription_active: 'Abonnements visibles',
  school_archived: 'Paiements scolaires archivés', subscription_archived: 'Abonnements archivés', history: 'Historique des actions',
};

/** Vue exclusivement propriétaire : l'archive ne touche aucun livre comptable. */
export function FinancialArchives() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const queryClient = useQueryClient();
  const { success, error: toastError } = useToast();
  const [mode, setMode] = useState<Mode>('school_active');
  const [offset, setOffset] = useState(0);
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<{ kind: Kind; item: RecordItem; action: 'archive' | 'restore' } | null>(null);
  const [reason, setReason] = useState('');
  const kind: Kind = mode.startsWith('subscription') ? 'subscription' : 'school_payment';
  const isArchived = mode.endsWith('_archived');
  const list = useQuery<Page<RecordItem | HistoryItem>>({
    queryKey: ['platform', 'financial-records', mode, offset, search],
    queryFn: () => mode === 'history'
      ? get<Page<RecordItem | HistoryItem>>(`/platform/financial-archive-history?offset=${offset}`)
      : get<Page<RecordItem | HistoryItem>>(`/platform/financial-records?kind=${kind}&archived=${isArchived ? '1' : '0'}&offset=${offset}&search=${encodeURIComponent(search.trim())}`),
  });
  const change = useMutation({
    mutationFn: ({ kind: itemKind, item, action }: NonNullable<typeof chosen>) => post(`/platform/financial-records/${itemKind}/${encodeURIComponent(item.id)}/${action}`, { reason: reason.trim() }),
    onSuccess: () => {
      success(__snaT(chosen?.action === 'archive' ? 'Paiement archivé.' : 'Paiement rétabli.'), __snaT('Les montants, rapports et reçus d’origine sont conservés.'));
      setChosen(null); setReason('');
      queryClient.invalidateQueries({ queryKey: ['platform'] });
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Opération impossible.')),
  });
  function choose(itemKind: Kind, item: RecordItem, action: 'archive' | 'restore') {
    setReason(''); setChosen({ kind: itemKind, item, action });
  }
  const records = mode === 'history' ? [] : (list.data?.items ?? []) as RecordItem[];
  const history = mode === 'history' ? (list.data?.items ?? []) as HistoryItem[] : [];
  return (
    <Card>
      <div className="card-head"><div><h3>{__snaT("Archivage et historique financier")}</h3><p className="card-sub">{__snaT("Réservé au propriétaire de la plateforme.")}</p></div></div>
      <div className="card-body stack gap-14">
        <p className="small muted">{__snaT("L’archivage masque une opération des listes de la plateforme uniquement. Les reçus d’origine, les établissements, les parents, les soldes et les rapports ne sont pas modifiés. Les actions et leurs motifs restent dans l’historique.")}</p>
        <Field label={__snaT("Afficher")} htmlFor="financial-archive-mode">
          <Select id="financial-archive-mode" value={mode} onChange={(event) => { setMode(event.target.value as Mode); setOffset(0); }}>
            {(Object.keys(labels) as Mode[]).map((key) => <option key={key} value={key}>{__snaT(labels[key])}</option>)}
          </Select>
        </Field>
        {mode !== 'history' && <Field label={__snaT("Rechercher par référence ou établissement")} htmlFor="financial-archive-search"><Input id="financial-archive-search" value={search} maxLength={80} onChange={(event) => { setSearch(event.target.value); setOffset(0); }} placeholder={__snaT("Référence, reçu ou établissement")} /></Field>}
        {list.isLoading && <TableSkeleton rows={4} cols={4} />}
        {list.isError && <p className="form-alert" role="alert">{__snaT("Chargement impossible. Réessayez.")} <Button size="sm" onClick={() => list.refetch()}>{__snaT("Réessayer")}</Button></p>}
        {!list.isLoading && !list.isError && !records.length && !history.length && <EmptyState title={__snaT("Aucune opération")} description={__snaT("Aucun élément dans cette liste.")} icon={Archive} />}
        {!list.isLoading && !list.isError && (records.length > 0 || history.length > 0) && <div className="table-wrap"><table className="table">
          <thead><tr><th>{__snaT("Référence")}</th><th>{__snaT("Établissement")}</th><th>{__snaT("Montant")}</th><th>{__snaT(mode === 'history' ? 'Action et motif' : 'Date')}</th><th className="right">{__snaT(mode === 'history' ? 'Auteur' : 'Action')}</th></tr></thead>
          <tbody>{mode === 'history' ? history.map((entry) => <tr key={entry.id}>
            <td>{entry.snapshot.receiptNumber || entry.snapshot.reference}<div className="tiny muted">{__snaT(entry.kind === 'subscription' ? 'Abonnement' : 'Paiement scolaire')}</div></td>
            <td>{entry.snapshot.schoolName || __snaT('Établissement non renseigné')}</td><td>{formatCurrency(entry.snapshot.amount, entry.snapshot.currency)}</td>
            <td><strong>{__snaT(entry.action === 'archive' ? 'Archivé' : 'Rétabli')}</strong><div className="small">{entry.reason}</div><div className="tiny muted">{formatDateTime(entry.createdAt)}</div></td><td className="right">{entry.actorName}</td>
          </tr>) : records.map((item) => <tr key={item.id}>
            <td>{item.receiptNumber || item.reference}<div className="tiny muted">{item.status} · {item.method}</div></td>
            <td>{item.schoolName || __snaT('Établissement non renseigné')}</td><td>{formatCurrency(item.amount, item.currency)}</td><td>{formatDateTime(item.createdAt)}</td>
            <td className="right"><Button size="sm" variant="secondary" icon={isArchived ? RotateCcw : Archive} onClick={() => choose(kind, item, isArchived ? 'restore' : 'archive')}>{__snaT(isArchived ? 'Rétablir' : 'Archiver')}</Button></td>
          </tr>)}</tbody>
        </table></div>}
        <div className="row gap-8 wrap"><Button size="sm" disabled={offset === 0 || list.isFetching} onClick={() => setOffset(Math.max(0, offset - 25))}>Précédent</Button><span className="small muted">Page {Math.floor(offset / 25) + 1}</span><Button size="sm" disabled={!list.data?.hasMore || list.isFetching} onClick={() => setOffset(offset + 25)}>Suivant</Button></div>
      </div>
      <Modal open={Boolean(chosen)} onClose={() => { if (!change.isPending) setChosen(null); }} title={__snaT(chosen?.action === 'restore' ? 'Rétablir cette opération ?' : 'Archiver cette opération ?')}
        description={__snaT("Cette action ne supprime ni le paiement ni son reçu et ne change aucun total.")}
        footer={<><Button variant="secondary" disabled={change.isPending} onClick={() => setChosen(null)}>{__snaT("Annuler")}</Button><Button variant="primary" loading={change.isPending} disabled={reason.trim().length < 5} onClick={() => { if (chosen) change.mutate(chosen); }}>{__snaT(chosen?.action === 'restore' ? 'Rétablir' : 'Archiver')}</Button></>}>
        <div className="stack gap-14"><p className="small">{chosen?.item.reference} · {chosen?.item.schoolName || __snaT('Établissement non renseigné')} · {chosen && formatCurrency(chosen.item.amount, chosen.item.currency)}</p>
          <Field label={__snaT("Motif obligatoire")} htmlFor="financial-archive-reason" hint={__snaT("Au moins 5 caractères. Ce motif sera conservé dans l’historique.")}><Textarea id="financial-archive-reason" rows={3} maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} /></Field>
        </div>
      </Modal>
    </Card>
  );
}
