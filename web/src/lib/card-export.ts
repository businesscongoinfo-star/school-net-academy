import { downloadCanvasPng, stackCanvases } from './card-image';
/**
 * Export des cartes scolaires : image PNG et fichier PDF, dessinés localement.
 *
 * Le navigateur de l'école n'a pas toujours d'imprimante, et l'impression
 * directe depuis un téléphone coupe souvent les cartes. On produit donc ici un
 * fichier au **format réel d'une carte bancaire** (85,6 × 54 mm, ISO/IEC 7810
 * ID-1), à 300 dpi, que l'école peut télécharger, envoyer à un imprimeur ou
 * archiver en PDF — sans dépendance externe.
 */
import JsBarcode from 'jsbarcode';
import { cardDocumentLabel, cardDocumentType, cardPersonLabel } from './card-vocabulary';
import type { SchoolCard } from './types';

export type CardSide = 'front' | 'back';

/** Dimensions officielles d'une carte (mm). */
export const CARD_W_MM = 85.6;
export const CARD_H_MM = 54;
const PT_PER_MM = 2.8346456693;
const DPI = 300;
const W = Math.round((CARD_W_MM / 25.4) * DPI);
const H = Math.round((CARD_H_MM / 25.4) * DPI);

const INK = '#081b17';
const MUTED = '#5b6f6a';
const PRIMARY = '#0f766e';
const PRIMARY_DARK = '#0a5b53';
const GOLD = '#c98a1a';
const LINE = '#d9e7e2';

const FONT = '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif';
const MONO = '"SFMono-Regular", "Consolas", "Liberation Mono", monospace';

function canvasOf(width = W, height = H) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error("Le navigateur ne permet pas de dessiner l'image.");
  return { canvas, ctx };
}

function roundRect(
  ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number,
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

/** Tronque un texte pour qu'il tienne dans `maxWidth` (ajoute une ellipse). */
function fit(ctx: CanvasRenderingContext2D, text: string, maxWidth: number) {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let value = text;
  while (value.length > 1 && ctx.measureText(`${value}…`).width > maxWidth) {
    value = value.slice(0, -1);
  }
  return `${value.trimEnd()}…`;
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width > maxWidth && line) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function shortDate(value: string | null | undefined) {
  if (!value) return '—';
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric' }).format(date);
}

function initialsOf(card: SchoolCard) {
  return `${card.firstName?.[0] ?? ''}${card.lastName?.[0] ?? ''}`.toUpperCase() || '—';
}

function loadImage(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.crossOrigin = 'anonymous';
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = src;
  });
}

/** Code-barres Code 128 dessiné sur son propre canvas, prêt à être copié. */
function barcodeCanvas(code: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 900;
  canvas.height = 160;
  try {
    JsBarcode(canvas, code, {
      format: 'CODE128',
      displayValue: false,
      height: 150,
      width: 3,
      margin: 0,
      background: '#ffffff',
      lineColor: INK,
    });
  } catch {
    return null;
  }
  return canvas;
}

/** Dessine le recto ou le verso sur un canvas 300 dpi. */
function paintCard(
  card: SchoolCard,
  side: CardSide,
  sources: {
    qr?: HTMLCanvasElement | null; photo?: HTMLImageElement | null; mask?: CardMask;
    logo?: HTMLImageElement | null; signature?: HTMLImageElement | null; stamp?: HTMLImageElement | null;
  },
) {
  const mask = sources.mask ?? {};
  const { canvas, ctx } = canvasOf();
  const pad = 40;
  const radius = 44;

  // Fond + cadre arrondi (l'impression garde le blanc autour des coins).
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, W, H);

  ctx.save();
  roundRect(ctx, 0, 0, W, H, radius);
  ctx.clip();

  const background = ctx.createLinearGradient(0, 0, W, H);
  background.addColorStop(0, side === 'front' ? '#eaf6f2' : '#f6faf8');
  background.addColorStop(0.55, '#ffffff');
  background.addColorStop(1, '#f1f8f5');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, W, H);

  // Filet haut : signature visuelle de la plateforme.
  const ribbon = ctx.createLinearGradient(0, 0, W, 0);
  ribbon.addColorStop(0, PRIMARY);
  ribbon.addColorStop(0.44, '#14b8a6');
  ribbon.addColorStop(1, GOLD);
  ctx.fillStyle = ribbon;
  ctx.fillRect(0, 0, W, 14);

  const schoolName = card.schoolName ?? 'Établissement';
  const short = card.schoolShort || schoolName.slice(0, 3).toUpperCase();
  const platform = card.platformName ?? 'School Net Academy';

  if (side === 'front') {
    /* ------------------------------- En-tête ------------------------------ */
    if (sources.logo) {
      // Logo déposé par l'école : cadre blanc, image contenue sans déformation.
      ctx.fillStyle = '#ffffff';
      roundRect(ctx, pad, 34, 84, 84, 22);
      ctx.fill();
      ctx.strokeStyle = LINE;
      ctx.lineWidth = 2;
      roundRect(ctx, pad, 34, 84, 84, 22);
      ctx.stroke();
      const inner = 70;
      const ratio = Math.min(inner / sources.logo.width, inner / sources.logo.height);
      const lw = sources.logo.width * ratio;
      const lh = sources.logo.height * ratio;
      ctx.drawImage(sources.logo, pad + (84 - lw) / 2, 34 + (84 - lh) / 2, lw, lh);
    } else {
      const markGradient = ctx.createLinearGradient(pad, 34, pad + 84, 118);
      markGradient.addColorStop(0, PRIMARY);
      markGradient.addColorStop(1, PRIMARY_DARK);
      ctx.fillStyle = markGradient;
      roundRect(ctx, pad, 34, 84, 84, 22);
      ctx.fill();
      ctx.fillStyle = '#eafff9';
      ctx.font = `700 34px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(short.slice(0, 2).toUpperCase(), pad + 42, 78);
    }

    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillStyle = INK;
    ctx.font = `700 34px ${FONT}`;
    ctx.fillText(fit(ctx, schoolName, 470), pad + 104, 74);
    ctx.fillStyle = MUTED;
    ctx.font = `500 21px ${FONT}`;
    // Le nom de la plateforme figure sous celui de l'établissement : la carte
    // est émise par School Net Academy avec le vocabulaire propre à la catégorie.
    ctx.fillText(fit(ctx, `${cardDocumentLabel(cardDocumentType(card))} · ${platform}`, 470), pad + 104, 106);

    ctx.textAlign = 'right';
    ctx.fillStyle = MUTED;
    ctx.font = `500 18px ${FONT}`;
    ctx.fillText('Année', W - pad, 62);
    ctx.fillStyle = INK;
    ctx.font = `700 28px ${FONT}`;
    ctx.fillText(card.schoolYear ?? '—', W - pad, 96);
    ctx.textAlign = 'left';

    /* -------------------------------- Photo ------------------------------- */
    const photoX = pad;
    const photoY = 168;
    const photoW = 168;
    const photoH = 200;
    ctx.save();
    roundRect(ctx, photoX, photoY, photoW, photoH, 26);
    ctx.clip();
    ctx.fillStyle = '#dff1ec';
    ctx.fillRect(photoX, photoY, photoW, photoH);
    if (sources.photo) {
      const ratio = Math.max(photoW / sources.photo.width, photoH / sources.photo.height);
      const dw = sources.photo.width * ratio;
      const dh = sources.photo.height * ratio;
      ctx.drawImage(sources.photo, photoX + (photoW - dw) / 2, photoY + (photoH - dh) / 2, dw, dh);
    } else {
      ctx.fillStyle = PRIMARY_DARK;
      ctx.font = `700 66px ${FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(initialsOf(card), photoX + photoW / 2, photoY + photoH / 2);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
    }
    ctx.restore();
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 2;
    roundRect(ctx, photoX, photoY, photoW, photoH, 26);
    ctx.stroke();

    /* ------------------------------- Identité ----------------------------- */
    const nameX = photoX + photoW + 34;
    const kind = cardPersonLabel(cardDocumentType(card));
    const group = card.className
      ?? (card.programName ? `${card.programName}${card.academicLevel ? ` · ${card.academicLevel}` : ''}` : 'Non affecté');

    ctx.fillStyle = INK;
    ctx.font = `700 44px ${FONT}`;
    ctx.fillText(fit(ctx, `${card.firstName} ${card.lastName}`.toUpperCase(), 560), nameX, 232);
    ctx.fillStyle = PRIMARY_DARK;
    ctx.font = `600 24px ${FONT}`;
    ctx.fillText(fit(ctx, `${kind} · ${group}`, 560), nameX, 272);

    const fields: [string, string][] = [
      ['Matricule', card.matricule],
      ['Naissance', mask.personal ? MASK : shortDate(card.birthDate)],
      ['Carte', mask.badge ? MASK : (card.cardCode ?? 'à émettre')],
      ['Validité', `${shortDate(card.validFrom)} – ${shortDate(card.validUntil)}`],
      ['Classe', card.className ?? card.programName ?? '—'],
      ['Ville', card.city ?? '—'],
    ];
    const colWidth = 250;
    fields.forEach(([label, value], index) => {
      const column = index % 2;
      const row = Math.floor(index / 2);
      const x = nameX + column * (colWidth + 24);
      const y = 322 + row * 58;
      ctx.fillStyle = MUTED;
      ctx.font = `600 15px ${FONT}`;
      ctx.fillText(label.toUpperCase(), x, y);
      ctx.fillStyle = INK;
      ctx.font = index % 2 === 0 && (label === 'Matricule' || label === 'Carte') ? `600 23px ${MONO}` : `600 23px ${FONT}`;
      ctx.fillText(fit(ctx, value, colWidth - 12), x, y + 28);
    });

    /* ------------------------------ QR + code ----------------------------- */
    const qrSize = 190;
    const qrX = W - pad - qrSize;
    const qrY = 300;
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, qrX, qrY, qrSize, qrSize, 18);
    ctx.fill();
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 2;
    ctx.stroke();
    if (sources.qr) {
      ctx.drawImage(sources.qr, qrX + 14, qrY + 14, qrSize - 28, qrSize - 28);
    }
    ctx.fillStyle = MUTED;
    ctx.font = `600 16px ${MONO}`;
    ctx.textAlign = 'center';
    ctx.fillText(
      fit(ctx, mask.badge ? MASK : (card.cardCode ?? card.matricule), qrSize + 60),
      qrX + qrSize / 2, qrY + qrSize + 26,
    );
    ctx.textAlign = 'left';

    /* ----------------------------- Code-barres ---------------------------- */
    const barcode = barcodeCanvas(card.cardCode ?? card.matricule);
    if (barcode) {
      const barW = 400;
      const barH = 58;
      ctx.drawImage(barcode, pad, 470, barW, barH);
    }
  } else {
    /* -------------------------------- Verso ------------------------------- */
    const band = ctx.createLinearGradient(0, 0, W, 130);
    band.addColorStop(0, PRIMARY_DARK);
    band.addColorStop(1, PRIMARY);
    ctx.fillStyle = band;
    ctx.fillRect(0, 14, W, 100);
    ctx.fillStyle = '#eafff9';
    ctx.font = `700 30px ${FONT}`;
    ctx.fillText("Conditions d'utilisation", pad, 78);
    ctx.textAlign = 'right';
    ctx.font = `600 20px ${FONT}`;
    ctx.fillText(fit(ctx, `${short} · ${card.schoolYear ?? ''}`, 320), W - pad, 78);
    ctx.textAlign = 'left';

    const rules = [
      'Cette carte est strictement personnelle et non transférable.',
      "Elle est exigée à l'entrée et lors de tout pointage de présence.",
      "En cas de perte ou de vol, prévenez sans délai l'administration.",
    ];
    ctx.font = `500 21px ${FONT}`;
    let ruleY = 178;
    for (const rule of rules) {
      ctx.fillStyle = PRIMARY;
      ctx.beginPath();
      ctx.arc(pad + 6, ruleY - 7, 5, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = INK;
      for (const line of wrap(ctx, rule, 600)) {
        ctx.fillText(line, pad + 24, ruleY);
        ruleY += 30;
      }
      ruleY += 8;
    }

    // Zone de vérification : QR + adresse courte.
    const qrSize = 150;
    const qrX = W - pad - qrSize;
    const qrY = 170;
    ctx.fillStyle = '#ffffff';
    roundRect(ctx, qrX, qrY, qrSize, qrSize, 16);
    ctx.fill();
    ctx.strokeStyle = LINE;
    ctx.lineWidth = 2;
    ctx.stroke();
    if (sources.qr) ctx.drawImage(sources.qr, qrX + 12, qrY + 12, qrSize - 24, qrSize - 24);

    ctx.fillStyle = MUTED;
    ctx.font = `500 17px ${FONT}`;
    const noteLines = wrap(ctx, "Scannez ce code pour vérifier l'authenticité de la carte.", qrSize + 40);
    let noteY = qrY + qrSize + 30;
    ctx.textAlign = 'center';
    noteLines.forEach((line) => { ctx.fillText(line, qrX + qrSize / 2, noteY); noteY += 22; });
    ctx.textAlign = 'left';

    // Signatures : titulaire, direction (signature numérisée), cachet.
    const signY = 462;
    const signW = 250;
    const columns = [pad, pad + signW + 40, W - pad - signW];
    ctx.strokeStyle = '#b9cfc9';
    ctx.lineWidth = 2;
    ctx.beginPath();
    for (const x of columns) {
      ctx.moveTo(x, signY);
      ctx.lineTo(x + signW, signY);
    }
    ctx.stroke();

    // Signature de l'établissement, posée au-dessus de sa ligne.
    if (sources.signature) {
      const maxW = signW - 20;
      const maxH = 62;
      const ratio = Math.min(maxW / sources.signature.width, maxH / sources.signature.height);
      const sw = sources.signature.width * ratio;
      const sh = sources.signature.height * ratio;
      ctx.drawImage(sources.signature, columns[1] + (signW - sw) / 2, signY - sh - 8, sw, sh);
    }
    ctx.fillStyle = MUTED;
    ctx.font = `500 16px ${FONT}`;
    ctx.fillText('Signature du titulaire', columns[0], signY + 26);
    ctx.fillStyle = INK;
    ctx.font = `700 18px ${FONT}`;
    ctx.fillText(fit(ctx, card.signerName ?? 'La Direction', signW), columns[1], signY + 26);
    ctx.fillStyle = MUTED;
    ctx.font = `500 15px ${FONT}`;
    ctx.fillText(fit(ctx, card.signerTitle ?? "Le Chef d'établissement", signW), columns[1], signY + 48);

    // Cachet de l'école.
    if (sources.stamp) {
      const maxW = signW - 30;
      const maxH = 62;
      const ratio = Math.min(maxW / sources.stamp.width, maxH / sources.stamp.height);
      const sw = sources.stamp.width * ratio;
      const sh = sources.stamp.height * ratio;
      ctx.drawImage(sources.stamp, columns[2] + (signW - sw) / 2, signY - sh - 8, sw, sh);
      ctx.fillStyle = MUTED;
      ctx.font = `500 15px ${FONT}`;
      ctx.fillText("Cachet de l'établissement", columns[2], signY + 26);
    } else {
      ctx.fillStyle = MUTED;
      ctx.font = `500 16px ${FONT}`;
      ctx.fillText("Cachet de l'établissement", columns[2], signY + 26);
    }
  }

  /* -------------------------------- Pied -------------------------------- */
  ctx.fillStyle = LINE;
  ctx.fillRect(pad, H - 74, W - pad * 2, 2);
  ctx.fillStyle = MUTED;
  ctx.font = `500 17px ${FONT}`;
  ctx.fillText(fit(ctx, `Carte propriété de ${schoolName}`, 620), pad, H - 32);
  ctx.textAlign = 'right';
  ctx.fillText(fit(ctx, `${card.platformShort ?? 'SNA'}${card.city ? ` · ${card.city}` : ''}`, 300), W - pad, H - 32);
  ctx.textAlign = 'left';

  ctx.restore();
  return canvas;
}

/** Rend une face de la carte (photo et QR chargés avant le dessin). */
export type CardMask = { personal?: boolean; badge?: boolean };

const MASK = '•••';

/** La carte exportée respecte le même cloisonnement que la carte affichée. */
function maskedCard(card: SchoolCard, mask: CardMask): SchoolCard {
  return {
    ...card,
    birthDate: mask.personal ? null : card.birthDate,
    cardCode: mask.badge ? null : card.cardCode,
  };
}

export async function renderCard(
  card: SchoolCard,
  side: CardSide,
  qr?: HTMLCanvasElement | null,
  mask: CardMask = {},
): Promise<HTMLCanvasElement> {
  const visible = maskedCard(card, mask);
  const [photo, logo, signature, stamp] = await Promise.all([
    visible.photo ? loadImage(visible.photo) : Promise.resolve(null),
    visible.logo ? loadImage(visible.logo) : Promise.resolve(null),
    visible.signature ? loadImage(visible.signature) : Promise.resolve(null),
    visible.stamp ? loadImage(visible.stamp) : Promise.resolve(null),
  ]);
  return paintCard(visible, side, { qr, photo, logo, signature, stamp, mask });
}

/* --------------------------------- Fichiers -------------------------------- */

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4_000);
}

function safeName(value: string) {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toLowerCase();
}

/** Recto et verso réunis dans une seule image PNG. */
export function downloadStackedCardPng(canvases: HTMLCanvasElement[], card: SchoolCard) {
  downloadCanvasPng(stackCanvases(canvases), `carte-${safeName(`${card.firstName}-${card.lastName}`)}-recto-verso.png`);
}

export function downloadCardPng(canvas: HTMLCanvasElement, card: SchoolCard, side: CardSide) {
  canvas.toBlob((blob) => {
    if (blob) download(blob, `carte-${safeName(`${card.firstName}-${card.lastName}`)}-${side}.png`);
  }, 'image/png');
}

function latin1(value: string) {
  const bytes = new Uint8Array(value.length);
  for (let i = 0; i < value.length; i += 1) bytes[i] = value.charCodeAt(i) & 0xff;
  return bytes;
}

function jpegBytes(canvas: HTMLCanvasElement) {
  const data = canvas.toDataURL('image/jpeg', 0.95).split(',')[1] ?? '';
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * Assemble un PDF dont chaque page fait exactement la taille d'une carte :
 * un imprimeur peut l'ouvrir tel quel, et l'école peut l'archiver.
 */
export function buildCardsPdf(canvases: HTMLCanvasElement[]): Blob {
  const pageW = (CARD_W_MM * PT_PER_MM).toFixed(2);
  const pageH = (CARD_H_MM * PT_PER_MM).toFixed(2);
  const chunks: Uint8Array[] = [];
  let length = 0;
  const push = (data: Uint8Array | string) => {
    const bytes = typeof data === 'string' ? latin1(data) : data;
    chunks.push(bytes);
    length += bytes.length;
  };
  const offsets: number[] = [];

  push('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');

  const pageCount = canvases.length;
  const totalObjects = 2 + pageCount * 3;
  const pagesId = 2;

  const startObject = (id: number) => {
    offsets[id] = length;
    push(`${id} 0 obj\n`);
  };

  startObject(1);
  push(`<< /Type /Catalog /Pages ${pagesId} 0 R >>\nendobj\n`);

  startObject(pagesId);
  const kids = canvases.map((_, index) => `${3 + index * 3} 0 R`).join(' ');
  push(`<< /Type /Pages /Count ${pageCount} /Kids [${kids}] >>\nendobj\n`);

  canvases.forEach((canvas, index) => {
    const pageId = 3 + index * 3;
    const imageId = pageId + 1;
    const contentId = pageId + 2;
    const jpeg = jpegBytes(canvas);

    startObject(pageId);
    push(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${pageW} ${pageH}] `
      + `/Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>\nendobj\n`,
    );

    startObject(imageId);
    push(
      `<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} `
      + `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
    );
    push(jpeg);
    push('\nendstream\nendobj\n');

    const content = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`;
    startObject(contentId);
    push(`<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`);
  });

  const xrefAt = length;
  push(`xref\n0 ${totalObjects + 1}\n0000000000 65535 f \n`);
  for (let id = 1; id <= totalObjects; id += 1) {
    push(`${String(offsets[id] ?? 0).padStart(10, '0')} 00000 n \n`);
  }
  push(`trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefAt}\n%%EOF\n`);

  // `Uint8Array` est accepté par Blob à l'exécution ; le typage strict de TS
  // (ArrayBuffer vs SharedArrayBuffer) demande cette conversion explicite.
  return new Blob(chunks as unknown as BlobPart[], { type: 'application/pdf' });
}

export function downloadCardsPdf(canvases: HTMLCanvasElement[], card: SchoolCard) {
  download(buildCardsPdf(canvases), `carte-${safeName(`${card.firstName}-${card.lastName}`)}.pdf`);
}
