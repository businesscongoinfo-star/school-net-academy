import { useState } from 'react';
import { BellRing, Play, Volume2, VolumeX } from 'lucide-react';
import { Button, Card } from './ui';
import { StaticText } from './static-text';
import { isAlarmEnabled, playAlarm, setAlarmEnabled } from '../lib/notification-alarm';

/**
 * Réglage de la sonnerie des notifications, commun à tous les rôles.
 * Le même réglage est utilisé par la cloche : il est mémorisé sur l'appareil.
 */
export function NotificationSoundCard() {
  const [enabled, setEnabled] = useState(() => isAlarmEnabled());

  const toggle = () => {
    const next = !enabled;
    setAlarmEnabled(next);
    setEnabled(next);
    // Le clic sur le bouton déverrouille aussi le son du navigateur.
    if (next) playAlarm();
  };

  return (
    <Card className="card-pad notification-sound-card">
      <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
        <span className="stat-icon" style={{ width: 46, height: 46, borderRadius: 13 }}>
          {enabled ? <BellRing size={22} /> : <VolumeX size={22} />}
        </span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <h3 style={{ fontSize: 16 }}>{<StaticText source={"Sonnerie des notifications"} />}</h3>
          <p className="small muted" style={{ marginTop: 4, lineHeight: 1.6 }}>
            {<StaticText source={"Une alarme sonore signale chaque nouvelle notification, sur tous les tableaux de bord. Le son ne fonctionne que lorsque l’application est ouverte, et après un premier geste sur la page (clic ou toucher)."} />}
          </p>
        </div>
      </div>

      <div className="row gap-12 wrap mt-16" style={{ alignItems: 'center' }}>
        <Button
          variant={enabled ? 'secondary' : 'primary'}
          onClick={toggle}
          aria-pressed={enabled}
        >
          {enabled ? <VolumeX size={15} /> : <Volume2 size={15} />}
          {enabled
            ? <StaticText source={"Couper la sonnerie"} />
            : <StaticText source={"Activer la sonnerie"} />}
        </Button>
        <Button variant="ghost" onClick={() => playAlarm()} disabled={!enabled}>
          <Play size={15} />
          {<StaticText source={"Écouter l’alarme"} />}
        </Button>
      </div>
      <p className="tiny muted mt-12">
        {enabled
          ? <StaticText source={"Sonnerie activée sur cet appareil."} />
          : <StaticText source={"Sonnerie coupée sur cet appareil : les notifications restent visibles dans la cloche."} />}
      </p>
    </Card>
  );
}
