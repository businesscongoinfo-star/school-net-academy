import { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff } from 'lucide-react';
import { Button } from './ui';
import { StaticText } from './static-text';

type Scanner = {
  start: () => Promise<void>;
  stop: () => void;
  destroy: () => void;
};

/** Lecteur vidéo QR : BarcodeDetector natif avec décodeur JavaScript de repli pour les mobiles. */
export function QrCameraButton({
  onCode, disabled = false, label = 'Scanner le QR avec la caméra', hint = 'Placez le code QR dans le cadre.',
}: {
  onCode: (value: string) => void;
  disabled?: boolean;
  label?: string;
  hint?: string;
}) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  useEffect(() => {
    if (!open) return undefined;
    let stopped = false;
    let detected = false;
    let scanner: Scanner | null = null;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('La caméra nécessite un navigateur compatible et une connexion sécurisée.');
        setOpen(false);
        return;
      }
      const video = videoRef.current;
      if (!video) return;

      try {
        // Chargé uniquement à l’ouverture : utilise BarcodeDetector quand il existe,
        // sinon son worker JavaScript prend le relais (notamment sur Safari mobile).
        const { default: QrScanner } = await import('qr-scanner');
        if (stopped) return;
        scanner = new QrScanner(video, (result) => {
          if (stopped || detected) return;
          const value = result.data.trim();
          if (!value) return;
          detected = true;
          onCodeRef.current(value);
          setOpen(false);
        }, {
          preferredCamera: 'environment',
          maxScansPerSecond: 10,
          returnDetailedScanResult: true,
        });
        await scanner.start();
        if (stopped) {
          scanner?.stop();
          scanner?.destroy();
          scanner = null;
          return;
        }
        setError('');
      } catch (cause) {
        if (stopped) return;
        const errorName = cause instanceof Error ? cause.name : '';
        setError(errorName === 'NotAllowedError'
          ? 'Autorisez l’accès à la caméra pour scanner la carte.'
          : 'Impossible d’ouvrir la caméra ou de lire le QR. Vérifiez l’autorisation et réessayez.');
        setOpen(false);
      }
    }
    void start();

    return () => {
      stopped = true;
      if (scanner) {
        scanner.stop();
        scanner.destroy();
        scanner = null;
      }
      if (videoRef.current) videoRef.current.srcObject = null;
    };
  }, [open]);

  return (
    <div className="qr-camera-control">
      <Button variant="secondary" size="sm" icon={open ? CameraOff : Camera} disabled={disabled}
        onClick={() => { setError(''); setOpen((value) => !value); }}>
        {open ? <StaticText source={"Fermer la caméra"} /> : <StaticText source={label} />}
      </Button>
      {open && <div className="qr-camera-view" role="status">
        <video ref={videoRef} playsInline muted aria-label="Caméra de lecture du code QR" />
        <span><StaticText source={hint} /></span>
      </div>}
      {error && <span className="tiny muted qr-camera-error" role="status"><StaticText source={error} /></span>}
    </div>
  );
}
