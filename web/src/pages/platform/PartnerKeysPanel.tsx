import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, get, post } from '../../lib/api';
import { Button, Field, Input } from '../../components/ui';
import { translate as translateStaticUI, useLanguage as useLanguageForStaticUI } from '../../lib/language';

type PartnerKey = {
  id: string;
  name: string;
  organisation: string;
  keyPrefix: string;
  scopes: string[];
  agreementRef: string;
  agreementDate: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  revokedReason: string | null;
  calls7d: number;
  errors7d: number;
};

type CallRow = { method: string; path: string; status: number; durationMs: number; createdAt: string };

const EMPTY_FORM = { name: '', organisation: '', agreementRef: '', agreementDate: '' };

/**
 * Clés d'accès des partenaires à l'API des résultats. Réservé au propriétaire.
 * Une clé ne se crée qu'avec la référence et la date de l'accord écrit ; elle n'est montrée qu'une fois.
 */
export function PartnerKeysPanel() {
  const language = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(language, text);
  const queryClient = useQueryClient();
  const [form, setForm] = useState(EMPTY_FORM);
  const [freshKey, setFreshKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');
  const [openCalls, setOpenCalls] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<{ id: string; reason: string } | null>(null);

  const keys = useQuery({
    queryKey: ['national-exams', 'partner-keys'],
    queryFn: () => get<{ keys: PartnerKey[] }>('/national-exams/partner-keys'),
    retry: false,
  });
  const calls = useQuery({
    queryKey: ['national-exams', 'partner-keys', openCalls, 'calls'],
    queryFn: () => get<{ calls: CallRow[] }>(`/national-exams/partner-keys/${openCalls}/calls`),
    enabled: Boolean(openCalls),
  });

  const refresh = () => queryClient.invalidateQueries({ queryKey: ['national-exams', 'partner-keys'] });
  const run = useMutation({
    mutationFn: async (work: () => Promise<unknown>) => {
      setError('');
      await work();
    },
    onSuccess: () => refresh(),
    onError: (failure) => setError(failure instanceof ApiError ? failure.message : __snaT('Action impossible. Réessayez.')),
  });

  const formValid = form.name.trim().length >= 3 && form.organisation.trim().length >= 2
    && form.agreementRef.trim().length >= 3 && /^\d{4}-\d{2}-\d{2}$/.test(form.agreementDate);

  const createKey = () => run.mutate(async () => {
    const created = await post<{ key: string; record: PartnerKey }>('/national-exams/partner-keys', {
      name: form.name.trim(),
      organisation: form.organisation.trim(),
      agreementRef: form.agreementRef.trim(),
      agreementDate: form.agreementDate,
    });
    setFreshKey(created.key);
    setCopied(false);
    setForm(EMPTY_FORM);
  });

  const revokeKey = () => run.mutate(async () => {
    if (!revoking) return;
    await post(`/national-exams/partner-keys/${revoking.id}/revoke`, { reason: revoking.reason.trim() });
    setRevoking(null);
  });

  const copyKey = async () => {
    if (!freshKey) return;
    try {
      await navigator.clipboard.writeText(freshKey);
      setCopied(true);
    } catch {
      setError(__snaT('Copie impossible. Sélectionnez la clé et copiez-la manuellement.'));
    }
  };

  return (
    <div className="ne-block ne-partner">
      <h3>{__snaT('Accès des partenaires (API des résultats)')}</h3>
      <p className="small muted">
        {__snaT('Une clé permet à un partenaire habilité de consulter les résultats publiés. Elle n’est créée qu’après un accord écrit sur les données partagées ; toutes les consultations sont journalisées.')}
      </p>

      {error && <div className="alert alert-error" role="alert">{error}</div>}

      {freshKey && (
        <div className="ne-card ne-key-once" role="status">
          <strong>{__snaT('Clé créée. Copiez-la maintenant : elle ne sera plus affichée.')}</strong>
          <code className="ne-key-value">{freshKey}</code>
          <div className="ne-toolbar">
            <Button size="sm" variant="primary" onClick={copyKey}>{copied ? __snaT('Copiée') : __snaT('Copier la clé')}</Button>
            <Button size="sm" onClick={() => setFreshKey(null)}>{__snaT('J’ai noté la clé')}</Button>
          </div>
        </div>
      )}

      <div className="ne-card">
        <h4>{__snaT('Nouvelle clé')}</h4>
        <div className="grid-form">
          <Field label={__snaT('Nom du partenaire')} htmlFor="pk-name">
            <Input id="pk-name" value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </Field>
          <Field label={__snaT('Organisation')} htmlFor="pk-org">
            <Input id="pk-org" value={form.organisation} onChange={(event) => setForm({ ...form, organisation: event.target.value })} />
          </Field>
          <Field label={__snaT('Référence de l’accord écrit')} htmlFor="pk-ref">
            <Input id="pk-ref" value={form.agreementRef} onChange={(event) => setForm({ ...form, agreementRef: event.target.value })} />
          </Field>
          <Field label={__snaT('Date de l’accord')} htmlFor="pk-date">
            <Input id="pk-date" type="date" value={form.agreementDate} onChange={(event) => setForm({ ...form, agreementDate: event.target.value })} />
          </Field>
        </div>
        <p className="small muted">{__snaT('Périmètre : lecture des résultats publiés et des sessions visibles. Aucun accès aux élèves, aux notes non publiées ni aux données de paiement.')}</p>
        <div>
          <Button variant="primary" loading={run.isPending} disabled={!formValid} onClick={createKey}>{__snaT('Créer la clé')}</Button>
        </div>
      </div>

      <div className="ne-keys">
        {(keys.data?.keys ?? []).map((item) => {
          const revoked = Boolean(item.revokedAt);
          return (
            <article key={item.id} className="ne-card ne-key">
              <div className="ne-card-head">
                <strong>{item.name}</strong>
                <span className={`badge badge-${revoked ? 'neutral' : 'success'}`}>{revoked ? __snaT('Révoquée') : __snaT('Active')}</span>
              </div>
              <p className="small muted">
                {item.organisation} · <code>{item.keyPrefix}…</code>
              </p>
              <p className="small muted">
                {__snaT('Accord')} : {item.agreementRef} · {item.agreementDate}
              </p>
              <p className="small muted">
                {__snaT('Dernier appel')} : {item.lastUsedAt ? new Date(item.lastUsedAt).toLocaleString() : '—'} · {item.calls7d} {__snaT('appel(s) sur 7 jours')} · {item.errors7d} {__snaT('erreur(s)')}
              </p>
              {revoked && <p className="small muted">{__snaT('Révoquée')} : {item.revokedReason}</p>}
              <div className="ne-toolbar">
                <Button size="sm" onClick={() => setOpenCalls(openCalls === item.id ? null : item.id)}>
                  {openCalls === item.id ? __snaT('Masquer le journal') : __snaT('Voir le journal')}
                </Button>
                {!revoked && revoking?.id !== item.id && (
                  <Button size="sm" variant="danger" onClick={() => setRevoking({ id: item.id, reason: '' })}>{__snaT('Révoquer')}</Button>
                )}
              </div>
              {revoking?.id === item.id && (
                <div className="ne-toolbar">
                  <Input aria-label={__snaT('Motif de la révocation')} placeholder={__snaT('Motif de la révocation')} value={revoking.reason} onChange={(event) => setRevoking({ id: item.id, reason: event.target.value })} />
                  <Button size="sm" variant="danger" disabled={revoking.reason.trim().length < 5 || run.isPending} onClick={revokeKey}>{__snaT('Confirmer la révocation')}</Button>
                  <Button size="sm" onClick={() => setRevoking(null)}>{__snaT('Annuler')}</Button>
                </div>
              )}
              {openCalls === item.id && (
                <div className="table-wrap">
                  <table className="table ne-table">
                    <thead>
                      <tr>
                        <th>{__snaT('Date')}</th>
                        <th>{__snaT('Appel')}</th>
                        <th>{__snaT('Statut')}</th>
                        <th>{__snaT('Durée')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(calls.data?.calls ?? []).map((row, index) => (
                        <tr key={`${row.createdAt}-${index}`}>
                          <td data-label={__snaT('Date')}>{new Date(row.createdAt).toLocaleString()}</td>
                          <td data-label={__snaT('Appel')}><code>{row.method} {row.path}</code></td>
                          <td data-label={__snaT('Statut')}>{row.status}</td>
                          <td data-label={__snaT('Durée')}>{row.durationMs} ms</td>
                        </tr>
                      ))}
                      {!calls.data?.calls.length && (
                        <tr><td colSpan={4} className="muted">{__snaT('Aucun appel enregistré.')}</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              )}
            </article>
          );
        })}
        {!keys.data?.keys.length && !keys.isLoading && <p className="muted">{__snaT('Aucune clé partenaire pour le moment.')}</p>}
      </div>
    </div>
  );
}
