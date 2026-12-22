import { useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { Check, Eraser, X } from 'lucide-react';
import { Button } from './ui';

/** Signature manuscrite, dessinée avec souris, doigt ou stylet. */
export function SignaturePad({
  onUse,
  onCancel,
}: {
  onUse: (image: string) => void;
  onCancel: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const lastPoint = useRef<{ x: number; y: number } | null>(null);
  const [hasInk, setHasInk] = useState(false);
  const [error, setError] = useState('');

  function point(event: ReactPointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (canvas.width / rect.width),
      y: (event.clientY - rect.top) * (canvas.height / rect.height),
    };
  }

  function start(event: ReactPointerEvent<HTMLCanvasElement>) {
    event.preventDefault();
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    const current = point(event);
    if (!canvas || !context || !current) return;
    canvas.setPointerCapture(event.pointerId);
    drawing.current = true;
    lastPoint.current = current;
    context.beginPath();
    context.moveTo(current.x, current.y);
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.strokeStyle = '#12332d';
    context.lineWidth = 7;
  }

  function move(event: ReactPointerEvent<HTMLCanvasElement>) {
    if (!drawing.current) return;
    event.preventDefault();
    const context = canvasRef.current?.getContext('2d');
    const current = point(event);
    const previous = lastPoint.current;
    if (!context || !current || !previous) return;
    context.beginPath();
    context.moveTo(previous.x, previous.y);
    context.lineTo(current.x, current.y);
    context.stroke();
    lastPoint.current = current;
    setHasInk(true);
  }

  function stop(event?: ReactPointerEvent<HTMLCanvasElement>) {
    drawing.current = false;
    lastPoint.current = null;
    if (event && canvasRef.current?.hasPointerCapture(event.pointerId)) {
      canvasRef.current.releasePointerCapture(event.pointerId);
    }
  }

  function clear() {
    const canvas = canvasRef.current;
    const context = canvas?.getContext('2d');
    if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height);
    setHasInk(false);
    setError('');
  }

  function useSignature() {
    const canvas = canvasRef.current;
    if (!canvas || !hasInk) return;
    const image = canvas.toDataURL('image/png');
    if (image.length > 280_000) {
      setError('Le dessin est trop lourd. Effacez-le et faites une signature plus simple.');
      return;
    }
    onUse(image);
  }

  return (
    <div className="signature-pad">
      <div>
        <strong>Signer sur l’écran</strong>
        <p className="tiny muted">Dessinez avec le doigt, un stylet ou la souris. Le fond restera transparent.</p>
      </div>
      <canvas
        ref={canvasRef}
        className="signature-pad-canvas"
        width={800}
        height={240}
        aria-label="Zone de dessin de la signature de la direction"
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={stop}
        onPointerCancel={stop}
        onLostPointerCapture={() => stop()}
      />
      {error && <p className="form-alert" role="alert">{error}</p>}
      <div className="row gap-8 wrap">
        <Button variant="ghost" size="sm" icon={Eraser} onClick={clear} disabled={!hasInk}>Effacer</Button>
        <Button variant="secondary" size="sm" icon={X} onClick={onCancel}>Annuler</Button>
        <Button variant="primary" size="sm" icon={Check} onClick={useSignature} disabled={!hasInk}>Utiliser cette signature</Button>
      </div>
    </div>
  );
}
