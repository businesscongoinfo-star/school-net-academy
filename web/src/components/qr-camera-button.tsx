import { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff } from 'lucide-react';
import { Button } from './ui';
import { StaticText } from './static-text';

type DetectedCode = { rawValue?: string };
type Detector = { detect: (source: CanvasImageSource) => Promise<DetectedCode[]> };
type DetectorConstructor = new (options?: { formats?: string[] }) => Detector;

declare global {
  interface Window {
    BarcodeDetector?: DetectorConstructor;
  }
}

/** Lecteur QR par caméra intégré (Chrome Android / navigateurs exposant BarcodeDetector). */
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
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError('La caméra nécessite un navigateur compatible et une connexion sécurisée.');
        setOpen(false);
        return;
      }
      const BarcodeDetector = window.BarcodeDetector;
      if (!BarcodeDetector) {
        setError('Le scan QR par caméra n’est pas pris en charge sur cet appareil. Utilisez la douchette ou le badge NFC.');
        setOpen(false);
        return;
      }
      try {
        const detector = new BarcodeDetector({ formats: ['qr_code'] });
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: 'environment' } }, audio: false,
        });
        const video = videoRef.current;
        if (!video || stopped) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        video.srcObject = stream;
        await video.play();
        setError('');
        const readFrame = async () => {
          if (stopped || !video || video.readyState < HTMLMediaElement.HAVE_CURRENT_DATA) return;
          try {
            const codes = await detector.detect(video);
            const value = codes.find((code) => code.rawValue?.trim())?.rawValue?.trim();
            if (value) {
              onCodeRef.current(value);
              setOpen(false);
              return;
            }
          } catch { /* aucune lecture sur cette image : continuer */ }
          if (!stopped) timer = setTimeout(readFrame, 350);
        };
        void readFrame();
      } catch (cause) {
        setError(cause instanceof Error && cause.name === 'NotAllowedError'
          ? 'Autorisez l’accès à la caméra pour scanner la carte.'
          : 'Impossible d’ouvrir la caméra. Utilisez le code QR ou le badge NFC.');
        setOpen(false);
      }
    }
    void start();

    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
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
