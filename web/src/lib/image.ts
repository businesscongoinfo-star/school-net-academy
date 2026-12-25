/**
 * Préparation des photos d'identité côté navigateur.
 *
 * Les photos sont redimensionnées puis compressées en JPEG avant l'envoi :
 * une photo de téléphone de 4 Mo devient une vignette de 20 à 40 ko, ce qui
 * reste raisonnable pour la base et pour la sauvegarde Supabase.
 */

const MAX_FILE_SIZE = 15 * 1024 * 1024;

async function loadImage(file: File): Promise<ImageBitmap | HTMLImageElement> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(file);
    } catch {
      /* certains formats (HEIC…) ne passent pas : on tente l'élément <img> */
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error("Cette image n'a pas pu être lue."));
      image.src = url;
    });
    return image;
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function compressImage(file: File, { maxSize = 480, quality = 0.82 } = {}): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Choisissez un fichier image (JPG, PNG ou WebP).');
  }
  if (file.size > MAX_FILE_SIZE) {
    throw new Error('Image trop lourde : 15 Mo maximum.');
  }

  const source = await loadImage(file);
  const width = 'width' in source ? source.width : 0;
  const height = 'height' in source ? source.height : 0;
  if (!width || !height) throw new Error("Cette image n'a pas pu être lue.");

  const scale = Math.min(1, maxSize / Math.max(width, height));
  const targetWidth = Math.max(1, Math.round(width * scale));
  const targetHeight = Math.max(1, Math.round(height * scale));

  const canvas = document.createElement('canvas');
  canvas.width = targetWidth;
  canvas.height = targetHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Ce navigateur ne permet pas de préparer la photo.');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, targetWidth, targetHeight);
  context.drawImage(source as CanvasImageSource, 0, 0, targetWidth, targetHeight);
  if ('close' in source) source.close();

  return canvas.toDataURL('image/jpeg', quality);
}

/** Photo principale (480 px) + vignette (112 px) pour les listes. */
export async function preparePhoto(file: File): Promise<{ photo: string; photoThumb: string }> {
  const photo = await compressImage(file, { maxSize: 480, quality: 0.82 });
  const photoThumb = await compressImage(file, { maxSize: 112, quality: 0.72 });
  return { photo, photoThumb };
}

/**
 * Prépare un logo, une signature ou un cachet pour les documents officiels.
 *
 * Contrairement aux photos d'identité, ces images gardent leur **transparence**
 * (une signature scannée s'appose sur le fond de la carte, sans carré blanc).
 * On privilégie le PNG ; si le fichier reste trop lourd pour la base, on passe
 * en JPEG sur fond blanc puis on réduit progressivement la taille.
 */
export async function prepareBrandingImage(
  file: File,
  { maxSize = 520, maxBytes = 280_000, square = false } = {},
): Promise<string> {
  if (!file.type.startsWith('image/')) {
    throw new Error('Choisissez un fichier image (PNG, JPG, WebP ou SVG).');
  }
  if (file.size > MAX_FILE_SIZE) throw new Error('Image trop lourde : 15 Mo maximum.');

  const source = await loadImage(file);
  const width = 'width' in source ? source.width : 0;
  const height = 'height' in source ? source.height : 0;
  if (!width || !height) throw new Error("Cette image n'a pas pu être lue.");

  let size = maxSize;
  let best = '';
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const scale = Math.min(1, size / Math.max(width, height));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    // Logo carré (icône d'installation) : l'image est centrée sur un fond carré.
    const side = Math.max(targetWidth, targetHeight);
    canvas.width = square ? side : targetWidth;
    canvas.height = square ? side : targetHeight;
    const offsetX = Math.round((canvas.width - targetWidth) / 2);
    const offsetY = Math.round((canvas.height - targetHeight) / 2);
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Ce navigateur ne permet pas de préparer l’image.');
    context.drawImage(source as CanvasImageSource, offsetX, offsetY, targetWidth, targetHeight);

    const png = canvas.toDataURL('image/png');
    if (png.length <= maxBytes) { best = png; break; }

    // PNG trop lourd : fond blanc + JPEG (suffisant pour un logo opaque).
    context.globalCompositeOperation = 'destination-over';
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    const jpeg = canvas.toDataURL('image/jpeg', 0.9);
    if (jpeg.length <= maxBytes) { best = jpeg; break; }

    best = jpeg;
    size = Math.round(size * 0.7);
  }

  if ('close' in source) source.close();
  if (!best) throw new Error('Cette image n’a pas pu être préparée.');
  if (best.length > maxBytes) {
    throw new Error('Image encore trop lourde après compression. Choisissez une image plus simple.');
  }
  return best;
}
