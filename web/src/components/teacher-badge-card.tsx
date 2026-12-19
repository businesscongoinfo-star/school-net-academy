import { useRef, useState } from 'react';
import { QRCodeCanvas } from 'qrcode.react';
import { CreditCard, Download, Nfc, Printer, RefreshCw } from 'lucide-react';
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
  const [printing, setPrinting] = useState(false);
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
    link.download = `carte-${teacher.employeeNumber ?? teacher.id}.png`;
    link.click();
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
    popup.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Carte de ${name}</title>
      <style>
        @page{size:86mm 54mm;margin:0}*{box-sizing:border-box}body{margin:0;padding:8mm;background:#f4f6fa;font:12px Arial,sans-serif;color:#14253b}
        .card{width:86mm;height:54mm;border-radius:4mm;overflow:hidden;background:linear-gradient(135deg,#fff 0 62%,#eef6f4 62%);border:1px solid #dae4e9;position:relative;padding:4mm}
        .brand{font-size:9px;font-weight:700;color:#15746d;letter-spacing:.08em;text-transform:uppercase;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:62mm}
        .title{font-size:7px;color:#738197;margin-top:1mm;text-transform:uppercase;letter-spacing:.12em}.person{display:flex;align-items:center;gap:3mm;margin-top:5mm}
        .photo{width:17mm;height:20mm;object-fit:cover;border-radius:2mm;background:#dfe8ed}.placeholder{display:grid;place-items:center;font-size:9px;font-weight:700;color:#28776e}
        .name{font-size:13px;font-weight:700;max-width:42mm;line-height:1.15}.meta{font-size:8px;color:#607187;margin-top:2mm;max-width:45mm;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
        .qr{position:absolute;width:18mm;height:18mm;right:4mm;bottom:4mm;background:#fff;padding:1mm;border-radius:1mm}.code{position:absolute;right:4mm;bottom:2mm;font-size:5.5px;color:#718092;max-width:25mm;overflow:hidden;text-align:right}
      </style></head><body><div class="card"><div class="brand">${schoolName}</div><div class="title">Carte du personnel enseignant</div>
      <div class="person">${photo}<div><div class="name">${name}</div><div class="meta">${subject}</div><div class="meta">${employeeNumber}</div></div></div>
      <img class="qr" src="${qr}" alt="QR"><div class="code">${code}</div></div><script>window.addEventListener('load',()=>setTimeout(()=>window.print(),250));window.addEventListener('afterprint',()=>window.close());</script></body></html>`);
    popup.document.close();
    setTimeout(() => setPrinting(false), 800);
  }

  const card = (
    <div className={`teacher-badge${compact ? ' compact' : ''}`}>
      <div className="teacher-badge-brand"><span><CreditCard size={14} /> {teacher.schoolName ?? 'School Net Academy'}</span><b>ENSEIGNANT</b></div>
      <div className="teacher-badge-main">
        {teacher.photo ? <img className="teacher-badge-photo" src={teacher.photo} alt="" />
          : <div className="teacher-badge-photo placeholder">{teacher.firstName[0]}{teacher.lastName[0]}</div>}
        <div className="teacher-badge-copy"><strong>{teacher.firstName} {teacher.lastName}</strong>
          <span>{teacher.subject || 'Équipe pédagogique'}</span>
          <span>{teacher.employeeNumber ?? 'Personnel'}</span>
        </div>
        {teacher.cardCode ? <QRCodeCanvas ref={qrRef} className="teacher-badge-qr" value={teacher.cardCode}
          size={96} level="M" bgColor="#ffffff" fgColor="#14253b" title={`Code QR de ${teacher.firstName} ${teacher.lastName}`} />
          : <div className="teacher-badge-qr placeholder" aria-label="Carte à émettre">Carte<br />à émettre</div>}
      </div>
      <div className="teacher-badge-footer"><span>{teacher.cardCode ?? 'Code non émis'}</span><span>{teacher.cardNfcTag ? 'QR · NFC' : 'QR · badge'}</span></div>
    </div>
  );

  if (compact) return <div className="teacher-badge-compact-wrap">{card}</div>;

  return <Card className="teacher-badge-card card-pad">
    <div className="section-head"><h2><CreditCard size={16} /> Carte enseignant</h2></div>
    {card}
    <div className="row gap-8 wrap mt-12">
      {onUpdate && <Button variant={teacher.cardCode ? 'secondary' : 'primary'} icon={teacher.cardCode ? RefreshCw : CreditCard}
        loading={issuing} onClick={() => issueCard(Boolean(teacher.cardCode))}>
        {teacher.cardCode ? 'Renouveler la carte' : 'Émettre la carte'}
      </Button>}
      <Button variant="secondary" icon={Printer} disabled={!teacher.cardCode} loading={printing} onClick={printCard}>Imprimer</Button>
      {teacher.cardCode && <Button variant="ghost" size="sm" icon={Download} onClick={downloadQr}>Télécharger QR</Button>}
      {teacher.cardCode && nfcAvailable() && <Button variant="ghost" size="sm" icon={Nfc} loading={writingNfc}
        onClick={writeNfcCard}>Écrire le badge NFC</Button>}
    </div>
    {teacher.cardIssuedAt && <p className="small muted mt-8">Émise le {new Date(teacher.cardIssuedAt).toLocaleDateString('fr-FR')}</p>}
    {teacher.cardNfcTag && <p className="small muted mt-4">Tag NFC configuré · code {teacher.cardNfcTag}</p>}
  </Card>;
}
