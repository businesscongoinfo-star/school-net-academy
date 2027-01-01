import { Link } from 'react-router-dom';
import type { User } from '../lib/types';
import { useLanguage, translate } from '../lib/language';

/** Rappel affiché à l'équipe et à la direction quand l'échéance approche (15 jours ou moins). */
export const SUBSCRIPTION_NOTICE_DAYS = 15;

/**
 * Bannière d'échéance d'abonnement. Les familles n'en voient jamais : leur accès
 * reste ouvert à l'échéance. Le blocage de l'équipe est géré par le serveur (402)
 * et par la redirection vers la page d'abonnement.
 */
export function SubscriptionNotice({ user }: { user: User | null }) {
  const language = useLanguage();
  const access = user?.access;
  if (!user || !access || user.role === 'parent' || user.role === 'student') return null;
  // Un agent de la plateforme n'a pas d'abonnement : aucune échéance ni rappel
  // de renouvellement ne le concerne.
  if (user.platformRole) return null;
  if (access.status === 'actif' && typeof access.daysLeft === 'number' && access.daysLeft <= SUBSCRIPTION_NOTICE_DAYS) {
    const days = Math.max(0, access.daysLeft);
    return (
      <div className="callout warning subscription-notice" role="status" lang={language}>
        <div>
          <strong>{translate(language, 'Abonnement bientôt terminé')}</strong>
          <p>{translate(language, 'Votre abonnement se termine dans {days} jour(s). Passé cette date, l’équipe et la direction n’auront plus accès à l’espace ; les familles gardent leur suivi.', { days })}</p>
        </div>
        {user.role === 'admin' && <Link to="/app/abonnement" className="btn btn-sm">{translate(language, 'Renouveler')}</Link>}
      </div>
    );
  }
  if (access.blocked) {
    return (
      <div className="callout warning subscription-notice" role="alert" lang={language}>
        <div>
          <strong>{translate(language, 'Abonnement requis')}</strong>
          <p>{translate(language, 'L’accès de l’équipe est suspendu jusqu’au renouvellement de l’abonnement. Les familles gardent leur espace.')}</p>
        </div>
      </div>
    );
  }
  return null;
}
