import { useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, RefObject } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Eraser, Lock, PenLine, Trash2 } from 'lucide-react';
import { del, get, post, qs, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { formatDate } from '../lib/format';
import { translate, useLanguage } from '../lib/language';
import { Button } from './ui';
import { ConfirmDialog } from './overlays';
import { useToast } from './toast';

/** Signature simple : nom saisi, case cochée et dessin manuscrit, enregistrés avec le compte et la date. */

export type BulletinSignature = {
  id: string;
  role: 'enseignant' | 'parent';
  roleLabel: string;
  signerName: string;
  typedName: string;
  drawnImage: string;
  method: string;
  signedAt: string;
};

export type BulletinSignatureState = {
  signatures: BulletinSignature[];
  locked: boolean;
  hasGrades: boolean;
  published: boolean;
  canSign: { enseignant: boolean; parent: boolean };
  canRevoke: boolean;
};

export function useBulletinSignatures(studentId?: string, term?: string, academicYear?: string) {
  return useQuery({
    queryKey: ['bulletin-signatures', studentId, term, academicYear],
    queryFn: () => get<BulletinSignatureState>(`/report-signatures${qs({ studentId, term, academicYear })}`),
    enabled: Boolean(studentId && term && academicYear),
  });
}

/** Signatures apposées sur le bulletin : elles sont imprimées avec lui. */
export function BulletinSignedMarks({ signatures }: { signatures: BulletinSignature[] }) {
  if (!signatures.length) return null;
  return (
    <div className="bulletin-signed-marks">
      {signatures.map((item) => (
        <div className="bulletin-signed-mark" key={item.id}>
          <img src={item.drawnImage} alt={`Signature de ${item.signerName}`} />
          <div className="bulletin-signed-mark-role">{item.roleLabel}</div>
          <div className="bulletin-signed-mark-name">{item.signerName}</div>
          <div className="bulletin-signed-mark-date">Signé électroniquement le {formatDate(item.signedAt)}</div>
        </div>
      ))}
    </div>
  );
}

/** Zone de dessin : pointeur ou doigt, sans défilement de la page pendant le tracé. */
function SignatureCanvas({ onInk, canvasRef }: {
  onInk: (inked: boolean) => void;
  canvasRef: RefObject<HTMLCanvasElement | null>;
}) {
  const drawing = useRef(false);
  const last = useRef<{ x: number; y: number } | null>(null);

  const position = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    const rect = canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) * (canvas.width / rect.width),
      y: (event.clientY - rect.top) * (canvas.height / rect.height),
    };
  };

  const onDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const canvas = event.currentTarget;
    canvas.setPointerCapture?.(event.pointerId);
    drawing.current = true;
    last.current = position(event);
  };

  const onMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    if (!drawing.current || !last.current) return;
    const context = event.currentTarget.getContext('2d');
    if (!context) return;
    const point = position(event);
    context.strokeStyle = '#1f3b57';
    context.lineWidth = 3;
    context.lineCap = 'round';
    context.lineJoin = 'round';
    context.beginPath();
    context.moveTo(last.current.x, last.current.y);
    context.lineTo(point.x, point.y);
    context.stroke();
    last.current = point;
    onInk(true);
  };

  const onUp = () => {
    drawing.current = false;
    last.current = null;
  };

  return (
    <canvas
      ref={canvasRef}
      className="bulletin-signature-canvas"
      width={720}
      height={220}
      role="img"
      aria-label="Zone de signature manuscrite"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      onPointerLeave={onUp}
    />
  );
}

/** Panneau de signature : affiché sous le bulletin. Rien n'est enregistré avant la confirmation. */
export function BulletinSignaturePanel({ studentId, studentName, term, academicYear }: {
  studentId: string; studentName: string; term: string; academicYear: string;
}) {
  const language = useLanguage();
  const t = (value: string) => translate(language, value);
  const { user } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const state = useBulletinSignatures(studentId, term, academicYear);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [name, setName] = useState(user?.name ?? '');
  const [inked, setInked] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toRevoke, setToRevoke] = useState<BulletinSignature | null>(null);

  const data = state.data;
  const role: 'enseignant' | 'parent' | null = data?.canSign.enseignant ? 'enseignant' : data?.canSign.parent ? 'parent' : null;
  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: ['bulletin-signatures'] });
  };

  const signMutation = useMutation({
    mutationFn: () => {
      const canvas = canvasRef.current;
      if (!canvas || !role) throw new Error('Signature impossible.');
      const drawnImage = canvas.toDataURL('image/png');
      return post('/report-signatures', {
        studentId, term, academicYear, role, typedName: name.trim(), drawnImage, confirm: true,
      });
    },
    onSuccess: () => {
      setError(null);
      setInked(false);
      setConfirmed(false);
      const canvas = canvasRef.current;
      canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
      toast.success(t('Bulletin signé'), t('La signature est enregistrée.'));
      invalidate();
    },
    onError: (err) => {
      setError(err instanceof ApiError ? err.message : t('Signature impossible. Vérifiez votre connexion et réessayez.'));
    },
  });

  const revokeMutation = useMutation({
    mutationFn: (id: string) => del(`/report-signatures/${id}`),
    onSuccess: () => {
      setToRevoke(null);
      toast.success(t('Signature annulée'), t('Les notes peuvent à nouveau être modifiées.'));
      invalidate();
      void queryClient.invalidateQueries({ queryKey: ['results'] });
    },
    onError: (err) => {
      setToRevoke(null);
      toast.error(t('Annulation impossible'), err instanceof ApiError ? err.message : undefined);
    },
  });

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
    setInked(false);
  };

  if (state.isLoading || !data) return null;
  const hasSignatures = data.signatures.length > 0;
  // Rien à afficher pour un compte sans rôle dans cette signature ni droit d'annulation.
  if (!role && !hasSignatures && !data.canRevoke) return null;

  const canSubmit = Boolean(role) && name.trim().length >= 3 && inked && confirmed && !signMutation.isPending;

  return (
    <section className="bulletin-signature-panel" aria-label={t('Signatures du bulletin')}>
      <header className="bulletin-signature-panel-head">
        <PenLine size={16} aria-hidden="true" />
        <div>
          <strong>{t('Signatures du bulletin')}</strong>
          <div className="small muted">{studentName} · {term} · {academicYear}</div>
        </div>
        {data.locked && (
          <span className="bulletin-signature-lock"><Lock size={13} aria-hidden="true" /> {t('Bulletin figé')}</span>
        )}
      </header>

      {hasSignatures && (
        <ul className="bulletin-signature-list">
          {data.signatures.map((item) => (
            <li key={item.id}>
              <CheckCircle2 size={15} aria-hidden="true" />
              <div className="grow">
                <div><strong>{item.roleLabel}</strong> · {item.signerName}</div>
                <div className="small muted">{t('Signé le')} {formatDate(item.signedAt)}</div>
              </div>
              <img className="bulletin-signature-thumb" src={item.drawnImage} alt={`Signature de ${item.signerName}`} />
              {data.canRevoke && (
                <Button variant="ghost" size="sm" icon={Trash2} onClick={() => setToRevoke(item)}>
                  {t('Annuler')}
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}

      {!role && !hasSignatures && (
        <p className="small muted">
          {!data.hasGrades
            ? t('Aucune note pour ce bulletin : rien à signer.')
            : t('En attente de la signature du professeur titulaire.')}
        </p>
      )}

      {!role && hasSignatures && !data.canRevoke && (
        <p className="small muted">{t('Signatures enregistrées pour ce bulletin.')}</p>
      )}

      {role && (
        <form
          className="bulletin-signature-form"
          onSubmit={(event) => { event.preventDefault(); setError(null); if (canSubmit) signMutation.mutate(); }}
        >
          <p className="small">
            {role === 'enseignant'
              ? t('Vous êtes le professeur titulaire de cette classe. Signez pour figer les notes de ce bulletin.')
              : t('Signez « pris connaissance » pour confirmer que vous avez reçu le bulletin de votre enfant.')}
          </p>
          <label className="bulletin-signature-field">
            <span>{t('Nom complet')}</span>
            <input
              className="input"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="name"
              maxLength={120}
              required
            />
          </label>
          <div className="bulletin-signature-field">
            <span>{t('Dessinez votre signature')}</span>
            <SignatureCanvas canvasRef={canvasRef} onInk={setInked} />
            <div className="bulletin-signature-tools">
              <Button variant="ghost" size="sm" icon={Eraser} onClick={clearCanvas} disabled={!inked}>
                {t('Effacer')}
              </Button>
            </div>
          </div>
          <label className="bulletin-signature-confirm">
            <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
            <span>
              {role === 'enseignant'
                ? t('Je confirme que ce bulletin est exact et que cette signature est la mienne.')
                : t('Je déclare avoir pris connaissance de ce bulletin.')}
            </span>
          </label>
          {error && <div className="form-alert" role="alert">{error}</div>}
          <div>
            <Button type="submit" variant="primary" icon={PenLine} loading={signMutation.isPending} disabled={!canSubmit}>
              {t('Signer le bulletin')}
            </Button>
          </div>
        </form>
      )}

      <ConfirmDialog
        open={Boolean(toRevoke)}
        onClose={() => setToRevoke(null)}
        onConfirm={() => toRevoke && revokeMutation.mutate(toRevoke.id)}
        loading={revokeMutation.isPending}
        title={t('Annuler la signature ?')}
        description={toRevoke?.role === 'enseignant'
          ? t('Les notes de ce bulletin redeviennent modifiables. La signature de la famille sera aussi annulée.')
          : t('La signature de la famille sera annulée.')}
        confirmLabel={t('Annuler la signature')}
      />
    </section>
  );
}
