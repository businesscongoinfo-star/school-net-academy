import html2canvas from 'html2canvas';
import { jsPDF } from 'jspdf';

type PdfOptions = {
  onClone?: (document: Document, element: HTMLElement) => void;
  scale?: number;
  viewportWidth?: number;
};

/** Capture le rapport visible et le télécharge en pages A4. */
export async function downloadElementPdf(
  element: HTMLElement,
  filename: string,
  options: PdfOptions = {},
): Promise<number> {
  await document.fonts?.ready;
  const clonedLayoutState: { value: { height: number; breakPoints: number[] } | null } = { value: null };
  const canvas = await html2canvas(element, {
    scale: options.scale ?? 1.6,
    backgroundColor: '#ffffff',
    useCORS: true,
    allowTaint: false,
    logging: false,
    scrollX: 0,
    scrollY: -window.scrollY,
    windowWidth: Math.max(document.documentElement.clientWidth, element.scrollWidth, options.viewportWidth ?? 0),
    windowHeight: Math.max(document.documentElement.clientHeight, element.scrollHeight),
    onclone: (clonedDocument, clonedElement) => {
      options.onClone?.(clonedDocument, clonedElement);
      const bounds = clonedElement.getBoundingClientRect();
      clonedLayoutState.value = {
        height: Math.max(clonedElement.scrollHeight, bounds.height, 1),
        breakPoints: Array.from(clonedElement.querySelectorAll<HTMLElement>('.card, table tr'))
          .map((node) => Math.round(node.getBoundingClientRect().bottom - bounds.top))
          .filter((point) => point > 0)
          .sort((a, b) => a - b),
      };
    },
  });

  if (!canvas.width || !canvas.height) throw new Error('Le rapport est vide.');
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4', compress: true });
  const pageWidth = 297;
  const pageHeight = 210;
  const margin = 10;
  const contentWidth = pageWidth - margin * 2;
  const contentHeight = pageHeight - margin * 2;
  const maxSliceHeight = Math.floor(canvas.width * contentHeight / contentWidth);
  const bounds = element.getBoundingClientRect();
  const clonedLayout = clonedLayoutState.value;
  const layoutHeight = clonedLayout?.height ?? Math.max(element.scrollHeight, bounds.height, 1);
  const scaleY = canvas.height / layoutHeight;
  const breakPoints = (clonedLayout?.breakPoints ?? Array.from(element.querySelectorAll<HTMLElement>('.card, table tr'))
    .map((node) => Math.round(node.getBoundingClientRect().bottom - bounds.top)))
    .map((point) => Math.round(point * scaleY))
    .filter((point) => point > 0 && point < canvas.height)
    .sort((a, b) => a - b);

  const slices: Array<{ start: number; end: number }> = [];
  let start = 0;
  while (start < canvas.height) {
    const limit = Math.min(canvas.height, start + maxSliceHeight);
    if (limit === canvas.height) {
      slices.push({ start, end: canvas.height });
      break;
    }
    const earliestBreak = start + Math.floor(maxSliceHeight * 0.58);
    const candidates = breakPoints.filter((point) => point >= earliestBreak && point <= limit);
    const end = candidates.length ? candidates[candidates.length - 1] : limit;
    slices.push({ start, end });
    start = end;
  }

  const pageCanvas = document.createElement('canvas');
  pageCanvas.width = canvas.width;
  const context = pageCanvas.getContext('2d');
  if (!context) throw new Error('Impossible de préparer les pages PDF.');

  slices.forEach(({ start: sliceStart, end }, index) => {
    const sliceHeight = end - sliceStart;
    pageCanvas.height = sliceHeight;
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, pageCanvas.width, pageCanvas.height);
    context.drawImage(canvas, 0, sliceStart, canvas.width, sliceHeight, 0, 0, pageCanvas.width, sliceHeight);

    if (index > 0) pdf.addPage();
    const imageHeight = sliceHeight * contentWidth / canvas.width;
    pdf.addImage(pageCanvas.toDataURL('image/jpeg', 0.94), 'JPEG', margin, margin, contentWidth, imageHeight, undefined, 'FAST');
    pdf.setFont('helvetica', 'normal');
    pdf.setFontSize(8);
    pdf.setTextColor(100, 116, 112);
    pdf.text(`${index + 1} / ${slices.length}`, pageWidth - margin, pageHeight - 4, { align: 'right' });
  });

  pdf.save(filename);
  return slices.length;
}
