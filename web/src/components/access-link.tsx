import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { Button, Input } from './ui';

/**
 * Lien d'accès sécurisé à usage unique (72 h) : la personne choisit son mot de
 * passe. Aucun mot de passe n'est affiché ni transmis par ce composant.
 */
export type AccessLinkValue = { url: string; expiresAt: string };
export type DeliveryValue = { status?: string | null; error?: string | null } | null | undefined;

function statusText(label: string, delivery: DeliveryValue, channel: 'e-mail' | 'SMS') {
  const status = delivery?.status;
  if (status === 'envoye') return `${label} : ${channel} envoyé.`;
  if (status === 'en_attente') return `${label} : ${channel} en attente de traitement.`;
  if (status === 'simule' || status === 'bloque_abonnement') return `${label} : ${channel} non envoyé (service désactivé pour cet établissement ou passerelle en pause).`;
  if (status === 'non_envoye') return `${label} : aucun contact ${channel === 'SMS' ? 'téléphone' : 'e-mail'} renseigné.`;
  if (status) return `${label} : ${channel} non confirmé. Transmettez le lien par un autre canal.`;
  return null;
}

export function AccessLinkBox({
  access, emailDelivery, smsDelivery, recipientLabel,
}: {
  access: AccessLinkValue;
  emailDelivery?: DeliveryValue;
  smsDelivery?: DeliveryValue;
  recipientLabel: string;
}) {
  const [copied, setCopied] = useState(false);
  const expiry = new Date(access.expiresAt).toLocaleDateString('fr-FR');
  const lines = [statusText(recipientLabel, emailDelivery, 'e-mail'), statusText(recipientLabel, smsDelivery, 'SMS')]
    .filter(Boolean) as string[];

  async function copy() {
    try {
      await navigator.clipboard.writeText(access.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch { /* sélection manuelle du champ */ }
  }

  return (
    <div className="stack gap-10">
      <p className="small muted">
        Le lien est personnel : il permet de choisir un mot de passe, puis expire le {expiry} ou dès son premier usage.
        Un nouveau lien remplace les précédents.
      </p>
      <div className="row gap-8">
        <Input readOnly value={access.url} onFocus={(event) => event.currentTarget.select()} />
        <Button size="sm" variant="secondary" icon={copied ? Check : Copy} onClick={copy}>
          {copied ? 'Copié' : 'Copier'}
        </Button>
      </div>
      {lines.map((line) => <p key={line} className="tiny muted">{line}</p>)}
    </div>
  );
}
