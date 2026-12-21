import { useRef, useState } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { CreditCard, Download, FileDown, Nfc, Printer, RefreshCw } from 'lucide-react';
import { post, ApiError } from '../lib/api';
import { nfcAvailable, writeNfcUrl } from '../lib/nfc';
import type { Teacher } from '../lib/types';
import { Button, Card } from './ui';
import { useToast } from './toast';

type BadgeTeacher = Pick<Teacher, 'id' | 'firstName' | 'lastName' | 'subject' | 'employeeNumber' | 'photo' | 'cardCode' | 'cardNfcTag' | 'cardIssuedAt' | 'schoolName'>;

function message(error: unknown) {
  return error instanceof ApiError ? error.message : error instanceof Error ? error.message : 'Une erreur est survenue.';
}

export function TeacherBadgeCard({ teacher, compact = false, onUpdate }: {
  teacher: BadgeTeacher;
  compact?: boolean;
  onUpdate?: (teacher: Teacher) => void;
}) {
  const toast = useToast();
  const qrRef = useRef<HTMLCanvasElement | null>(null);
  const cardRef = useRef<HTMLDivElement | null>(null);
  const [printing, setPrinting] = useState(false);
  const [exporting, setExporting] = useState<'png' | 'pdf' | null>(null);
  const [issuing, setIssuing] = useState(false);
  const [writingNfc, setWritingNfc] = useState(false);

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
    if (!qrRef.current || !teacher.cardCode) return;
    const link = document.createElement('a');
    link.href = qrRef.current.toDataURL('image/png');
    link.download = `qr-enseignant-${teacher.employeeNumber ?? teacher.id}.png`;
    link.click();
  }

  async function cardCanvas() {
    if (!cardRef.current) throw new Error('La carte n’est pas prête à être exportée.');
    const { default: html2canvas } = await import('html2canvas');
    return html2canvas(cardRef.current, {
      scale: 3,
      useCORS: true,
      allowTaint: false,
      backgroundColor: '#ffffff',
      logging: false,
    });
  }

  async function downloadCardImage() {
    if (!teacher.cardCode) return;
    setExporting('png');
    try {
      const canvas = await cardCanvas();
      const link = document.createElement('a');
      link.href = canvas.toDataURL('image/png');
      link.download = `carte-enseignant-${teacher.employeeNumber ?? teacher.id}.png`;
      link.click();
      toast.success('Photo téléchargée', 'La carte complète a été enregistrée au format PNG.');
    } catch (error) {
      toast.error('Export de la carte impossible', message(error));
    } finally {
      setExporting(null);
    }
  }

  async function downloadCardPdf() {
    if (!teacher.cardCode) return;
    setExporting('pdf');
    try {
      const [canvas, { jsPDF }] = await Promise.all([cardCanvas(), import('jspdf')]);
      const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [86, 54], compress: true });
      pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, 86, 54);
      pdf.save(`carte-enseignant-${teacher.employeeNumber ?? teacher.id}.pdf`);
      toast.success('PDF téléchargé', 'La carte est prête à être imprimée au format badge.');
    } catch (error) {
      toast.error('Création du PDF impossible', message(error));
    } finally {
      setExporting(null);
    }
  }

  const verificationUrl = teacher.cardCode
    ? typeof window === 'undefined' ? `/verifier/enseignant/${encodeURIComponent(teacher.cardCode)}`
      : new URL(`/verifier/enseignant/${encodeURIComponent(teacher.cardCode)}`, window.location.origin).toString()
    : '';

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

  function printCard() {
    if (!qrRef.current || !teacher.cardCode) return;
    setPrinting(true);
    const popup = window.open('', '_blank', 'width=640,height=480');
    if (!popup) {
      setPrinting(false);
      toast.error('Impression bloquée', 'Autorisez les fenêtres contextuelles pour imprimer la carte.');
      return;
    }
    const escape = (value: string) => value.replace(/[&<>"']/g, (character) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character] ?? character);
    const name = escape(`${teacher.firstName} ${teacher.lastName}`);
    const schoolName = escape(teacher.schoolName ?? 'School Net Academy');
    const subject = escape(teacher.subject ?? 'Équipe pédagogique');
    const employeeNumber = escape(teacher.employeeNumber ?? 'Personnel');
    const code = escape(teacher.cardCode ?? '');
    const qr = qrRef.current.toDataURL('image/png');
    const photo = teacher.photo ? `<img class="photo" src="${escape(teacher.photo)}" alt="">` : '<div class="photo placeholder">SNA</div>';
    popup.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Carte de ${name}</title>
      <style>
        @page{size:86mm 54mm;margin:0}*{box-sizing:border-box}body{margin:0;padding:8mm;background:#f3f7f7;font:12px Arial,sans-serif;color:#14253b}
        .card{width:86mm;height:54mm;border-radius:4mm;overflow:hidden;background:linear-gradient(128deg,#fff 0%,#f7fbfa 61%,#e7f3f0 100%);border:1px solid #d4e2e2;position:relative;padding:4mm;box-shadow:0 2mm 6mm rgba(16,45,58,.12)}
        .card:after{content:"";position:absolute;width:35mm;height:35mm;right:-14mm;bottom:-18mm;border:1px solid rgba(21,116,109,.15);border-radius:50%;pointer-events:none}
        .brand{position:relative;z-index:1;display:flex;justify-content:space-between;align-items:center;gap:2mm;color:#15746d;font-size:8px;font-weight:700;letter-spacing:.04em;text-transform:uppercase;white-space:nowrap;overflow:hidden}
        .brand span:first-child{overflow:hidden;text-overflow:ellipsis}.brand b{flex:none;color:#718092;font-size:6px;letter-spacing:.12em}
        .title{position:relative;z-index:1;font-size:6px;color:#738197;margin-top:1.2mm;text-transform:uppercase;letter-spacing:.15em}
        .person{position:relative;z-index:1;display:flex;align-items:center;gap:3mm;margin-top:5mm;max-width:58mm}
        .photo{width:17mm;height:21mm;flex:none;object-fit:cover;border-radius:2mm;background:#dfe8ed;border:1px solid #d8e4e5}.placeholder{display:grid;place-items:center;font-size:9px;font-weight:700;color:#28776e}
        .identity{min-width:0}.name{font-size:12px;font-weight:700;max-width:38mm;line-height:1.15;overflow:hidden;text-overflow:ellipsis}
        .meta{font-size:7px;color:#607187;margin-top:2mm;max-width:38mm;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .qr{position:absolute;width:17mm;height:17mm;right:4mm;top:18mm;background:#fff;padding:1mm;border:1px solid #dce8e7;border-radius:1.5mm}
        .code{position:absolute;right:4mm;bottom:4mm;z-index:1;font-size:5.5px;color:#718092;max-width:26mm;overflow:hidden;text-align:right;font-family:monospace}
        @media print{body{padding:0;background:#fff}.card{box-shadow:none}}
      </style></head><body><div class="card"><div class="brand"><span>${schoolName}</span><b>ENSEIGNANT</b></div><div class="title">Carte professionnelle</div>
      <div class="person">${photo}<div class="identity"><div class="name">${name}</div><div class="meta">${subject}</div><div class="meta">${employeeNumber}</div></div></div>
      <img class="qr" src="${qr}" alt="QR"><div class="code">ID · ${code}</div></div><script>window.addEventListener('load',()=>setTimeout(()=>window.print(),250));window.addEventListener('afterprint',()=>window.close());</script></body></html>`);
    popup.document.close();
    setTimeout(() => setPrinting(false), 800);
  }

  const card = (
    <div ref={cardRef} className={`teacher-badge${compact ? ' compact' : ''}`}>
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
        {teacher.cardCode ? <QRCodeCanvas ref={qrRef} className="teacher-badge-qr" value={verificationUrl}
          size={128} level="M" bgColor="#ffffff" fgColor="#14253b" title={`Code QR de ${teacher.firstName} ${teacher.lastName}`} />
          : <div className="teacher-badge-qr placeholder" aria-label="Carte à émettre">Carte<br />à émettre</div>}
      </div>
      <div className="teacher-badge-footer">
        <span>{teacher.cardCode ? `ID · ${teacher.cardCode}` : 'Code non émis'}</span>
        <span>{teacher.cardNfcTag ? 'QR · NFC' : 'QR · BADGE'}</span>
      </div>
    </div>
  );

  if (compact) return <div className="teacher-badge-compact-wrap">{card}</div>;

  return <Card className="teacher-badge-card card-pad">
    <div className="section-head"><h2><CreditCard size={16} /> Carte enseignant</h2></div>
    {card}
    <div className="row gap-8 wrap mt-12 teacher-badge-actions-desktop">
      {onUpdate && <Button variant={teacher.cardCode ? 'secondary' : 'primary'} icon={teacher.cardCode ? RefreshCw : CreditCard}
        loading={issuing} onClick={() => issueCard(Boolean(teacher.cardCode))}>
        {teacher.cardCode ? 'Renouveler la carte' : 'Émettre la carte'}
      </Button>}
      <Button variant="secondary" icon={Printer} disabled={!teacher.cardCode} loading={printing} onClick={printCard}>Imprimer</Button>
      <Button variant="secondary" icon={Download} disabled={!teacher.cardCode} loading={exporting === 'png'} onClick={downloadCardImage}>Enregistrer la carte en PNG</Button>
      <Button variant="ghost" icon={FileDown} disabled={!teacher.cardCode} loading={exporting === 'pdf'} onClick={downloadCardPdf}>Télécharger le PDF</Button>
      {teacher.cardCode && <Button variant="ghost" size="sm" icon={Download} onClick={downloadQr}>Télécharger le QR seul</Button>}
      {teacher.cardCode && nfcAvailable() && <Button variant="ghost" size="sm" icon={Nfc} loading={writingNfc}
        onClick={writeNfcCard}>Écrire le badge NFC</Button>}
    </div>
    <div className="teacher-badge-actions-mobile">
      {onUpdate && <Button variant={teacher.cardCode ? 'secondary' : 'primary'} icon={teacher.cardCode ? RefreshCw : CreditCard}
        loading={issuing} onClick={() => issueCard(Boolean(teacher.cardCode))}>
        {teacher.cardCode ? 'Renouveler la carte' : 'Émettre la carte'}
      </Button>}
      <details className="teacher-badge-more-actions">
        <summary>Impression, export et NFC</summary>
        <div className="teacher-badge-mobile-tools">
          <Button size="sm" variant="secondary" icon={Printer} disabled={!teacher.cardCode} loading={printing} onClick={printCard}>Imprimer</Button>
          <Button size="sm" variant="secondary" icon={Download} disabled={!teacher.cardCode} loading={exporting === 'png'} onClick={downloadCardImage}>Enregistrer PNG</Button>
          <Button size="sm" variant="ghost" icon={FileDown} disabled={!teacher.cardCode} loading={exporting === 'pdf'} onClick={downloadCardPdf}>Télécharger PDF</Button>
          {teacher.cardCode && <Button size="sm" variant="ghost" icon={Download} onClick={downloadQr}>Télécharger le QR</Button>}
          {teacher.cardCode && nfcAvailable() && <Button size="sm" variant="ghost" icon={Nfc} loading={writingNfc}
            onClick={writeNfcCard}>Écrire le badge NFC</Button>}
        </div>
      </details>
    </div>
    {teacher.cardIssuedAt && <p className="small muted mt-8 teacher-badge-metadata">Émise le {new Date(teacher.cardIssuedAt).toLocaleDateString('fr-FR')}</p>}
    {teacher.cardNfcTag && <p className="small muted mt-4 teacher-badge-metadata">Tag NFC configuré · code {teacher.cardNfcTag}</p>}
  </Card>;
}
