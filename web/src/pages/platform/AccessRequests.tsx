import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Check, Copy, KeyRound, Link2, Mail, RefreshCw, ShieldQuestion } from 'lucide-react';
import { ApiError, get, post, qs } from '../../lib/api';
import { formatDateTime } from '../../lib/format';
import { Badge, Button, Card, EmptyState, IconButton, TableSkeleton } from '../../components/ui';
import { Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import { StaticText } from '../../components/static-text';


type AccessRequest = {
  id: string; userId: string; email: string; name: string | null; role: string | null;
  tenantId: string | null; tenantName: string | null; reason: string | null;
  status: string; attempts: number; createdAt: string; resolvedAt: string | null; resolvedBy: string | null;
};

type Payload = {
  items: AccessRequest[];
  counts: { open: number; total: number };
  sender: {
    from: string; domain: string | null; exists: boolean | null; resendDev?: boolean;
    verified?: boolean | null; providerStatus?: string | null; providerChecked?: boolean; providerError?: string | null;
    advice?: string;
  };
  mail: { configured: boolean; provider: string | null; from: string; fromValid?: boolean; fallbackFrom?: string | null; fallbackUsed?: number };
  advice: string;
};

/**
 * File d'attente des demandes de réinitialisation dont l'e-mail n'est pas
 * parti (domaine d'expédition en attente, fournisseur indisponible…).
 * L'équipe peut copier un lien, poser un mot de passe temporaire ou clore.
 */
export function AccessRequestsPanel() {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const toast = useToast();
  const queryClient = useQueryClient();
  const [status, setStatus] = useState('ouverte');
  const [result, setResult] = useState<{ kind: 'lien' | 'motdepasse'; request: AccessRequest; value: string; sent: boolean } | null>(null);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['platform', 'access-requests', status],
    queryFn: () => get<Payload>(`/platform/access-requests${qs({ status })}`),
  });

  const refresh = () => {
    queryClient.invalidateQueries({ queryKey: ['platform'] });
    setResult(null);
  };

  const linkMutation = useMutation({
    mutationFn: (item: AccessRequest) => post<{ url: string; sent: boolean }>(`/platform/access-requests/${item.id}/link`, {}),
    onSuccess: (payload, item) => {
      setResult({ kind: 'lien', request: item, value: payload.url, sent: payload.sent });
      toast.success(payload.sent ? 'Lien envoyé par e-mail' : 'Lien généré', payload.sent ? 'Le compte a reçu son lien.' : 'Copiez-le et transmettez-le au titulaire.');
      refresh();
    },
    onError: (error: ApiError) => toast.error('Lien impossible', error.message),
  });

  const passwordMutation = useMutation({
    mutationFn: (item: AccessRequest) => post<{ password: string; sent: boolean }>(`/platform/access-requests/${item.id}/temp-password`, {}),
    onSuccess: (payload, item) => {
      setResult({ kind: 'motdepasse', request: item, value: payload.password, sent: payload.sent });
      toast.success('Mot de passe temporaire', payload.sent ? 'Le compte a été prévenu par e-mail.' : 'Transmettez-le par téléphone ou SMS.');
      refresh();
    },
    onError: (error: ApiError) => toast.error('Opération impossible', error.message),
  });

  const resolveMutation = useMutation({
    mutationFn: (item: AccessRequest) => post(`/platform/access-requests/${item.id}/resolve`, {}),
    onSuccess: () => { toast.success('Demande close'); refresh(); },
    onError: (error: ApiError) => toast.error('Clôture impossible', error.message),
  });

  const items = data?.items ?? [];

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      toast.success('Copié', 'Collez le contenu dans votre message.');
    } catch {
      toast.error('Copie impossible', 'Sélectionnez le texte et copiez-le à la main.');
    }
  }

  return (
    <>
      <Card className="mb-16">
        <div className="card-head">
          <div>
            <h3>{__snaT("Demandes d’accès")}</h3>
            <p className="card-sub">
              Comptes qui ont clique sur « Mot de passe oublié » alors que l’e-mail n’a pas pu partir.
              Vous pouvez renvoyer un lien, poser un mot de passe temporaire ou clore la demande.
            </p>
          </div>
          <div className="row gap-8">
            <Badge tone={(data?.counts.open ?? 0) > 0 ? 'warning' : 'success'}>
              {data?.counts.open ?? 0} ouverte(s)
            </Badge>
            <Button size="sm" variant="secondary" icon={RefreshCw} onClick={() => refetch()}>{__snaT("Actualiser")}</Button>
          </div>
        </div>

        <div className="card-body stack gap-12">
          {data?.mail && !data.mail.fromValid && (
            <div className="callout warning">
              <AlertTriangle size={16} />
              <div>
                <strong><StaticText source={"L’expéditeur enregistré n’est pas exploitable"} /></strong>
                <p className="small">
                  <StaticText source={"Corrigez l’adresse d’expédition et vérifiez qu’elle est autorisée par le fournisseur sélectionné."} />
                </p>
              </div>
            </div>
          )}
          {data?.mail.provider === 'resend' && data.sender.resendDev && (
            <div className="callout warning">
              <AlertTriangle size={16} />
              <div>
                <strong><StaticText source={"Expéditeur Resend réservé aux tests"} /></strong>
                <p className="small">
                  <StaticText source={"L’adresse de test @resend.dev est limitée à la boîte du propriétaire de la clé et n’est jamais utilisée pour les destinataires. Les envois aux familles nécessitent un domaine Resend vérifié ou un expéditeur de secours autorisé; sinon, ils échouent."} />
                </p>
              </div>
            </div>
          )}
          {data?.mail.provider === 'resend' && data.sender.providerError && (
            <div className="callout warning">
              <AlertTriangle size={16} />
              <div>
                <strong><StaticText source={"État de l’expéditeur Resend impossible à vérifier"} /></strong>
                <p className="small">
                  <StaticText source={"Vérifiez la clé API et réessayez. Tant que Resend n’a pas confirmé le domaine, ne considérez pas les messages comme livrables."} />{' '}
                  <code>{data.sender.providerError}</code>
                </p>
              </div>
            </div>
          )}
          {data?.mail.provider === 'resend' && data.sender.exists === false && (
            <div className="callout warning">
              <AlertTriangle size={16} />
              <div>
                <strong><StaticText source={"Domaine d’expédition absent du DNS"} /> · {data.sender.domain}</strong>
                <p className="small">
                  <StaticText source={"Resend refusera l’expédition tant qu’un domaine valide ne sera pas enregistré et vérifié. Publiez les enregistrements DKIM/SPF du domaine ou choisissez un expéditeur déjà confirmé. Les messages en échec restent visibles et peuvent être relancés après correction."} />
                </p>
              </div>
            </div>
          )}
          {data?.mail.provider === 'resend' && !data.sender.resendDev && !data.sender.providerError
            && data.sender.exists !== false
            && (data.sender.verified === false || (data.sender.providerChecked && !data.sender.providerStatus)) && (
            <div className="callout warning">
              <AlertTriangle size={16} />
              <div>
                <strong><StaticText source={"Domaine non vérifié dans ce compte Resend"} /></strong>
                <p className="small">
                  <StaticText source={"Resend n’acceptera pas les envois depuis ce domaine tant qu’il n’est pas vérifié. Publiez les enregistrements DKIM/SPF indiqués dans Resend ou choisissez un domaine/expéditeur de secours autorisé. Les messages en échec peuvent être relancés après correction."} />
                </p>
              </div>
            </div>
          )}
          {data?.advice && (
            <div className="small muted row gap-6"><ShieldQuestion size={14} /> {data.advice}</div>
          )}

          <div className="row gap-8">
            <Button size="sm" variant={status === 'ouverte' ? 'primary' : 'ghost'} onClick={() => setStatus('ouverte')}>Ouvertes</Button>
            <Button size="sm" variant={status === 'toutes' ? 'primary' : 'ghost'} onClick={() => setStatus('toutes')}>Toutes</Button>
          </div>

          {isLoading && <TableSkeleton rows={3} cols={4} />}
          {isError && (
            <EmptyState icon={AlertTriangle} title={__snaT("Chargement impossible")} action={<Button onClick={() => refetch()}>{__snaT("Réessayer")}</Button>} />
          )}
          {!isLoading && !isError && items.length === 0 && (
            <EmptyState
              icon={KeyRound}
              title="Aucune demande en attente"
              description="Les liens de réinitialisation partent tout seuls dès qu’un fournisseur e-mail fonctionne."
            />
          )}
          {!isLoading && !isError && items.length > 0 && (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>{__snaT("Compte")}</th>
                    <th>{__snaT("Établissement")}</th>
                    <th>Demandée le</th>
                    <th>Tentatives</th>
                    <th>{__snaT("Statut")}</th>
                    <th aria-label={__snaT("Actions")} />
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <div className="cell-main">{item.name ?? item.email}</div>
                        <div className="cell-sub">{item.email}</div>
                      </td>
                      <td className="small">{item.tenantName ?? '—'}</td>
                      <td className="small muted">{formatDateTime(item.createdAt)}</td>
                      <td>{item.attempts}</td>
                      <td>
                        <Badge tone={item.status === 'ouverte' ? 'warning' : 'success'}>
                          {item.status === 'ouverte' ? 'Ouverte' : 'Traitée'}
                        </Badge>
                      </td>
                      <td>
                        {item.status === 'ouverte' ? (
                          <div className="actions">
                            <Button
                              size="sm"
                              variant="soft"
                              icon={Link2}
                              loading={linkMutation.isPending && linkMutation.variables?.id === item.id}
                              onClick={() => linkMutation.mutate(item)}
                            >
                              Lien
                            </Button>
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={KeyRound}
                              loading={passwordMutation.isPending && passwordMutation.variables?.id === item.id}
                              onClick={() => passwordMutation.mutate(item)}
                            >{<StaticText source={"Mot de passe"} />}</Button>
                            <IconButton icon={Mail} label="Clore la demande" onClick={() => resolveMutation.mutate(item)} />
                          </div>
                        ) : (
                          <span className="tiny muted">{item.resolvedBy ?? '—'}</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {data && (
            <div className="tiny muted">
              Fournisseur : {data.mail.provider ?? 'aucun'} · expéditeur {data.mail.from}
              {data.mail.fallbackUsed ? ` · ${data.mail.fallbackUsed} envoi(s) via l’adresse de secours` : ''}
            </div>
          )}
        </div>
      </Card>

      <Modal
        open={Boolean(result)}
        onClose={() => setResult(null)}
        title={result?.kind === 'lien' ? 'Lien de réinitialisation' : 'Mot de passe temporaire'}
        description={result ? `${result.request.email}${result.sent ? ' · envoyé par e-mail' : ' · à transmettre vous-même'}` : undefined}
        footer={(
          <>
            <Button variant="ghost" onClick={() => setResult(null)}>{__snaT("Fermer")}</Button>
            <Button variant="primary" icon={Copy} onClick={() => result && copy(result.value)}>{<StaticText source={"Copier"} />}</Button>
          </>
        )}
      >
        {result && (
          <div className="stack gap-12">
            <div className="callout">
              {result.kind === 'lien' ? <Link2 size={16} /> : <KeyRound size={16} />}
              <div>
                <strong>{result.kind === 'lien' ? 'Valable 24 heures, à usage unique' : 'À changer dès la première connexion'}</strong>
                <p className="small">
                  {result.sent
                    ? 'Le message est parti : le titulaire n’a rien à faire de plus.'
                    : 'L’e-mail n’est pas parti : transmettez cette information par téléphone, SMS ou WhatsApp.'}
                </p>
              </div>
            </div>
            <div className="code-block" style={{ wordBreak: 'break-all', fontSize: 13 }}>
              {result.value}
            </div>
            <div className="row gap-8">
              <Badge tone={result.sent ? 'success' : 'warning'}>{result.sent ? 'Envoyé' : 'Non envoyé'}</Badge>
              <span className="tiny muted row gap-4"><Check size={12} /> La demande est clôturée.</span>
            </div>
          </div>
        )}
      </Modal>
    </>
  );
}
