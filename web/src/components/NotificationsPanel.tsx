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

const FAMILY_SMS_EVENTS = new Set(['absence', 'paiement', 'annonce', 'communique']);
const FIXED_EVENT_COPY: Record<string, { label: string; description: string }> = {
  annonce: { label: 'Annonce de l’établissement', description: 'Communication collective.' },
  communique: {
    label: 'Communiqué de l’établissement',
    description: 'Information officielle adressée aux familles.',
  },
};

type Response = {
  events: Event[];
  matrix: Matrix;
  parentSmsEnabled: boolean;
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
 * Les e-mails aux parents restent activés pour tous les événements. L'école
 * contrôle les SMS parentaux au moyen d'un interrupteur général et des catégories
 * autorisées; le personnel et les SMS confidentiels d'identifiants restent hors de ce contrôle.
 */
export function NotificationsPanel() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['notifications', 'settings'],
    queryFn: () => get<Response>('/notifications/settings'),
  });
  const [matrix, setMatrix] = useState<Matrix>({});
  const [parentSmsEnabled, setParentSmsEnabled] = useState(true);
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    if (data?.matrix && !dirty) {
      setMatrix(data.matrix);
      setParentSmsEnabled(data.parentSmsEnabled !== false);
    }
  }, [data, dirty]);

  const save = useMutation({
    mutationFn: () => put<{ matrix: Matrix; parentSmsEnabled: boolean }>('/notifications/settings', { matrix, parentSmsEnabled }),
    onSuccess: (saved) => {
      setMatrix(saved.matrix);
      setParentSmsEnabled(saved.parentSmsEnabled !== false);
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

  const toggle = (kind: string, channel: 'sms' | 'whatsapp') => {
    setDirty(true);
    setMatrix((current) => ({
      ...current,
      [kind]: { ...current[kind], [channel]: !current[kind]?.[channel] },
    }));
  };

  const toggleParentSms = () => {
    setDirty(true);
    setParentSmsEnabled((current) => !current);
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
            <p className="small muted" style={{ marginTop: 4 }}>{<StaticText source={"Les parents reçoivent un e-mail pour tous les événements. Les SMS sont limités aux catégories autorisées et WhatsApp reste désactivé par défaut."} />}</p>
          </div>
          <Badge tone="primary">{data.events.length}{<StaticText source={" événements"} />}</Badge>
        </div>
      </Card>

      <Card className="card-pad">
        <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
          <span className="stat-icon" style={{ flex: 'none' }}><MessageSquare size={17} /></span>
          <div className="grow">
            <h3 style={{ fontSize: 14 }}>{<StaticText source={"Envoi des SMS aux parents"} />}</h3>
            <p className="small muted" style={{ marginTop: 4 }}>
              {<StaticText source={"L’administrateur de l’établissement peut suspendre ou reprendre manuellement les SMS de notification destinés aux parents."} />}
            </p>
            <p className="tiny muted" style={{ marginTop: 6 }}>
              {<StaticText source={"Ce réglage ne concerne pas les SMS au personnel ni les SMS transactionnels d’identifiants parent."} />}
            </p>
          </div>
          <label className="checkbox" style={{ flex: 'none' }}>
            <input
              type="checkbox"
              checked={parentSmsEnabled}
              disabled={!data.canEdit}
              onChange={toggleParentSms}
            />
            <span className="tiny">{parentSmsEnabled
              ? <StaticText source={"Activés"} /> : <StaticText source={"Suspendus"} />}</span>
          </label>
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
            {email.fromValid === false && <><StaticText source={"Adresse d’expédition incomplète : configurez une adresse valide et autorisée chez le fournisseur."} /><br /></>}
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
                const smsAuthorized = FAMILY_SMS_EVENTS.has(event.kind);
                const row = matrix[event.kind] ?? {
                  email: true, sms: smsAuthorized, whatsapp: false,
                };
                const eventCopy = FIXED_EVENT_COPY[event.kind];
                const smsEnabled = smsAuthorized && (requiredAttendance || row.sms);
                return (
                  <tr key={event.kind}>
                    <td>
                      <div className="cell-main">{eventCopy
                        ? <StaticText source={eventCopy.label} /> : event.label}</div>
                      <div className="cell-sub">{eventCopy
                        ? <StaticText source={eventCopy.description} /> : event.description}</div>
                    </td>
                    <td>
                      <label className="checkbox">
                        <input type="checkbox" checked disabled />
                        <span className="tiny"><StaticText source={"Toujours envoyé"} /></span>
                      </label>
                    </td>
                    <td>
                      <label className="checkbox">
                        <input
                          type="checkbox"
                          checked={smsEnabled}
                          disabled={!data.canEdit || !smsAuthorized || requiredAttendance}
                          onChange={() => toggle(event.kind, 'sms')}
                        />
                        <span className="tiny">{!smsAuthorized
                          ? <StaticText source={"Non autorisé"} />
                          : requiredAttendance
                            ? <StaticText source={"Géré par l’interrupteur général"} />
                            : !parentSmsEnabled
                              ? <StaticText source={"Suspendu par l’interrupteur général"} />
                              : row.sms ? <StaticText source={"Activé"} /> : <StaticText source={"Coupé"} />}</span>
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
                        <span className="tiny">{row.whatsapp
                          ? <StaticText source={"Activé"} /> : <StaticText source={"Coupé"} />}</span>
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
            <strong style={{ color: 'var(--ink)' }}>{<StaticText source={"Limites d’envoi e-mail"} />}</strong>{' '}{<StaticText source={"L’envoi dépend d’un fournisseur et d’un expéditeur autorisé. Resend exige un domaine vérifié; @resend.dev ne peut pas servir aux destinataires. Le SMTP peut être bloqué par l’hébergeur; configurez un relais HTTPS ou un fournisseur adapté. « Envoyé » signifie accepté par le relais, pas reçu. Les échecs ordinaires sont relançables au plus 30 jours; les liens et identifiants sensibles doivent être régénérés."} />}</div>
        </div>
      </Card>
    </div>
  );
}
