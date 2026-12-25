import { useRef, useState } from 'react';
import type { RefObject } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { CreditCard, Download, FileDown, ImageDown, Nfc, Printer, RefreshCw } from 'lucide-react';
import { post, ApiError } from '../lib/api';
import { nfcAvailable, writeNfcUrl } from '../lib/nfc';
import type { Teacher } from '../lib/types';
import { downloadCanvasPng, downloadCanvasesPdf, stackCanvases, writePrintWindow } from '../lib/card-image';
import { Button, Card } from './ui';
import { useToast } from './toast';

type BadgeTeacher = Pick<Teacher, 'id' | 'firstName' | 'lastName' | 'subject' | 'employeeNumber' | 'photo' | 'cardCode' | 'cardNfcTag' | 'cardIssuedAt' | 'schoolName' | 'signature' | 'stamp' | 'signerName' | 'signerTitle'>;
type Face = 'front' | 'back';

function message(error: unknown) {
  return error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Une erreur est survenue.';
}

/** Une face de la carte enseignant : recto (identité, QR) ou verso (conditions, vérification). */
function TeacherFace({ teacher, face, verificationUrl, qrRef }: {
  teacher: BadgeTeacher;
  face: Face;
  verificationUrl: string;
  qrRef?: RefObject<HTMLCanvasElement | null>;
}) {
  const qr = teacher.cardCode
    ? <QRCodeCanvas ref={qrRef} className="teacher-badge-qr" value={verificationUrl}
        size={128} level="M" marginSize={4} bgColor="#ffffff" fgColor="#14253b"
        title={`Code QR de ${teacher.firstName} ${teacher.lastName}`} />
    : <div className="teacher-badge-qr placeholder" aria-label="Carte à émettre">Carte<br />à émettre</div>;

  if (face === 'back') {
    return (
      <div className="teacher-badge teacher-badge-back">
        <div className="teacher-badge-brand">
          <span className="teacher-badge-school"><CreditCard size={15} /><span>{teacher.schoolName ?? 'School Net Academy'}</span></span>
          <b>ENSEIGNANT</b>
        </div>
        <div className="teacher-badge-kicker">CONDITIONS D’USAGE</div>
        <ul className="teacher-badge-rules">
          <li>Carte strictement personnelle et non transférable.</li>
          <li>Elle est exigée à l’entrée et pour tout pointage.</li>
          <li>En cas de perte, prévenez l’administration sans délai.</li>
        </ul>
        <div className="teacher-badge-verify">
          {qr}
          <div className="teacher-badge-verify-text">
            <em>Vérification</em>
            <span>Scannez pour contrôler l’authenticité de cette carte.</span>
            <b>{teacher.cardCode ? `ID · ${teacher.cardCode}` : 'Code non émis'}</b>
          </div>
        </div>
        {/* Même mise en forme que le verso élève : signature au-dessus de la ligne, nom et titre dessous. */}
        <div className="teacher-sign">
          <div className="teacher-sign-col">
            <span className="teacher-sign-line" />
            <span>Signature du titulaire</span>
          </div>
          <div className="teacher-sign-col">
            {teacher.signature && <img className="teacher-sign-img" src={teacher.signature} alt="" />}
            <span className="teacher-sign-line" />
            {teacher.signerName && <b title={teacher.signerName}>{teacher.signerName}</b>}
            <span>{teacher.signerTitle || 'Le Chef d’établissement'}</span>
          </div>
          <div className="teacher-sign-col">
            {teacher.stamp
              ? <img className="teacher-sign-img" src={teacher.stamp} alt="" />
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
        <span className="teacher-badge-school"><CreditCard size={15} /><span>{teacher.schoolName ?? 'School Net Academy'}</span></span>
        <b>ENSEIGNANT</b>
      </div>
      <div className="teacher-badge-kicker">CARTE PROFESSIONNELLE</div>
      <div className="teacher-badge-main">
        {teacher.photo ? <img className="teacher-badge-photo" src={teacher.photo} alt="" />
          : <div className="teacher-badge-photo placeholder">{teacher.firstName[0]}{teacher.lastName[0]}</div>}
        <div className="teacher-badge-copy"><strong>{teacher.firstName} {teacher.lastName}</strong>
          <span>{teacher.subject || 'Équipe pédagogique'}</span>
          <span>{teacher.employeeNumber ?? 'Personnel'}</span>
        </div>
        {qr}
      </div>
      <div className="teacher-badge-footer">
        <span>{teacher.cardCode ? `ID · ${teacher.cardCode}` : 'Code non émis'}</span>
        <span>{teacher.cardNfcTag ? 'QR · NFC' : 'QR · BADGE'}</span>
      </div>
    </div>
  );
}

export function TeacherBadgeCard({ teacher, compact = false, onUpdate }: {
  teacher: BadgeTeacher;
  compact?: boolean;
  onUpdate?: (teacher: Teacher) => void;
}) {
  const toast = useToast();
  // Rendu hors écran des deux faces : c'est elles que l'on exporte, toujours complètes.
  const exportQrRef = useRef<HTMLCanvasElement | null>(null);
  const exportFaceRefs: Record<Face, RefObject<HTMLDivElement | null>> = {
    front: useRef<HTMLDivElement | null>(null),
    back: useRef<HTMLDivElement | null>(null),
  };
  const [side, setSide] = useState<Face>('front');
  const [busy, setBusy] = useState<'png' | 'pdf' | 'print' | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [writingNfc, setWritingNfc] = useState(false);

  const fileBase = `carte-enseignant-${teacher.employeeNumber ?? teacher.id}`;
  const verificationUrl = teacher.cardCode
    ? typeof window === 'undefined' ? `/verifier/enseignant/${encodeURIComponent(teacher.cardCode)}`
      : new URL(`/verifier/enseignant/${encodeURIComponent(teacher.cardCode)}`, window.location.origin).toString()
    : '';

  async function issueCard(reissue: boolean) {
    setIssuing(true);
    try {
      const result = await post<{ teacher: Teacher }>(`/teachers/${teacher.id}/card`, { reissue });
      onUpdate?.(result.teacher);
      toast.success(reissue ? 'Carte renouvelée' : 'Carte émise', 'Le nouveau code QR est prêt à imprimer.');
    } catch (error) {
      toast.error('Carte non émise', message(error));
    } finally {
      setIssuing(false);
    }
  }

  function downloadQr() {
    if (!exportQrRef.current || !teacher.cardCode) return;
    const link = document.createElement('a');
    link.href = exportQrRef.current.toDataURL('image/png');
    link.download = `qr-enseignant-${teacher.employeeNumber ?? teacher.id}.png`;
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

  /** PNG : recto seul, verso seul, ou les deux faces réunies dans une image. */
  async function downloadPng(choice: Face | 'both') {
    if (!teacher.cardCode) return;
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
    if (!teacher.cardCode) return;
    setBusy('pdf');
    try {
      const faces = await allFaces();
      await downloadCanvasesPdf(faces, `${fileBase}.pdf`);
      toast.success('PDF téléchargé', 'Recto et verso au format 85,6 × 54 mm, prêts à imprimer.');
    } catch (error) {
      toast.error('Création du PDF impossible', message(error));
    } finally {
      setBusy(null);
    }
  }

  async function printCard() {
    if (!teacher.cardCode) return;
    // La fenêtre s'ouvre pendant le clic (sinon le navigateur la bloque), puis reçoit les deux faces.
    const popup = window.open('', '_blank', 'width=640,height=480');
    if (!popup) {
      toast.error('Impression bloquée', 'Autorisez les fenêtres contextuelles pour imprimer la carte.');
      return;
    }
    setBusy('print');
    try {
      const faces = await allFaces();
      writePrintWindow(popup, faces, `Carte de ${teacher.firstName} ${teacher.lastName}`);
    } catch (error) {
      popup.close();
      toast.error('Impression impossible', message(error));
    } finally {
      setBusy(null);
    }
  }

  async function writeNfcCard() {
    if (!teacher.cardCode || !nfcAvailable()) return;
    setWritingNfc(true);
    try {
      const url = new URL('/app/presences-equipe', window.location.origin);
      url.searchParams.set('badge', teacher.cardCode);
      await writeNfcUrl(url.toString());
      toast.success('Badge NFC prêt', 'Le pointage d’arrivée de cette carte est lié à son QR enseignant.');
    } catch (error) {
      toast.error('Écriture NFC impossible', message(error));
    } finally {
      setWritingNfc(false);
    }
  }

  if (compact) {
    return <div className="teacher-badge-compact-wrap">
      <TeacherFace teacher={teacher} face="front" verificationUrl={verificationUrl} />
    </div>;
  }

  const hasCard = Boolean(teacher.cardCode);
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
    <div className="section-head"><h2><CreditCard size={16} /> Carte enseignant</h2></div>

    <div className="teacher-badge-preview">
      <div className="seg-inline" role="group" aria-label="Face de la carte">
        <button type="button" className={side === 'front' ? 'active' : ''} aria-pressed={side === 'front'} onClick={() => setSide('front')}>Recto</button>
        <button type="button" className={side === 'back' ? 'active' : ''} aria-pressed={side === 'back'} onClick={() => setSide('back')}>Verso</button>
      </div>
      <TeacherFace teacher={teacher} face={side} verificationUrl={verificationUrl} qrRef={side === 'front' ? exportQrRef : undefined} />
    </div>

    {/* Copies hors écran, toujours complètes, utilisées pour PNG, PDF et impression. */}
    <div className="teacher-badge-export" aria-hidden="true">
      <div ref={exportFaceRefs.front}><TeacherFace teacher={teacher} face="front" verificationUrl={verificationUrl} qrRef={exportQrRef} /></div>
      <div ref={exportFaceRefs.back}><TeacherFace teacher={teacher} face="back" verificationUrl={verificationUrl} /></div>
    </div>

    {onUpdate && <div className="row gap-8 wrap mt-12">
      <Button variant={hasCard ? 'secondary' : 'primary'} icon={hasCard ? RefreshCw : CreditCard}
        loading={issuing} onClick={() => issueCard(hasCard)}>
        {hasCard ? 'Renouveler la carte' : 'Émettre la carte'}
      </Button>
    </div>}
    <div className="teacher-badge-actions-desktop row gap-8 wrap mt-12">{actions(false)}</div>
    <details className="teacher-badge-more-actions teacher-badge-actions-mobile">
      <summary>Impression, export et NFC</summary>
      <div className="teacher-badge-mobile-tools">{actions(true)}</div>
    </details>
    {teacher.cardIssuedAt && <p className="small muted mt-8 teacher-badge-metadata">Émise le {new Date(teacher.cardIssuedAt).toLocaleDateString('fr-FR')}</p>}
    {teacher.cardNfcTag && <p className="small muted mt-4 teacher-badge-metadata">Tag NFC configuré · code {teacher.cardNfcTag}</p>}
  </Card>;
}
