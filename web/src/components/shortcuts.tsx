import { Keyboard } from 'lucide-react';
import { Modal } from './overlays';
import { StaticText } from './static-text';


/**
 * Aide-mémoire des raccourcis clavier (touche « ? »).
 * Un logiciel de gestion se doit d'être pilotable au clavier.
 */
const GROUPS: { title: string; rows: { keys: string[]; label: string }[] }[] = [
  {
    title: 'Navigation',
    rows: [
      { keys: ['Ctrl', 'K'], label: 'Recherche globale' },
      { keys: ['⌘', 'K'], label: 'Recherche globale (Mac)' },
      { keys: ['/'], label: 'Ouvrir la recherche' },
      { keys: ['↑', '↓'], label: 'Parcourir les résultats' },
      { keys: ['↵'], label: 'Ouvrir le résultat' },
      { keys: ['Échap'], label: 'Fermer une fenêtre' },
    ],
  },
  {
    title: 'Aide & interface',
    rows: [
      { keys: ['?'], label: 'Afficher cette aide' },
      { keys: ['Tab'], label: 'Élément suivant' },
      { keys: ['Maj', 'Tab'], label: 'Élément précédent' },
    ],
  },
];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Raccourcis clavier" data-sna-i18n-title={"Raccourcis clavier"}
      description="Travaillez plus vite : la plateforme se pilote entièrement au clavier."
    >
      <div className="stack gap-18">
        {GROUPS.map((group) => (
          <div key={group.title}>
            <div className="row gap-8 small strong" style={{ marginBottom: 6 }}>
              <Keyboard size={14} /> {group.title}
            </div>
            <div className="shortcuts-grid">
              {group.rows.map((row) => (
                <div key={row.label} className="shortcuts-row">
                  <span>{row.label}</span>
                  <span className="keys">
                    {row.keys.map((key) => <kbd key={key}>{key}</kbd>)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
        <div className="tiny muted">{<StaticText source={"Astuce : depuis n’importe quel écran, tapez "} />}<kbd>?</kbd>{<StaticText source={" pour rouvrir cette liste."} />}</div>
      </div>
    </Modal>
  );
}
