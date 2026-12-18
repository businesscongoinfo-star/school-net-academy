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
export function ContentTab({ canWrite, canManageBrand, canManageSecretariat, canManageLegal }: { canWrite: boolean; canManageBrand: boolean; canManageSecretariat: boolean; canManageLegal: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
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
      queryClient.invalidateQueries({ queryKey: ['site-content'] });
      success('Site public mis à jour', 'La mise à jour peut prendre quelques minutes selon le cache du navigateur.');
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Enregistrement impossible.'),
  });

  const reset = useMutation({
    mutationFn: (target: Section) => post('/platform/content/reset', { section: target }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['platform', 'content'] });
      queryClient.invalidateQueries({ queryKey: ['site-content'] });
      success('Section réinitialisée');
    },
    onError: (err) => toastError(err instanceof ApiError ? err.message : 'Réinitialisation impossible.'),
  });

  if (isError) {
    return (
      <Card className="card-pad">
        <div className="row gap-10" style={{ alignItems: 'center' }}>
          <AlertTriangle size={18} />
          <span className="grow">Impossible de charger le contenu du site.</span>
          <Button onClick={() => refetch()}>{__snaT("Réessayer")}</Button>
        </div>
      </Card>
    );
  }

  async function uploadImage(file: File, kind: 'logo' | 'illustration') {
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) throw new Error('Choisissez une image JPG, PNG ou WebP.');
    const data = await prepareBrandingImage(file, kind === 'logo' ? { maxSize: 400, maxBytes: 80000 } : { maxSize: 1200, maxBytes: 160000 });
    return (await post<{ url: string }>('/platform/content/assets', { data })).url;
  }
  async function pickPlatformLogo(file?: File) {
    if (!file) return;
    setUploading(true);
    try {
      const url = await uploadImage(file, 'logo');
      setDraft((current) => ({ ...current, branding: { logoUrl: url } }));
    } catch (error) { toastError(error instanceof Error ? error.message : 'Logo impossible à importer.'); }
    finally { setUploading(false); }
  }

  async function pickLogo(file: File | undefined, index: number) {
    if (!file) return;
    setUploading(true);
    try {
      const url = await uploadImage(file, 'logo');
      setDraft((current) => ({ ...current, partners: current.partners.map((item, i) => i === index ? { ...item, logoUrl: url } : item) }));
    } catch (error) { toastError(error instanceof Error ? error.message : 'Image impossible à importer.'); }
    finally { setUploading(false); }
  }
  async function pickIllustrations(files: File[]) {
    if (!files.length) return;
    const remaining = 6 - draft.illustrations.length;
    if (files.length > remaining) { toastError(`Vous pouvez ajouter encore ${remaining} image(s) au maximum.`); return; }
    setUploading(true);
    try {
      for (const file of files) {
        const url = await uploadImage(file, 'illustration');
        setDraft((current) => ({ ...current, illustrations: [...current.illustrations, { src: url, alt: 'Élèves et étudiants dans leur établissement' }] }));
      }
    } catch (error) { toastError(error instanceof Error ? error.message : 'Image impossible à importer.'); }
    finally { setUploading(false); }
  }

  async function pickVideoPoster(file?: File) {
    if (!file) return;
    setUploading(true);
    try {
      const url = await uploadImage(file, 'illustration');
      setDraft((current) => ({ ...current, video: { ...current.video, posterUrl: url } }));
    } catch (error) { toastError(error instanceof Error ? error.message : 'Affiche impossible à importer.'); }
    finally { setUploading(false); }
  }

  async function replaceIllustration(file: File | undefined, index: number) {
    if (!file) return;
    setUploading(true);
    try {
      const url = await uploadImage(file, 'illustration');
      setDraft((current) => ({ ...current, illustrations: current.illustrations.map((item, i) => i === index ? { ...item, src: url } : item) }));
    } catch (error) { toastError(error instanceof Error ? error.message : 'Image impossible à importer.'); }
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
            <div className="tiny muted">
              Textes de la page d’accueil — enregistrés sans redéploiement.
              {data?.updatedAt ? ` Dernière modification : ${formatDate(data.updatedAt)}.` : ' Aucune modification pour l’instant.'}
            </div>
          </div>
          <Badge tone={dirty ? 'warning' : 'neutral'}>{dirty ? 'Modifications non enregistrées' : 'À jour'}</Badge>
          <a className="btn btn-secondary btn-sm" href="/" target="_blank" rel="noreferrer">
            <Eye size={14} /> Voir le site
          </a>
          <Button
            variant="primary"
            icon={Save}
            disabled={!canWrite || !dirty || uploading}
            loading={save.isPending}
            onClick={() => save.mutate({ [section]: draft[section] } as Record<string, unknown>)}
          >{<StaticText source={"Enregistrer"} />}</Button>
        </div>
      </Card>

      <div className="plat-tabs" role="tablist" aria-label="Sections du site">
        {SECTIONS.filter((entry) => {
          if (['branding', 'social'].includes(entry.id) && !canManageBrand) return false;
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
            <entry.icon size={15} /> {entry.label}
          </button>
        ))}
        <button
          type="button"
          className="tab-btn"
          disabled={!canWrite || uploading}
          style={{ marginLeft: 'auto' }}
          onClick={() => { setDraft(initial); reset.mutate(section); }}
        >
          <RotateCcw size={14} /> Réinitialiser cette section
        </button>
      </div>

      {isLoading ? (
        <Card className="card-pad"><div className="skeleton" style={{ height: 220 }} /></Card>
      ) : (
        <Card className="card-pad">
          {section === 'branding' && canManageBrand && <div className="stack gap-16">
            <div><h3>Logo de la plateforme</h3><p className="small muted">Choisissez un logo depuis votre appareil. Il sera affiché sur les pages publiques, de connexion et dans l’application. Le logo propre à chaque école reste inchangé. Cliquez sur Enregistrer pour publier.</p></div>
            {draft.branding.logoUrl ? <img src={draft.branding.logoUrl} alt="Aperçu du logo de la plateforme" style={{ maxWidth: '100%', width: 220, maxHeight: 100, objectFit: 'contain', objectPosition: 'left' }} /> : <p className="small muted">Logo School Net Academy par défaut.</p>}
            <label className="small strong">Choisir ou remplacer le logo
              <input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canManageBrand || uploading} style={{ display: 'block', marginTop: 8, maxWidth: '100%' }} onChange={(event) => { void pickPlatformLogo(event.target.files?.[0]); event.target.value = ''; }} />
            </label>
            {uploading && <p role="status" className="small muted">Préparation du logo…</p>}
            {draft.branding.logoUrl && <div><Button icon={Trash2} disabled={uploading} onClick={() => setDraft({ ...draft, branding: { logoUrl: '' } })}>Rétablir le logo par défaut</Button></div>}
          </div>}
          {section === 'social' && canManageBrand && <div className="stack gap-16">
            <div><h3>Réseaux sociaux</h3><p className="small muted">Ajoutez les adresses HTTPS de vos pages officielles. Seuls les liens renseignés apparaîtront en bas de la page publique. Laissez un champ vide pour le masquer.</p></div>
            <div className="form-grid">{([
              ['facebook', 'Facebook'], ['instagram', 'Instagram'], ['linkedin', 'LinkedIn'],
              ['youtube', 'YouTube'], ['tiktok', 'TikTok'], ['x', 'X'],
            ] as const).map(([key, label]) => <Field key={key} label={label} htmlFor={`social-${key}`}><Input id={`social-${key}`} type="url" maxLength={500} placeholder="https://…" value={draft.social[key]} onChange={(e) => setDraft({ ...draft, social: { ...draft.social, [key]: e.target.value } })} /></Field>)}</div>
          </div>}
          {section === 'video' && <div className="stack gap-16">
            <div>
              <h3>Vidéo de présentation publique</h3>
              <p className="small muted">La page d’accueil lit une vidéo MP4 ou WebM directe. Le lecteur, l’affiche et les sous-titres restent accessibles; les liens sont validés côté serveur.</p>
            </div>
            <label className="row gap-8" style={{ alignItems: 'center', fontSize: 13 }}>
              <input type="checkbox" checked={draft.video.enabled}
                onChange={(event) => setDraft({ ...draft, video: { ...draft.video, enabled: event.target.checked } })} />
              Afficher la vidéo sur la page d’accueil
            </label>
            <Field label="Adresse directe de la vidéo" hint="HTTPS vers un fichier .mp4 ou .webm, ou le chemin local /videos/school-net-academy-presentation.mp4.">
              <Input type="text" maxLength={500} value={draft.video.url}
                onChange={(event) => setDraft({ ...draft, video: { ...draft.video, url: event.target.value } })} />
            </Field>
            <div className="form-grid">
              <Field label="Affiche (poster)" hint="URL HTTPS, affiche par défaut ou image importée ci-dessous.">
                <Input type="text" maxLength={500} value={draft.video.posterUrl}
                  onChange={(event) => setDraft({ ...draft, video: { ...draft.video, posterUrl: event.target.value } })} />
              </Field>
              <Field label="Sous-titres français (WebVTT)" hint="Lien HTTPS vers un .vtt ou chemin de sous-titres par défaut; laissez vide pour ne pas afficher de piste.">
                <Input type="text" maxLength={500} value={draft.video.subtitlesUrl}
                  onChange={(event) => setDraft({ ...draft, video: { ...draft.video, subtitlesUrl: event.target.value } })} />
              </Field>
              <label className="field span-2">
                <span className="label">Importer une affiche</span>
                <input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canWrite || uploading}
                  style={{ display: 'block', marginTop: 8, maxWidth: '100%' }}
                  onChange={(event) => { void pickVideoPoster(event.target.files?.[0]); event.target.value = ''; }} />
              </label>
            </div>
            {draft.video.posterUrl && <img src={draft.video.posterUrl} alt="Aperçu de l’affiche vidéo" style={{ maxWidth: '100%', width: 480, maxHeight: 270, objectFit: 'cover', borderRadius: 12 }} />}
            {uploading && <p role="status" className="small muted">Import de l’affiche…</p>}
          </div>}
          {section === 'hero' && (
            <div className="form-grid">
              <Field label="Pastille" hint="Petit badge devant la ligne d’accroche.">
                <Input value={draft.hero.badge} onChange={(e) => setHero('badge', e.target.value)} />
              </Field>
              <Field label="Ligne d’accroche">
                <Input value={draft.hero.eyebrow} onChange={(e) => setHero('eyebrow', e.target.value)} />
              </Field>
              <Field label="Titre — première ligne">
                <Input value={draft.hero.titleLine1} onChange={(e) => setHero('titleLine1', e.target.value)} />
              </Field>
              <Field label="Titre — passage en couleur">
                <Input value={draft.hero.titleAccent} onChange={(e) => setHero('titleAccent', e.target.value)} />
              </Field>
              <Field label="Texte d’introduction" className="span-2">
                <Textarea rows={4} value={draft.hero.lead} onChange={(e) => setHero('lead', e.target.value)} />
              </Field>
              <Field label="Bouton principal">
                <Input value={draft.hero.ctaPrimary} onChange={(e) => setHero('ctaPrimary', e.target.value)} />
              </Field>
              <Field label="Bouton secondaire">
                <Input value={draft.hero.ctaSecondary} onChange={(e) => setHero('ctaSecondary', e.target.value)} />
              </Field>
              <Field label="Points rassurants" hint="Un point par ligne (3 maximum affichés)." className="span-2">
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
                  <div className="grow"><Input value={stat.label} onChange={(e) => setStat(index, { label: e.target.value })} placeholder="Écoles accompagnées" /></div>
                </div>
              ))}
              <p className="tiny muted span-2">Ces quatre chiffres apparaissent sous le bandeau d’accueil.</p>
            </div>
          )}

          {section === 'partners' && (
            <div className="stack gap-16">
              <div><strong>Partenaires & collaborateurs</strong>
                <p className="small muted">Ajoutez uniquement des partenaires réels et autorisés. Ils défilent sur la page d’accueil ; aucun exemple n’est publié par défaut. Choisissez un logo depuis votre appareil ou indiquez son URL HTTPS. Publiez seulement des photos pour lesquelles vous disposez des autorisations nécessaires.</p>
              </div>
              {uploading && <p role="status" className="small muted">Préparation et envoi de l’image…</p>}
              {draft.partners.map((partner, index) => (
                <div key={index} className="form-grid" style={{ padding: 16, border: '1px solid var(--line)', borderRadius: 12 }}>
                  <Field label={`Nom du partenaire ${index + 1}`}>
                    <Input value={partner.name} maxLength={100} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, name: e.target.value } : item) })} />
                  </Field>
                  <Field label="Présentation courte (facultative)">
                    <Input value={partner.description} maxLength={120} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, description: e.target.value } : item) })} />
                  </Field>
                  <Field label="Logo du partenaire" hint="Choisir une photo sur votre appareil ou renseigner une URL HTTPS.">
                    <div className="stack gap-8">
                      {partner.logoUrl && <img src={partner.logoUrl} alt={`Aperçu du logo ${partner.name}`} style={{ width: 76, height: 76, objectFit: 'contain', background: '#f2f7f5', borderRadius: 8 }} />}
                      <label className={`content-image-picker${!canWrite || uploading ? ' is-disabled' : ''}`}>
                        <ImagePlus size={16} /> {uploading ? 'Préparation de la photo…' : 'Choisir une photo dans la galerie ou les dossiers'}
                        <input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canWrite || uploading} aria-label={`Choisir le logo du partenaire ${index + 1}`} onChange={(e) => { void pickLogo(e.target.files?.[0], index); e.target.value = ''; }} />
                      </label>
                      {partner.logoUrl && <div><Button size="sm" variant="ghost" disabled={!canWrite || uploading} onClick={() => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, logoUrl: '' } : item) })}>{<StaticText source={"Retirer la photo"} />}</Button></div>}
                      <Input aria-label={`URL du logo du partenaire ${index + 1}`} placeholder="Ou coller une URL HTTPS (facultatif)" value={partner.logoUrl} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, logoUrl: e.target.value } : item) })} />
                    </div>
                  </Field>
                  <Field label="Site HTTPS du partenaire (facultatif)">
                    <Input type="url" placeholder="https://…" value={partner.website} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, website: e.target.value } : item) })} />
                  </Field>
                  <div className="span-2"><Button icon={Trash2} disabled={!canWrite || uploading} onClick={() => setDraft({ ...draft, partners: draft.partners.filter((_, i) => i !== index) })}>{<StaticText source={"Retirer"} />}</Button></div>
                </div>
              ))}
              {!draft.partners.length && <p className="small muted">Aucun partenaire publié pour le moment.</p>}
              <div><Button icon={Plus} disabled={!canWrite || uploading || draft.partners.length >= 30} onClick={() => setDraft({ ...draft, partners: [...draft.partners, { name: '', description: '', logoUrl: '', website: '' }] })}>Ajouter un partenaire</Button></div>
            </div>
          )}

          {section === 'illustrations' && <div className="stack gap-16">
            <div><strong>Images du bandeau d’accueil</strong>
              <p className="small muted">Sélectionnez jusqu’à six images JPG, PNG ou WebP depuis la galerie ou vos dossiers. Elles sont compressées puis défilent sur la page publique. Utilisez uniquement des photos autorisées, notamment pour les mineurs. Cliquez sur Enregistrer pour publier.</p>
            </div>
            <label className="small strong">Ajouter des images
              <input type="file" accept="image/jpeg,image/png,image/webp" multiple disabled={!canWrite || uploading || draft.illustrations.length >= 6} style={{ display: 'block', marginTop: 8 }} onChange={(e) => { void pickIllustrations(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
            </label>
            {uploading && <p role="status" className="small muted">Préparation et envoi des images…</p>}
            {draft.illustrations.map((image, index) => <div key={`${image.src}-${index}`} className="form-grid" style={{ border: '1px solid var(--line)', borderRadius: 12, padding: 16 }}>
              <img src={image.src} alt={`Aperçu ${index + 1}`} style={{ width: '100%', maxWidth: 260, aspectRatio: '3 / 2', objectFit: 'cover', borderRadius: 10 }} />
              <div className="stack gap-8"><Field label="Description accessible de l’image" hint="Décrivez brièvement la scène.">
                <Input maxLength={160} value={image.alt} onChange={(e) => setDraft({ ...draft, illustrations: draft.illustrations.map((item, i) => i === index ? { ...item, alt: e.target.value } : item) })} />
              </Field><label className="small strong">Remplacer cette image
                <input type="file" accept="image/jpeg,image/png,image/webp" disabled={!canWrite || uploading} style={{ display: 'block', marginTop: 8, maxWidth: '100%' }} onChange={(e) => { void replaceIllustration(e.target.files?.[0], index); e.target.value = ''; }} />
              </label><div><Button icon={Trash2} disabled={!canWrite || uploading} onClick={() => setDraft({ ...draft, illustrations: draft.illustrations.filter((_, i) => i !== index) })}>Retirer cette image</Button></div></div>
            </div>)}
            {!draft.illustrations.length && <p className="small muted">Aucune image ne sera affichée après enregistrement. Vous pouvez ajouter des images ou réinitialiser la section.</p>}
          </div>}

          {section === 'pricing' && (
            <div className="stack gap-16">
              <div className="form-grid">
                <Field label="Titre de la section" className="span-2">
                  <Input value={draft.pricing.title} onChange={(e) => setDraft({ ...draft, pricing: { ...draft.pricing, title: e.target.value } })} />
                </Field>
                <Field label="Sous-titre" className="span-2">
                  <Textarea rows={2} value={draft.pricing.subtitle} onChange={(e) => setDraft({ ...draft, pricing: { ...draft.pricing, subtitle: e.target.value } })} />
                </Field>
                <Field label="Note de bas de section" className="span-2">
                  <Input value={draft.pricing.note} onChange={(e) => setDraft({ ...draft, pricing: { ...draft.pricing, note: e.target.value } })} />
                </Field>
              </div>

              <div className="grid grid-3">
                {draft.pricing.plans.map((plan, index) => (
                  <div key={`${plan.name}-${index}`} className="stack gap-10" style={{ padding: 14, border: '1px solid var(--line)', borderRadius: 12 }}>
                    <Field label={`Offre ${index + 1} — nom`}>
                      <Input value={plan.name} onChange={(e) => setPlan(index, { name: e.target.value })} />
                    </Field>
                    <Field label="Public visé">
                      <Input value={plan.tagline} onChange={(e) => setPlan(index, { tagline: e.target.value })} />
                    </Field>
                    <Field label="Prix mensuel (FCFA)">
                      <Input
                        type="number" min={0} step={500} value={plan.price}
                        onChange={(e) => setPlan(index, { price: Number(e.target.value) || 0 })}
                      />
                    </Field>
                    <Field label="Prestations" hint="Une ligne par prestation.">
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
                      />
                      Mettre en avant (« Le plus choisi »)
                    </label>
                  </div>
                ))}
              </div>
            </div>
          )}

          {section === 'contact' && (
            <div className="form-grid">
              <Field label="Titre du bloc d’appel" className="span-2">
                <Input value={draft.contact.title} onChange={(e) => setContact('title', e.target.value)} />
              </Field>
              <Field label="Texte" className="span-2">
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
              <p className="small muted">
                Ces coordonnées sont réservées à l’assistance School Net Academy. Elles s’affichent dans
                les paramètres « À propos » et dans l’aide de l’espace connecté, sans remplacer le contact commercial du site public.
              </p>
              <div className="form-grid">
                <Field label="Téléphone du secrétariat" hint="Numéro d’appel international, par exemple +242 06 512 44 18.">
                  <Input type="tel" autoComplete="tel" maxLength={40} value={draft.secretariat.phone} onChange={(e) => setSecretariat('phone', e.target.value)} />
                </Field>
                <Field label="E-mail du secrétariat">
                  <Input type="email" autoComplete="email" maxLength={160} value={draft.secretariat.email} onChange={(e) => setSecretariat('email', e.target.value)} />
                </Field>
                <Field label="Horaires de réponse" className="span-2" hint="Ex. lundi au vendredi, 7h30 – 16h00.">
                  <Input maxLength={200} value={draft.secretariat.hours} onChange={(e) => setSecretariat('hours', e.target.value)} />
                </Field>
              </div>
            </div>
          )}

          {section === 'legal' && canManageLegal && (
            <div className="stack gap-16">
              <div>
                <h3>Conditions et confidentialité</h3>
                <p className="small muted">Ces textes sont publiés sur les pages Conditions d’utilisation et Confidentialité. Leur modification et leur réinitialisation sont réservées au propriétaire de la plateforme.</p>
              </div>
              <div className="form-grid">
                <Field label="Dernière mise à jour">
                  <Input maxLength={40} value={draft.legal.updatedAt}
                    onChange={(event) => setDraft({ ...draft, legal: { ...draft.legal, updatedAt: event.target.value } })} />
                </Field>
                <Field label="E-mail de contact légal">
                  <Input type="email" maxLength={160} value={draft.legal.contactEmail}
                    onChange={(event) => setDraft({ ...draft, legal: { ...draft.legal, contactEmail: event.target.value } })} />
                </Field>
                <Field label="Titre du bloc de contact">
                  <Input maxLength={100} value={draft.legal.contactTitle}
                    onChange={(event) => setDraft({ ...draft, legal: { ...draft.legal, contactTitle: event.target.value } })} />
                </Field>
                <Field label="Texte du bloc de contact">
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
                    <Field label="Introduction">
                      <Textarea rows={3} maxLength={2400} value={document.intro}
                        onChange={(event) => setDraft({
                          ...draft,
                          legal: { ...draft.legal, [documentKey]: { ...document, intro: event.target.value } },
                        })} />
                    </Field>
                    {document.sections.map((item, index) => (
                      <div key={`${documentKey}-${index}`} className="form-grid" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
                        <Field label={`Titre de la section ${index + 1}`} className="span-2">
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
                        <Field label="Texte" className="span-2">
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
                  />
                  Afficher le bandeau en haut de la page d’accueil
                </label>
              </div>
              <Field label={<StaticText source={"Message"} />} className="span-2">
                <Input value={draft.banner.text} onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, text: e.target.value } })} />
              </Field>
              <Field label="Lien" hint="Chemin interne (/inscription) ou URL complète.">
                <Input value={draft.banner.link} onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, link: e.target.value } })} />
              </Field>
              <Field label="Libellé du lien">
                <Input value={draft.banner.linkLabel} onChange={(e) => setDraft({ ...draft, banner: { ...draft.banner, linkLabel: e.target.value } })} />
              </Field>
            </div>
          )}

          {section === 'pricing' && (
            <p className="tiny muted mt-12">
              Les plans tarifaires pilotent aussi l’affichage public ; la facturation réelle reste gérée dans
              « Abonnements ».
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
