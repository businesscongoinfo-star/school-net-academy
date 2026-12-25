import { useRef, useState } from 'react';
import type { ChangeEvent, RefObject } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeCanvas } from 'qrcode.react';
import { CreditCard, Download, FileDown, ImageDown, Nfc, Printer, RefreshCw, Save } from 'lucide-react';
import { ApiError, get, patch, post, put } from '../lib/api';
import { nfcAvailable, writeNfcUrl } from '../lib/nfc';
import type { StaffCard } from '../lib/types';
import { downloadCanvasPng, downloadCanvasesPdf, stackCanvases, writePrintWindow } from '../lib/card-image';
import { Button, Card, Field, Input } from './ui';
import { useToast } from './toast';

type Face = 'front' | 'back';

/** Photo de carte : redimensionnée dans le navigateur (480 px, JPEG) pour rester légère. */
function readCardPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      const scale = Math.min(1, 480 / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.85));
    };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Cette image ne peut pas être lue.')); };
    image.src = url;
  });
}

function message(error: unknown) {
  return error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Une erreur est survenue.';
}

/** Une face de la carte du personnel, avec la même mise en forme que la carte enseignant. */
function StaffFace({ card, face, verificationUrl, qrRef }: {
  card: StaffCard;
  face: Face;
  verificationUrl: string;
  qrRef?: RefObject<HTMLCanvasElement | null>;
}) {
  const qr = card.cardCode
    ? <QRCodeCanvas ref={qrRef} className="teacher-badge-qr" value={verificationUrl}
        size={128} level="M" marginSize={4} bgColor="#ffffff" fgColor="#14253b"
        title={`Code QR de ${card.firstName} ${card.lastName}`} />
    : <div className="teacher-badge-qr placeholder" aria-label="Carte à émettre">Carte<br />à émettre</div>;
  const tag = card.kind === 'plateforme' ? 'ÉQUIPE PLATEFORME' : 'PERSONNEL';

  if (face === 'back') {
    return (
      <div className="teacher-badge teacher-badge-back">
        <div className="teacher-badge-brand">
          <span className="teacher-badge-school"><CreditCard size={15} /><span>{card.schoolName}</span></span>
          <b>{tag}</b>
        </div>
        <div className="teacher-badge-kicker">CONDITIONS D’USAGE</div>
        <ul className="teacher-badge-rules">
          <li>Carte strictement personnelle et non transférable.</li>
          <li>Présentez-la à l’entrée et pour tout contrôle du personnel.</li>
          <li>En cas de perte, prévenez la direction sans délai.</li>
        </ul>
        <div className="teacher-badge-verify">
          {qr}
          <div className="teacher-badge-verify-text">
            <em>Vérification</em>
            <span>Scannez pour contrôler l’authenticité de cette carte.</span>
            <b>{card.cardCode ? `ID · ${card.cardCode}` : 'Code non émis'}</b>
          </div>
        </div>
        <div className="teacher-sign">
          <div className="teacher-sign-col">
            <span className="teacher-sign-line" />
            <span>Signature du titulaire</span>
          </div>
          <div className="teacher-sign-col">
            {card.signature && <img className="teacher-sign-img" src={card.signature} alt="" />}
            <span className="teacher-sign-line" />
            {card.signerName && <b title={card.signerName}>{card.signerName}</b>}
            <span>{card.signerTitle || 'Le Chef d’établissement'}</span>
          </div>
          <div className="teacher-sign-col">
            {card.stamp
              ? <img className="teacher-sign-img" src={card.stamp} alt="" />
              : <span className="teacher-sign-line" />}
            <span>Cachet de l’établissement</span>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="teacher-badge">
      <div className="teacher-badge-brand">
        <span className="teacher-badge-school"><CreditCard size={15} /><span>{card.schoolName}</span></span>
        <b>{tag}</b>
      </div>
      <div className="teacher-badge-kicker">CARTE DU PERSONNEL</div>
      <div className="teacher-badge-main">
        {card.photo
          ? <img className="teacher-badge-photo" src={card.photo} alt="" />
          : <div className="teacher-badge-photo placeholder">{(card.firstName[0] ?? '') + (card.lastName[0] ?? '')}</div>}
        <div className="teacher-badge-copy"><strong>{card.firstName} {card.lastName}</strong>
          <span>{card.subject}</span>
          {card.phone && <span className="staff-badge-contact">{card.phone}</span>}
          {card.email && <span className="staff-badge-contact">{card.email}</span>}
        </div>
        {qr}
      </div>
      <div className="teacher-badge-footer">
        <span>{card.cardCode ? `ID · ${card.cardCode}` : 'Code non émis'}</span>
        <span>{card.cardNfcTag ? 'QR · NFC' : 'QR · BADGE'}</span>
      </div>
    </div>
  );
}

/**
 * Carte du personnel : aperçu, émission ou renouvellement, badge NFC,
 * enregistrement (PNG, PDF) et impression, recto et verso.
 * `onUpdate` n'est fourni qu'à la direction ou à la super-administration.
 */
export function StaffBadgeCard({ card, onUpdate }: { card: StaffCard; onUpdate?: (card: StaffCard) => void }) {
  const toast = useToast();
  const exportQrRef = useRef<HTMLCanvasElement | null>(null);
  const exportFaceRefs: Record<Face, RefObject<HTMLDivElement | null>> = {
    front: useRef<HTMLDivElement | null>(null),
    back: useRef<HTMLDivElement | null>(null),
  };
  const [side, setSide] = useState<Face>('front');
  const [busy, setBusy] = useState<'png' | 'pdf' | 'print' | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [nfcTag, setNfcTag] = useState(card.cardNfcTag ?? '');
  const [savingTag, setSavingTag] = useState(false);
  const [writingNfc, setWritingNfc] = useState(false);
  const [savingPhoto, setSavingPhoto] = useState(false);
  const photoInput = useRef<HTMLInputElement | null>(null);

  const fileBase = `carte-personnel-${card.cardCode ?? card.id}`;
  const hasCard = Boolean(card.cardCode);
  const verificationUrl = card.cardCode
    ? typeof window === 'undefined' ? `/verifier/enseignant/${encodeURIComponent(card.cardCode)}`
      : new URL(`/verifier/enseignant/${encodeURIComponent(card.cardCode)}`, window.location.origin).toString()
    : '';

  async function issueCard(reissue: boolean) {
    setIssuing(true);
    try {
      const result = await post<{ card: StaffCard }>(`/staff-cards/${card.id}/issue`, { reissue });
      onUpdate?.(result.card);
      setNfcTag(result.card.cardNfcTag ?? '');
      toast.success(reissue ? 'Carte renouvelée' : 'Carte émise', 'Le nouveau code QR est prêt à imprimer.');
    } catch (error) {
      toast.error('Carte non émise', message(error));
    } finally {
      setIssuing(false);
    }
  }

  async function savePhoto(photo: string | null) {
    setSavingPhoto(true);
    try {
      const result = await put<{ card: StaffCard }>(`/staff-cards/${card.id}/photo`, { photo });
      onUpdate?.(result.card);
      toast.success(photo ? 'Photo de carte enregistrée' : 'Photo du profil utilisée', photo ? 'La carte affiche cette photo.' : 'La carte affiche de nouveau la photo du profil.');
    } catch (error) {
      toast.error('Photo non enregistrée', message(error));
    } finally {
      setSavingPhoto(false);
    }
  }

  async function onPhotoChosen(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      await savePhoto(await readCardPhoto(file));
    } catch (error) {
      toast.error('Photo illisible', message(error));
    }
  }

  async function saveNfcTag() {
    setSavingTag(true);
    try {
      const result = await patch<{ card: StaffCard }>(`/staff-cards/${card.id}/nfc`, { nfcTag: nfcTag.trim() || null });
      onUpdate?.(result.card);
      toast.success('Badge NFC enregistré', 'L’identifiant du badge est associé à cette carte.');
    } catch (error) {
      toast.error('Badge NFC non enregistré', message(error));
    } finally {
      setSavingTag(false);
    }
  }

  function downloadQr() {
    if (!exportQrRef.current || !hasCard) return;
    const link = document.createElement('a');
    link.href = exportQrRef.current.toDataURL('image/png');
    link.download = `qr-personnel-${card.cardCode}.png`;
    link.click();
  }

  async function faceCanvas(face: Face) {
    const element = exportFaceRefs[face].current;
    if (!element) throw new Error('La carte n’est pas prête à être exportée.');
    const { default: html2canvas } = await import('html2canvas');
    return html2canvas(element, { scale: 3, useCORS: true, allowTaint: false, backgroundColor: '#ffffff', logging: false });
  }

  async function allFaces() {
    return [await faceCanvas('front'), await faceCanvas('back')];
  }

  async function downloadPng(choice: Face | 'both') {
    if (!hasCard) return;
    setBusy('png');
    try {
      if (choice === 'both') {
        const [front, back] = await allFaces();
        downloadCanvasPng(stackCanvases([front, back]), `${fileBase}-recto-verso.png`);
        toast.success('Image téléchargée', 'Recto et verso réunis dans un PNG.');
      } else {
        downloadCanvasPng(await faceCanvas(choice), `${fileBase}-${choice === 'front' ? 'recto' : 'verso'}.png`);
        toast.success('Image téléchargée', `${choice === 'front' ? 'Recto' : 'Verso'} de la carte en PNG.`);
      }
    } catch (error) {
      toast.error('Export de la carte impossible', message(error));
    } finally {
      setBusy(null);
    }
  }

  async function downloadPdf() {
    if (!hasCard) return;
    setBusy('pdf');
    try {
      await downloadCanvasesPdf(await allFaces(), `${fileBase}.pdf`);
      toast.success('PDF téléchargé', 'Recto et verso au format 85,6 × 54 mm, prêts à imprimer.');
    } catch (error) {
      toast.error('Création du PDF impossible', message(error));
    } finally {
      setBusy(null);
    }
  }

  async function printCard() {
    if (!hasCard) return;
    // La fenêtre s'ouvre pendant le clic (sinon le navigateur la bloque), puis reçoit les deux faces.
    const popup = window.open('', '_blank', 'width=640,height=480');
    if (!popup) {
      toast.error('Impression bloquée', 'Autorisez les fenêtres contextuelles pour imprimer la carte.');
      return;
    }
    setBusy('print');
    try {
      writePrintWindow(popup, await allFaces(), `Carte de ${card.firstName} ${card.lastName}`);
    } catch (error) {
      popup.close();
      toast.error('Impression impossible', message(error));
    } finally {
      setBusy(null);
    }
  }

  /** Le badge NFC renvoie à la vérification publique de la carte : un téléphone peut la lire. */
  async function writeNfcCard() {
    if (!hasCard || !nfcAvailable()) return;
    setWritingNfc(true);
    try {
      await writeNfcUrl(verificationUrl);
      toast.success('Badge NFC prêt', 'Approcher le téléphone affiche la vérification de la carte.');
    } catch (error) {
      toast.error('Écriture NFC impossible', message(error));
    } finally {
      setWritingNfc(false);
    }
  }

  const actions = (mobile: boolean) => {
    const size = mobile ? 'sm' : undefined;
    return (
      <>
        <Button size={size} variant="secondary" icon={Printer} disabled={!hasCard} loading={busy === 'print'} onClick={printCard}>Imprimer recto et verso</Button>
        <Button size={size} variant="secondary" icon={ImageDown} disabled={!hasCard} loading={busy === 'png'} onClick={() => downloadPng('both')}>Image recto et verso (PNG)</Button>
        <Button size={size} variant="ghost" icon={ImageDown} disabled={!hasCard} loading={busy === 'png'} onClick={() => downloadPng('front')}>PNG recto</Button>
        <Button size={size} variant="ghost" icon={ImageDown} disabled={!hasCard} loading={busy === 'png'} onClick={() => downloadPng('back')}>PNG verso</Button>
        <Button size={size} variant="ghost" icon={FileDown} disabled={!hasCard} loading={busy === 'pdf'} onClick={downloadPdf}>PDF recto et verso</Button>
        {hasCard && <Button size={size} variant="ghost" icon={Download} onClick={downloadQr}>Télécharger le QR seul</Button>}
        {hasCard && nfcAvailable() && <Button size={size} variant="ghost" icon={Nfc} loading={writingNfc} onClick={writeNfcCard}>Écrire le badge NFC</Button>}
      </>
    );
  };

  return <Card className="teacher-badge-card card-pad">
    <div className="teacher-badge-preview">
      <div className="seg-inline" role="group" aria-label="Face de la carte">
        <button type="button" className={side === 'front' ? 'active' : ''} aria-pressed={side === 'front'} onClick={() => setSide('front')}>Recto</button>
        <button type="button" className={side === 'back' ? 'active' : ''} aria-pressed={side === 'back'} onClick={() => setSide('back')}>Verso</button>
      </div>
      <StaffFace card={card} face={side} verificationUrl={verificationUrl} qrRef={side === 'front' ? exportQrRef : undefined} />
    </div>

    {/* Copies hors écran, toujours complètes, utilisées pour PNG, PDF et impression. */}
    <div className="teacher-badge-export" aria-hidden="true">
      <div ref={exportFaceRefs.front}><StaffFace card={card} face="front" verificationUrl={verificationUrl} qrRef={exportQrRef} /></div>
      <div ref={exportFaceRefs.back}><StaffFace card={card} face="back" verificationUrl={verificationUrl} /></div>
    </div>

    {onUpdate && <div className="row gap-8 wrap mt-12">
      <Button variant={hasCard ? 'secondary' : 'primary'} icon={hasCard ? RefreshCw : CreditCard}
        loading={issuing} onClick={() => issueCard(hasCard)}>
        {hasCard ? 'Renouveler la carte' : 'Émettre la carte'}
      </Button>
    </div>}
    {onUpdate && <div className="row gap-8 wrap mt-12 align-end">
      <Field label="Identifiant du badge NFC" hint="Numéro ou code du badge remis à ce membre (facultatif)">
        <Input value={nfcTag} maxLength={64} placeholder="Ex. 04A2B3C4" onChange={(event) => setNfcTag(event.target.value)} />
      </Field>
      <Button variant="secondary" icon={Save} loading={savingTag} onClick={saveNfcTag}>Enregistrer le badge</Button>
    </div>}
    {onUpdate && <div className="row gap-8 wrap mt-12">
      <input ref={photoInput} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={onPhotoChosen} />
      <Button variant="secondary" icon={ImageDown} loading={savingPhoto} onClick={() => photoInput.current?.click()}>Choisir la photo de la carte</Button>
      {card.cardPhotoManual && <Button variant="ghost" loading={savingPhoto} onClick={() => savePhoto(null)}>Utiliser la photo du profil</Button>}
    </div>}
    {onUpdate && <p className="small muted mt-4">
      {card.photoSource === 'carte' ? 'Photo : choisie pour la carte.'
        : card.photoSource === 'profil' ? 'Photo : celle du profil, reprise automatiquement.'
          : 'Aucune photo : les initiales sont affichées. Ajoutez une photo de profil ou choisissez-en une pour la carte.'}
    </p>}
    <div className="teacher-badge-actions-desktop row gap-8 wrap mt-12">{actions(false)}</div>
    <details className="teacher-badge-more-actions teacher-badge-actions-mobile">
      <summary>Impression, export et NFC</summary>
      <div className="teacher-badge-mobile-tools">{actions(true)}</div>
    </details>
    {card.cardIssuedAt && <p className="small muted mt-8 teacher-badge-metadata">Émise le {new Date(card.cardIssuedAt).toLocaleDateString('fr-FR')}</p>}
    {card.cardNfcTag && <p className="small muted mt-4 teacher-badge-metadata">Badge NFC · {card.cardNfcTag}</p>}
  </Card>;
}

/** Carte d'un membre du personnel (établissement ou plateforme) : chargée à l'ouverture, modifiable si `canManage`. */
export function StaffCardDialog({ memberId, canManage }: { memberId: string; canManage: boolean }) {
  const queryClient = useQueryClient();
  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['staff-card', memberId],
    queryFn: () => get<{ card: StaffCard }>(`/staff-cards/${memberId}`).then((result) => result.card),
  });
  if (isLoading) return <p className="muted">Chargement de la carte…</p>;
  if (isError || !data) return <p className="muted">{error instanceof Error ? error.message : 'Carte indisponible.'}</p>;
  return <StaffBadgeCard
    card={data}
    onUpdate={canManage ? (card) => queryClient.setQueryData(['staff-card', memberId], card) : undefined}
  />;
}
