import { useState } from 'react';
import { FileText, ImageIcon, Paperclip, Trash2, Undo2 } from 'lucide-react';
import { del, post } from '../lib/api';
import { translate as translateStaticUI, useLanguage as useLanguageForStaticUI } from '../lib/language';
import { Badge, Button, Field, Input } from './ui';

/**
 * Couverture (image) et supports (fichiers) d'un ouvrage ou d'un cours en ligne.
 * Les ajouts sont préparés dans le formulaire puis envoyés après l'enregistrement.
 */

const MB = 1024 * 1024;
export const COVER_MAX_BYTES = 1.5 * MB;
export const SUPPORT_MAX_BYTES = 5 * MB;
export const SUPPORTS_PER_OWNER = 12;
const COVER_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const SUPPORT_TYPES = [...COVER_TYPES, 'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'];
export const SUPPORT_ACCEPT = '.pdf,.docx,.pptx,.xlsx,.jpg,.jpeg,.png,.webp';

export type MediaSupport = { id: string; title: string | null; fileName: string; mime: string; size: number; url: string };
export type MediaOwner = { coverId?: string | null; coverUrl?: string | null; supports?: MediaSupport[] };

export type PendingCover = { dataUrl: string; fileName: string; size: number };
export type PendingSupport = { key: string; dataUrl: string; fileName: string; title: string; size: number };
export type MediaDraft = {
  cover: PendingCover | null;
  coverRemoved: boolean;
  supports: PendingSupport[];
  removedSupportIds: string[];
};

export const emptyMediaDraft: MediaDraft = { cover: null, coverRemoved: false, supports: [], removedSupportIds: [] };

/** Taille approximative d'un contenu base64 (sans l'en-tête data:). */
function base64Size(dataUrl: string) {
  const payload = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor(payload.length * 0.75);
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('read'));
    reader.readAsDataURL(file);
  });
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => { URL.revokeObjectURL(url); resolve(image); };
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image')); };
    image.src = url;
  });
}

/** Réduit l'image de couverture (960 px au plus, JPEG) pour rester sous 1,5 Mo. */
async function prepareCover(file: File): Promise<PendingCover> {
  if (!COVER_TYPES.includes(file.type)) throw new Error('format');
  const image = await loadImage(file);
  const scale = Math.min(1, 960 / Math.max(image.naturalWidth, image.naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
  canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('image');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.85, 0.72, 0.6]) {
    const dataUrl = canvas.toDataURL('image/jpeg', quality);
    const size = base64Size(dataUrl);
    if (size <= COVER_MAX_BYTES) {
      return { dataUrl, fileName: `${file.name.replace(/\.[^.]+$/, '') || 'couverture'}.jpg`, size };
    }
  }
  throw new Error('size');
}

type Problem = 'format' | 'size' | 'read' | 'image' | 'count';

/** Hook : brouillon des fichiers d'un élément (ouvrage ou cours). */
export function useMediaDraft(owner: MediaOwner | null) {
  const [draft, setDraft] = useState<MediaDraft>(emptyMediaDraft);
  const [problem, setProblem] = useState<Problem | null>(null);
  const existing = (owner?.supports ?? []).filter((item) => !draft.removedSupportIds.includes(item.id));
  const removedItems = (owner?.supports ?? []).filter((item) => draft.removedSupportIds.includes(item.id));
  const coverShown = draft.cover ? draft.cover.dataUrl : (!draft.coverRemoved && owner?.coverUrl) || null;

  async function pickCover(file: File | undefined) {
    if (!file) return;
    try {
      const cover = await prepareCover(file);
      setDraft((current) => ({ ...current, cover, coverRemoved: false }));
      setProblem(null);
    } catch (error) {
      const code = (error as Error).message;
      setProblem(code === 'format' || code === 'size' ? code as Problem : 'image');
    }
  }

  function removeCover() {
    setDraft((current) => ({ ...current, cover: null, coverRemoved: Boolean(owner?.coverId) || current.coverRemoved }));
  }

  async function addSupports(files: FileList | null) {
    if (!files?.length) return;
    const pending: PendingSupport[] = [];
    for (const file of Array.from(files)) {
      if (!SUPPORT_TYPES.includes(file.type)) { setProblem('format'); continue; }
      if (file.size > SUPPORT_MAX_BYTES) { setProblem('size'); continue; }
      try {
        const dataUrl = await readAsDataUrl(file);
        pending.push({
          key: `${file.name}-${file.size}-${Math.random().toString(36).slice(2, 8)}`,
          dataUrl, fileName: file.name, title: file.name.replace(/\.[^.]+$/, ''), size: file.size,
        });
      } catch {
        setProblem('read');
      }
    }
    setDraft((current) => {
      const total = (owner?.supports ?? []).length - current.removedSupportIds.length + current.supports.length + pending.length;
      if (total > SUPPORTS_PER_OWNER) {
        setProblem('count');
        return current;
      }
      return { ...current, supports: [...current.supports, ...pending] };
    });
  }

  function renameSupport(key: string, title: string) {
    setDraft((current) => ({ ...current, supports: current.supports.map((item) => (item.key === key ? { ...item, title } : item)) }));
  }

  function dropPendingSupport(key: string) {
    setDraft((current) => ({ ...current, supports: current.supports.filter((item) => item.key !== key) }));
  }

  function toggleExistingSupport(id: string) {
    setDraft((current) => ({
      ...current,
      removedSupportIds: current.removedSupportIds.includes(id)
        ? current.removedSupportIds.filter((item) => item !== id)
        : [...current.removedSupportIds, id],
    }));
  }

  function reset() {
    setDraft(emptyMediaDraft);
    setProblem(null);
  }

  return {
    draft, problem, setProblem, existing, removedItems, coverShown, reset,
    pickCover, removeCover, addSupports, renameSupport, dropPendingSupport, toggleExistingSupport,
  };
}

/**
 * Envoie les fichiers préparés pour l'élément `basePath` (ex. `/library/books/ID`).
 * Ordre : retraits, couverture, supports.
 */
export async function persistMedia(basePath: string, owner: MediaOwner | null, draft: MediaDraft) {
  if (draft.coverRemoved && !draft.cover && owner?.coverId) {
    await del(`${basePath}/media/${owner.coverId}`);
  }
  for (const id of draft.removedSupportIds) {
    await del(`${basePath}/media/${id}`);
  }
  if (draft.cover) {
    await post(`${basePath}/media`, { role: 'cover', fileName: draft.cover.fileName, data: draft.cover.dataUrl });
  }
  for (const item of draft.supports) {
    await post(`${basePath}/media`, {
      role: 'support', fileName: item.fileName, title: item.title.trim() || item.fileName, data: item.dataUrl,
    });
  }
}

export function hasMediaChanges(draft: MediaDraft) {
  return Boolean(draft.cover || draft.coverRemoved || draft.supports.length || draft.removedSupportIds.length);
}

function formatSize(bytes: number) {
  if (bytes >= MB) return `${(bytes / MB).toFixed(1).replace('.', ',')} Mo`;
  return `${Math.max(1, Math.round(bytes / 1024))} Ko`;
}

/** Champs du formulaire : image de couverture + supports. */
export function MediaFields({ media, idPrefix, kind }: {
  media: ReturnType<typeof useMediaDraft>;
  idPrefix: string;
  kind: 'book' | 'course';
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { draft, problem, existing, coverShown } = media;
  const problemText: Record<Problem, string> = {
    format: __snaT('Format non accepté. Image : JPEG, PNG ou WebP. Supports : PDF, Word, PowerPoint, Excel ou image.'),
    size: __snaT('Fichier trop volumineux : couverture 1,5 Mo, support 5 Mo maximum.'),
    read: __snaT('Le fichier n’a pas pu être lu. Réessayez.'),
    image: __snaT('Cette image n’a pas pu être préparée. Essayez une autre image.'),
    count: __snaT('Nombre maximum de supports atteint pour cet élément.'),
  };

  return (
    <>
      <Field label={__snaT('Image de couverture')} htmlFor={`${idPrefix}Cover`} className="span-2"
        hint={__snaT(kind === 'book' ? 'JPEG, PNG ou WebP. Réduite automatiquement, 1,5 Mo au plus.' : 'Affichée sur la carte du cours et dans l’espace élève.')}>
        <div className="media-cover-field">
          <div className="media-cover-preview" aria-hidden={!coverShown}>
            {coverShown
              ? <img src={coverShown} alt="" />
              : <span><ImageIcon size={22} aria-hidden="true" /></span>}
          </div>
          <div className="media-cover-actions">
            <label className="btn btn-secondary media-file-label" htmlFor={`${idPrefix}CoverInput`}>
              <ImageIcon size={15} aria-hidden="true" />
              <span>{coverShown ? __snaT('Changer l’image') : __snaT('Choisir une image')}</span>
            </label>
            <input id={`${idPrefix}CoverInput`} className="sr-only" type="file" accept="image/jpeg,image/png,image/webp"
              onChange={(event) => { void media.pickCover(event.target.files?.[0]); event.target.value = ''; }} />
            {coverShown && (
              <Button variant="ghost" size="sm" icon={Trash2} onClick={media.removeCover}>{__snaT('Retirer l’image')}</Button>
            )}
          </div>
        </div>
      </Field>

      <Field label={__snaT(kind === 'book' ? 'Supports du livre' : 'Supports du cours')} htmlFor={`${idPrefix}Supports`} className="span-2"
        hint={__snaT('PDF, Word, PowerPoint, Excel ou image. 5 Mo maximum par fichier, 12 supports au plus.')}>
        <div className="media-supports">
          {existing.map((item) => (
            <div className="media-support-row" key={item.id}>
              <FileText size={16} aria-hidden="true" />
              <a href={item.url} target="_blank" rel="noopener noreferrer" className="media-support-name">
                {item.title || item.fileName}
              </a>
              <span className="tiny muted">{formatSize(item.size)}</span>
              <Button variant="ghost" size="sm" icon={Trash2} onClick={() => media.toggleExistingSupport(item.id)}>
                {__snaT('Retirer')}
              </Button>
            </div>
          ))}
          {media.removedItems.map((item) => (
            <div className="media-support-row is-removed" key={item.id}>
              <FileText size={16} aria-hidden="true" />
              <span className="media-support-name">{item.title || item.fileName}</span>
              <Badge tone="warning">{__snaT('Sera supprimé')}</Badge>
              <Button variant="ghost" size="sm" icon={Undo2} onClick={() => media.toggleExistingSupport(item.id)}>
                {__snaT('Annuler')}
              </Button>
            </div>
          ))}
          {draft.supports.map((item) => (
            <div className="media-support-row" key={item.key}>
              <Paperclip size={16} aria-hidden="true" />
              <Input id={`${idPrefix}SupportTitle-${item.key}`} className="media-support-title" value={item.title}
                aria-label={__snaT('Titre du support')} placeholder={__snaT('Titre du support')}
                onChange={(event) => media.renameSupport(item.key, event.target.value)} />
              <span className="tiny muted">{formatSize(item.size)}</span>
              <Button variant="ghost" size="sm" icon={Trash2} onClick={() => media.dropPendingSupport(item.key)}>
                {__snaT('Retirer')}
              </Button>
            </div>
          ))}
          {!existing.length && !draft.supports.length && <p className="tiny muted">{__snaT('Aucun support pour le moment.')}</p>}
          <label className="btn btn-secondary media-file-label" htmlFor={`${idPrefix}SupportsInput`}>
            <Paperclip size={15} aria-hidden="true" />
            <span>{__snaT('Ajouter des supports')}</span>
          </label>
          <input id={`${idPrefix}SupportsInput`} className="sr-only" type="file" multiple accept={SUPPORT_ACCEPT}
            onChange={(event) => { void media.addSupports(event.target.files); event.target.value = ''; }} />
        </div>
      </Field>

      {problem && <p className="form-alert span-2" role="alert">{problemText[problem]}</p>}
    </>
  );
}

/** Liste en lecture seule des supports d'un cours ou d'un ouvrage (ouverture dans un nouvel onglet). */
export function SupportLinks({ supports, heading }: { supports?: MediaSupport[] | null; heading?: string }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  if (!supports?.length) return null;
  return (
    <section className="media-support-list" aria-label={heading ? __snaT(heading) : __snaT('Supports')}>
      {heading && <h3 className="media-support-heading">{__snaT(heading)}</h3>}
      <ul>
        {supports.map((item) => (
          <li key={item.id}>
            <FileText size={15} aria-hidden="true" />
            <a href={item.url} target="_blank" rel="noopener noreferrer" className="media-support-name">
              {item.title || item.fileName}
            </a>
            <span className="tiny muted">{formatSize(item.size)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
