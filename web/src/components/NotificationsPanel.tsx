import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Bell, CheckCircle2, Info, Mail, MessageSquare, Save } from 'lucide-react';
import { get, put, ApiError } from '../lib/api';
import { Badge, Button, Card, Field, Input, SkeletonLine } from './ui';
import { useToast } from './toast';
import { StaticText } from './static-text';


type Event = { kind: string; label: string; description: string };
type Channel = { ready: boolean; provider: string | null } & Record<string, unknown>;
type Matrix = Record<string, { email: boolean; sms: boolean; whatsapp: boolean }>;

type Response = {
  events: Event[];
  matrix: Matrix;
  channels: {
    email: Channel & { from: string; fromValid: boolean; fallbackFrom: string | null; smtp: { host: string; port: number; user: string } };
    sms: Channel & { sender: string; configured?: boolean; serviceEnabled?: boolean; subscriptionActive?: boolean };
    whatsapp: Channel & { from: string | null; configured?: boolean; serviceEnabled?: boolean };
  };
  mail: { configured: boolean; provider: string | null; from: string; lastSentAt: string | null; counts: { sent: number; pending: number; failed: number } };
  canEdit: boolean;
};

/**
 * Notifications automatiques des familles.
 *
 * Un établissement peut couper les canaux optionnels par événement ; les
 * e-mails et SMS de pointage sont obligatoires. L'écran montre l'état réel des canaux (aucune promesse en
 * l'air : on indique le fournisseur, l'expéditeur et l'adresse de secours).
 */
export function NotificationsPanel() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['notifications', 'settings'],
    queryFn: () => get<Response>('/notifications/settings'),
  });
  const [matrix, setMatrix] = useState<Matrix>({});
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (data?.matrix && !dirty) setMatrix(data.matrix);
  }, [data, dirty]);

  const save = useMutation({
    mutationFn: () => put('/notifications/settings', { matrix }),
    onSuccess: () => {
      setDirty(false);
      queryClient.invalidateQueries({ queryKey: ['notifications', 'settings'] });
      toast.success('Notifications enregistrées', 'Les prochains envois suivent ces réglages.');
    },
    onError: (error: ApiError) => toast.error('Enregistrement impossible', error.message),
  });

  if (isLoading) {
    return <Card className="card-pad stack gap-10"><SkeletonLine /><SkeletonLine width="70%" /><SkeletonLine width="40%" /></Card>;
  }
  if (isError || !data) {
    return (
      <Card className="card-pad">
        <div className="row gap-10"><AlertTriangle size={16} />{<StaticText source={" Paramètres indisponibles."} />}</div>
        <Button className="mt-12" onClick={() => refetch()}>{<StaticText source={"Réessayer"} />}</Button>
      </Card>
    );
  }

  const toggle = (kind: string, channel: 'email' | 'sms' | 'whatsapp') => {
    setDirty(true);
    setMatrix((current) => ({
      ...current,
      [kind]: { ...current[kind], [channel]: !current[kind]?.[channel] },
    }));
  };

  const email = data.channels.email;
  const sms = data.channels.sms;
  const whatsapp = data.channels.whatsapp;
  const smsSubscriptionActive = sms.subscriptionActive !== false;
  const messagingEnabled = sms.serviceEnabled !== false && whatsapp.serviceEnabled !== false;

  return (
    <div className="stack gap-16">
      <Card className="card-pad">
        <div className="row gap-10" style={{ alignItems: 'flex-start' }}>
          <span className="stat-icon" style={{ flex: 'none' }}><Bell size={17} /></span>
          <div className="grow">
            <h3 style={{ fontSize: 15 }}>{<StaticText source={"Notifications automatiques des familles"} />}</h3>
            <p className="small muted" style={{ marginTop: 4 }}>{<StaticText source={"Les e-mails et SMS de pointage (présent, absent, retard, excusé) sont toujours requis. Réglez ici les autres événements; WhatsApp est désactivé par défaut."} />}</p>
          </div>
          <Badge tone="primary">{data.events.length}{<StaticText source={" événements"} />}</Badge>
        </div>
      </Card>

      <div className="grid mobile-stack-grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 14 }}>
        <Card className="card-pad">
          <div className="row gap-10">
            <span className={`status-dot ${email.ready ? 'on' : 'off'}`} />
            <div className="grow">
              <div className="strong">{<StaticText source={"E-mail"} />}</div>
              <div className="tiny muted">
                {email.ready ? `Fournisseur ${email.provider}` : 'Aucun fournisseur actif'}
              </div>
            </div>
            <Badge tone={email.ready ? 'success' : 'warning'}>{email.ready ? 'Actif' : 'À configurer'}</Badge>
          </div>
          <div className="tiny muted mt-10" style={{ lineHeight: 1.7 }}>{<StaticText source={"Expéditeur : "} />}<strong>{email.from}</strong><br />
            {email.fromValid === false && <>{<StaticText source={"Adresse incomplète — secours : "} />}{email.fallbackFrom}<br /></>}
            {email.smtp?.host && <>{<StaticText source={"SMTP : "} />}{email.smtp.host}:{email.smtp.port}<br /></>}{<StaticText source={"Envoyés "} />}{data.mail.counts.sent}{<StaticText source={" · en attente "} />}{data.mail.counts.pending}{<StaticText source={" · échecs "} />}{data.mail.counts.failed}
          </div>
        </Card>

        <Card className="card-pad">
          <div className="row gap-10">
            <span className={`status-dot ${messagingEnabled && smsSubscriptionActive && sms.ready ? 'on' : 'off'}`} />
            <div className="grow">
              <div className="strong">{<StaticText source={"SMS"} />}</div>
              <div className="tiny muted">
                {!messagingEnabled
                  ? <StaticText source={"Arrêt global par le super-administrateur"} />
                  : !smsSubscriptionActive
                    ? <StaticText source={"Abonnement payé actif requis"} />
                    : sms.ready ? `Passerelle ${sms.provider}` : 'Mode simulation'}
              </div>
            </div>
            <Badge tone={!messagingEnabled || !smsSubscriptionActive ? 'warning' : sms.ready ? 'success' : 'neutral'}>
              {!messagingEnabled
                ? <StaticText source={"Arrêté"} />
                : !smsSubscriptionActive
                  ? <StaticText source={"Abonnement requis"} />
                  : sms.ready ? 'Actif' : 'Simulation'}
            </Badge>
          </div>
          <div className="tiny muted mt-10" style={{ lineHeight: 1.7 }}>
            {!messagingEnabled
              ? <StaticText source={"Le super-administrateur a suspendu les SMS et WhatsApp; aucun message ne sera transmis au fournisseur."} />
              : !smsSubscriptionActive
                ? <StaticText source={"Les SMS sont réservés aux établissements ayant un abonnement payé et actif. Les messages bloqués ne seront pas envoyés après la souscription."} />
                : sms.ready
                  ? <>{<StaticText source={"Expéditeur « "} />}{sms.sender}{<StaticText source={" » : les messages sont transmis au fournisseur et peuvent être facturés."} />}</>
                  : <>{<StaticText source={"Sans passerelle, les SMS sont journalisés (aucun coût, aucun envoi). Ajoutez un opérateur dans la super administration pour les activer."} />}</>}
          </div>
        </Card>

        <Card className="card-pad">
          <div className="row gap-10">
            <span className={`status-dot ${messagingEnabled && whatsapp.ready ? 'on' : 'off'}`} />
            <div className="grow">
              <div className="strong">WhatsApp</div>
              <div className="tiny muted">
                {!messagingEnabled ? <StaticText source={"Arrêt global par le super-administrateur"} /> : whatsapp.ready ? 'Twilio' : 'Non configuré'}
              </div>
            </div>
            <Badge tone={!messagingEnabled ? 'warning' : whatsapp.ready ? 'success' : 'warning'}>
              {!messagingEnabled ? <StaticText source={"Arrêté"} /> : whatsapp.ready ? 'Actif' : 'À configurer'}
            </Badge>
          </div>
          <div className="tiny muted mt-10" style={{ lineHeight: 1.7 }}>
            {!messagingEnabled
              ? <StaticText source={"Le super-administrateur a suspendu les SMS et WhatsApp; aucun message ne sera transmis au fournisseur."} />
              : whatsapp.ready
                ? <>Expéditeur WhatsApp : <strong>{whatsapp.from}</strong></>
                : 'Les messages WhatsApp sont désactivés tant que Twilio n’est pas configuré dans la plateforme.'}
          </div>
        </Card>
      </div>

      <Card>
        <div className="card-head">
          <div>
            <h3>{<StaticText source={"Événements"} />}</h3>
            <p className="card-sub">{<StaticText source={"Chaque ligne s’applique immédiatement aux prochains envois."} />}</p>
          </div>
          {data.canEdit && (
            <Button
              variant="primary"
              icon={Save}
              loading={save.isPending}
              disabled={!dirty}
              onClick={() => save.mutate()}
            >{<StaticText source={"Enregistrer"} />}</Button>
          )}
        </div>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>{<StaticText source={"Événement"} />}</th>
                <th style={{ width: 110 }}>{<StaticText source={"E-mail"} />}</th>
                <th style={{ width: 110 }}>{<StaticText source={"SMS"} />}</th>
                <th style={{ width: 130 }}>WhatsApp</th>
              </tr>
            </thead>
            <tbody>
              {data.events.map((event) => {
                const requiredAttendance = event.kind === 'absence';
                const row = matrix[event.kind] ?? { email: true, sms: true, whatsapp: false };
                return (
                  <tr key={event.kind}>
                    <td>
                      <div className="cell-main">{event.label}</div>
                      <div className="cell-sub">{event.description}</div>
                    </td>
                    <td>
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={requiredAttendance || row.email}
                          disabled={!data.canEdit || requiredAttendance}
                          onChange={() => toggle(event.kind, 'email')}
                        />
                        <span className="tiny">{requiredAttendance
                          ? <StaticText source={"Obligatoire"} /> : row.email ? 'Envoyé' : 'Coupé'}</span>
                      </label>
                    </td>
                    <td>
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={requiredAttendance || row.sms}
                          disabled={!data.canEdit || requiredAttendance}
                          onChange={() => toggle(event.kind, 'sms')}
                        />
                        <span className="tiny">{requiredAttendance
                          ? <StaticText source={"Obligatoire"} /> : row.sms ? 'Envoyé' : 'Coupé'}</span>
                      </label>
                    </td>
                    <td>
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={row.whatsapp}
                          disabled={!data.canEdit}
                          onChange={() => toggle(event.kind, 'whatsapp')}
                        />
                        <span className="tiny">{row.whatsapp ? 'Envoyé' : 'Coupé'}</span>
                      </label>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>

      <Card className="card-pad">
        <div className="row gap-8" style={{ alignItems: 'flex-start' }}>
          <Info size={15} style={{ color: 'var(--primary)', marginTop: 2 }} />
          <div className="small muted" style={{ lineHeight: 1.75 }}>
            <strong style={{ color: 'var(--ink)' }}>{<StaticText source={"Des e-mails gratuits, sans abonnement."} />}</strong>{' '}{<StaticText source={"Resend offre 3 000 messages par mois (déjà en place) ; un compte Gmail avec mot de passe d’application fonctionne aussi en SMTP, tout comme Brevo ou Mailjet en offre gratuite. Les messages non partis restent dans le journal de la super administration (Intégrations), d’où ils peuvent être relancés tant que le contenu est conservé (30 jours)."} />}</div>
        </div>
      </Card>
    </div>
  );
}
