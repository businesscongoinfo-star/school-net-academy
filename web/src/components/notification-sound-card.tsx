import { useEffect, useState } from 'react';
import { BellRing, Play, Smartphone, Volume2, VolumeX } from 'lucide-react';
import { Button, Card } from './ui';
import { StaticText } from './static-text';
import {
  ALARM_TONES,
  getAlarmTone,
  getAlarmVolume,
  isAlarmEnabled,
  isVibrationEnabled,
  playAlarm,
  setAlarmEnabled,
  setAlarmTone,
  setAlarmVolume,
  setVibrationEnabled,
  type AlarmTone,
  type AlarmVolume,
} from '../lib/notification-alarm';
import { disablePush, enablePush, getPushState, type PushState } from '../lib/push';

const VOLUMES: { id: AlarmVolume; label: string }[] = [
  { id: 'faible', label: 'Faible' },
  { id: 'normal', label: 'Normal' },
  { id: 'fort', label: 'Fort' },
];

/**
 * Réglages de la sonnerie des notifications, communs à tous les rôles :
 * activer ou couper, choisir le son, le volume et la vibration, écouter.
 * Les réglages sont mémorisés sur l'appareil et utilisés par la cloche.
 */
export function NotificationSoundCard() {
  const [enabled, setEnabled] = useState(() => isAlarmEnabled());
  const [tone, setTone] = useState<AlarmTone>(() => getAlarmTone());
  const [volume, setVolume] = useState<AlarmVolume>(() => getAlarmVolume());
  const [vibrate, setVibrate] = useState(() => isVibrationEnabled());
  const [push, setPush] = useState<PushState>('checking');
  const [pushBusy, setPushBusy] = useState(false);
  const [pushFailed, setPushFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    void getPushState().then((state) => { if (alive) setPush(state); }).catch(() => { if (alive) setPush('unsupported'); });
    return () => { alive = false; };
  }, []);

  const togglePush = async () => {
    setPushBusy(true);
    setPushFailed(false);
    try {
      if (push === 'on') {
        await disablePush();
        setPush('off');
      } else {
        setPush(await enablePush());
      }
    } catch {
      setPushFailed(true);
    } finally {
      setPushBusy(false);
    }
  };

  const toggleEnabled = () => {
    const next = !enabled;
    setAlarmEnabled(next);
    setEnabled(next);
    // Le clic sur le bouton déverrouille aussi le son du navigateur.
    if (next) playAlarm();
  };

  const chooseTone = (id: AlarmTone) => {
    setAlarmTone(id);
    setTone(id);
    playAlarm();
  };

  const chooseVolume = (id: AlarmVolume) => {
    setAlarmVolume(id);
    setVolume(id);
    playAlarm();
  };

  const toggleVibrate = () => {
    const next = !vibrate;
    setVibrationEnabled(next);
    setVibrate(next);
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
        <Button variant={enabled ? 'secondary' : 'primary'} onClick={toggleEnabled} aria-pressed={enabled}>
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

      <div className={`sound-settings${enabled ? '' : ' is-off'}`}>
        <div className="sound-settings-block">
          <div className="sound-settings-title">{<StaticText source={"Son de l’alarme"} />}</div>
          <div className="sound-choices" role="group" aria-label="Son de l’alarme">
            {(Object.keys(ALARM_TONES) as AlarmTone[]).map((id) => (
              <button
                key={id}
                type="button"
                className="sound-choice"
                aria-pressed={tone === id}
                disabled={!enabled}
                onClick={() => chooseTone(id)}
              >
                <Volume2 size={14} />
                <span>{<StaticText source={ALARM_TONES[id].label} />}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="sound-settings-block">
          <div className="sound-settings-title">{<StaticText source={"Volume"} />}</div>
          <div className="sound-segment" role="group" aria-label="Volume">
            {VOLUMES.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={volume === option.id}
                disabled={!enabled}
                onClick={() => chooseVolume(option.id)}
              >
                {<StaticText source={option.label} />}
              </button>
            ))}
          </div>
        </div>

        <div className="sound-settings-block">
          <div className="sound-settings-title">{<StaticText source={"Vibration sur téléphone"} />}</div>
          <button
            type="button"
            className="sound-choice sound-choice-wide"
            aria-pressed={vibrate}
            disabled={!enabled}
            onClick={toggleVibrate}
          >
            <Smartphone size={14} />
            <span>{vibrate ? <StaticText source={"Activée"} /> : <StaticText source={"Désactivée"} />}</span>
          </button>
        </div>
      </div>

      <div className="sound-settings-block push-settings-block">
        <div className="sound-settings-title">{<StaticText source={"Alertes hors de l’application"} />}</div>
        <p className="small muted" style={{ lineHeight: 1.6 }}>
          {push === 'on' && <StaticText source={"Activées sur cet appareil : la sonnerie retentit même lorsque l’application est fermée."} />}
          {push === 'off' && <StaticText source={"Recevez une alerte système même lorsque l’application est fermée. Le message est générique : aucun nom ni montant n’apparaît sur l’écran verrouillé."} />}
          {push === 'unsupported' && <StaticText source={"Ce navigateur ne permet pas les alertes hors application. La sonnerie fonctionne tant que l’application est ouverte."} />}
          {push === 'ios-install' && <StaticText source={"Sur iPhone et iPad, ajoutez d’abord l’application à l’écran d’accueil (Partager, puis « Sur l’écran d’accueil »), ouvrez-la depuis cette icône, puis activez les alertes."} />}
          {push === 'unconfigured' && <StaticText source={"Les alertes hors application ne sont pas encore activées sur le serveur. La sonnerie fonctionne tant que l’application est ouverte."} />}
          {push === 'denied' && <StaticText source={"Les notifications sont bloquées pour ce site. Autorisez-les dans les réglages du navigateur, puis revenez ici."} />}
          {push === 'checking' && <StaticText source={"Vérification…"} />}
        </p>
        {(push === 'on' || push === 'off') && (
          <Button
            variant={push === 'on' ? 'secondary' : 'primary'}
            onClick={() => void togglePush()}
            loading={pushBusy}
            className="mt-12"
          >
            {push === 'on'
              ? <StaticText source={"Désactiver les alertes hors application"} />
              : <StaticText source={"Activer les alertes hors application"} />}
          </Button>
        )}
        {pushFailed && <p className="error-text mt-8" role="alert">{<StaticText source={"Impossible d’activer les alertes pour le moment. Réessayez."} />}</p>}
      </div>

      <p className="tiny muted mt-12">
        {enabled
          ? <StaticText source={"Sonnerie activée sur cet appareil. Ces réglages sont enregistrés sur cet appareil uniquement."} />
          : <StaticText source={"Sonnerie coupée sur cet appareil : les notifications restent visibles dans la cloche."} />}
      </p>
    </Card>
  );
}
