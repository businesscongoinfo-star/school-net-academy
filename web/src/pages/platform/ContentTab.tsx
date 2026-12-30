import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Save, RotateCcw, Eye, Type, BarChart3, CreditCard, Mail, Phone, Megaphone, Globe2, AlertTriangle, Handshake, Plus, Trash2, ImagePlus, Share2, PlayCircle, FileText,
} from 'lucide-react';
import { ApiError, get, post, put } from '../../lib/api';
import { Badge, Button, Card, Field, Input, Textarea } from '../../components/ui';
import { useToast } from '../../components/toast';
import { DEFAULT_CONTENT, mergeContent, type SiteContent } from '../../lib/content';
import { formatDate } from '../../lib/format';
import { prepareBrandingImage } from '../../lib/image';
import { StaticText } from '../../components/static-text';


/**
 * Édition du site public (héros, chiffres, tarifs, contact, bandeau).
 * Chaque section est enregistrée indépendamment ; les valeurs par défaut
 * restent disponibles via « Réinitialiser ».
 */

type Section = 'branding' | 'hero' | 'video' | 'stats' | 'pricing' | 'contact' | 'secretariat' | 'legal' | 'banner' | 'partners' | 'illustrations' | 'social';

const SECTIONS: { id: Section; label: string; icon: typeof Type }[] = [
  { id: 'branding', label: 'Logo plateforme', icon: ImagePlus },
  { id: 'hero', label: 'Page d’accueil', icon: Type },
  { id: 'video', label: 'Vidéo publique', icon: PlayCircle },
  { id: 'stats', label: 'Chiffres clés', icon: BarChart3 },
  { id: 'partners', label: 'Partenaires & collaborateurs', icon: Handshake },
  { id: 'illustrations', label: 'Images d’accueil', icon: ImagePlus },
  { id: 'pricing', label: 'Tarifs', icon: CreditCard },
  { id: 'contact', label: 'Contact public', icon: Mail },
  { id: 'secretariat', label: 'Secrétariat', icon: Phone },
  { id: 'legal', label: 'Textes légaux', icon: FileText },
  { id: 'social', label: 'Réseaux sociaux', icon: Share2 },
  { id: 'banner', label: 'Bandeau', icon: Megaphone },
];

/* eslint-disable @typescript-eslint/no-explicit-any */
export function ContentTab({ canWrite, canManageBrand, canManageContacts, canManageSecretariat, canManageLegal }: { canWrite: boolean; canManageBrand: boolean; canManageContacts: boolean; canManageSecretariat: boolean; canManageLegal: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const [section, setSection] = useState<Section>('hero');
  const [draft, setDraft] = useState<SiteContent>(DEFAULT_CONTENT);
  const [uploading, setUploading] = useState(false);

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['platform', 'content'],
    queryFn: () => get<{ content: SiteContent; updatedAt: string | null }>('/platform/content'),
  });

  useEffect(() => {
    if (data) setDraft(mergeContent({ content: data.content, updatedAt: data.updatedAt }));
  }, [data]);

  const initial = useMemo(() => mergeContent({ content: data?.content, updatedAt: data?.updatedAt ?? null }), [data]);
  const dirty = useMemo(() => JSON.stringify(draft) !== JSON.stringify(initial), [draft, initial]);

  const save = useMutation({
    mutationFn: (body: Record<string, unknown>) => put('/platform/content', body),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'content'] });
      queryClient.invalidateQueries({ queryKey: ['platform', 'catalog-admin'] });
      queryClient.invalidateQueries({ queryKey: ['site-content'] });
      success(__snaT('Site public mis à jour'), __snaT('Les tarifs du catalogue et du paiement sont également actualisés.'));
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.')),
  });

  const reset = useMutation({
    mutationFn: (target: Section) => post('/platform/content/reset', { section: target }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'content'] });
      queryClient.invalidateQueries({ queryKey: ['site-content'] });
      success(__snaT('Section réinitialisée'));
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : __snaT('Réinitialisation de la section impossible.')),
  });

  if (isError) {
    return (
      <Card className="card-pad">
        <div className="row gap-10" style={{ alignItems: 'center' }}>
          <AlertTriangle size={18} />
          <span className="grow">{<StaticText source={"Impossible de charger le contenu du site."} />}</span>
          <Button onClick={() => refetch()}>{__snaT("Réessayer")}</Button>
        </div>
      </Card>
    );
  }

  async function uploadImage(file: File, kind: 'logo' | 'illustration', square = false, size = 400) {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error(__snaT('Choisissez une image JPG, PNG ou WebP.'));
    const data = await prepareBrandingImage(file, kind === 'logo' ? { maxSize: size, maxBytes: size > 256 ? 80000 : 30000, square } : { maxSize: 1200, maxBytes: 160000 });
    return (await post<{ url: string }>('/platform/content/assets', { data })).url;
  }
  async function pickPlatformLogo(file?: File) {
    if (!file) return;
    setUploading(true);
    try {
      // Deux variantes carrées : 512 px pour le logo, 192 px pour l'icône installée (tailles déclarées exactes).
      const logoUrl = await uploadImage(file, 'logo', true, 512);
      const iconUrl = await uploadImage(file, 'logo', true, 192);
      setDraft((current) => ({ ...current, branding: { logoUrl, iconUrl } }));
    } catch (error) { toastError(error instanceof Error ? error.message : __snaT('Logo impossible à importer.')); }
    finally { setUploading(false); }
  }

  async function pickLogo(file: File | undefined, index: number) {
    if (!file) return;
    setUploading(true);
    try {
      const url = await uploadImage(file, 'logo');
      setDraft((current) => ({ ...current, partners: current.partners.map((item, i) => i === index ? { ...item, logoUrl: url } : item) }));
    } catch (error) { toastError(error instanceof Error ? error.message : __snaT('Image impossible à importer.')); }
    finally { setUploading(false); }
  }
  async function pickIllustrations(files: File[]) {
    if (!files.length) return;
    const remaining = 6 - draft.illustrations.length;
    if (files.length > remaining) { toastError(__snaT('Vous pouvez ajouter encore {remaining} image(s) au maximum.', { remaining })); return; }
    setUploading(true);
    try {
      for (const file of files) {
        const url = await uploadImage(file, 'illustration');
        setDraft((current) => ({ ...current, illustrations: [...current.illustrations, { src: url, alt: 'Élèves et étudiants dans leur établissement' }] }));
      }
    } catch (error) { toastError(error instanceof Error ? error.message : __snaT('Image impossible à importer.')); }
    finally { setUploading(false); }
  }

  async function pickVideoPoster(file?: File) {
    if (!file) return;
    setUploading(true);
    try {
      const url = await uploadImage(file, 'illustration');
      setDraft((current) => ({ ...current, video: { ...current.video, posterUrl: url } }));
    } catch (error) { toastError(error instanceof Error ? error.message : __snaT('Affiche impossible à importer.')); }
    finally { setUploading(false); }
  }

  async function replaceIllustration(file: File | undefined, index: number) {
    if (!file) return;
    setUploading(true);
    try {
      const url = await uploadImage(file, 'illustration');
      setDraft((current) => ({ ...current, illustrations: current.illustrations.map((item, i) => i === index ? { ...item, src: url } : item) }));
    } catch (error) { toastError(error instanceof Error ? error.message : __snaT('Image impossible à importer.')); }
    finally { setUploading(false); }
  }

  const setHero = (key: keyof SiteContent['hero'], value: string | string[]) =>
    setDraft({ ...draft, hero: { ...draft.hero, [key]: value } });
  const setContact = (key: keyof SiteContent['contact'], value: string) =>
    setDraft({ ...draft, contact: { ...draft.contact, [key]: value } });
  const setSecretariat = (key: keyof SiteContent['secretariat'], value: string) =>
    setDraft({ ...draft, secretariat: { ...draft.secretariat, [key]: value } });
  const setPlan = (index: number, patch: Partial<SiteContent['pricing']['plans'][number]>) => {
    const plans = draft.pricing.plans.map((plan, i) => (i === index ? { ...plan, ...patch } : plan));
    setDraft({ ...draft, pricing: { ...draft.pricing, plans } });
  };
  const setStat = (index: number, patch: Partial<SiteContent['stats'][number]>) => {
    const stats = draft.stats.map((stat, i) => (i === index ? { ...stat, ...patch } : stat));
    setDraft({ ...draft, stats });
  };

  return (
    <div className="stack gap-16">
      <Card className="card-pad">
        <div className="row gap-12 wrap" style={{ alignItems: 'center' }}>
          <span className="plat-mini-icon"><Globe2 size={16} /></span>
          <div className="grow">
            <strong>{__snaT("Site public")}</strong>
            <div className="tiny muted">{<StaticText source={"Textes de la page d’accueil — enregistrés sans redéploiement."} />}{data?.updatedAt
              ? __snaT('Dernière modification : {date}.', { date: formatDate(data.updatedAt) })
              : __snaT('Aucune modification pour l’instant.')}
            </div>
          </div>
          <Badge tone={dirty ? 'warning' : 'neutral'}>{__snaT(dirty ? 'Modifications non enregistrées' : 'À jour')}</Badge>
          <a className="btn btn-secondary btn-sm" href="/" target="_blank" rel="noreferrer">
            <Eye size={14} />{<StaticText source={" Voir le site"} />}</a>
          <Button
            variant="primary"
            icon={Save}
            disabled={!canWrite || !dirty || uploading}
            loading={save.isPending}
            onClick={() => save.mutate({ [section]: draft[section] } as Record<string, unknown>)}
          >{<StaticText source={"Enregistrer"} />}</Button>
        </div>
      </Card>

      <div className="plat-tabs" role="tablist" aria-label={__snaT("Sections du site")}>
        {SECTIONS.filter((entry) => {
          if (['branding', 'social'].includes(entry.id) && !canManageBrand) return false;
          if (entry.id === 'contact' && !canManageContacts) return false;
          if (entry.id === 'secretariat' && !canManageSecretariat) return false;
          if (entry.id === 'legal' && !canManageLegal) return false;
          return true;
        }).map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={section === entry.id}
            className={`tab-btn${section === entry.id ? ' active' : ''}`}
            onClick={() => setSection(entry.id)}
          >
            <entry.icon size={15} /> {__snaT(entry.label)}
          </button>
        ))}
        <button
          type="button"
          className="tab-btn"
          disabled={!canWrite || uploading}
          style={{ marginLeft: 'auto' }}
          onClick={() => { setDraft(initial); reset.mutate(section); }}
        >
          <RotateCcw size={14} />{<StaticText source={" Réinitialiser cette section"} />}</button>
      </div>

      {isLoading ? (
        <Card className="card-pad"><div className="skeleton" style={{ height: 220 }} /></Card>
      ) : (
        <Card className="card-pad">
          {section === 'branding' && canManageBrand && <div className="stack gap-16">
            <div><h3>{<StaticText source={"Logo de la plateforme"} />}</h3><p className="small muted">{<StaticText source={"Choisissez un logo depuis votre appareil. Il sera affiché sur les pages publiques, de connexion et dans l’application. Le logo propre à chaque école reste inchangé. Cliquez sur Enregistrer pour publier."} />}</p></div>
            {draft.branding.logoUrl ? <img src={draft.branding.logoUrl} alt={__snaT("Aperçu du logo de la plateforme")} style={{ maxWidth: '100%', width: 220, maxHeight: 100, objectFit: 'contain', objectPosition: 'left' }} /> : <p className="small muted">{<StaticText source={"Logo School Net Academy par défaut."} />}</p>}
            <label className="small strong">{<StaticText source={"Choisir ou remplacer le logo"} />}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canManageBrand || uploading} style={{ display: 'block', marginTop: 8, maxWidth: '100%' }} onChange={(event) => { void pickPlatformLogo(event.target.files?.[0]); event.target.value = ''; }} />
            </label>
            {uploading && <p role="status" className="small muted">{<StaticText source={"Préparation du logo…"} />}</p>}
            {draft.branding.logoUrl && <div><Button icon={Trash2} disabled={uploading} onClick={() => setDraft({ ...draft, branding: { logoUrl: '', iconUrl: '' } })}>{<StaticText source={"Rétablir le logo par défaut"} />}</Button></div>}
          </div>}
          {section === 'social' && canManageBrand && <div className="stack gap-16">
            <div><h3>{<StaticText source={"Réseaux sociaux"} />}</h3><p className="small muted">{<StaticText source={"Ajoutez les adresses HTTPS de vos pages officielles. Seuls les liens renseignés apparaîtront en bas de la page publique. Laissez un champ vide pour le masquer."} />}</p></div>
            <div className="form-grid">{([
              ['facebook', 'Facebook', 'https://facebook.com/votre-page'],
              ['instagram', 'Instagram', 'https://instagram.com/votre-compte'],
              ['linkedin', 'LinkedIn', 'https://linkedin.com/company/…'],
              ['youtube', 'YouTube', 'https://youtube.com/@votre-chaine'],
              ['tiktok', 'TikTok', 'https://tiktok.com/@votre-compte'],
              ['x', 'X', 'https://x.com/votre-compte'],
              ['whatsapp', 'WhatsApp', 'https://wa.me/243XXXXXXXXX'],
              ['telegram', 'Telegram', 'https://t.me/votre-canal'],
            ] as const).map(([key, label, placeholder]) => <Field key={key} label={label} htmlFor={`social-${key}`}><Input id={`social-${key}`} type="url" maxLength={500} placeholder={__snaT(placeholder)} value={draft.social[key]} onChange={(e) => setDraft({ ...draft, social: { ...draft.social, [key]: e.target.value } })} /></Field>)}</div>
          </div>}
          {section === 'video' && <div className="stack gap-16">
            <div>
              <h3>{<StaticText source={"Vidéo de présentation publique"} />}</h3>
              <p className="small muted">{<StaticText source={"La page d’accueil lit une vidéo MP4 ou WebM directe. Le lecteur, l’affiche et les sous-titres restent accessibles; les liens sont validés côté serveur."} />}</p>
            </div>
            <label className="row gap-8" style={{ alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={draft.video.enabled}
                onChange={(event) => setDraft({ ...draft, video: { ...draft.video, enabled: event.target.checked } })} />{<StaticText source={"Afficher la vidéo sur la page d’accueil"} />}</label>
            <Field label={__snaT("Adresse directe de la vidéo")} hint={__snaT("HTTPS vers un fichier .mp4 ou .webm, ou le chemin local /videos/school-net-academy-presentation.mp4.")}>
              <Input type="text" maxLength={500} value={draft.video.url}
                onChange={(event) => setDraft({ ...draft, video: { ...draft.video, url: event.target.value } })} />
            </Field>
            <Field label={__snaT("Lien « Regarder la vidéo » (YouTube, TikTok…)")} hint={__snaT("Facultatif. Renseigné, un bouton « Regarder la vidéo » bien visible sur l’accueil redirige le visiteur vers cette vidéo (nouvel onglet). Laissez vide pour utiliser le lecteur intégré ci-dessus.")}>
              <Input type="url" maxLength={500} placeholder={__snaT("https://youtube.com/watch?v=…")} value={draft.video.watchUrl}
                onChange={(event) => setDraft({ ...draft, video: { ...draft.video, watchUrl: event.target.value } })} />
            </Field>
            <div className="form-grid">
              <Field label={__snaT("Affiche (poster)")} hint={__snaT("URL HTTPS, affiche par défaut ou image importée ci-dessous.")}>
                <Input type="text" maxLength={500} value={draft.video.posterUrl}
                  onChange={(event) => setDraft({ ...draft, video: { ...draft.video, posterUrl: event.target.value } })} />
              </Field>
              <Field label={__snaT("Sous-titres français (WebVTT)")} hint={__snaT("Lien HTTPS vers un .vtt ou chemin de sous-titres par défaut; laissez vide pour ne pas afficher de piste.")}>
                <Input type="text" maxLength={500} value={draft.video.subtitlesUrl}
                  onChange={(event) => setDraft({ ...draft, video: { ...draft.video, subtitlesUrl: event.target.value } })} />
              </Field>
              <label className="field span-2">
                <span className="label">{<StaticText source={"Importer une affiche"} />}</span>
                <input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canWrite || uploading}
                  style={{ display: 'block', marginTop: 8, maxWidth: '100%' }}
                  onChange={(event) => { void pickVideoPoster(event.target.files?.[0]); event.target.value = ''; }} />
              </label>
            </div>
            {draft.video.posterUrl && <img src={draft.video.posterUrl} alt={__snaT("Aperçu de l’affiche vidéo")} style={{ maxWidth: '100%', width: 480, maxHeight: 270, objectFit: 'cover', borderRadius: 12 }} />}
            {uploading && <p role="status" className="small muted">{<StaticText source={"Import de l’affiche…"} />}</p>}
          </div>}
          {section === 'hero' && (
            <div className="form-grid">
              <Field label={__snaT("Pastille")} hint={__snaT("Petit badge devant la ligne d’accroche.")}>
                <Input value={draft.hero.badge} onChange={(e) => setHero('badge', e.target.value)} />
              </Field>
              <Field label={__snaT("Ligne d’accroche")}>
                <Input value={draft.hero.eyebrow} onChange={(e) => setHero('eyebrow', e.target.value)} />
              </Field>
              <Field label={__snaT("Titre — première ligne")}>
                <Input value={draft.hero.titleLine1} onChange={(e) => setHero('titleLine1', e.target.value)} />
              </Field>
              <Field label={__snaT("Titre — passage en couleur")}>
                <Input value={draft.hero.titleAccent} onChange={(e) => setHero('titleAccent', e.target.value)} />
              </Field>
              <Field label={__snaT("Texte d’introduction")} className="span-2">
                <Textarea rows={4} value={draft.hero.lead} onChange={(e) => setHero('lead', e.target.value)} />
              </Field>
              <Field label={__snaT("Bouton principal")}>
                <Input value={draft.hero.ctaPrimary} onChange={(e) => setHero('ctaPrimary', e.target.value)} />
              </Field>
              <Field label={__snaT("Bouton secondaire")}>
                <Input value={draft.hero.ctaSecondary} onChange={(e) => setHero('ctaSecondary', e.target.value)} />
              </Field>
              <Field label={__snaT("Points rassurants")} hint={__snaT("Un point par ligne (3 maximum affichés).")} className="span-2">
                <Textarea
                  rows={3}
                  value={draft.hero.notes.join('\n')}
                  onChange={(e) => setHero('notes', e.target.value.split('\n').map((v) => v.trim()).filter(Boolean).slice(0, 4))}
                />
              </Field>
            </div>
          )}

          {section === 'stats' && (
            <div className="form-grid">
              {draft.stats.map((stat, index) => (
                <div key={index} className="span-2 row gap-10">
                  <div style={{ width: 140 }}><Input value={stat.value} onChange={(e) => setStat(index, { value: e.target.value })} placeholder="100+" /></div>
                  <div className="grow"><Input value={stat.label} onChange={(e) => setStat(index, { label: e.target.value })} placeholder={__snaT("Écoles accompagnées")} /></div>
                </div>
              ))}
              <p className="tiny muted span-2">{<StaticText source={"Ces quatre chiffres apparaissent sous le bandeau d’accueil."} />}</p>
            </div>
          )}

          {section === 'partners' && (
            <div className="stack gap-16">
              <div><strong>{<StaticText source={"Partenaires & collaborateurs"} />}</strong>
                <p className="small muted">{<StaticText source={"Ajoutez uniquement des partenaires réels et autorisés. Ils défilent sur la page d’accueil ; aucun exemple n’est publié par défaut. Choisissez un logo depuis votre appareil ou indiquez son URL HTTPS. Publiez seulement des photos pour lesquelles vous disposez des autorisations nécessaires."} />}</p>
              </div>
              {uploading && <p role="status" className="small muted">{<StaticText source={"Préparation et envoi de l’image…"} />}</p>}
              {draft.partners.map((partner, index) => (
                <div key={index} className="form-grid" style={{ padding: 16, border: '1px solid var(--line)', borderRadius: 12 }}>
                  <Field label={__snaT('Nom du partenaire {number}', { number: index + 1 })}>
                    <Input value={partner.name} maxLength={100} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, name: e.target.value } : item) })} />
                  </Field>
                  <Field label={__snaT("Présentation courte (facultative)")}>
                    <Input value={partner.description} maxLength={120} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, description: e.target.value } : item) })} />
                  </Field>
                  <Field label={__snaT("Logo du partenaire")} hint={__snaT("Choisir une photo sur votre appareil ou renseigner une URL HTTPS.")}>
                    <div className="stack gap-8">
                      {partner.logoUrl && <img src={partner.logoUrl} alt={__snaT('Aperçu du logo {name}', { name: partner.name })} style={{ width: 76, height: 76, objectFit: 'contain', background: '#f2f4f7', borderRadius: 8 }} />}
                      <label className={`content-image-picker${!canWrite || uploading ? ' is-disabled' : ''}`}>
                        <ImagePlus size={16} /> {__snaT(uploading ? 'Préparation de la photo…' : 'Choisir une photo dans la galerie ou les dossiers')}
                        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canWrite || uploading} aria-label={__snaT('Choisir le logo du partenaire {number}', { number: index + 1 })} onChange={(e) => { void pickLogo(e.target.files?.[0], index); e.target.value = ''; }} />
                      </label>
                      {partner.logoUrl && <div><Button size="sm" variant="ghost" disabled={!canWrite || uploading} onClick={() => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, logoUrl: '' } : item) })}>{<StaticText source={"Retirer la photo"} />}</Button></div>}
                      <Input aria-label={__snaT('URL du logo du partenaire {number}', { number: index + 1 })} placeholder={__snaT("Ou coller une URL HTTPS (facultatif)")} value={partner.logoUrl} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, logoUrl: e.target.value } : item) })} />
                    </div>
                  </Field>
                  <Field label={__snaT("Site HTTPS du partenaire (facultatif)")}>
                    <Input type="url" placeholder={__snaT("https://…")} value={partner.website} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, website: e.target.value } : item) })} />
                  </Field>
                  <div className="span-2"><Button icon={Trash2} disabled={!canWrite || uploading} onClick={() => setDraft({ ...draft, partners: draft.partners.filter((_, i) => i !== index) })}>{<StaticText source={"Retirer"} />}</Button></div>
                </div>
              ))}
              {!draft.partners.length && <p className="small muted">{<StaticText source={"Aucun partenaire publié pour le moment."} />}</p>}
              <div><Button icon={Plus} disabled={!canWrite || uploading || draft.partners.length >= 30} onClick={() => setDraft({ ...draft, partners: [...draft.partners, { name: '', description: '', logoUrl: '', website: '' }] })}>{<StaticText source={"Ajouter un partenaire"} />}</Button></div>
            </div>
          )}

          {section === 'illustrations' && <div className="stack gap-16">
            <div><strong>{<StaticText source={"Images du bandeau d’accueil"} />}</strong>
              <p className="small muted">{<StaticText source={"Sélectionnez jusqu’à six images JPG, PNG ou WebP depuis la galerie ou vos dossiers. Elles sont compressées puis défilent sur la page publique. Utilisez uniquement des photos autorisées, notamment pour les mineurs. Cliquez sur Enregistrer pour publier."} />}</p>
            </div>
            <label className="small strong">{<StaticText source={"Ajouter des images"} />}<input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={!canWrite || uploading || draft.illustrations.length >= 6} style={{ display: 'block', marginTop: 8 }} onChange={(e) => { void pickIllustrations(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
            </label>
            {uploading && <p role="status" className="small muted">{<StaticText source={"Préparation et envoi des images…"} />}</p>}
            {draft.illustrations.map((image, index) => <div key={`${image.src}-${index}`} className="form-grid" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 16 }}>
              <img src={image.src} alt={__snaT('Aperçu {number}', { number: index + 1 })} style={{ width: '100%', maxWidth: 260, aspectRatio: '3 / 2', objectFit: 'cover', borderRadius: 10 }} />
              <div className="stack gap-8"><Field label={__snaT("Description accessible de l’image")} hint={__snaT("Décrivez brièvement la scène.")}>
                <Input maxLength={160} value={image.alt} onChange={(e) => setDraft({ ...draft, illustrations: draft.illustrations.map((item, i) => i === index ? { ...item, alt: e.target.value } : item) })} />
              </Field><label className="small strong">{<StaticText source={"Remplacer cette image"} />}<input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canWrite || uploading} style={{ display: 'block', marginTop: 8, maxWidth: '100%' }} onChange={(e) => { void replaceIllustration(e.target.files?.[0], index); e.target.value = ''; }} />
              </label><div><Button icon={Trash2} disabled={!canWrite || uploading} onClick={() => setDraft({ ...draft, illustrations: draft.illustrations.filter((_, i) => i !== index) })}>{<StaticText source={"Retirer cette image"} />}</Button></div></div>
            </div>)}
            {!draft.illustrations.length && <p className="small muted">{<StaticText source={"Aucune image ne sera affichée après enregistrement. Vous pouvez ajouter des images ou réinitialiser la section."} />}</p>}
          </div>}

          {section === 'pricing' && (
            <div className="stack gap-16">
              <div className="form-grid">
                <div className="span-2 row gap-10" style={{ alignItems: 'flex-start', padding: 12, border: '1px solid var(--line)', borderRadius: 12 }}>
                  <input
                    id="show-public-prices" type="checkbox" style={{ marginTop: 3 }}
                    checked={Boolean(draft.pricing.showPublicPrices)}
                    onChange={(e) => setDraft({ ...draft, pricing: { ...draft.pricing, showPublicPrices: e.target.checked } })}
                  />
                  <label htmlFor="show-public-prices" className="stack gap-4" style={{ cursor: 'pointer' }}>
                    <strong>{<StaticText source={"Afficher les prix sur le site public"} />}</strong>
                    <span className="tiny muted">{draft.pricing.showPublicPrices
                      ? <StaticText source={"Activé : les montants Essentiel et Pro s’affichent sur la page publique."} />
                      : <StaticText source={"Désactivé (par défaut) : aucun montant n’est publié ; l’inscription reste ouverte et les tarifs sont présentés dans l’espace de l’établissement."} />}</span>
                  </label>
                </div>
                <Field label={__snaT("Titre de la section")} className="span-2">
                  <Input value={draft.pricing.title} onChange={(e) => setDraft({ ...draft, pricing: { ...draft.pricing, title: e.target.value } })} />
                </Field>
                <Field label={__snaT("Sous-titre")} className="span-2">
                  <Textarea rows={2} value={draft.pricing.subtitle} onChange={(e) => setDraft({ ...draft, pricing: { ...draft.pricing, subtitle: e.target.value } })} />
                </Field>
                <Field label={__snaT("Note de bas de section")} className="span-2">
                  <Input value={draft.pricing.note} onChange={(e) => setDraft({ ...draft, pricing: { ...draft.pricing, note: e.target.value } })} />
                </Field>
              </div>

              <div className="grid grid-3">
                {draft.pricing.plans.map((plan, index) => (
                  <div key={`${plan.name}-${index}`} className="stack gap-10" style={{ padding: 14, border: '1px solid var(--line)', borderRadius: 12 }}>
                    <Field label={__snaT('Offre {number} — nom', { number: index + 1 })}>
                      <Input value={plan.name} onChange={(e) => setPlan(index, { name: e.target.value })} />
                    </Field>
                    <Field label={__snaT("Public visé")}>
                      <Input value={plan.tagline} onChange={(e) => setPlan(index, { tagline: e.target.value })} />
                    </Field>
                    <Field
                      label={__snaT(plan.period === 'an' ? 'Prix annuel (FCFA)' : 'Prix mensuel (FCFA)')}
                      hint={plan.id === 'universite' ? __snaT('Tarif interne : le montant n’est pas publié et l’activation reste manuelle.') : undefined}
                    >
                      <Input
                        type="number" min={0} step={500} value={plan.price ?? ''}
                        onChange={(e) => setPlan(index, { price: Number(e.target.value) || 0 })}
                      />
                    </Field>
                    <Field label={__snaT("Prestations")} hint={__snaT("Une ligne par prestation.")}>
                      <Textarea
                        rows={4}
                        value={plan.features.join('\n')}
                        onChange={(e) => setPlan(index, { features: e.target.value.split('\n').map((v) => v.trim()).filter(Boolean) })}
                      />
                    </Field>
                    <label className="row gap-8 small">
                      <input
                        type="checkbox"
                        checked={Boolean(plan.popular)}
                        onChange={(e) => setPlan(index, { popular: e.target.checked })}
                      />{<StaticText source={"Mettre en avant (« Le plus choisi »)"} />}</label>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'contact' && (
            <div className="form-grid">
              <Field label={__snaT("Titre du bloc d’appel")} className="span-2">
                <Input value={draft.contact.title} onChange={(e) => setContact('title', e.target.value)} />
              </Field>
              <Field label={__snaT("Texte")} className="span-2">
                <Textarea rows={3} value={draft.contact.text} onChange={(e) => setContact('text', e.target.value)} />
              </Field>
              <Field label={<StaticText source={"E-mail public"} />}>
                <Input type="email" value={draft.contact.email} onChange={(e) => setContact('email', e.target.value)} />
              </Field>
              <Field label={__snaT("Téléphone")}>
                <Input value={draft.contact.phone} onChange={(e) => setContact('phone', e.target.value)} />
              </Field>
              <Field label={__snaT("Adresse")}>
                <Input value={draft.contact.address} onChange={(e) => setContact('address', e.target.value)} />
              </Field>
              <Field label={__snaT("Horaires")}>
                <Input value={draft.contact.hours} onChange={(e) => setContact('hours', e.target.value)} />
              </Field>
            </div>
          )}

          {section === 'secretariat' && (
            <div className="stack gap-16">
              <p className="small muted">{<StaticText source={"Ces coordonnées sont réservées à l’assistance School Net Academy. Elles s’affichent dans les paramètres « À propos » et dans l’aide de l’espace connecté, sans remplacer le contact commercial du site public."} />}</p>
              <div className="form-grid">
                <Field label={__snaT("Téléphone du secrétariat")} hint={__snaT("Numéro d’appel international, par exemple +242 06 512 44 18.")}>
                  <Input type="tel" autoComplete="tel" maxLength={40} value={draft.secretariat.phone} onChange={(e) => setSecretariat('phone', e.target.value)} />
                </Field>
                <Field label={__snaT("E-mail du secrétariat")}>
                  <Input type="email" autoComplete="email" maxLength={160} value={draft.secretariat.email} onChange={(e) => setSecretariat('email', e.target.value)} />
                </Field>
                <Field label={__snaT("Horaires de réponse")} className="span-2" hint={__snaT("Ex. lundi au vendredi, 7h30 – 16h00.")}>
                  <Input maxLength={200} value={draft.secretariat.hours} onChange={(e) => setSecretariat('hours', e.target.value)} />
                </Field>
              </div>
            </div>
          )}

          {section === 'legal' && canManageLegal && (
            <div className="stack gap-16">
              <div>
                <h3>{<StaticText source={"Conditions et confidentialité"} />}</h3>
                <p className="small muted">{<StaticText source={"Ces textes sont publiés sur les pages Conditions d’utilisation et Confidentialité. Leur modification et leur réinitialisation sont réservées au propriétaire de la plateforme."} />}</p>
              </div>
              <div className="form-grid">
                <Field label={__snaT("Dernière mise à jour")}>
                  <Input maxLength={40} value={draft.legal.updatedAt}
                    onChange={(event) => setDraft({ ...draft, legal: { ...draft.legal, updatedAt: event.target.value } })} />
                </Field>
                <Field label={__snaT("E-mail de contact légal")}>
                  <Input type="email" maxLength={160} value={draft.legal.contactEmail}
                    onChange={(event) => setDraft({ ...draft, legal: { ...draft.legal, contactEmail: event.target.value } })} />
                </Field>
                <Field label={__snaT("Titre du bloc de contact")}>
                  <Input maxLength={100} value={draft.legal.contactTitle}
                    onChange={(event) => setDraft({ ...draft, legal: { ...draft.legal, contactTitle: event.target.value } })} />
                </Field>
                <Field label={__snaT("Texte du bloc de contact")}>
                  <Input maxLength={600} value={draft.legal.contactText}
                    onChange={(event) => setDraft({ ...draft, legal: { ...draft.legal, contactText: event.target.value } })} />
                </Field>
              </div>
              {(['terms', 'privacy'] as const).map((documentKey) => {
                const document = draft.legal[documentKey];
                const label = documentKey === 'terms' ? 'Conditions d’utilisation' : 'Politique de confidentialité';
                return (
                  <section key={documentKey} className="stack gap-12" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 16 }}>
                    <h4>{label}</h4>
                    <Field label={__snaT("Introduction")}>
                      <Textarea rows={3} maxLength={2400} value={document.intro}
                        onChange={(event) => setDraft({
                          ...draft,
                          legal: { ...draft.legal, [documentKey]: { ...document, intro: event.target.value } },
                        })} />
                    </Field>
                    {document.sections.map((item, index) => (
                      <div key={`${documentKey}-${index}`} className="form-grid" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                        <Field label={__snaT('Titre de la section {number}', { number: index + 1 })} className="span-2">
                          <Input maxLength={140} value={item.heading}
                            onChange={(event) => setDraft({
                              ...draft,
                              legal: {
                                ...draft.legal,
                                [documentKey]: {
                                  ...document,
                                  sections: document.sections.map((current, currentIndex) => currentIndex === index
                                    ? { ...current, heading: event.target.value } : current),
                                },
                              },
                            })} />
                        </Field>
                        <Field label={__snaT("Texte")} className="span-2">
                          <Textarea rows={4} maxLength={2400} value={item.body}
                            onChange={(event) => setDraft({
                              ...draft,
                              legal: {
                                ...draft.legal,
                                [documentKey]: {
                                  ...document,
                                  sections: document.sections.map((current, currentIndex) => currentIndex === index
                                    ? { ...current, body: event.target.value } : current),
                                },
                              },
                            })} />
                        </Field>
                      </div>
                    ))}
                  </section>
                );
              })}
            </div>
          )}

          {section === 'banner' && (
            <div className="form-grid">
              <div className="span-2">
                <label className="row gap-8" style={{ alignItems: 'center', fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={draft.banner.enabled}
                    onChange={(event) => setDraft({ ...draft, banner: { ...draft.banner, enabled: event.target.checked } })}
                  />{<StaticText source={"Afficher le bandeau en haut de la page d’accueil"} />}</label>
              </div>
              <Field label={<StaticText source={"Message"} />} className="span-2">
                <Input value={draft.banner.text} onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, text: e.target.value } })} />
              </Field>
              <Field label={__snaT("Lien")} hint={__snaT("Chemin interne (/inscription) ou URL complète.")}>
                <Input value={draft.banner.link} onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, link: e.target.value } })} />
              </Field>
              <Field label={__snaT("Libellé du lien")}>
                <Input value={draft.banner.linkLabel} onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, linkLabel: e.target.value } })} />
              </Field>
            </div>
          )}

          {section === 'pricing' && (
            <p className="tiny muted mt-12">{<StaticText source={"Les plans tarifaires pilotent aussi l’affichage public ; la facturation réelle reste gérée dans « Abonnements »."} />}</p>
          )}
        </Card>
      )}
    </div>
  );
}
