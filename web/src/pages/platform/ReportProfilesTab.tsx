import { useLanguage as useLanguageForStaticUI, translate as translateStaticUI } from '../../lib/language';
import { useMemo, useState, type ChangeEvent } from 'react';
import { Check, Eye, Landmark, Pencil, RotateCcw, Save, Search, X } from 'lucide-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, del, get, post, put } from '../../lib/api';
import { compressImage } from '../../lib/image';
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
type AiSuggestion = {
  ministry?: string; division?: string; periodLabel?: string; periods?: number; scale?: number; passing?: number;
  signatures?: string[]; mentions?: { min: number; label: string }[]; headings?: Record<string, string>; notes?: string | null;
};
type AiAnalysis = { suggestion: AiSuggestion; status: string };

type CountryItem = {
  code: string; name: string; region: string; hasPreset: boolean; hasOverride: boolean; updatedAt: string | null;
  validated: boolean; hasReference: boolean; referenceName: string | null; emblem: string | null; blocks: { photo: boolean; qr: boolean };
  profile: Profile; preset: Profile;
};
type ModelRequest = {
  id: string; schoolName: string | null; countryCode: string; referenceName: string | null; note: string | null;
  status: 'pending' | 'approved' | 'rejected'; requestedAt: string; reviewedAt: string | null; reviewNote: string | null;
};

const HEADING_FIELDS: { key: string; label: string }[] = [
  { key: 'student', label: 'Libellé « Élève »' },
  { key: 'class', label: 'Libellé « Classe »' },
  { key: 'section', label: 'Libellé « Section / Série »' },
  { key: 'subject', label: 'Libellé « Matières »' },
  { key: 'matricule', label: 'Libellé « Matricule »' },
  { key: 'coefficient', label: 'Libellé « Coefficient »' },
  { key: 'credits', label: 'Libellé « Crédits »' },
  { key: 'rank', label: 'Libellé « Rang »' },
  { key: 'classAverage', label: 'Libellé « Moyenne de classe »' },
  { key: 'appreciation', label: 'Libellé « Appréciation »' },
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
      <ModelRequestsCard canWrite={canWrite} onChanged={refresh} />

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
                      <div className="row gap-6 wrap" style={{ marginTop: 4 }}>
                        {item.validated
                          ? <Badge tone="success">{__snaT('Validé')}</Badge>
                          : <Badge tone="warning">{__snaT('En attente de validation')}</Badge>}
                        {item.hasReference && <Badge tone="neutral">{__snaT('Modèle officiel reçu')}</Badge>}
                      </div>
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

/** Demandes des établissements : photo ou scan du bulletin officiel, à valider avant usage. */
function ModelRequestsCard({ canWrite, onChanged }: { canWrite: boolean; onChanged: () => void }) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string) => translateStaticUI(__snaLanguage, text);
  const { success, error: toastError } = useToast();
  const queryClient = useQueryClient();
  const requests = useQuery({
    queryKey: ['platform', 'report-model-requests'],
    queryFn: () => get<{ items: ModelRequest[] }>('/platform/report-model-requests'),
  });
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [rejectId, setRejectId] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const preview = useQuery({
    queryKey: ['platform', 'report-model-request', previewId],
    queryFn: () => get<{ reference: string; referenceName: string | null }>(`/platform/report-model-requests/${previewId}`),
    enabled: Boolean(previewId),
  });
  const decide = useMutation({
    mutationFn: ({ id, decision, note }: { id: string; decision: 'approve' | 'reject'; note?: string }) =>
      post(`/platform/report-model-requests/${id}/${decision}`, { note }),
    onSuccess: (_result, variables) => {
      success(variables.decision === 'approve' ? __snaT('Modèle validé pour le pays.') : __snaT('Demande refusée.'));
      setRejectId(null);
      setReason('');
      void queryClient.invalidateQueries({ queryKey: ['platform', 'report-model-requests'] });
      onChanged();
    },
    onError: (err: unknown) => toastError(err instanceof ApiError ? err.message : __snaT('Enregistrement impossible.')),
  });

  const items = requests.data?.items ?? [];
  const STATUS: Record<ModelRequest['status'], { label: string; tone: 'warning' | 'success' | 'danger' }> = {
    pending: { label: 'En attente', tone: 'warning' },
    approved: { label: 'Validé', tone: 'success' },
    rejected: { label: 'Refusé', tone: 'danger' },
  };

  return (
    <Card className="card-pad">
      <div className="stack gap-10">
        <h3 style={{ margin: 0 }}><StaticText source={"Demandes de modèle officiel"} /></h3>
        <p className="small muted" style={{ margin: 0 }}>
          <StaticText source={"Un établissement envoie la photo ou le scan de son bulletin officiel. Validez-le pour que le pays l’utilise ; sinon, refusez avec un motif."} />
        </p>
        {requests.isLoading && <div className="skeleton" style={{ height: 60 }} />}
        {!requests.isLoading && items.length === 0 && (
          <EmptyState icon={Landmark} title={__snaT('Aucune demande')} description={__snaT('Les demandes des établissements apparaîtront ici.')} />
        )}
        {items.map((request) => (
          <div key={request.id} className="stack gap-8" style={{ borderTop: '1px solid var(--border)', paddingTop: 10 }}>
            <div className="row gap-10 wrap" style={{ justifyContent: 'space-between' }}>
              <div>
                <strong>{request.schoolName ?? __snaT('Établissement')}</strong>
                <div className="tiny muted">
                  {request.countryCode} · {new Date(request.requestedAt).toLocaleDateString()}
                  {request.referenceName ? ` · ${request.referenceName}` : ''}
                </div>
                {request.note && <div className="small">{request.note}</div>}
                {request.status === 'rejected' && request.reviewNote && <div className="small muted">{__snaT('Motif')} : {request.reviewNote}</div>}
              </div>
              <Badge tone={STATUS[request.status].tone}>{__snaT(STATUS[request.status].label)}</Badge>
            </div>
            {request.status === 'pending' && (
              <div className="row gap-8 wrap">
                <Button size="sm" variant="ghost" icon={Eye} onClick={() => setPreviewId(previewId === request.id ? null : request.id)}>
                  {previewId === request.id ? __snaT('Masquer') : __snaT('Voir le bulletin')}
                </Button>
                {canWrite && (
                  <>
                    <Button size="sm" variant="primary" icon={Check} loading={decide.isPending && decide.variables?.id === request.id && decide.variables?.decision === 'approve'}
                      onClick={() => decide.mutate({ id: request.id, decision: 'approve' })}>{__snaT('Valider le modèle')}</Button>
                    <Button size="sm" variant="ghost" icon={X} onClick={() => setRejectId(rejectId === request.id ? null : request.id)}>{__snaT('Refuser')}</Button>
                  </>
                )}
              </div>
            )}
            {previewId === request.id && preview.data && (
              <img src={preview.data.reference} alt={__snaT('Bulletin officiel envoyé')} style={{ maxWidth: '100%', borderRadius: 8, border: '1px solid var(--border)' }} />
            )}
            {rejectId === request.id && (
              <div className="stack gap-8">
                <Field label={__snaT('Motif du refus (5 caractères minimum)')}>
                  <Textarea rows={2} value={reason} maxLength={500} onChange={(event) => setReason(event.target.value)} />
                </Field>
                <div className="row gap-8">
                  <Button size="sm" variant="primary" disabled={reason.trim().length < 5} loading={decide.isPending && decide.variables?.decision === 'reject'}
                    onClick={() => decide.mutate({ id: request.id, decision: 'reject', note: reason.trim() })}>{__snaT('Confirmer le refus')}</Button>
                </div>
              </div>
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

function CountryEditor({ item, canWrite, onSaved, onReset, onError }: {
  item: CountryItem; canWrite: boolean; onSaved: () => void; onReset: () => void; onError: (err: unknown) => void;
}) {
  const __snaLanguage = useLanguageForStaticUI();
  const __snaT = (text: string, values?: Readonly<Record<string, string | number>>) => translateStaticUI(__snaLanguage, text, values);
  const [emblem, setEmblem] = useState<string | null | undefined>(undefined);
  const [showReference, setShowReference] = useState(false);
  const reference = useQuery({
    queryKey: ['platform', 'report-reference', item.code],
    queryFn: () => get<{ reference: string; referenceName: string | null }>(`/platform/report-profiles/${item.code}/reference`),
    enabled: showReference && item.hasReference,
  });
  const [form, setForm] = useState(() => ({
    validated: item.validated,
    photoBlock: item.blocks.photo,
    qrBlock: item.blocks.qr,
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
        ...(emblem !== undefined ? { emblem } : {}),
        blocks: { photo: form.photoBlock, qr: form.qrBlock },
        validated: form.validated,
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
  const [photo, setPhoto] = useState<string | null>(null);
  const [analysis, setAnalysis] = useState<AiSuggestion | null>(null);
  const analyse = useMutation({
    mutationFn: () => post<AiAnalysis>(`/platform/report-profiles/${item.code}/ai-analysis`, photo ? { image: photo } : {}),
    onSuccess: (data) => setAnalysis(data.suggestion),
    onError,
  });
  const set = (patch: Partial<typeof form>) => setForm((previous) => ({ ...previous, ...patch }));
  // Applique le brouillon au formulaire : rien n'est enregistré avant « Enregistrer ».
  const applyAnalysis = () => {
    if (!analysis) return;
    set({
      ...(analysis.ministry ? { ministry: analysis.ministry } : {}),
      ...(analysis.division ? { division: analysis.division } : {}),
      ...(analysis.periodLabel ? { periodLabel: analysis.periodLabel } : {}),
      ...(analysis.periods ? { periods: String(analysis.periods) } : {}),
      ...(analysis.scale ? { scale: String(analysis.scale) } : {}),
      ...(analysis.passing !== undefined ? { passing: String(analysis.passing) } : {}),
      ...(analysis.signatures ? { signatures: analysis.signatures.join('\n') } : {}),
      ...(analysis.mentions ? { mentions: mentionsToText(analysis.mentions) } : {}),
      ...(analysis.headings ? { headings: { ...form.headings, ...analysis.headings } } : {}),
      validated: false,
    });
  };
  const pickPhoto = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      setPhoto(await compressImage(file, { maxSize: 1400, quality: 0.85 }));
      setAnalysis(null);
    } catch (err) {
      onError(err);
    }
  };
  const presetHint = (value: string | number) => `${__snaT('Prédéfini')} : ${value}`;
  const pickEmblem = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      setEmblem(await compressImage(file, { maxSize: 240, quality: 0.85 }));
    } catch (err) {
      onError(err);
    }
  };
  const currentEmblem = emblem !== undefined ? emblem : item.emblem;

  return (
    <Card className="card-pad">
      <div className="stack gap-12">
        <div>
          <h3 style={{ margin: 0 }}>{item.name}</h3>
          <div className="tiny muted">
            {item.hasOverride && item.updatedAt ? `${__snaT('Réglé le')} ${new Date(item.updatedAt).toLocaleDateString()}` : __snaT('Aucun réglage plateforme : modèle prédéfini.')}
          </div>
        </div>

        <div className="stack gap-10" style={{ borderBottom: '1px solid var(--border)', paddingBottom: 12 }}>
          <strong>{__snaT('Validation et blocs du bulletin')}</strong>
          <label className="row gap-8"><input type="checkbox" checked={form.validated} disabled={!canWrite} onChange={(event) => set({ validated: event.target.checked })} />
            <span>{__snaT('Modèle validé : les établissements du pays l’utilisent')}</span></label>
          <label className="row gap-8"><input type="checkbox" checked={form.photoBlock} disabled={!canWrite} onChange={(event) => set({ photoBlock: event.target.checked })} />
            <span>{__snaT('Afficher la photo de l’élève')}</span></label>
          <label className="row gap-8"><input type="checkbox" checked={form.qrBlock} disabled={!canWrite} onChange={(event) => set({ qrBlock: event.target.checked })} />
            <span>{__snaT('Afficher le QR de vérification et le code-barres')}</span></label>
          <Field label={__snaT('Emblème du pays (image)')} hint={item.emblem ? __snaT('Emblème personnalisé') : __snaT('Aucun : le code pays est affiché')}>
            <div className="row gap-10 wrap">
              {currentEmblem && <img src={currentEmblem} alt="" style={{ width: 48, height: 48, objectFit: 'contain', borderRadius: 6, border: '1px solid var(--border)' }} />}
              {canWrite && <input type="file" accept="image/png,image/jpeg,image/webp" onChange={pickEmblem} aria-label={__snaT('Choisir un emblème')} />}
              {canWrite && currentEmblem && (
                <Button size="sm" variant="ghost" icon={X} onClick={() => setEmblem(null)}>{__snaT('Retirer l’emblème')}</Button>
              )}
            </div>
          </Field>
          {item.hasReference && (
            <div className="stack gap-8">
              <Button size="sm" variant="ghost" icon={Eye} onClick={() => setShowReference((value) => !value)}>
                {showReference ? __snaT('Masquer le modèle officiel') : __snaT('Voir le modèle officiel reçu')}
              </Button>
              {showReference && reference.data && (
                <img src={reference.data.reference} alt={__snaT('Modèle officiel reçu')} style={{ maxWidth: '100%', borderRadius: 8, border: '1px solid var(--border)' }} />
              )}
            </div>
          )}
        </div>

        <div className="stack gap-8" style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 12 }}>
          <strong>{__snaT('Analyse IA du modèle')}</strong>
          <p className="small muted" style={{ margin: 0 }}>
            {__snaT('Importez la photo d’un bulletin, ou utilisez le modèle reçu. L’IA propose des réglages ; rien n’est enregistré tant que vous ne validez pas.')}
          </p>
          <div className="row gap-8" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
            <input type="file" accept="image/jpeg,image/png,image/webp" aria-label={__snaT('Photo du bulletin')} onChange={pickPhoto} disabled={!canWrite} />
            {photo && <span className="small muted">{__snaT('Photo prête')}</span>}
            <Button size="sm" variant="primary" icon={Search} disabled={!canWrite || (!photo && !item.hasReference)} loading={analyse.isPending} onClick={() => analyse.mutate()}>
              {__snaT('Analyser avec l’IA')}
            </Button>
          </div>
          {!photo && !item.hasReference && <p className="small muted" style={{ margin: 0 }}>{__snaT('Pays sans modèle reçu : importez une photo ou demandez-la à la super-administration.')}</p>}
          {analysis && (
            <div className="stack gap-6" role="status">
              <span className="badge badge-warning" style={{ alignSelf: 'flex-start' }}>{__snaT('En attente de validation')}</span>
              <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
                {analysis.ministry && <li>{__snaT('Ministère')} : {analysis.ministry}</li>}
                {analysis.scale && <li>{__snaT('Échelle')} : /{analysis.scale} · {__snaT('réussite')} {analysis.passing ?? '—'}</li>}
                {analysis.periodLabel && <li>{__snaT('Périodes')} : {analysis.periodLabel}{analysis.periods ? ` (${analysis.periods})` : ''}</li>}
                {analysis.signatures && <li>{__snaT('Signatures')} : {analysis.signatures.join(' · ')}</li>}
                {analysis.mentions && <li>{__snaT('Mentions')} : {analysis.mentions.map((m) => `${m.label} (≥ ${m.min})`).join(' · ')}</li>}
              </ul>
              {analysis.notes && <p className="small muted" style={{ margin: 0 }}>{analysis.notes}</p>}
              <div className="row gap-8">
                <Button size="sm" variant="primary" icon={Check} disabled={!canWrite} onClick={applyAnalysis}>{__snaT('Appliquer au formulaire')}</Button>
                <Button size="sm" variant="ghost" icon={X} onClick={() => setAnalysis(null)}>{__snaT('Ignorer')}</Button>
              </div>
            </div>
          )}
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
