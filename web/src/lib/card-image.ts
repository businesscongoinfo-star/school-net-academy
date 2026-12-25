/**
 * Outils communs d'export des cartes (élève et personnel) : image recto et
 * verso réunis, téléchargement d'un PNG, PDF à deux pages et impression au
 * format réel. Les deux familles de cartes utilisent les mêmes fichiers.
 */

export const CARD_PRINT_W_MM = 85.6;
export const CARD_PRINT_H_MM = 54;

/** Empile les faces (recto au-dessus du verso) sur fond blanc, séparées d'un petit espace. */
export function stackCanvases(canvases: HTMLCanvasElement[]): HTMLCanvasElement {
  if (canvases.length === 0) throw new Error('Aucune face à assembler.');
  const width = Math.max(...canvases.map((canvas) => canvas.width));
  const gap = Math.round(width * 0.04);
  const height = canvases.reduce((total, canvas) => total + canvas.height, 0) + gap * (canvases.length - 1);
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('Image impossible à assembler.');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  let y = 0;
  for (const canvas of canvases) {
    ctx.drawImage(canvas, Math.round((width - canvas.width) / 2), y);
    y += canvas.height + gap;
  }
  return out;
}

export function downloadCanvasPng(canvas: HTMLCanvasElement, filename: string) {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 4000);
  }, 'image/png');
}

/** PDF à deux pages (recto, verso), chaque page au format carte 85,6 × 54 mm. */
export async function downloadCanvasesPdf(canvases: HTMLCanvasElement[], filename: string) {
  const { jsPDF } = await import('jspdf');
  const pdf = new jsPDF({ orientation: 'landscape', unit: 'mm', format: [CARD_PRINT_W_MM, CARD_PRINT_H_MM], compress: true });
  canvases.forEach((canvas, index) => {
    if (index > 0) pdf.addPage([CARD_PRINT_W_MM, CARD_PRINT_H_MM], 'landscape');
    pdf.addImage(canvas.toDataURL('image/png'), 'PNG', 0, 0, CARD_PRINT_W_MM, CARD_PRINT_H_MM);
  });
  pdf.save(filename);
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character] ?? character);
}

/**
 * Impression : une page par face, au format réel de la carte. La fenêtre est
 * ouverte par le clic de l'utilisateur (sinon le navigateur la bloque) puis
 * remplie une fois les images prêtes.
 */
export function writePrintWindow(popup: Window, canvases: HTMLCanvasElement[], title: string) {
  const images = canvases
    .map((canvas) => `<img src="${canvas.toDataURL('image/png')}" alt="">`)
    .join('');
  popup.document.write(`<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
    <style>
      @page { size: ${CARD_PRINT_W_MM}mm ${CARD_PRINT_H_MM}mm; margin: 0; }
      html, body { margin: 0; padding: 0; background: #fff; }
      img { display: block; width: ${CARD_PRINT_W_MM}mm; height: ${CARD_PRINT_H_MM}mm; break-after: page; page-break-after: always; }
      img:last-of-type { break-after: auto; page-break-after: auto; }
    </style></head><body>${images}
    <script>window.addEventListener('load',function(){setTimeout(function(){window.print();},250);});window.addEventListener('afterprint',function(){window.close();});</script>
    </body></html>`);
  popup.document.close();
}
