import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BellRing, CheckCircle2, Smartphone, Terminal, TriangleAlert } from 'lucide-react';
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

export function DunningTab({ settings }: { settings: FinanceSettings | null }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [simulate, setSimulate] = useState<MomoIntent | null>(null);
  const [msisdn, setMsisdn] = useState('');
  const [error, setError] = useState<string | null>(null);

  const dunning = useQuery({
    queryKey: ['finance', 'dunning'],
    queryFn: () => get<{
      enabled: boolean; stages: string[]; upcoming: DunningUpcoming[]; sent: DunningSent[];
      stats: { aRelancer: number; envoyees: number; montantMinor: number };
    }>('/finance/dunning'),
  });

  const momo = useQuery({
    queryKey: ['finance', 'momo'],
    queryFn: () => get<{ providers: MomoProvider[]; items: MomoIntent[]; stats: { total: number; enAttente: number; payes: number; echoues: number } }>(
      '/finance/momo/intents',
    ),
  });

  const runDunning = useMutation({
    mutationFn: () => post<{ sent: number }>('/finance/dunning/run', {}),
    onSuccess: (result) => {
      toast.success(
        result.sent ? `${result.sent} relance(s) envoyée(s)` : 'Aucune relance à envoyer',
        result.sent ? 'SMS et notification in-app aux tuteurs.' : 'Toutes les relances du jour ont déjà été émises.',
      );
      queryClient.invalidateQueries({ queryKey: ['finance', 'dunning'] });
    },
    onError: (mutationError: ApiError) => toast.error('Relances indisponibles', mutationError.message),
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
      invoiceId: simulate?.invoiceId, provider: simulate?.provider, msisdn, amountMinor: simulate?.amountMinor,
    }),
    onSuccess: () => {
      toast.success('Demande relancée');
      setSimulate(null);
      queryClient.invalidateQueries({ queryKey: ['finance', 'momo'] });
    },
    onError: (mutationError: ApiError) => setError(mutationError.message),
  });

  const providers = momo.data?.providers ?? [];
  const simulationMode = providers.every((provider) => !provider.configured);

  return (
    <>
      <div className="stat-grid mb-16">
        <StatCard label="À relancer" value={dunning.data?.stats.aRelancer ?? 0} icon={BellRing} tone="amber"
          foot={`${formatMoney(dunning.data?.stats.montantMinor ?? 0)} en jeu`} loading={dunning.isLoading} />
        <StatCard label="Relances envoyées" value={dunning.data?.stats.envoyees ?? 0} icon={CheckCircle2} tone="info"
          foot="Stades J-7, J et J+7" loading={dunning.isLoading} />
        <StatCard label="Demandes mobile money" value={momo.data?.stats.total ?? 0} icon={Smartphone} tone="violet"
          foot={`${momo.data?.stats.payes ?? 0} payée(s) · ${momo.data?.stats.enAttente ?? 0} en attente`} loading={momo.isLoading} />
        <StatCard label="Mode opérateurs" value={simulationMode ? 'Simulation' : 'Réel'} icon={Terminal}
          tone={simulationMode ? 'amber' : 'info'}
          foot={simulationMode ? 'Aucune clé opérateur configurée' : 'Connecteurs MTN / Airtel / Orange actifs'} />
      </div>

      <Card className="mb-16">
        <SectionHead title="Relances automatiques" action={(
          <Button
            variant="primary"
            icon={BellRing}
            loading={runDunning.isPending}
            disabled={!dunning.data?.enabled}
            onClick={() => runDunning.mutate()}
          >
            Lancer les relances du jour
          </Button>
        )} />
        {!dunning.data?.enabled && (
          <p className="muted-xs mb-12" style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
            <TriangleAlert size={14} /> Les relances sont désactivées dans les réglages financiers.
          </p>
        )}
        {dunning.isLoading ? (
          <TableSkeleton rows={3} cols={5} />
        ) : !dunning.data?.upcoming.length ? (
          <EmptyState icon={CheckCircle2} title="Rien à relancer" description="Aucune facture n’atteint un stade de relance (J-7, J, J+7) aujourd’hui." />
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

        {dunning.data?.sent.length ? (
          <>
            <SectionHead title="Historique des relances" />
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Facture</th><th>{__snaT("Élève")}</th><th>Stade</th><th>Canal</th><th>Message</th><th>Envoyée</th></tr></thead>
                <tbody>
                  {dunning.data.sent.slice(0, 20).map((row) => (
                    <tr key={row.id}>
                      <td>{row.invoiceReference}</td>
                      <td>{row.studentName}</td>
                      <td><Badge tone="neutral">{row.stage}</Badge></td>
                      <td>{row.channel.toUpperCase()}</td>
                      <td className="muted-xs" style={{ maxWidth: 340 }}>{row.body}</td>
                      <td>{formatDateTime(row.createdAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </Card>

      <Card>
        <SectionHead title="Demandes Mobile Money" action={(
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
            title="Aucune demande mobile money"
            description="Depuis une facture, lancez « Mobile money » pour envoyer une demande de paiement au tuteur."
          />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead><tr><th>{__snaT("Référence")}</th><th>{__snaT("Opérateur")}</th><th>Numéro</th><th>{__snaT("Élève")}</th><th className="num">{__snaT("Montant")}</th><th>{__snaT("Statut")}</th><th>Créée</th><th /></tr></thead>
              <tbody>
                {momo.data.items.map((intent) => {
                  const meta = MOMO_STATUS[intent.status] ?? { label: intent.status, tone: 'warning' as const };
                  return (
                    <tr key={intent.id}>
                      <td>{intent.reference}</td>
                      <td>{intent.provider.toUpperCase()}</td>
                      <td>{intent.msisdn ?? '—'}</td>
                      <td>{intent.studentName ?? '—'}</td>
                      <td className="num">{formatMoney(intent.amount)}</td>
                      <td><Badge tone={meta.tone}>{meta.label}</Badge></td>
                      <td>{formatDateTime(intent.createdAt)}</td>
                      <td className="num">
                        {intent.status === 'en_attente' && (
                          <Button size="sm" variant="soft" onClick={() => { setError(null); setSimulate(intent); setMsisdn(intent.msisdn ?? ''); }}>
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
        title="Confirmer la demande mobile money"
        description="En mode simulation, cette action encaisse le paiement et génère le reçu, exactement comme le webhook de l’opérateur."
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
          <Field label="Numéro du payeur" htmlFor="simMsisdn" className="span-2">
            <Input id="simMsisdn" value={msisdn} onChange={(event) => setMsisdn(event.target.value)} />
          </Field>
          {simulationMode && (
            <p className="muted-xs span-2">
              Mode simulation actif : aucune clé opérateur n’est configurée sur le serveur
              (<code>MOMO_MTN_*</code>, <code>MOMO_AIRTEL_*</code>, <code>MOMO_ORANGE_*</code>, <code>MOMO_WEBHOOK_SECRET</code>).
            </p>
          )}
          {!simulationMode && (
            <p className="muted-xs span-2">
              Un opérateur réel est configuré : la confirmation doit venir du webhook signé, sauf si
              <code> MOMO_ALLOW_SIMULATE=1</code>.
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
            Relances {settings?.dunningEnabled ? 'activées' : 'désactivées'}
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
