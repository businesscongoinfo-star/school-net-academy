import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, CheckCircle2, RotateCw, Smartphone, Terminal, TriangleAlert } from 'lucide-react';
import { get, post, ApiError } from '../../lib/api';
import { formatDate, formatDateTime, formatMoney } from '../../lib/format';
import {
  Badge, Button, Card, EmptyState, Field, Input, SectionHead, StatCard, TableSkeleton,
} from '../../components/ui';
import { Modal } from '../../components/overlays';
import { useToast } from '../../components/toast';
import {
  MOMO_STATUS, type DunningSent, type DunningUpcoming, type FinanceSettings, type MomoIntent, type MomoProvider,
} from './types';
import { StaticText } from '../../components/static-text';

const DUNNING_STATUS: Record<string, { label: string; tone: 'success' | 'warning' | 'danger' | 'neutral' | 'info' }> = {
  envoye: { label: 'Accepté par le transport', tone: 'success' },
  en_attente: { label: 'En attente', tone: 'warning' },
  en_cours: { label: 'En cours', tone: 'info' },
  partiel: { label: 'Partiel', tone: 'warning' },
  echec: { label: 'Échec', tone: 'danger' },
  simule: { label: 'Simulation', tone: 'neutral' },
  bloque_abonnement: { label: 'Abonnement requis', tone: 'danger' },
  aucun_destinataire: { label: 'Destinataire absent', tone: 'danger' },
};

const DUNNING_CHANNEL_STATUS: Record<string, string> = {
  envoye: 'accepté', en_attente: 'en attente', en_cours: 'en cours', partiel: 'partiel',
  echec: 'échec', simule: 'simulation', bloque_abonnement: 'abonnement requis',
  aucun_destinataire: 'destinataire absent',
};

export function DunningTab({ settings }: { settings: FinanceSettings | null }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [simulate, setSimulate] = useState<MomoIntent | null>(null);
  const [error, setError] = useState<string | null>(null);

  const dunning = useQuery({
    queryKey: ['finance', 'dunning'],
    queryFn: () => get<{
      enabled: boolean; automaticEnabled: boolean; stages: string[];
      upcoming: DunningUpcoming[]; automaticUpcoming: (DunningUpcoming & { scheduledFor: string })[];
      sent: DunningSent[];
      stats: { aRelancer: number; envoyees: number; enAttente: number; echecs: number; montantMinor: number };
    }>('/finance/dunning'),
  });

  const momo = useQuery({
    queryKey: ['finance', 'momo'],
    queryFn: () => get<{ providers: MomoProvider[]; items: MomoIntent[]; stats: { total: number; enAttente: number; payes: number; echoues: number } }>(
      '/finance/momo/intents',
    ),
  });

  const runDunning = useMutation({
    mutationFn: () => post<{ attempted: number; sent: number; queued: number; failed: number; simulated: number }>(
      '/finance/dunning/run', {},
    ),
    onSuccess: (result) => {
      const detail = `${result.sent} acceptée(s) par le transport · ${result.queued} en attente · ${result.failed} à vérifier · ${result.simulated} simulée(s). L’acceptation par le transport ne confirme pas la remise au destinataire.`;
      toast.success(
        result.attempted ? `${result.attempted} tentative(s) enregistrée(s)` : 'Aucune nouvelle relance',
        result.attempted ? detail : 'Aucune facture éligible ou les stades du jour ont déjà été traités.',
      );
      queryClient.invalidateQueries({ queryKey: ['finance', 'dunning'] });
    },
    onError: (mutationError: ApiError) => toast.error('Relances indisponibles', mutationError.message),
  });

  const retryDunning = useMutation({
    mutationFn: (id: string) => post<{ message: DunningSent }>(`/finance/dunning/${id}/retry`, {}),
    onSuccess: (result) => {
      const item = result.message;
      toast.success('Nouvelle tentative enregistrée', `E-mail : ${item.emailStatus ?? '—'} · SMS : ${item.smsStatus ?? '—'}.`);
      queryClient.invalidateQueries({ queryKey: ['finance', 'dunning'] });
    },
    onError: (mutationError: ApiError) => toast.error('Reprise impossible', mutationError.message),
  });

  const confirmIntent = useMutation({
    mutationFn: (id: string) => post<{ receipt?: { number: string } }>(`/finance/momo/intents/${id}/simulate`, {}),
    onSuccess: (result) => {
      toast.success('Paiement confirmé', result.receipt ? `Reçu ${result.receipt.number}` : 'Intention confirmée.');
      setSimulate(null);
      queryClient.invalidateQueries({ queryKey: ['finance'] });
      queryClient.invalidateQueries({ queryKey: ['payments'] });
    },
    onError: (mutationError: ApiError) => setError(mutationError.message),
  });

  const newRequest = useMutation({
    mutationFn: () => post<{ intent: MomoIntent }>('/finance/momo/intents', {
      invoiceId: simulate?.invoiceId, provider: 'monerails',
      amountMinor: simulate?.principalMinor ?? simulate?.amountMinor,
      operator: simulate?.operator ?? 'MTN',
    }),
    onSuccess: () => {
      toast.success('Demande relancée via Monerails');
      setSimulate(null);
      queryClient.invalidateQueries({ queryKey: ['finance', 'momo'] });
    },
    onError: (mutationError: ApiError) => setError(mutationError.message),
  });

  const providers = momo.data?.providers ?? [];
  const simulationMode = !providers.some((provider) => provider.code === 'monerails' && provider.configured);

  return (
    <>
      <div className="stat-grid mb-16">
        <StatCard label="À relancer" value={dunning.data?.stats.aRelancer ?? 0} icon={BellRing} tone="amber"
          foot={`${formatMoney(dunning.data?.stats.montantMinor ?? 0)} en jeu`} loading={dunning.isLoading} />
        <StatCard label="Acceptées par transport" value={dunning.data?.stats.envoyees ?? 0} icon={CheckCircle2} tone="info"
          foot={`${dunning.data?.stats.enAttente ?? 0} en attente · ${dunning.data?.stats.echecs ?? 0} à vérifier`} loading={dunning.isLoading} />
        <StatCard label="Demandes en ligne" value={momo.data?.stats.total ?? 0} icon={Smartphone} tone="violet"
          foot={`${momo.data?.stats.payes ?? 0} payée(s) · ${momo.data?.stats.enAttente ?? 0} en attente`} loading={momo.isLoading} />
        <StatCard label="Mode en ligne" value={simulationMode ? 'Simulation' : 'Réel'} icon={Terminal}
          tone={simulationMode ? 'amber' : 'info'}
          foot={simulationMode ? 'Clé Monerails non configurée' : 'Monerails est configuré'} />
      </div>

      <Card className="mb-16">
        <SectionHead title="Relances aux familles" action={(
          <Button
            variant="primary"
            icon={BellRing}
            loading={runDunning.isPending}
            disabled={!dunning.data?.enabled}
            onClick={() => runDunning.mutate()}
          >
            Envoyer les relances manuelles
          </Button>
        )} />
        <p className="muted-xs mb-12">
          Le clic manuel envoie un e-mail et un SMS; chaque canal affiche le retour de son transport. La cadence
          automatique, lorsqu’elle est activée dans les réglages, envoie uniquement un e-mail tous les trois jours.
        </p>
        {!dunning.data?.enabled && (
          <p className="muted-xs mb-12" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <TriangleAlert size={14} /> Les relances sont désactivées dans les réglages financiers.
          </p>
        )}
        {dunning.data?.enabled && (
          <p className="muted-xs mb-12" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            {dunning.data.automaticEnabled
              ? 'Relance automatique par e-mail activée : un rappel au plus tous les trois jours après trois jours de retard.'
              : 'Relance automatique par e-mail désactivée; le bouton ci-dessus reste manuel.'}
          </p>
        )}
        {dunning.isLoading ? (
          <TableSkeleton rows={3} cols={5} />
        ) : !dunning.data?.upcoming.length ? (
          <EmptyState icon={CheckCircle2} title="Rien à relancer" description="Aucune facture n’atteint aujourd’hui un stade manuel (J-7, J ou J+7)." />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>Facture</th><th>{__snaT("Élève")}</th><th>Échéance</th><th>Stade</th><th className="num">{__snaT("Solde")}</th></tr></thead>
              <tbody>
                {dunning.data.upcoming.map((row) => (
                  <tr key={row.id}>
                    <td>{row.reference}</td>
                    <td>
                      <div className="cell-main">{row.studentName}</div>
                      <div className="muted-xs">{row.className ?? '—'}</div>
                    </td>
                    <td>{formatDate(row.dueDate)}</td>
                    <td><Badge tone={row.stage === 'J+7' ? 'danger' : row.stage === 'J' ? 'warning' : 'info'}>{row.stage}</Badge></td>
                    <td className="num">{formatMoney(row.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {dunning.data?.automaticEnabled && (
          <div className="mt-16">
            <SectionHead title="Éligibles à la prochaine cadence e-mail" />
            {dunning.data.automaticUpcoming.length
              ? <p className="muted-xs">{dunning.data.automaticUpcoming.length} facture(s) en retard d’au moins trois jours, prêtes pour la prochaine exécution planifiée.</p>
              : <p className="muted-xs">Aucune facture ne remplit actuellement la condition de retard et de délai de trois jours.</p>}
          </div>
        )}

        {dunning.data?.sent.length ? (
          <>
            <SectionHead title="Historique des relances" />
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Facture</th><th>{__snaT("Élève")}</th><th>Cadence / stade</th><th>E-mail</th><th>SMS</th><th>État global</th><th>{<StaticText source={"Message"} />}</th><th>Dernière tentative</th><th /></tr></thead>
                <tbody>
                  {dunning.data.sent.slice(0, 20).map((row) => {
                    const status = DUNNING_STATUS[row.status] ?? { label: row.status, tone: 'neutral' as const };
                    const emailStatus = row.emailStatus ? __snaT(DUNNING_CHANNEL_STATUS[row.emailStatus] ?? row.emailStatus) : '—';
                    const smsStatus = row.smsStatus ? __snaT(DUNNING_CHANNEL_STATUS[row.smsStatus] ?? row.smsStatus) : '—';
                    return (
                      <tr key={row.id}>
                        <td>{row.invoiceReference}</td>
                        <td>{row.studentName}</td>
                        <td><Badge tone="neutral">{row.deliveryMode === 'automatic' ? 'Automatique · 3 jours' : row.stage}</Badge></td>
                        <td>{emailStatus}</td>
                        <td>{row.deliveryMode === 'automatic' ? 'non envoyé' : smsStatus}</td>
                        <td><Badge tone={status.tone}>{__snaT(status.label)}</Badge></td>
                        <td className="muted-xs" style={{ maxWidth: 340 }}>{row.body}</td>
                        <td>{formatDateTime(row.sentAt ?? row.createdAt)}</td>
                        <td className="num">
                          {row.canRetry && (
                            <Button size="sm" variant="soft" icon={RotateCw}
                              loading={retryDunning.isPending && retryDunning.variables === row.id}
                              disabled={retryDunning.isPending}
                              title={row.error ?? 'Réessayer les canaux en échec ou en attente'}
                              onClick={() => retryDunning.mutate(row.id)}>
                              Réessayer
                            </Button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <p className="muted-xs mt-8">« Accepté par le transport » signifie que le fournisseur a accepté l’envoi; ce statut ne confirme pas la livraison au téléphone ou à la boîte du parent.</p>
          </>
        ) : null}
      </Card>

      <Card>
        <SectionHead title="Demandes Monerails" action={(
          <div className="row gap-8">
            {providers.map((provider) => (
              <Badge key={provider.code} tone={provider.configured ? 'success' : 'warning'}>
                {provider.label} · {provider.configured ? 'réel' : 'simulation'}
              </Badge>
            ))}
          </div>
        )} />

        {momo.isLoading ? (
          <TableSkeleton rows={3} cols={5} />
        ) : !momo.data?.items.length ? (
          <EmptyState
            icon={Smartphone}
            title="Aucune demande Monerails"
            description="Depuis une facture, créez une demande de paiement en ligne ; le tuteur règlera sur la page Monerails."
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>{__snaT("Référence")}</th><th>Prestataire</th><th>Numéro</th><th>{__snaT("Élève")}</th><th className="num">{__snaT("Montant")}</th><th>{__snaT("Statut")}</th><th>Créée</th><th /></tr></thead>
              <tbody>
                {momo.data.items.map((intent) => {
                  const meta = MOMO_STATUS[intent.status] ?? { label: intent.status, tone: 'warning' as const };
                  return (
                    <tr key={intent.id}>
                      <td>{intent.reference}</td>
                      <td>{intent.provider === 'monerails' ? 'Monerails' : `${intent.provider.toUpperCase()} (historique)`}</td>
                      <td>{intent.msisdn ?? '—'}</td>
                      <td>{intent.studentName ?? '—'}</td>
                      <td className="num">{formatMoney(intent.amount)}</td>
                      <td><Badge tone={meta.tone}>{__snaT(meta.label)}</Badge></td>
                      <td>{formatDateTime(intent.createdAt)}</td>
                      <td className="num">
                        {intent.status === 'en_attente' && intent.provider === 'monerails' && (
                          <Button size="sm" variant="soft" onClick={() => { setError(null); setSimulate(intent); }}>
                            Confirmer (simulation)
                          </Button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <Modal
        open={Boolean(simulate)}
        onClose={() => setSimulate(null)}
        title="Confirmer la demande Monerails"
        description="En mode simulation, cette action enregistre le paiement et génère le reçu comme une confirmation Monerails."
        footer={(
          <>
            <Button variant="ghost" onClick={() => setSimulate(null)}>{__snaT("Fermer")}</Button>
            <Button variant="secondary" loading={newRequest.isPending} onClick={() => newRequest.mutate()}>
              Relancer la demande
            </Button>
            <Button
              variant="primary"
              loading={confirmIntent.isPending}
              onClick={() => simulate && confirmIntent.mutate(simulate.id)}
            >
              Confirmer le paiement
            </Button>
          </>
        )}
      >
        <div className="form-grid">
          <Field label={__snaT("Référence")} htmlFor="simRef">
            <Input id="simRef" value={simulate?.reference ?? ''} readOnly />
          </Field>
          <Field label={__snaT("Montant")} htmlFor="simAmount">
            <Input id="simAmount" value={simulate ? formatMoney(simulate.amount) : ''} readOnly />
          </Field>
          {simulationMode && (
            <p className="muted-xs span-2">
              Mode simulation actif : aucune clé API Monerails n’est configurée.
            </p>
          )}
          {!simulationMode && (
            <p className="muted-xs span-2">
              Monerails est configuré : la confirmation réelle doit venir de son webhook signé.
            </p>
          )}
          {error && (
            <div className="form-alert span-2">
              {error}
            </div>
          )}
        </div>
      </Modal>

      <Card className="mt-16">
        <SectionHead title="Options de relance" />
        <div className="row gap-12 wrap">
          <Badge tone={settings?.dunningEnabled ? 'success' : 'neutral'}>
            Relances manuelles {settings?.dunningEnabled ? 'autorisées' : 'désactivées'}
          </Badge>
          <Badge tone={settings?.dunningEnabled && settings?.automaticDunningEnabled ? 'success' : 'neutral'}>
            Automatique e-mail {settings?.dunningEnabled && settings?.automaticDunningEnabled ? 'tous les 3 jours' : 'désactivée'}
          </Badge>
          <Badge tone={settings?.blockReportsOnDebt ? 'warning' : 'neutral'}>
            Bulletins {settings?.blockReportsOnDebt ? 'bloqués en cas d’impayé' : 'accessibles malgré un impayé'}
          </Badge>
          <Badge tone="info">Seuil d’impayé : {formatMoney(settings?.debtThresholdMinor ?? 0)}</Badge>
        </div>
      </Card>
    </>
  );
}
