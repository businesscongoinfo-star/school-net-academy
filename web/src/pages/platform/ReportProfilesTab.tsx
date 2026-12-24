import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useMemo, useState } from 'react';
import { Landmark, Pencil, RotateCcw, Save, Search } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, put } from '../../lib/api';
import { Badge, Button, Card, EmptyState, Field, Input, Select, TableSkeleton, Textarea } from '../../components/ui';
import { useToast } from '../../components/toast';
import { StaticText } from '../../components/static-text';

/**
 * Modèles de bulletin par pays africain. La super-administration règle le modèle de chaque pays ;
 * un établissement garde la priorité avec son propre réglage (Paramètres → Bulletin).
 */

type Profile = {
  ministry: string; division: string; periodLabel: string; periods: number; scale: number; passing: number;
  signatures: string[]; mentions: { min: number; label: string }[]; headings: Record<string, string>;
};
type CountryItem = {
  code: string; name: string; region: string; hasPreset: boolean; hasOverride: boolean; updatedAt: string | null;
  profile: Profile; preset: Profile;
};

const HEADING_FIELDS: { key: 'class' | 'section' | 'subject' | 'coefficient'; label: string }[] = [
  { key: 'class', label: 'Libellé « Classe »' },
  { key: 'section', label: 'Libellé « Section / Série »' },
  { key: 'subject', label: 'Libellé « Matières »' },
  { key: 'coefficient', label: 'Libellé « Coefficient »' },
];

const REGION_LABELS: Record<string, string> = {
  north: 'Afrique du Nord', west: 'Afrique de l’Ouest', central: 'Afrique centrale', east: 'Afrique de l’Est', south: 'Afrique australe',
};

/** Une mention par ligne : « seuil | libellé » (seuil sur l'échelle du pays). */
const mentionsToText = (mentions: { min: number; label: string }[]) => mentions.map((m) => `${m.min} | ${m.label}`).join('\n');
const textToMentions = (text: string) => text.split('\n').map((line) => line.trim()).filter(Boolean).map((line) => {
  const [min, ...label] = line.split('|');
  return { min: Number(min?.trim().replace(',', '.')), label: label.join('|').trim() };
});

export function ReportProfilesTab({ canWrite }: { canWrite: boolean }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const list = useQuery({ queryKey: ['platform', 'report-profiles'], queryFn: () => get<{ items: CountryItem[] }>('/platform/report-profiles') });
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const items = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return (list.data?.items ?? []).filter((item) => !needle || item.name.toLowerCase().includes(needle) || item.code.toLowerCase() === needle);
  }, [list.data, query]);
  const current = list.data?.items.find((item) => item.code === selected) ?? null;
  const refresh = () => { void queryClient.invalidateQueries({ queryKey: ['platform', 'report-profiles'] }); };
  const onError = (err: unknown) => toastError(err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.'));

  if (list.isLoading) return <TableSkeleton rows={6} cols={4} />;
  if (list.isError || !list.data) {
    return <Card className="card-pad"><EmptyState icon={Landmark} title={__snaT('Modèles indisponibles')} description={__snaT('Réessayez dans un instant.')} /></Card>;
  }

  return (
    <div className="stack gap-16">
      <Card className="card-pad">
        <div className="stack gap-8">
          <h3 style={{ margin: 0 }}><StaticText source={"Bulletins par pays africain"} /></h3>
          <p className="small muted" style={{ margin: 0 }}>
            <StaticText source={"Le modèle réglé ici s’applique à tous les établissements du pays. Un établissement qui a son propre réglage (Paramètres → Bulletin) garde la priorité. Une valeur identique au modèle prédéfini n’est pas enregistrée : le pays suit alors les évolutions du modèle."} />
          </p>
          <div className="row gap-8 wrap">
            <Search size={16} aria-hidden="true" />
            <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={__snaT('Rechercher un pays')} aria-label={__snaT('Rechercher un pays')} style={{ maxWidth: 320 }} />
          </div>
        </div>
      </Card>

      <div className="grid grid-2" style={{ alignItems: 'start' }}>
        <Card>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th><StaticText source={"Pays"} /></th>
                  <th><StaticText source={"Ministère affiché"} /></th>
                  <th><StaticText source={"Source"} /></th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((item) => (
                  <tr key={item.code} style={selected === item.code ? { background: 'var(--surface-2, rgba(0,0,0,0.04))' } : undefined}>
                    <td><strong>{item.name}</strong><div className="tiny muted">{item.code} · {__snaT(REGION_LABELS[item.region] ?? item.region)}</div></td>
                    <td className="small">{item.profile.ministry || <span className="muted">—</span>}</td>
                    <td>
                      {item.hasOverride
                        ? <Badge tone="success">{__snaT('Réglé par la plateforme')}</Badge>
                        : item.hasPreset
                          ? <Badge tone="neutral">{__snaT('Modèle prédéfini')}</Badge>
                          : <Badge tone="warning">{__snaT('Base générique')}</Badge>}
                    </td>
                    <td className="right">
                      <Button size="sm" variant="ghost" icon={Pencil} onClick={() => setSelected(item.code)}>
                        {canWrite ? __snaT('Modifier') : __snaT('Voir')}
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>

        {current ? (
          <CountryEditor
            key={`${current.code}-${JSON.stringify(current.profile)}`}
            item={current}
            canWrite={canWrite}
            onSaved={() => { success(__snaT('Modèle enregistré.')); refresh(); }}
            onReset={() => { success(__snaT('Modèle prédéfini rétabli.')); refresh(); }}
            onError={onError}
          />
        ) : (
          <Card className="card-pad">
            <EmptyState icon={Landmark} title={__snaT('Choisissez un pays')} description={__snaT('Sélectionnez un pays pour voir et régler son modèle de bulletin.')} />
          </Card>
        )}
      </div>
    </div>
  );
}

function CountryEditor({ item, canWrite, onSaved, onReset, onError }: {
  item: CountryItem; canWrite: boolean; onSaved: () => void; onReset: () => void; onError: (err: unknown) => void;
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const [form, setForm] = useState(() => ({
    ministry: item.profile.ministry,
    division: item.profile.division,
    periodLabel: item.profile.periodLabel,
    periods: String(item.profile.periods),
    scale: String(item.profile.scale),
    passing: String(item.profile.passing),
    signatures: item.profile.signatures.join('\n'),
    mentions: mentionsToText(item.profile.mentions),
    headings: { ...item.profile.headings },
  }));
  const save = useMutation({
    mutationFn: () => {
      const mentions = textToMentions(form.mentions);
      return put(`/platform/report-profiles/${item.code}`, {
        ministry: form.ministry.trim(),
        division: form.division.trim(),
        periodLabel: form.periodLabel.trim(),
        periods: Number(form.periods),
        scale: Number(form.scale),
        passing: Number(form.passing.replace(',', '.')),
        signatures: form.signatures.split('\n').map((line) => line.trim()).filter(Boolean),
        mentions,
        headings: form.headings,
      });
    },
    onSuccess: onSaved,
    onError,
  });
  const reset = useMutation({
    mutationFn: () => del(`/platform/report-profiles/${item.code}`),
    onSuccess: onReset,
    onError,
  });
  const set = (patch: Partial<typeof form>) => setForm((previous) => ({ ...previous, ...patch }));
  const presetHint = (value: string | number) => `${__snaT('Prédéfini')} : ${value}`;

  return (
    <Card className="card-pad">
      <div className="stack gap-12">
        <div>
          <h3 style={{ margin: 0 }}>{item.name}</h3>
          <div className="tiny muted">
            {item.hasOverride && item.updatedAt ? `${__snaT('Réglé le')} ${new Date(item.updatedAt).toLocaleDateString()}` : __snaT('Aucun réglage plateforme : modèle prédéfini.')}
          </div>
        </div>

        <Field label={__snaT('Ministère (en-tête du bulletin)')} hint={presetHint(item.preset.ministry || '—')}>
          <Input value={form.ministry} disabled={!canWrite} onChange={(event) => set({ ministry: event.target.value })} />
        </Field>
        <Field label={__snaT('Direction / division')} hint={presetHint(item.preset.division || '—')}>
          <Input value={form.division} disabled={!canWrite} onChange={(event) => set({ division: event.target.value })} />
        </Field>

        <div className="grid grid-3">
          <Field label={__snaT('Libellé des périodes')} hint={presetHint(item.preset.periodLabel)}>
            <Input value={form.periodLabel} disabled={!canWrite} onChange={(event) => set({ periodLabel: event.target.value })} />
          </Field>
          <Field label={__snaT('Nombre de périodes')} hint={presetHint(item.preset.periods)}>
            <Select value={form.periods} disabled={!canWrite} onChange={(event) => set({ periods: event.target.value })}>
              {Array.from({ length: 12 }, (_, index) => index + 1).map((n) => <option key={n} value={n}>{n}</option>)}
            </Select>
          </Field>
          <Field label={__snaT('Échelle des notes')} hint={presetHint(item.preset.scale)}>
            <Input type="number" min={1} max={1000} value={form.scale} disabled={!canWrite} onChange={(event) => set({ scale: event.target.value })} />
          </Field>
        </div>

        <Field label={__snaT('Seuil de réussite (sur l’échelle ci-dessus)')} hint={presetHint(item.preset.passing)}>
          <Input type="number" min={0} step="0.5" value={form.passing} disabled={!canWrite} onChange={(event) => set({ passing: event.target.value })} />
        </Field>

        <Field label={__snaT('Signatures (une par ligne, 1 à 5)')} hint={presetHint(item.preset.signatures.join(' / '))}>
          <Textarea rows={3} value={form.signatures} disabled={!canWrite} onChange={(event) => set({ signatures: event.target.value })} />
        </Field>

        <Field label={__snaT('Mentions : « seuil | libellé », une par ligne')} hint={__snaT('La dernière mention commence à 0.')}>
          <Textarea rows={5} value={form.mentions} disabled={!canWrite} onChange={(event) => set({ mentions: event.target.value })} />
        </Field>

        <div className="grid grid-2">
          {HEADING_FIELDS.map((field) => (
            <Field key={field.key} label={__snaT(field.label)} hint={presetHint(item.preset.headings[field.key] ?? '—')}>
              <Input value={form.headings[field.key] ?? ''} disabled={!canWrite} onChange={(event) => set({ headings: { ...form.headings, [field.key]: event.target.value } })} />
            </Field>
          ))}
        </div>

        {canWrite && (
          <div className="row gap-8 wrap">
            <Button variant="primary" icon={Save} loading={save.isPending} onClick={() => save.mutate()}>
              <StaticText source={"Enregistrer le modèle du pays"} />
            </Button>
            {item.hasOverride && (
              <Button variant="ghost" icon={RotateCcw} loading={reset.isPending} onClick={() => reset.mutate()}>
                <StaticText source={"Revenir au modèle prédéfini"} />
              </Button>
            )}
          </div>
        )}
      </div>
    </Card>
  );
}
