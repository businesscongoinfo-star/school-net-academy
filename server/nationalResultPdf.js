/**
 * Relevé PDF d'un résultat d'examen national, généré à la publication.
 * Fonction pure : aucune lecture de base, pour rester utilisable depuis les routes publiques et élèves.
 */
import { jsPDF } from 'jspdf';

const TEAL = [15, 118, 110];
const INK = [15, 23, 42];
const MUTED = [100, 116, 139];
const OK = [21, 128, 61];
const KO = [185, 28, 28];

const dateLabel = (date) => date.toLocaleDateString('fr-FR', {
  timeZone: 'Africa/Brazzaville', day: '2-digit', month: 'long', year: 'numeric',
});

/** Renvoie le PDF encodé en data URL (base64). Les textes restent en caractères simples. */
export function renderResultPdfDataUrl(info, { issuedAt = new Date() } = {}) {
  const doc = new jsPDF({ unit: 'mm', format: 'a4' });
  const width = doc.internal.pageSize.getWidth();

  // Bandeau
  doc.setFillColor(...TEAL);
  doc.rect(0, 0, width, 46, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.text('RÉSULTAT D’EXAMEN NATIONAL', 20, 16);
  doc.setFontSize(20);
  doc.text(`${info.examName} ${info.examYear}`, 20, 28);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.text(info.countryName, 20, 37);

  // Identité de l'élève
  doc.setTextColor(...MUTED);
  doc.setFontSize(9);
  doc.text('ÉLÈVE', 20, 62);
  doc.setTextColor(...INK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.text(info.studentName, 20, 71);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(11);
  doc.setTextColor(...MUTED);
  doc.text([info.schoolName, info.className].filter(Boolean).join(' · ') || '—', 20, 79);

  // Identifiants
  const rows = [
    ['Code candidat', info.candidateCode],
    ['Matricule', info.matricule || '—'],
    ['Matricule national', info.nationalMatricule || '—'],
  ];
  let y = 96;
  for (const [label, value] of rows) {
    doc.setTextColor(...MUTED);
    doc.setFontSize(10);
    doc.text(label, 20, y);
    doc.setTextColor(...INK);
    doc.setFont('helvetica', 'bold');
    doc.text(String(value), 80, y);
    doc.setFont('helvetica', 'normal');
    doc.setDrawColor(226, 232, 240);
    doc.line(20, y + 3, width - 20, y + 3);
    y += 10;
  }

  // Résultat
  const average = Number(info.average).toFixed(2).replace('.', ',');
  doc.setTextColor(...MUTED);
  doc.setFontSize(9);
  doc.text('MOYENNE', 20, 136);
  doc.setTextColor(...INK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(40);
  doc.text(`${average}`, 20, 158);
  doc.setFontSize(16);
  doc.setTextColor(...MUTED);
  doc.text('/ 20', 62, 158);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(...MUTED);
  doc.text(`Seuil de réussite : ${Number(info.passing ?? 10).toString().replace('.', ',')} / 20`, 20, 172);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.setTextColor(...MUTED);
  doc.text('MENTION', 110, 136);
  doc.setTextColor(...INK);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(18);
  doc.text(info.mention || '—', 110, 147);

  const admitted = info.decision === 'admis';
  doc.setFillColor(...(admitted ? OK : KO));
  doc.roundedRect(110, 156, 58, 14, 3, 3, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFontSize(12);
  doc.text(admitted ? 'ADMIS' : 'AJOURNÉ', 139, 165, { align: 'center' });

  // Pied de page
  doc.setDrawColor(226, 232, 240);
  doc.line(20, 262, width - 20, 262);
  doc.setTextColor(...MUTED);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text(`Document généré automatiquement par School Net Academy le ${dateLabel(issuedAt)}.`, 20, 269);
  doc.text(`Vérification : code candidat ${info.candidateCode} sur la page publique des examens nationaux.`, 20, 274);

  return `data:application/pdf;base64,${Buffer.from(doc.output('arraybuffer')).toString('base64')}`;
}
