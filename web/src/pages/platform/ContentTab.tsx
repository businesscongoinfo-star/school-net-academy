import { useEffect, useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Save, RotateCcw, Eye, Type, BarChart3, CreditCard, Mail, Megaphone, Globe2, AlertTriangle, Handshake, Plus, Trash2,
} from 'lucide-react';
import { ApiError, get, post, put } from '../../lib/api';
import { Badge, Button, Card, Field, Input, Textarea } from '../../components/ui';
import { useToast } from '../../components/toast';
import { DEFAULT_CONTENT, mergeContent, type SiteContent } from '../../lib/content';
import { formatDate } from '../../lib/format';

/**
 * Édition du site public (héros, chiffres, tarifs, contact, bandeau).
 * Chaque section est enregistrée indépendamment ; les valeurs par défaut
 * restent disponibles via « Réinitialiser ».
 */

type Section = 'hero' | 'stats' | 'pricing' | 'contact' | 'banner' | 'partners';

const SECTIONS: { id: Section; label: string; icon: typeof Type }[] = [
  { id: 'hero', label: 'Page d’accueil', icon: Type },
  { id: 'stats', label: 'Chiffres clés', icon: BarChart3 },
  { id: 'partners', label: 'Partenaires & collaborateurs', icon: Handshake },
  { id: 'pricing', label: 'Tarifs', icon: CreditCard },
  { id: 'contact', label: 'Contact', icon: Mail },
  { id: 'banner', label: 'Bandeau', icon: Megaphone },
];

/* eslint-disable @typescript-eslint/no-explicit-any */
export function ContentTab({ canWrite }: { canWrite: boolean }) {
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const [section, setSection] = useState<Section>('hero');
  const [draft, setDraft] = useState<SiteContent>(DEFAULT_CONTENT);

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
          <Button onClick={() => refetch()}>Réessayer</Button>
        </div>
      </Card>
    );
  }

  const setHero = (key: keyof SiteContent['hero'], value: string | string[]) =>
    setDraft({ ...draft, hero: { ...draft.hero, [key]: value } });
  const setContact = (key: keyof SiteContent['contact'], value: string) =>
    setDraft({ ...draft, contact: { ...draft.contact, [key]: value } });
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
            <strong>Site public</strong>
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
            disabled={!canWrite || !dirty}
            loading={save.isPending}
            onClick={() => save.mutate({ [section]: draft[section] } as Record<string, unknown>)}
          >
            Enregistrer
          </Button>
        </div>
      </Card>

      <div className="plat-tabs" role="tablist" aria-label="Sections du site">
        {SECTIONS.map((entry) => (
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
                <p className="small muted">Ajoutez uniquement des partenaires réels et autorisés. Ils défilent sur la page d’accueil ; aucun exemple n’est publié par défaut. Le logo et le site doivent être des adresses HTTPS publiques.</p>
              </div>
              {draft.partners.map((partner, index) => (
                <div key={index} className="form-grid" style={{ padding: 16, border: '1px solid var(--line)', borderRadius: 12 }}>
                  <Field label={`Nom du partenaire ${index + 1}`}>
                    <Input value={partner.name} maxLength={100} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, name: e.target.value } : item) })} />
                  </Field>
                  <Field label="Présentation courte (facultative)">
                    <Input value={partner.description} maxLength={120} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, description: e.target.value } : item) })} />
                  </Field>
                  <Field label="URL HTTPS du logo (facultative)">
                    <Input type="url" placeholder="https://…" value={partner.logoUrl} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, logoUrl: e.target.value } : item) })} />
                  </Field>
                  <Field label="Site HTTPS du partenaire (facultatif)">
                    <Input type="url" placeholder="https://…" value={partner.website} onChange={(e) => setDraft({ ...draft, partners: draft.partners.map((item, i) => i === index ? { ...item, website: e.target.value } : item) })} />
                  </Field>
                  <div className="span-2"><Button icon={Trash2} onClick={() => setDraft({ ...draft, partners: draft.partners.filter((_, i) => i !== index) })}>Retirer</Button></div>
                </div>
              ))}
              {!draft.partners.length && <p className="small muted">Aucun partenaire publié pour le moment.</p>}
              <div><Button icon={Plus} disabled={!canWrite || draft.partners.length >= 30} onClick={() => setDraft({ ...draft, partners: [...draft.partners, { name: '', description: '', logoUrl: '', website: '' }] })}>Ajouter un partenaire</Button></div>
            </div>
          )}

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
              <Field label="E-mail public">
                <Input type="email" value={draft.contact.email} onChange={(e) => setContact('email', e.target.value)} />
              </Field>
              <Field label="Téléphone">
                <Input value={draft.contact.phone} onChange={(e) => setContact('phone', e.target.value)} />
              </Field>
              <Field label="Adresse">
                <Input value={draft.contact.address} onChange={(e) => setContact('address', e.target.value)} />
              </Field>
              <Field label="Horaires">
                <Input value={draft.contact.hours} onChange={(e) => setContact('hours', e.target.value)} />
              </Field>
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
              <Field label="Message" className="span-2">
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
