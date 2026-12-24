import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { Fragment, useState } from 'react';
import { History, Search } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { get } from '../../lib/api';
import {
  Badge, Card, EmptyState, Input, Select, StatCard, TableSkeleton,
} from '../../components/ui';
import { formatDateTime, formatNumber } from '../../lib/format';
import type { AuditResponse } from '../../lib/types';
import { StaticText } from '../../components/static-text';


const ACTION_LABEL: Record<string, string> = {
  'ecole.creation': 'Création d’école',
  'ecole.actif': 'École activée',
  'ecole.suspendu': 'École suspendue',
  'ecole.expire': 'École expirée',
  'ecole.essai': 'Essai accordé',
  'ecole.maj': 'École modifiée',
  'ecole.modules': 'Modules modifiés',
  'abonnement.paiement': 'Paiement d’abonnement',
  'plateforme.acces_espace': 'Accès à un espace client',
  'support.creation': 'Ticket créé',
  'support.ouverture': 'Ticket ouvert par l’école',
  'support.reponse': 'Réponse support',
  'support.message': 'Message de l’école',
  'support.maj': 'Ticket mis à jour',
  'plateforme.paiement_archive': 'Paiement archivé (plateforme)',
  'plateforme.paiement_restaure': 'Paiement rétabli (plateforme)',
  'paiement.modifie': 'Paiement modifié',
  'paiement.supprime': 'Paiement supprimé',
  'note.modifiee': 'Note modifiée',
  'note.supprimee': 'Note supprimée',
};

const humanAction = (action: string) => ACTION_LABEL[action]
  ? <StaticText source={ACTION_LABEL[action]} />
  : action;

const summarize = (value: unknown) => {
  if (value === null || value === undefined) return '—';
  if (typeof value !== 'object') return String(value);
  return Object.entries(value as Record<string, unknown>)
    .filter(([, item]) => item !== null && item !== undefined && item !== '')
    .slice(0, 4)
    .map(([key, item]) => `${key} : ${typeof item === 'object' ? JSON.stringify(item).slice(0, 40) : String(item).slice(0, 40)}`)
    .join(' · ');
};

/** Journal d'audit de la plateforme : qui a fait quoi, quand, d'où, et quelle valeur a changé. */
export function AuditTab() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const [search, setSearch] = useState('');
  const [action, setAction] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  const audit = useQuery({
    queryKey: ['platform', 'audit', search, action],
    queryFn: () => get<AuditResponse>(
      `/platform/audit?limit=150${search ? `&search=${encodeURIComponent(search)}` : ''}${action ? `&action=${encodeURIComponent(action)}` : ''}`,
    ),
  });

  const items = audit.data?.items ?? [];
  const actions = audit.data?.actions ?? [];
  const today = new Date().toISOString().slice(0, 10);
  const todayCount = items.filter((entry) => entry.createdAt.startsWith(today)).length;

  return (
    <div className="stack gap-20">
      <div className="grid grid-4">
        <StatCard label="Entrées" value={formatNumber(audit.data?.total ?? 0)} icon={History} foot="Journal immuable" />
        <StatCard label={<StaticText source={"Aujourd’hui"} />} value={formatNumber(todayCount)} icon={History} tone="primary" foot="Actions du jour" />
        <StatCard label="Types d’action" value={formatNumber(actions.length)} icon={Search} foot="Verbes métier tracés" />
        <StatCard label="Affichées" value={formatNumber(items.length)} icon={History} foot="150 dernières" />
      </div>

      <div className="row gap-10 wrap" style={{ alignItems: 'end' }}>
        <label className="field grow" style={{ minWidth: 240 }}>
          <span className="label">{__snaT("Rechercher")}</span>
          <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Utilisateur, action, entité…" />
        </label>
        <label className="field" style={{ minWidth: 220 }}>
          <span className="label">Type d’action</span>
          <Select value={action} onChange={(event) => setAction(event.target.value)}>
            <option value="">Toutes les actions</option>
            {actions.map((value) => (
              <option key={value} value={value}>{humanAction(value)}</option>
            ))}
          </Select>
        </label>
      </div>

      <Card className="card-pad">
        {audit.isLoading && <TableSkeleton rows={6} cols={4} />}
        {!audit.isLoading && !items.length && (
          <EmptyState
            title="Journal vide"
            description="Les actions sensibles (école, abonnement, paiement, note, support) s’inscriront ici."
            icon={History}
          />
        )}
        {!!items.length && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>{__snaT("Date")}</th>
                  <th>{__snaT("Action")}</th>
                  <th>{__snaT("Auteur")}</th>
                  <th>Entité</th>
                  <th>IP</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((entry) => (
                  <Fragment key={entry.id}>
                    <tr>
                      <td className="tiny muted">{formatDateTime(entry.createdAt)}</td>
                      <td>
                        <Badge tone="info">{humanAction(entry.action)}</Badge>
                      </td>
                      <td className="small">
                        {entry.userName ?? '—'}
                        <div className="tiny muted">{entry.userRole ?? '—'}</div>
                      </td>
                      <td className="small mono">{entry.entity ?? '—'}{entry.entityId ? ` · ${entry.entityId.slice(0, 12)}` : ''}</td>
                      <td className="tiny mono muted">{entry.ip ?? '—'}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          onClick={() => setExpanded(expanded === entry.id ? null : entry.id)}
                        >
                          {__snaT(expanded === entry.id ? 'Réduire' : 'Détail')}
                        </button>
                      </td>
                    </tr>
                    {expanded === entry.id && (
                      <tr>
                        <td colSpan={6}>
                          <div className="stack gap-6 tiny" style={{ background: 'var(--surface-2)', padding: 12, borderRadius: 10 }}>
                            <div><strong>Avant :</strong> {summarize(entry.before)}</div>
                            <div><strong>Après :</strong> {summarize(entry.after)}</div>
                            <div className="muted">{<StaticText source={"École : "} />}{entry.schoolId ?? '—'} · agent : {entry.userAgent ?? '—'}</div>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p className="tiny muted">
        Le journal est en lecture seule : aucune route ne permet de modifier ou supprimer une entrée.
        Les valeurs sensibles (mots de passe, jetons, photos) sont masquées à l’enregistrement.
      </p>
    </div>
  );
}
