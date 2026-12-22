import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../lib/language';
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { CheckCircle2, Clock, AlertTriangle, ArrowRight, Loader2 } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';
import { get, post } from '../lib/api';
import { Logo } from '../components/logo';
import { Button } from '../components/ui';
import { formatDateTime } from '../lib/format';

type SubscriptionState = {
  found: boolean;
  status: 'paye' | 'en_attente' | 'echec';
  tenantName: string | null;
  plan: string | null;
  paidUntil: string | null;
  amount: number | null;
  currency: string | null;
  failure?: { code: string | null; message: string | null; at: string } | null;
  check?: string | null;
};

const PLAN_LABEL: Record<string, string> = {
  essentiel: 'Essentiel', pro: 'Pro', universite: 'Université',
};

/**
 * Retour de la page de paiement Monerails.
 *
 * Le paiement est confirmé par le webhook, et contrôlé en secours auprès de
 * Monerails par le serveur : on interroge donc l'état quelques secondes (un
 * opérateur peut mettre 5 à 30 secondes), puis on affiche le résultat.
 */
export function PaymentReturn({ cancelled = false }: { cancelled?: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const [params] = useSearchParams();
  const reference = params.get('ref') ?? '';
  const [tries, setTries] = useState(0);

  const { data, isFetching } = useQuery({
    queryKey: ['subscription-state', reference, tries],
    queryFn: async () => {
      /*
       * Toutes les 30 secondes, on demande au serveur de vérifier le paiement
       * directement auprès de Monerails : si le webhook est refusé ou retardé,
       * l'abonnement s'active quand même — sur la foi du prestataire, jamais sur
       * celle du navigateur.
       */
      if (tries % 6 === 0 && tries < 24) {
        await post<{ status: string }>(`/public/subscription/${encodeURIComponent(reference)}/confirm`).catch(() => null);
      }
      return get<SubscriptionState>(`/public/subscription/${encodeURIComponent(reference)}`);
    },
    enabled: Boolean(reference) && !cancelled,
    refetchInterval: (query) => {
      const state = query.state.data?.status;
      // On arrête d'interroger dès que le paiement est définitif (2 minutes max).
      if (!state || state === 'paye' || state === 'echec') return false;
      return tries < 24 ? 5000 : false;
    },
  });

  useEffect(() => {
    if (!isFetching) setTries((value) => value + 1);
  }, [isFetching]);

  const status = cancelled ? 'echec' : data?.status ?? 'en_attente';
  const planLabel = data?.plan ? __snaT(PLAN_LABEL[data.plan] ?? data.plan) : null;

  return (
    <div className="auth-page">
      <div className="auth-card stack gap-16" style={{ maxWidth: 520 }}>
        <Link to="/"><Logo /></Link>

        {status === 'paye' ? (
          <>
            <div className="row gap-10" style={{ alignItems: 'center' }}>
              <CheckCircle2 size={26} color="var(--success, #15803d)" />
              <h1 style={{ margin: 0, fontSize: 22 }}>Abonnement activé</h1>
            </div>
            <p className="small muted">
              Merci ! Le paiement a été confirmé{data?.tenantName ? ` pour ${data.tenantName}` : ''}.
              {planLabel ? ` Offre ${planLabel}.` : ''}
              {data?.paidUntil ? ` Accès ouvert jusqu'au ${formatDateTime(data.paidUntil)}.` : ''}
            </p>
            <p className="small muted">
              Un reçu vous a été envoyé par e-mail. Vos identifiants d'accès sont ceux choisis lors de
              l'inscription : connectez-vous pour retrouver votre espace.
            </p>
            <div className="row gap-8">
              <Link to="/connexion"><Button variant="primary" icon={ArrowRight}>{__snaT("Se connecter")}</Button></Link>
              <Link to="/"><Button variant="secondary">{__snaT("Retour au site")}</Button></Link>
            </div>
          </>
        ) : status === 'echec' ? (
          <>
            <div className="row gap-10" style={{ alignItems: 'center' }}>
              <AlertTriangle size={26} color="var(--danger, #b91c1c)" />
              <h1 style={{ margin: 0, fontSize: 22 }}>
                {cancelled ? 'Paiement annulé' : 'Paiement non abouti'}
              </h1>
            </div>
            {data?.failure?.message ? (
              <div className="callout danger">
                <AlertTriangle size={16} />
                <div>
                  <strong>Motif donné par l'opérateur</strong>
                  <p className="small">{data.failure.message}</p>
                </div>
              </div>
            ) : null}
            <p className="small muted">
              Aucun montant n'a été débité. Vous pouvez recommencer depuis votre espace
              (<strong>{__snaT("Abonnement")}</strong>) ou en choisissant une offre. Votre essai gratuit reste
              disponible, et vos données sont conservées.
            </p>
            <p className="tiny muted">
              Paiement refusé ? Vérifiez le solde du compte Mobile Money, que le numéro est bien
              enregistré chez cet opérateur, et validez la demande de confirmation (code USSD ou PIN)
              sur le téléphone.
            </p>
            <div className="row gap-8">
              <Link to="/inscription"><Button variant="primary" icon={ArrowRight}>Choisir une offre</Button></Link>
              <Link to="/connexion"><Button variant="secondary">{__snaT("Se connecter")}</Button></Link>
            </div>
          </>
        ) : (
          <>
            <div className="row gap-10" style={{ alignItems: 'center' }}>
              <Clock size={26} color="var(--warning, #b45309)" />
              <h1 style={{ margin: 0, fontSize: 22 }}>Paiement en cours de confirmation</h1>
            </div>
            <p className="small muted">
              L'opérateur confirme le paiement à son rythme (quelques secondes, parfois une minute).
              Cette page se met à jour toute seule — vous pouvez la laisser ouverte.
            </p>
            <div className="row gap-8" style={{ alignItems: 'center' }}>
              <Loader2 size={16} className="spin" />
              <span className="tiny muted">
                {reference ? `Référence ${reference}` : 'Référence manquante'}
              </span>
            </div>
            {data?.status === 'en_attente' && tries >= 12 ? (
              <p className="tiny muted">
                Toujours en attente : si l'argent a été débité, l'activation arrive automatiquement ;
                sinon, recommencez le paiement depuis votre espace.
              </p>
            ) : null}
            <Link to="/"><Button variant="secondary">{__snaT("Retour au site")}</Button></Link>
          </>
        )}
      </div>
    </div>
  );
}
