import { useEffect, useState } from 'react';
import {
  Download, Share, Plus, Smartphone, Monitor, Check, MoreVertical, X,
} from 'lucide-react';
import { Button, Card } from './ui';
import { Modal } from './overlays';
import { useToast } from './toast';
import {
  installState, onInstallStateChange, promptInstall,
} from '../lib/pwa';
import type { InstallState } from '../lib/pwa';
import { StaticText } from './static-text';


/** État d'installation, tenu à jour (invite native acceptée, app déjà installée…). */
export function useInstall() {
  const [state, setState] = useState<InstallState>(() => installState());
  useEffect(() => onInstallStateChange(setState), []);
  return state;
}

const STEPS: Record<InstallState['platform'], { title: string; steps: string[]; note: string }> = {
  ios: {
    title: 'Installer sur iPhone / iPad',
    steps: [
      'Ouvrez cette page dans Safari (l’installation n’est pas proposée depuis Chrome sur iOS).',
      'Touchez le bouton Partager en bas de l’écran.',
      'Choisissez « Sur l’écran d’accueil », puis « Ajouter ».',
    ],
    note: 'L’icône School Net apparaît sur l’écran d’accueil et l’application s’ouvre en plein écran.',
  },
  android: {
    title: 'Installer sur Android',
    steps: [
      'Touchez le menu ⋮ de Chrome (en haut à droite).',
      'Choisissez « Installer l’application » ou « Ajouter à l’écran d’accueil ».',
      'Confirmez : l’icône School Net rejoint vos applications.',
    ],
    note: 'Une fois installée, l’application fonctionne aussi en plein écran, sans barre d’adresse.',
  },
  desktop: {
    title: 'Installer sur ordinateur',
    steps: [
      'Dans Chrome ou Edge, cliquez sur l’icône d’installation dans la barre d’adresse.',
      'Ou ouvrez le menu ⋮ → « Installer School Net Academy ».',
      'Confirmez : l’application s’ouvre dans sa propre fenêtre et s’ajoute au bureau.',
    ],
    note: 'Windows, macOS et Linux sont pris en charge. Sur Mac, l’application apparaît dans le Launchpad.',
  },
};

/**
 * Bouton d'installation : ouvre l'invite native quand elle existe, sinon la
 * procédure manuelle du système (iOS, navigateurs sans API).
 */
export function InstallAppButton({
  variant = 'ghost', size = 'sm', label = 'Installer l’application', className, onInstalled,
}: {
  variant?: 'primary' | 'secondary' | 'ghost'; size?: 'sm' | 'md' | 'lg';
  label?: string; className?: string; onInstalled?: () => void;
}) {
  const state = useInstall();
  const toast = useToast();
  const [helpOpen, setHelpOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (state.installed) return null;

  const handle = async () => {
    if (state.canInstall) {
      setBusy(true);
      const accepted = await promptInstall();
      setBusy(false);
      if (accepted) {
        toast.success('Application installée', 'Retrouvez School Net Academy sur votre écran d’accueil.');
        onInstalled?.();
      }
      return;
    }
    setHelpOpen(true);
  };

  const Icon = state.platform === 'ios' ? Smartphone : state.platform === 'android' ? Smartphone : Monitor;

  return (
    <>
      <Button variant={variant} size={size} icon={Download} className={className} loading={busy} onClick={handle}>
        {label}
      </Button>
      <Modal
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        title={STEPS[state.platform].title}
        description="School Net Academy s’installe comme une application : icône, plein écran, démarrage plus rapide."
        footer={<Button variant="primary" onClick={() => setHelpOpen(false)}>{<StaticText source={"J’ai compris"} />}</Button>}
      >
        <ol className="install-steps">
          {STEPS[state.platform].steps.map((step, index) => (
            <li key={step}>
              <span className="install-step-index">{index + 1}</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
        <div className="callout info" style={{ marginTop: 14 }}>
          <Icon size={17} />
          <div className="small">{STEPS[state.platform].note}</div>
        </div>
      </Modal>
    </>
  );
}

/** Carte d'installation pour les paramètres : état + bouton + procédure. */
export function InstallAppCard() {
  const state = useInstall();
  const info = STEPS[state.platform];

  return (
    <Card className="card-pad">
      <div className="row gap-12" style={{ alignItems: 'flex-start' }}>
        <span className="stat-icon" style={{ flex: 'none' }}>
          {state.platform === 'desktop' ? <Monitor size={19} /> : <Smartphone size={19} />}
        </span>
        <div className="grow">
          <h3 style={{ fontSize: 15 }}>{<StaticText source={"Installer l’application"} />}</h3>
          <p className="small muted" style={{ marginTop: 4 }}>
            {state.installed
              ? 'School Net Academy est déjà installée sur cet appareil.'
              : 'Ordinateur, tablette ou téléphone : installez School Net Academy pour l’ouvrir comme un logiciel, sans navigateur autour.'}
          </p>
        </div>
        {state.installed
          ? <span className="badge badge-success row gap-6"><Check size={13} />{<StaticText source={" Installée"} />}</span>
          : <InstallAppButton variant="secondary" label="Installer" />}
      </div>

      {!state.installed && !state.canInstall && (
        <div className="install-steps-block">
          <div className="small strong">{info.title}</div>
          <ol className="install-steps">
            {info.steps.map((step, index) => (
              <li key={step}>
                <span className="install-step-index">{index + 1}</span>
                <span>{step}</span>
              </li>
            ))}
          </ol>
        </div>
      )}
    </Card>
  );
}

/* Clé horodatée : les anciens refus (« sna.install.dismissed ») ne masquent plus le bandeau. */
const DISMISS_KEY = 'sna.install.bannerDismissedAt';
const REMIND_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

function bannerDismissedRecently(): boolean {
  try {
    const at = Number(window.localStorage.getItem(DISMISS_KEY));
    return Number.isFinite(at) && at > 0 && Date.now() - at < REMIND_AFTER_MS;
  } catch {
    return false;
  }
}

/**
 * Bandeau de proposition d'installation, sous l'en-tête de l'application. Il reste
 * visible tant que l'application n'est pas installée ; refermé, il revient après 14 jours.
 */
export function InstallAppBanner() {
  const state = useInstall();
  const [dismissed, setDismissed] = useState(bannerDismissedRecently);
  const [open, setOpen] = useState(false);

  if (state.installed || dismissed) return null;
  if (!state.canInstall && state.platform === 'desktop') return null;

  const close = () => {
    setDismissed(true);
    try { window.localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* stockage indisponible */ }
  };

  return (
    <>
      <div className="install-banner" role="note">
        <span className="install-banner-icon"><Download size={16} /></span>
        <div className="grow">
          <strong>{<StaticText source={"Installer School Net Academy"} />}</strong>
          <div className="tiny muted">
            {state.platform === 'ios'
              ? 'Ajoutez l’application à votre écran d’accueil en deux gestes.'
              : 'Accès en plein écran depuis votre écran d’accueil.'}
          </div>
        </div>
        <Button size="sm" variant="primary" onClick={() => (state.canInstall ? promptInstall() : setOpen(true))}>{<StaticText source={"Installer"} />}</Button>
        <button type="button" className="icon-btn" onClick={close} aria-label="Masquer la proposition d’installation" data-sna-i18n-aria-label={"Masquer la proposition d’installation"}>
          <X size={16} />
        </button>
      </div>

      <Modal
        open={open}
        onClose={() => setOpen(false)}
        title={STEPS[state.platform].title}
        footer={<Button variant="primary" onClick={() => setOpen(false)}>{<StaticText source={"J’ai compris"} />}</Button>}
      >
        <ol className="install-steps">
          {STEPS[state.platform].steps.map((step, index) => (
            <li key={step}>
              <span className="install-step-index">{index + 1}</span>
              <span>{step}</span>
            </li>
          ))}
        </ol>
      </Modal>
    </>
  );
}

/** Raccourci visuel réutilisé dans la page d'accueil publique. */
export function InstallHint() {
  return (
    <div className="row gap-8 wrap">
      <span className="tag"><Share size={12} />{<StaticText source={" Partager"} />}</span>
      <span className="tag"><Plus size={12} />{<StaticText source={" Écran d’accueil"} />}</span>
      <span className="tag"><MoreVertical size={12} />{<StaticText source={" Menu du navigateur"} />}</span>
    </div>
  );
}
