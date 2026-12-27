import { useState } from 'react';
import { Download, X } from 'lucide-react';
import { InstallAppButton, useInstall } from './install-app';
import { StaticText } from './static-text';

/**
 * Invitation à installer l'application : visible tant que l'application n'est
 * pas installée, sans bloquer l'accès au site. Refermée, elle revient après
 * 14 jours. Le bouton ouvre l'invite native (Android, ordinateur) ou la procédure
 * à suivre (iPhone, iPad).
 */
const DISMISS_KEY = 'sna.installInviteDismissedAt';
const REMIND_AFTER_MS = 14 * 24 * 60 * 60 * 1000;

function dismissedRecently(): boolean {
  try {
    const at = Number(window.localStorage.getItem(DISMISS_KEY));
    return Number.isFinite(at) && at > 0 && Date.now() - at < REMIND_AFTER_MS;
  } catch {
    return false;
  }
}

export function InstallInvite() {
  const state = useInstall();
  const [dismissed, setDismissed] = useState(dismissedRecently);
  if (state.installed || dismissed) return null;

  const close = () => {
    try { window.localStorage.setItem(DISMISS_KEY, String(Date.now())); } catch { /* stockage indisponible */ }
    setDismissed(true);
  };

  return (
    <aside className="install-invite" aria-label="Installer School Net Academy">
      <span className="install-invite-icon" aria-hidden="true"><Download size={18} /></span>
      <div className="install-invite-text">
        <strong><StaticText source={"Installez School Net Academy"} /></strong>
        <span><StaticText source={"Icône sur l’écran d’accueil, plein écran, démarrage plus rapide."} /></span>
      </div>
      <InstallAppButton variant="primary" size="sm" label="Installer" className="install-invite-action" />
      <button type="button" className="install-invite-close" onClick={close} title="Fermer">
        <X size={16} />
      </button>
    </aside>
  );
}
