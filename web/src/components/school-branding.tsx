import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { BadgeCheck, ImagePlus, Loader2, PenLine, Stamp, Upload, X } from 'lucide-react';
import { get, put, ApiError } from '../lib/api';
import { useAuth } from '../lib/auth';
import { prepareBrandingImage } from '../lib/image';
import { Button, Card, Field, Input } from '../components/ui';
import { useToast } from '../components/toast';
import { StaticText } from './static-text';
import { SignaturePad } from './signature-pad';


/**
 * Identité de l'établissement sur ses documents.
 *
 * Une école n'achète pas « la carte de School Net Academy » : elle achète **sa**
 * carte, à son nom, avec son logo et la signature de sa direction. Cet écran
 * permet de déposer ces trois éléments une fois ; ils sont ensuite posés
 * automatiquement sur chaque carte scolaire (recto et verso), sur la page
 * publique de vérification et sur les fichiers PDF/PNG exportés.
 *
 * Le nom de l'école et celui de la plateforme sont toujours imprimés ensemble :
 * la carte engage l'établissement, elle est éditée par la plateforme.
 *
 * Réservé à la direction : apposer la signature de l'école est un acte
 * d'engagement, un enseignant ou un membre du personnel ne peut pas le faire.
 */

type SchoolBranding = {
  id: string;
  name: string;
  city: string | null;
  logo: string | null;
  signature: string | null;
  stamp: string | null;
  cardSignerName: string | null;
  cardSignerTitle: string | null;
};

type Slot = 'logo' | 'signature' | 'stamp';

const SLOTS: {
  key: Slot; label: string; hint: string; maxSize: number; icon: typeof ImagePlus; ratio: string;
}[] = [
  {
    key: 'logo',
    label: 'Logo de l’établissement',
    hint: 'PNG ou JPG, fond transparent conseillé. Affiché en haut de chaque carte.',
    maxSize: 520,
    icon: ImagePlus,
    ratio: '1 / 1',
  },
  {
    key: 'signature',
    label: 'Signature de la direction',
    hint: 'Déposez une image ou dessinez la signature sur un téléphone, un écran tactile ou avec une souris.',
    maxSize: 640,
    icon: PenLine,
    ratio: '16 / 7',
  },
  {
    key: 'stamp',
    label: 'Cachet de l’établissement',
    hint: 'Le tampon officiel de l’école, imprimé au verso de la carte.',
    maxSize: 420,
    icon: Stamp,
    ratio: '1 / 1',
  },
];

export function SchoolBrandingCard() {
  const toast = useToast();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const { data, isLoading } = useQuery({
    queryKey: ['school', 'profile'],
    queryFn: () => get<{ school: SchoolBranding }>('/school/profile'),
  });

  const [form, setForm] = useState<SchoolBranding | null>(null);
  const [busy, setBusy] = useState<Slot | null>(null);
  const [drawingSignature, setDrawingSignature] = useState(false);
  const inputs = useRef<Record<Slot, HTMLInputElement | null>>({ logo: null, signature: null, stamp: null });

  useEffect(() => { if (data?.school) setForm(data.school); }, [data]);

  const save = useMutation({
    mutationFn: (payload: Partial<SchoolBranding>) => put<{ school: SchoolBranding }>('/school/branding', payload),
    onSuccess: ({ school }) => {
      setForm(school);
      setDrawingSignature(false);
      // Les cartes déjà affichées doivent reprendre le nouveau logo.
      queryClient.invalidateQueries({ queryKey: ['cards'] });
      queryClient.invalidateQueries({ queryKey: ['report'] });
      queryClient.invalidateQueries({ queryKey: ['school', 'profile'] });
      toast.success('Identité enregistrée', 'Le logo, la signature et le cachet sont appliqués aux cartes et aux bulletins.');
    },
    onError: (error: ApiError) => toast.error('Enregistrement impossible', error.message),
  });

  async function pick(slot: Slot, file: File | undefined) {
    if (!file) return;
    const config = SLOTS.find((entry) => entry.key === slot)!;
    setBusy(slot);
    try {
      const image = await prepareBrandingImage(file, { maxSize: config.maxSize });
      setForm((current) => (current ? { ...current, [slot]: image } : current));
      toast.success('Image prête', 'Cliquez sur « Enregistrer » pour l’appliquer aux cartes.');
    } catch (error) {
      toast.error('Image refusée', error instanceof Error ? error.message : 'Choisissez une autre image.');
    } finally {
      setBusy(null);
      const input = inputs.current[slot];
      if (input) input.value = '';
    }
  }

  if (isLoading || !form) {
    return <Card className="card-pad"><div className="skeleton" style={{ height: 200, borderRadius: 12 }} /></Card>;
  }

  const dirty = Boolean(data?.school) && (
    form.logo !== data?.school.logo
    || form.signature !== data?.school.signature
    || form.stamp !== data?.school.stamp
    || (form.cardSignerName ?? '') !== (data?.school.cardSignerName ?? '')
    || (form.cardSignerTitle ?? '') !== (data?.school.cardSignerTitle ?? '')
  );

  return (
    <Card>
      <div className="card-head">
        <div>
          <h3>{<StaticText source={"Logo, signature et cachet"} />}</h3>
          <p className="card-sub">{<StaticText source={"Ces éléments composent les documents de "} />}<strong>{form.name}</strong>{<StaticText source={" : cartes scolaires, bulletins et fichiers exportés. Le nom de l’école et celui de la plateforme School Net Academy y figurent ensemble."} />}</p>
        </div>
        <BadgeCheck size={20} aria-hidden />
      </div>

      <div className="card-body">
        {!isAdmin && (
          <p className="small muted" style={{ marginBottom: 14 }}>{<StaticText source={"Seule la direction peut modifier ces éléments. Vous pouvez les consulter : ils sont déjà appliqués aux cartes de l’établissement."} />}</p>
        )}

        <div className="branding-grid">
          {SLOTS.map((slot) => {
            const Icon = slot.icon;
            const value = form[slot.key];
            return (
              <div className="branding-slot" key={slot.key}>
                <div
                  className={`branding-preview${slot.key === 'stamp' ? ' is-dark' : ''}`}
                  style={{ aspectRatio: slot.ratio }}
                >
                  {busy === slot.key ? (
                    <Loader2 size={18} className="spin" aria-hidden />
                  ) : value ? (
                    <img src={value} alt={slot.label} />
                  ) : (
                    <span className="branding-empty"><Icon size={18} aria-hidden />{<StaticText source={" Aucune image"} />}</span>
                  )}
                </div>

                <div className="branding-meta">
                  <strong><StaticText source={slot.label} /></strong>
                  <span className="tiny muted"><StaticText source={slot.hint} /></span>
                </div>

                <div className="row gap-8" style={{ flexWrap: 'wrap' }}>
                  <input
                    ref={(node) => { inputs.current[slot.key] = node; }}
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/svg+xml"
                    hidden
                    onChange={(event) => pick(slot.key, event.target.files?.[0])}
                  />
                  {isAdmin && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={Upload}
                      loading={busy === slot.key}
                      onClick={() => inputs.current[slot.key]?.click()}
                    >
                      {value ? 'Remplacer' : 'Déposer'}
                    </Button>
                  )}
                  {isAdmin && slot.key === 'signature' && (
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={PenLine}
                      onClick={() => setDrawingSignature((open) => !open)}
                    >
                      Dessiner sur l’écran
                    </Button>
                  )}
                  {isAdmin && value && (
                    <Button
                      variant="ghost"
                      size="sm"
                      icon={X}
                      onClick={() => setForm({ ...form, [slot.key]: null })}
                    >{<StaticText source={"Retirer"} />}</Button>
                  )}
                </div>
                {isAdmin && slot.key === 'signature' && drawingSignature && (
                  <SignaturePad
                    onCancel={() => setDrawingSignature(false)}
                    onUse={(signature) => {
                      setForm((current) => current ? { ...current, signature } : current);
                      setDrawingSignature(false);
                      toast.success('Signature prête', 'Cliquez sur « Enregistrer l’identité » pour l’appliquer aux cartes et bulletins.');
                    }}
                  />
                )}
              </div>
            );
          })}
        </div>

        <div className="form-grid mt-16">
          <Field label={<StaticText source={"Nom du signataire"} />} htmlFor="signerName">
            <Input
              id="signerName"
              value={form.cardSignerName ?? ''}
              disabled={!isAdmin}
              placeholder="Ex. Chancelle Mabiala" data-sna-i18n-placeholder={"Ex. Chancelle Mabiala"}
              onChange={(event) => setForm({ ...form, cardSignerName: event.target.value })}
            />
          </Field>
          <Field label={<StaticText source={"Fonction du signataire"} />} htmlFor="signerTitle">
            <Input
              id="signerTitle"
              value={form.cardSignerTitle ?? ''}
              disabled={!isAdmin}
              placeholder="Ex. Directrice générale" data-sna-i18n-placeholder={"Ex. Directrice générale"}
              onChange={(event) => setForm({ ...form, cardSignerTitle: event.target.value })}
            />
          </Field>
        </div>
        {isAdmin && (
          <div className="row gap-8 wrap" style={{ marginTop: 8 }}>
            {[`Le Chef d'établissement`, 'Le Directeur', 'La Directrice', 'Le Proviseur', 'Le Recteur'].map((titre) => (
              <button
                key={titre}
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setForm({ ...form, cardSignerTitle: titre })}
              >
                {titre}
              </button>
            ))}
          </div>
        )}
        <p className="tiny muted" style={{ marginTop: 8 }}>{<StaticText source={"Laissé vide, le signataire est la direction de l’établissement : c’est ce rôle qui engage l’école sur un document officiel."} />}</p>

        {isAdmin && (
          <div className="row gap-8 mt-16">
            <Button
              variant="primary"
              icon={dirty ? Upload : BadgeCheck}
              loading={save.isPending}
              disabled={!dirty}
              onClick={() => save.mutate({
                logo: form.logo,
                signature: form.signature,
                stamp: form.stamp,
                cardSignerName: form.cardSignerName || null,
                cardSignerTitle: form.cardSignerTitle || null,
              })}
            >
              {dirty ? 'Enregistrer l’identité' : 'Identité à jour'}
            </Button>
          </div>
        )}
      </div>
    </Card>
  );
}
